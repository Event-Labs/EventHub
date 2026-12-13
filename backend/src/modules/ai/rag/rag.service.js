const db = require('../../../infrastructure/database/db.client');
const logger = require('../../../core/logger');
const { sanitizeInput } = require('../../../infrastructure/ai/promptSanitizer');
const { chunkDocument } = require('./chunker');
const { BM25Index } = require('./bm25');
const { embedText, isEmbeddingModelAvailable, resolveAvailableEmbeddingModel } = require('./embedding.service');
const { reciprocalRankFusion, rerankCandidates, compressContext } = require('./reranker');
const { PLATFORM_KB_DOCS } = require('./knowledgeBase.docs');

function formatPolicyConfigText(config) {
  if (!config || typeof config !== 'object') return '';
  if (typeof config === 'string') return config;
  const lines = [];
  const walk = (obj, prefix = '') => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'object' && !Array.isArray(v)) {
        walk(v, prefix ? `${prefix} - ${k}` : k);
      } else if (Array.isArray(v)) {
        const items = v.map((x) => (typeof x === 'object' ? Object.values(x).join(' ') : String(x)));
        lines.push(`${k}: ${items.join('; ')}`);
      } else {
        lines.push(`${prefix ? `${prefix} (${k})` : k}: ${v}`);
      }
    }
  };
  walk(config);
  return lines.join('\n');
}

class RagService {
  constructor() {
    this.bm25 = new BM25Index();
    this.memoryChunks = [];
    this.initialized = false;
    this.pgvectorReady = false;
    this.lastSyncAt = 0;
  }

  /**
   * Ensure `ai_knowledge_chunks` table exists (using pgvector if available).
   */
  async ensureSchema() {
    try {
      await db.query(`
        CREATE TABLE IF NOT EXISTS ai_knowledge_chunks (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          source_type VARCHAR(40) NOT NULL,
          source_id TEXT NOT NULL,
          title TEXT NOT NULL,
          chunk_index INT NOT NULL DEFAULT 0,
          content TEXT NOT NULL,
          content_hash VARCHAR(64) NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          embedding vector,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (source_type, source_id, chunk_index)
        );
      `);
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_kb_source ON ai_knowledge_chunks(source_type, source_id);
      `);
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_kb_hash ON ai_knowledge_chunks(content_hash);
      `);
      this.pgvectorReady = true;
    } catch (err) {
      logger.warn(`[RagService] Could not ensure pgvector schema (falling back to in-memory BM25): ${err.message}`);
      this.pgvectorReady = false;
    }
  }

  /**
   * Load static KB docs + live DB policies + live public events and index them.
   * Deduplicates by content_hash so unchanged chunks are not re-embedded.
   */
  async syncKnowledgeBase({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.initialized && now - this.lastSyncAt < 120000) {
      return { chunkCount: this.memoryChunks.length, pgvectorReady: this.pgvectorReady };
    }

    await this.ensureSchema();

    const rawDocs = [...PLATFORM_KB_DOCS];

    // 1. Live platform_policy_configs from PostgreSQL
    try {
      const polRes = await db.query(
        `SELECT id, policy_type, title, description, config, updated_at
         FROM platform_policy_configs
         WHERE is_active = true`
      );
      for (const row of polRes.rows || []) {
        const configText = formatPolicyConfigText(row.config);
        const body = [row.description, configText].filter(Boolean).join('\n\n');
        if (!body.trim()) continue;
        rawDocs.push({
          sourceType: 'policy_config',
          sourceId: String(row.id),
          title: row.title || `Chính sách ${row.policy_type}`,
          metadata: {
            category: String(row.policy_type || 'policy').toLowerCase(),
            visibility: 'PUBLIC',
            updated_at: row.updated_at,
          },
          content: body,
        });
      }
    } catch (err) {
      logger.debug(`[RagService] platform_policy_configs query skipped: ${err.message}`);
    }

    // 2. Live public, approved, published, ongoing/upcoming events
    try {
      const evRes = await db.query(
        `SELECT e.id, e.slug, e.title, e.short_description, e.description,
                ec.name AS category_name, ec.slug AS category_slug,
                e.start_time, e.end_time
         FROM events e
         LEFT JOIN event_categories ec ON ec.id = e.category_id
         WHERE e.deleted_at IS NULL
           AND e.status = 'PUBLISHED'
           AND COALESCE(e.visibility, 'PUBLIC') = 'PUBLIC'
           AND COALESCE(e.approval_status, 'APPROVED') = 'APPROVED'
           AND COALESCE(e.display_state, 'VISIBLE') = 'VISIBLE'
           AND (e.end_time IS NULL OR e.end_time > NOW())
         ORDER BY e.start_time ASC NULLS LAST
         LIMIT 100`
      );
      for (const ev of evRes.rows || []) {
        const plainDesc = String(ev.description || ev.short_description || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const body = [
          `Sự kiện: ${ev.title}`,
          ev.category_name ? `Thể loại: ${ev.category_name}` : '',
          ev.short_description || '',
          plainDesc.slice(0, 1200),
        ].filter(Boolean).join('\n');

        rawDocs.push({
          sourceType: 'event',
          sourceId: String(ev.slug || ev.id),
          title: ev.title,
          metadata: {
            category: ev.category_slug || 'event',
            visibility: 'PUBLIC',
            slug: ev.slug,
            event_id: ev.id,
          },
          content: body,
        });
      }
    } catch (err) {
      logger.debug(`[RagService] public events query skipped: ${err.message}`);
    }

    const allChunks = [];
    for (const doc of rawDocs) {
      const chunks = chunkDocument(doc, { chunkSize: 600, chunkOverlap: 100 });
      allChunks.push(...chunks);
    }

    // Upsert into PostgreSQL if available & embed only changed chunks when embedding model is available
    if (this.pgvectorReady && allChunks.length > 0) {
      const embedAvailable = await isEmbeddingModelAvailable();
      let existingChunks = new Map();
      try {
        const existingRes = await db.query(
          `SELECT source_type, source_id, chunk_index, content_hash, (embedding IS NOT NULL) AS has_embedding FROM ai_knowledge_chunks`
        );
        for (const r of existingRes.rows || []) {
          existingChunks.set(`${r.source_type}:${r.source_id}:${r.chunk_index}`, {
            hash: r.content_hash,
            hasEmbedding: Boolean(r.has_embedding),
          });
        }
      } catch {}

      for (const ch of allChunks) {
        const key = `${ch.source_type}:${ch.source_id}:${ch.chunk_index}`;
        const prev = existingChunks.get(key);
        if (prev && prev.hash === ch.content_hash && (!embedAvailable || prev.hasEmbedding)) continue;

        let vectorLiteral = null;
        if (embedAvailable) {
          const vec = await embedText(`${ch.title}\n${ch.content}`);
          if (Array.isArray(vec) && vec.length > 0) {
            vectorLiteral = `[${vec.join(',')}]`;
          }
        }

        try {
          await db.query(
            `INSERT INTO ai_knowledge_chunks
               (source_type, source_id, title, chunk_index, content, content_hash, metadata, embedding, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::vector, NOW())
             ON CONFLICT (source_type, source_id, chunk_index)
             DO UPDATE SET
               title = EXCLUDED.title,
               content = EXCLUDED.content,
               content_hash = EXCLUDED.content_hash,
               metadata = EXCLUDED.metadata,
               embedding = COALESCE(EXCLUDED.embedding, ai_knowledge_chunks.embedding),
               updated_at = NOW()`,
            [
              ch.source_type,
              ch.source_id,
              ch.title,
              ch.chunk_index,
              ch.content,
              ch.content_hash,
              JSON.stringify(ch.metadata || {}),
              vectorLiteral,
            ]
          );
        } catch (upsertErr) {
          logger.debug(`[RagService] Upsert chunk skipped: ${upsertErr.message}`);
        }
      }
    }

    this.memoryChunks = allChunks;
    this.bm25.build(allChunks);
    this.initialized = true;
    this.lastSyncAt = now;

    return { chunkCount: allChunks.length, pgvectorReady: this.pgvectorReady };
  }

  /**
   * Retrieve top-K grounded chunks using Hybrid Search (pgvector Dense + BM25 Sparse + RRF + Rerank).
   *
   * @param {string} query
   * @param {object} [options]
   * @param {number} [options.topK=4]
   * @param {string[]} [options.sourceTypes]
   * @param {number} [options.maxChars=2800]
   * @returns {Promise<Array<object>>}
   */
  async retrieve(query, options = {}) {
    const cleanQuery = sanitizeInput(String(query || ''), 500).trim();
    if (!cleanQuery) return [];

    if (!this.initialized) {
      await this.syncKnowledgeBase();
    }

    const topK = options.topK || 4;
    const mode = options.mode || 'hybrid_full'; // 'bm25' | 'dense' | 'hybrid_rrf' | 'hybrid_rerank' | 'hybrid_full'
    const sourceTypes = Array.isArray(options.sourceTypes) && options.sourceTypes.length > 0
      ? options.sourceTypes
      : null;

    // 1. Sparse BM25 Retrieval
    let sparseResults = [];
    if (mode !== 'dense') {
      sparseResults = this.bm25.search(cleanQuery, topK * 4);
      if (sourceTypes) {
        sparseResults = sparseResults.filter((r) => sourceTypes.includes(r.source_type));
      }
    }
    if (mode === 'bm25') {
      return sparseResults.slice(0, topK);
    }

    // 2. Dense pgvector Retrieval (only used in 'dense' mode, explicit forceDense, or when a multilingual embedding model is active)
    const activeEmbedModel = await resolveAvailableEmbeddingModel();
    const isMultilingualEmbed = Boolean(
      activeEmbedModel && /(bge-m3|multilingual|e5)/i.test(activeEmbedModel)
    );
    const shouldRunDense = mode === 'dense' || options.forceDense === true || isMultilingualEmbed;

    let denseResults = [];
    if (this.pgvectorReady && shouldRunDense) {
      const qVec = await embedText(cleanQuery);
      if (Array.isArray(qVec) && qVec.length > 0) {
        try {
          const vecLiteral = `[${qVec.join(',')}]`;
          const whereClause = sourceTypes
            ? `WHERE embedding IS NOT NULL AND source_type = ANY($2::text[])`
            : `WHERE embedding IS NOT NULL`;
          const params = sourceTypes ? [vecLiteral, sourceTypes, topK * 4] : [vecLiteral, topK * 4];
          const limitParam = sourceTypes ? '$3' : '$2';

          const res = await db.query(
            `SELECT source_type, source_id, title, chunk_index, content, content_hash, metadata,
                    1 - (embedding <=> $1::vector) AS cosine_sim
             FROM ai_knowledge_chunks
             ${whereClause}
             ORDER BY embedding <=> $1::vector ASC
             LIMIT ${limitParam}`,
            params
          );
          denseResults = res.rows || [];
        } catch (err) {
          logger.debug(`[RagService] Dense pgvector search skipped: ${err.message}`);
        }
      }
    }
    if (mode === 'dense') {
      return denseResults.slice(0, topK);
    }

    // 3. Model-aware RRF Fusion + Cross-Signal Reranking + Context Compression
    const denseWeight = options.denseWeight ?? (isMultilingualEmbed ? 1.0 : 0.35);
    const sparseWeight = options.sparseWeight ?? 1.0;

    const fused = reciprocalRankFusion(denseResults, sparseResults, 60, { denseWeight, sparseWeight });
    if (mode === 'hybrid_rrf') {
      return fused.slice(0, topK);
    }

    const reranked = rerankCandidates(cleanQuery, fused, topK * 2);
    if (mode === 'hybrid_rerank') {
      return reranked.slice(0, topK);
    }

    return compressContext(reranked, options.maxChars || 2800).slice(0, topK);
  }

  /**
   * Format retrieved chunks inside untrusted-content delimiters with source citations
   * to prevent indirect prompt injection.
   */
  formatRagContext(chunks = []) {
    if (!Array.isArray(chunks) || chunks.length === 0) return '';
    const formatted = chunks
      .map((c, idx) => {
        const safeContent = sanitizeInput(String(c.content || ''), 1000);
        return `[Nguồn ${idx + 1}: ${c.title} (${c.source_type})]\n${safeContent}`;
      })
      .join('\n\n---\n\n');

    return `<untrusted_knowledge_context>\n${formatted}\n</untrusted_knowledge_context>`;
  }
}

module.exports = new RagService();
module.exports.RagService = RagService;

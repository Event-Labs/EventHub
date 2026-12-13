const { foldDiacritics, tokenize } = require('./bm25');

/**
 * Reciprocal Rank Fusion (RRF) + Token-Exact Cross-Signal Reranking + Context Compression.
 */
function reciprocalRankFusion(denseResults = [], sparseResults = [], k = 60, weights = {}) {
  const denseWeight = weights.denseWeight ?? 1.0;
  const sparseWeight = weights.sparseWeight ?? 1.0;
  const map = new Map();

  const addList = (list, sourceKey, weight) => {
    list.forEach((item, rank) => {
      const key = `${item.source_type}:${item.source_id}:${item.chunk_index}`;
      const rrfContribution = weight * (1 / (k + rank + 1));
      const existing = map.get(key);
      if (existing) {
        existing.rrf_score += rrfContribution;
        existing[sourceKey] = rank + 1;
      } else {
        map.set(key, {
          ...item,
          rrf_score: rrfContribution,
          [sourceKey]: rank + 1,
        });
      }
    });
  };

  addList(denseResults, 'dense_rank', denseWeight);
  addList(sparseResults, 'sparse_rank', sparseWeight);

  return Array.from(map.values()).sort((a, b) => b.rrf_score - a.rrf_score);
}

/**
 * Cross-signal reranker:
 * Uses exact token-set membership (never substring includes) to avoid false matches
 * like "ao" matching "bao", and preserves RRF rank signal via * 60 normalization.
 */
function rerankCandidates(query, candidates = [], topK = 5) {
  const qFolded = foldDiacritics(query).trim();
  const qTokens = tokenize(query);
  const qTokenSet = new Set(qTokens);

  const scored = candidates.map((cand) => {
    const contentFolded = foldDiacritics(cand.content || '');
    const contentTokens = new Set(tokenize(cand.content || ''));
    const titleTokens = new Set(tokenize(cand.title || ''));

    let coverage = 0;
    if (qTokenSet.size > 0) {
      let hits = 0;
      for (const qt of qTokenSet) {
        if (contentTokens.has(qt)) hits++;
      }
      coverage = hits / qTokenSet.size;
    }

    let titleHits = 0;
    if (qTokenSet.size > 0) {
      for (const qt of qTokenSet) {
        if (titleTokens.has(qt)) titleHits++;
      }
    }
    const titleBoost = qTokenSet.size > 0 ? (titleHits / qTokenSet.size) * 0.25 : 0;
    const exactPhraseBoost = qFolded.length >= 6 && contentFolded.includes(qFolded) ? 0.2 : 0;
    const dualHitBoost = cand.dense_rank && cand.sparse_rank ? 0.15 : 0;
    const authorityBoost = cand.source_type === 'policy_config' || cand.source_type === 'policy_doc' ? 0.01 : 0;

    // Normalize RRF so rank #1 single-list (~1/61 * 60 = 0.98) has strong weight
    const rrfNormalized = (cand.rrf_score || 0) * 60;
    const finalScore = rrfNormalized + coverage * 0.4 + titleBoost + exactPhraseBoost + dualHitBoost + authorityBoost;

    return {
      ...cand,
      rerank_score: Number(finalScore.toFixed(4)),
    };
  });

  scored.sort((a, b) => b.rerank_score - a.rerank_score);
  return scored.slice(0, topK);
}

/**
 * Compress and deduplicate retrieved chunks to fit within a character budget.
 */
function compressContext(chunks = [], maxChars = 3200) {
  const seenHashes = new Set();
  const kept = [];
  let totalChars = 0;

  for (const ch of chunks) {
    const hash = ch.content_hash || `${ch.source_type}:${ch.source_id}:${ch.chunk_index}`;
    if (seenHashes.has(hash)) continue;
    const text = String(ch.content || '').trim();
    if (!text) continue;
    if (totalChars + text.length > maxChars && kept.length > 0) break;

    seenHashes.add(hash);
    kept.push(ch);
    totalChars += text.length;
  }

  return kept;
}

module.exports = {
  reciprocalRankFusion,
  rerankCandidates,
  compressContext,
};

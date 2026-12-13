const crypto = require('crypto');

/**
 * Structure-aware + Recursive Character Chunker for EventHub Knowledge Base.
 * Splits markdown/text by headings first, then paragraphs/sentences with overlap.
 */
function computeHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function splitByHeadings(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let currentHeading = '';
  let buffer = [];

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      if (buffer.length > 0) {
        sections.push({ heading: currentHeading, body: buffer.join('\n').trim() });
        buffer = [];
      }
      currentHeading = headingMatch[2].trim();
    } else {
      buffer.push(line);
    }
  }
  if (buffer.length > 0) {
    sections.push({ heading: currentHeading, body: buffer.join('\n').trim() });
  }
  return sections.filter((s) => s.body.length > 0 || s.heading.length > 0);
}

function recursiveSplit(text, chunkSize = 600, chunkOverlap = 100) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const separators = ['\n\n', '\n', '. ', '; ', ', ', ' '];
  const chunks = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length);
    if (end < clean.length) {
      let splitPos = -1;
      for (const sep of separators) {
        const idx = clean.lastIndexOf(sep, end);
        if (idx > start + Math.floor(chunkSize * 0.4)) {
          splitPos = idx + sep.length;
          break;
        }
      }
      if (splitPos > start) {
        end = splitPos;
      }
    }

    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;

    const nextStart = Math.max(start + 1, end - chunkOverlap);
    start = nextStart;
  }

  return chunks;
}

/**
 * Chunk a document into indexed records with parent-child context metadata.
 *
 * @param {object} doc
 * @param {string} doc.sourceType - 'policy_config' | 'policy_doc' | 'event' | 'faq_doc'
 * @param {string} doc.sourceId
 * @param {string} doc.title
 * @param {string} doc.content
 * @param {object} [doc.metadata]
 * @param {object} [options]
 * @returns {Array<object>}
 */
function chunkDocument(doc, options = {}) {
  const chunkSize = options.chunkSize || 600;
  const chunkOverlap = options.chunkOverlap || 100;
  const title = String(doc.title || '').trim();
  const sections = splitByHeadings(doc.content || '');

  const results = [];
  let globalIdx = 0;

  for (const sec of sections) {
    const prefix = [title, sec.heading].filter(Boolean).join(' — ');
    const subChunks = recursiveSplit(sec.body, chunkSize, chunkOverlap);

    if (subChunks.length === 0 && prefix) {
      const content = prefix;
      results.push({
        source_type: doc.sourceType,
        source_id: String(doc.sourceId),
        title,
        chunk_index: globalIdx++,
        content,
        content_hash: computeHash(`${doc.sourceType}:${doc.sourceId}:${content}`),
        metadata: {
          ...(doc.metadata || {}),
          section_heading: sec.heading || null,
          parent_excerpt: sec.body.slice(0, 1200),
        },
      });
      continue;
    }

    for (const chunkText of subChunks) {
      const content = prefix ? `${prefix}\n${chunkText}` : chunkText;
      results.push({
        source_type: doc.sourceType,
        source_id: String(doc.sourceId),
        title,
        chunk_index: globalIdx++,
        content,
        content_hash: computeHash(`${doc.sourceType}:${doc.sourceId}:${content}`),
        metadata: {
          ...(doc.metadata || {}),
          section_heading: sec.heading || null,
          parent_excerpt: sec.body.slice(0, 1200),
        },
      });
    }
  }

  return results;
}

module.exports = {
  computeHash,
  splitByHeadings,
  recursiveSplit,
  chunkDocument,
};

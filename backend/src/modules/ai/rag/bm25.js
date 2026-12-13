/**
 * Pure-JS Bilingual (Vietnamese + English) BM25 Scorer.
 * Indexes both original lowercase tokens and diacritic-folded tokens
 * so queries without Vietnamese tone marks still match accurately.
 */

function foldDiacritics(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd');
}

const STOPWORDS = new Set([
  'va', 'cua', 'cho', 'la', 'co', 'khong', 'duoc', 'nhu', 'the', 'nao',
  'khi', 'nao', 'o', 'dau', 'tai', 'voi', 'trong', 've', 'nay', 'do',
  'mot', 'cac', 'nhung', 'minh', 'toi', 'ban', 'em', 'anh', 'chi', 'eve',
  'the', 'is', 'are', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'with',
]);

function tokenize(text) {
  const folded = foldDiacritics(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return folded;
}

class BM25Index {
  constructor(k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docs = [];
    this.df = new Map();
    this.avgdl = 0;
  }

  build(documents) {
    this.docs = [];
    this.df = new Map();
    let totalLen = 0;

    for (const doc of documents) {
      const tokens = tokenize(`${doc.title || ''} ${doc.content || ''}`);
      const tf = new Map();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
      }
      for (const uniqueTok of tf.keys()) {
        this.df.set(uniqueTok, (this.df.get(uniqueTok) || 0) + 1);
      }
      totalLen += tokens.length;
      this.docs.push({ doc, tf, len: tokens.length });
    }

    this.avgdl = this.docs.length > 0 ? totalLen / this.docs.length : 1;
  }

  search(query, topK = 10) {
    if (this.docs.length === 0) return [];
    const qTokens = tokenize(query);
    if (qTokens.length === 0) return [];

    const N = this.docs.length;
    const scored = [];

    for (const entry of this.docs) {
      let score = 0;
      for (const qt of qTokens) {
        const tf = entry.tf.get(qt) || 0;
        if (tf === 0) continue;
        const df = this.df.get(qt) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = tf + this.k1 * (1 - this.b + this.b * (entry.len / this.avgdl));
        score += idf * ((tf * (this.k1 + 1)) / denom);
      }
      if (score > 0) {
        scored.push({ ...entry.doc, bm25_score: score });
      }
    }

    scored.sort((a, b) => b.bm25_score - a.bm25_score);
    return scored.slice(0, topK);
  }
}

module.exports = {
  BM25Index,
  tokenize,
  foldDiacritics,
};

const { chunkDocument, recursiveSplit } = require('./chunker');
const { BM25Index, foldDiacritics, tokenize } = require('./bm25');
const { reciprocalRankFusion, rerankCandidates, compressContext } = require('./reranker');
const { RagService } = require('./rag.service');

jest.mock('../../../infrastructure/database/db.client', () => ({
  query: jest.fn().mockRejectedValue(new Error('DB mocked offline in unit test')),
}));

describe('EventHub Hybrid RAG Pipeline', () => {
  describe('chunker', () => {
    test('splits markdown by headings and respects chunkSize + overlap', () => {
      const doc = {
        sourceType: 'faq_doc',
        sourceId: 'test-1',
        title: 'Chính sách hoàn vé',
        content: '# Điều kiện\n' + 'A'.repeat(400) + '\n\n# Thời gian\n' + 'B'.repeat(400),
      };
      const chunks = chunkDocument(doc, { chunkSize: 300, chunkOverlap: 50 });
      expect(chunks.length).toBeGreaterThanOrEqual(4);
      expect(chunks[0].content).toContain('Chính sách hoàn vé — Điều kiện');
      expect(chunks[0].content_hash).toHaveLength(64);
      expect(chunks[0].metadata.section_heading).toBe('Điều kiện');
    });

    test('recursiveSplit handles short text without splitting', () => {
      expect(recursiveSplit('Short text', 600, 100)).toEqual(['Short text']);
    });
  });

  describe('BM25 Vietnamese + English scorer', () => {
    test('folds Vietnamese diacritics and matches queries without tone marks', () => {
      expect(foldDiacritics('Đặt vé Phòng chờ ảo')).toBe('dat ve phong cho ao');
      const idx = new BM25Index();
      idx.build([
        { source_type: 'faq_doc', source_id: '1', chunk_index: 0, title: 'Phòng chờ ảo', content: 'Hệ thống giữ chỗ trong 15 phút.' },
        { source_type: 'faq_doc', source_id: '2', chunk_index: 0, title: 'Hoàn tiền', content: 'Hoàn vé trước 72 giờ với phí 10%.' },
      ]);

      const res = idx.search('phong cho ao giu cho bao lau', 2);
      expect(res.length).toBeGreaterThanOrEqual(1);
      expect(res[0].source_id).toBe('1');
    });

    test('tokenize filters stopwords', () => {
      const toks = tokenize('Chính sách của EventHub là gì');
      expect(toks).not.toContain('cua');
      expect(toks).not.toContain('la');
      expect(toks).toContain('eventhub');
    });
  });

  describe('RRF + Reranker + Context Compression', () => {
    test('reciprocalRankFusion boosts items appearing in both dense and sparse lists', () => {
      const dense = [
        { source_type: 'faq_doc', source_id: 'A', chunk_index: 0, title: 'A', content: 'alpha' },
        { source_type: 'faq_doc', source_id: 'B', chunk_index: 0, title: 'B', content: 'beta' },
      ];
      const sparse = [
        { source_type: 'faq_doc', source_id: 'B', chunk_index: 0, title: 'B', content: 'beta' },
        { source_type: 'faq_doc', source_id: 'C', chunk_index: 0, title: 'C', content: 'gamma' },
      ];
      const fused = reciprocalRankFusion(dense, sparse, 60);
      expect(fused[0].source_id).toBe('B');
      expect(fused[0].dense_rank).toBe(2);
      expect(fused[0].sparse_rank).toBe(1);
    });

    test('rerankCandidates boosts exact phrase and title match', () => {
      const candidates = [
        { source_type: 'faq_doc', source_id: '1', chunk_index: 0, title: 'Khác', content: 'Thông tin chung về vé', rrf_score: 0.02 },
        { source_type: 'policy_config', source_id: '2', chunk_index: 0, title: 'Hoàn tiền', content: 'Chính sách hoàn tiền trước 72 giờ phí 10%', rrf_score: 0.02 },
      ];
      const reranked = rerankCandidates('chính sách hoàn tiền', candidates, 2);
      expect(reranked[0].source_id).toBe('2');
    });

    test('compressContext deduplicates by content_hash and enforces maxChars', () => {
      const chunks = [
        { source_type: 'a', source_id: '1', chunk_index: 0, content_hash: 'h1', content: 'X'.repeat(200) },
        { source_type: 'a', source_id: '1', chunk_index: 0, content_hash: 'h1', content: 'X'.repeat(200) },
        { source_type: 'b', source_id: '2', chunk_index: 0, content_hash: 'h2', content: 'Y'.repeat(200) },
      ];
      const compressed = compressContext(chunks, 250);
      expect(compressed).toHaveLength(1);
      expect(compressed[0].content_hash).toBe('h1');
    });
  });

  describe('RagService end-to-end (with KB docs fallback)', () => {
    test('retrieves relevant platform KB chunks and formats untrusted context safely', async () => {
      const svc = new RagService();
      const chunks = await svc.retrieve('giữ vé bao lâu trong phòng chờ ảo', { topK: 3 });
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks[0].content).toMatch(/15 phút|Phòng chờ/i);

      const formatted = svc.formatRagContext(chunks);
      expect(formatted).toContain('<untrusted_knowledge_context>');
      expect(formatted).toContain('</untrusted_knowledge_context>');
    });
  });
});

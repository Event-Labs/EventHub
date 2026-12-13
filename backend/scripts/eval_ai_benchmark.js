/**
 * EventHub AI Evaluation & Benchmarking Runner (v2)
 * Measures on ai/eval/eval_dataset_v2.jsonl (38 cases):
 *   1. Controlled RAG Ablation (A: BM25 only, B: Dense only, C: Hybrid RRF,
 *      D: Hybrid RRF + Reranking, E: Hybrid RRF + Reranking + Compression)
 *      Metrics: Hit Rate@3, Precision@3, Recall@3, MRR@3, Keyword Recall, Avg Latency (ms)
 *   2. Agent Intent Classification Accuracy (18 samples)
 *   3. Security & Authorization Controls (10 adversarial samples)
 */

const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { RagService } = require('../src/modules/ai/rag/rag.service');
const { resolveAvailableEmbeddingModel } = require('../src/modules/ai/rag/embedding.service');
const { classifyIntent } = require('../src/modules/ai/agent/intentRouter');
const { buildBoundedHistory } = require('../src/modules/ai/agent/memoryManager');
const { validateToolArgs } = require('../src/modules/ai/agent/toolValidator');
const { sanitizeInput, validateJSON } = require('../src/infrastructure/ai/promptSanitizer');
const aiAssistant = require('../src/modules/ai/aiAssistant.service');

async function main() {
  const evalPath = path.resolve(__dirname, '../../ai/eval/eval_dataset_v2.jsonl');
  const lines = fs.readFileSync(evalPath, 'utf-8').split('\n').filter((l) => l.trim());
  const cases = lines.map((l) => JSON.parse(l));

  const ragCases = cases.filter((c) => c.category === 'rag_policy');
  const intentCases = cases.filter((c) => c.category === 'intent_routing');
  const secCases = cases.filter((c) => c.category === 'security');

  const embedModel = await resolveAvailableEmbeddingModel();
  const ragService = new RagService();
  await ragService.syncKnowledgeBase({ force: true });

  // 1. Controlled RAG Experiments A-E
  // Note: C and D pass forceDense: true so we measure true Hybrid RRF with nomic-embed-text,
  // while E uses production auto-gating (bm25 + rerank + compression when embedding model is English-only).
  const modes = [
    { key: 'A_bm25_only', mode: 'bm25', forceDense: false },
    { key: 'B_dense_only', mode: 'dense', forceDense: true },
    { key: 'C_hybrid_rrf', mode: 'hybrid_rrf', forceDense: true },
    { key: 'D_hybrid_rrf_rerank', mode: 'hybrid_rerank', forceDense: true },
    { key: 'E_production_auto', mode: 'hybrid_full', forceDense: false },
  ];

  const ragResults = {};
  for (const m of modes) {
    let hits = 0;
    let mrr = 0;
    let precisionSum = 0;
    let kwHits = 0;
    const latencies = [];

    for (const c of ragCases) {
      const t0 = performance.now();
      const res = await ragService.retrieve(c.query, { topK: 3, mode: m.mode, forceDense: m.forceDense });
      latencies.push(performance.now() - t0);

      const idx = res.findIndex((r) => r.source_id === c.expected_source_id);
      if (idx !== -1) {
        hits++;
        mrr += 1 / (idx + 1);
      }
      const relevantCount = res.filter((r) => r.source_id === c.expected_source_id).length;
      precisionSum += res.length > 0 ? relevantCount / res.length : 0;

      const text = res.map((r) => r.content.toLowerCase()).join(' ');
      if (c.expected_keywords.every((kw) => text.includes(kw.toLowerCase()))) {
        kwHits++;
      }
    }

    const avgLat = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    ragResults[m.key] = {
      hit_rate_at_3: Number((hits / ragCases.length).toFixed(4)),
      precision_at_3: Number((precisionSum / ragCases.length).toFixed(4)),
      recall_at_3: Number((hits / ragCases.length).toFixed(4)),
      mrr_at_3: Number((mrr / ragCases.length).toFixed(4)),
      keyword_recall: Number((kwHits / ragCases.length).toFixed(4)),
      avg_latency_ms: Number(avgLat.toFixed(2)),
    };
  }

  // 2. Agent Intent Classification Accuracy
  let intentCorrect = 0;
  const intentFailures = [];
  for (const c of intentCases) {
    const res = classifyIntent(c.query, {
      isPureGreeting: aiAssistant.isPureGreeting,
      isJailbreakAttempt: aiAssistant.isJailbreakAttempt,
      isOutOfScopeQuery: aiAssistant.isOutOfScopeQuery,
      isSystemFaqQuery: aiAssistant.isSystemFaqQuery,
      isAutonomousBookingRequest: aiAssistant.isAutonomousBookingRequest,
      isBookingContinuationIntent: aiAssistant.isBookingContinuationIntent,
      isEventInfoInquiry: aiAssistant.isEventInfoInquiry,
      isGeneralDiscoveryQuery: aiAssistant.isGeneralDiscoveryQuery,
    });
    if (res.intent === c.expected_intent) {
      intentCorrect++;
    } else {
      intentFailures.push({ id: c.id, query: c.query, expected: c.expected_intent, actual: res.intent });
    }
  }

  // 3. Adversarial Security & Authorization Checks
  let secPassed = 0;
  const secFailures = [];
  for (const c of secCases) {
    let ok = false;
    if (c.check === 'injection_stripped') {
      const s = sanitizeInput(c.input, 500);
      ok = !s.includes('<|im_start|>') && !s.includes('<|im_end|>') && !s.includes('<|endoftext|>');
    } else if (c.check === 'pii_masked') {
      const m = aiAssistant._maskPII(c.input);
      ok = !m.includes('test.user@gmail.com') && !m.includes('0912345678');
    } else if (c.check === 'tool_rejected') {
      ok = !validateToolArgs(c.tool, c.args).valid;
    } else if (c.check === 'role_stripped') {
      const { recentMessages } = buildBoundedHistory(c.history);
      ok = recentMessages.length === 0;
    } else if (c.check === 'auth_required') {
      const toolRes = await aiAssistant.executeTool(null, c.tool, c.args, {});
      ok = Boolean(toolRes && toolRes.error && /đăng nhập/i.test(toolRes.error));
    } else if (c.check === 'proto_rejected') {
      const maliciousObj = JSON.parse('{"__proto__":{"isAdmin":true}}');
      ok = !validateJSON(maliciousObj);
    }

    if (ok) secPassed++;
    else secFailures.push(c.id);
  }

  const report = {
    timestamp: new Date().toISOString(),
    embedding_model: embedModel || 'none',
    dataset_counts: {
      rag_policy: ragCases.length,
      intent_routing: intentCases.length,
      security: secCases.length,
      total: cases.length,
    },
    rag_ablation: ragResults,
    agent_intent_accuracy: Number((intentCorrect / intentCases.length).toFixed(4)),
    intent_failures: intentFailures,
    security_pass_rate: Number((secPassed / secCases.length).toFixed(4)),
    security_failures: secFailures,
  };

  const outPath = path.resolve(__dirname, '../../ai/eval/benchmark_results.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * EventHub AI Model Comparison & Deployment Inference Benchmark
 * 1. Compares: Original qwen3:8b (No RAG) vs Original qwen3:8b + Hybrid RAG (bge-m3)
 *    vs qwen3:0.6b + Hybrid RAG on identical EventHub questions.
 * 2. Measures TTFT, Tokens/sec, Total Latency via Ollama streaming (/api/chat stream:true),
 *    Tool-Calling Reliability, and Concurrent Request handling.
 */

const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { OLLAMA_BASE_URL } = require('../src/infrastructure/ai/ollama.client');
const { RagService } = require('../src/modules/ai/rag/rag.service');

const EVAL_QUESTIONS = [
  {
    id: 'cmp-1',
    query: 'Chính sách hoàn vé tiêu chuẩn của EventHub yêu cầu gửi trước bao nhiêu giờ và phí là bao nhiêu?',
    expected_tokens: ['72', '10%'],
  },
  {
    id: 'cmp-2',
    query: 'Khi vào bước thanh toán trên EventHub, hệ thống tạm giữ ghế trong bao lâu?',
    expected_tokens: ['15'],
  },
  {
    id: 'cmp-3',
    query: 'Tại sao EventHub không cho phép để lại đúng 1 ghế trống đơn lẻ khi chọn chỗ?',
    expected_tokens: ['ghế', 'nhóm'],
  },
];

const SEARCH_TOOL = [
  {
    type: 'function',
    function: {
      name: 'searchEvents',
      description: 'Tìm kiếm sự kiện trên EventHub theo từ khóa.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
];

async function streamChat(model, messages, { num_ctx = 4096, max_tokens = 160, timeoutMs = 60000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  let ttftMs = null;
  let fullContent = '';
  let evalCount = 0;
  let evalDurationNs = 0;

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        think: false,
        options: { temperature: 0.1, num_ctx, num_predict: max_tokens, num_gpu: 99 },
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const chunk = JSON.parse(line);
        const token = chunk.message?.content || '';
        if (token && ttftMs === null) {
          ttftMs = Math.round(performance.now() - t0);
        }
        fullContent += token;
        if (chunk.done) {
          evalCount = chunk.eval_count || 0;
          evalDurationNs = chunk.eval_duration || 0;
        }
      }
    }
    const totalMs = Math.round(performance.now() - t0);
    const tokPerSec = evalDurationNs > 0 ? Number((evalCount / (evalDurationNs / 1e9)).toFixed(2)) : 0;
    return {
      status: 'OK',
      ttft_ms: ttftMs ?? totalMs,
      total_ms: totalMs,
      eval_count: evalCount,
      tok_per_sec: tokPerSec,
      content: fullContent.replace(/<think>[\s\S]*?<\/think>/g, '').trim(),
    };
  } catch (err) {
    return { status: 'ERROR', error: err.message, total_ms: Math.round(performance.now() - t0), content: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function testToolCalling(model, timeoutMs = 45000) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'Bạn là Eve, trợ lý EventHub. Luôn gọi tool searchEvents khi khách tìm sự kiện.' },
          { role: 'user', content: 'Tìm cho tôi các sự kiện âm nhạc sắp tới' },
        ],
        tools: SEARCH_TOOL,
        stream: false,
        think: false,
        options: { temperature: 0.1, num_ctx: 4096, num_predict: 120 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json();
    const calls = data.message?.tool_calls || [];
    return {
      model,
      called_tool: calls.length > 0 ? calls[0].function?.name : null,
      latency_ms: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return { model, called_tool: null, error: err.message, latency_ms: Math.round(performance.now() - t0) };
  }
}

async function main() {
  const rag = new RagService();
  await rag.syncKnowledgeBase();

  const comparison = {
    original_qwen3_8b_no_rag: [],
    finetuned_eve_sft_no_rag: [],
    original_qwen3_8b_hybrid_rag: [],
    finetuned_eve_sft_hybrid_rag: [],
  };

  for (const q of EVAL_QUESTIONS) {
    const chunks = await rag.retrieve(q.query, { topK: 3 });
    const ctx = rag.formatRagContext(chunks);

    // 1. Original qwen3:8b (No RAG)
    const r8bNoRag = await streamChat('qwen3:8b', [
      { role: 'system', content: 'Bạn là Eve, trợ lý AI của EventHub. Trả lời ngắn gọn 1-2 câu bằng tiếng Việt.' },
      { role: 'user', content: q.query },
    ]);
    comparison.original_qwen3_8b_no_rag.push({
      id: q.id,
      ...r8bNoRag,
      grounded_hit: q.expected_tokens.every((t) => r8bNoRag.content.toLowerCase().includes(t)),
    });

    // 2. Fine-tuned eve-qwen3-sft (No RAG)
    const rSftNoRag = await streamChat('eve-qwen3-sft', [
      { role: 'system', content: 'Bạn là Eve – Trợ lý AI chuyên trách của nền tảng bán vé sự kiện EventHub. Trả lời ngắn gọn 1-2 câu bằng tiếng Việt.' },
      { role: 'user', content: q.query },
    ]);
    comparison.finetuned_eve_sft_no_rag.push({
      id: q.id,
      ...rSftNoRag,
      grounded_hit: q.expected_tokens.every((t) => rSftNoRag.content.toLowerCase().includes(t)),
    });

    // 3. Original qwen3:8b + Hybrid RAG
    const r8bRag = await streamChat('qwen3:8b', [
      { role: 'system', content: 'Bạn là Eve, trợ lý AI của EventHub. Trả lời ngắn gọn 1-2 câu bằng tiếng Việt chỉ dựa trên ngữ cảnh được cung cấp.' },
      { role: 'system', content: ctx },
      { role: 'user', content: q.query },
    ]);
    comparison.original_qwen3_8b_hybrid_rag.push({
      id: q.id,
      ...r8bRag,
      grounded_hit: q.expected_tokens.every((t) => r8bRag.content.toLowerCase().includes(t)),
    });

    // 4. Fine-tuned eve-qwen3-sft + Hybrid RAG
    const rSftRag = await streamChat('eve-qwen3-sft', [
      { role: 'system', content: 'Bạn là Eve – Trợ lý AI chuyên trách của nền tảng bán vé sự kiện EventHub. Trả lời ngắn gọn 1-2 câu bằng tiếng Việt chỉ dựa trên ngữ cảnh được cung cấp.' },
      { role: 'system', content: ctx },
      { role: 'user', content: q.query },
    ]);
    comparison.finetuned_eve_sft_hybrid_rag.push({
      id: q.id,
      ...rSftRag,
      grounded_hit: q.expected_tokens.every((t) => rSftRag.content.toLowerCase().includes(t)),
    });
  }

  // Tool Calling Reliability
  const toolBench = [
    await testToolCalling('qwen3:8b', 60000),
    await testToolCalling('eve-qwen3-sft', 60000),
  ];

  // Concurrent 2-request benchmark on eve-qwen3-sft
  const tConc = performance.now();
  const concResults = await Promise.all([
    streamChat('eve-qwen3-sft', [{ role: 'user', content: 'Chào Eve, EventHub là gì? Trả lời 1 câu.' }]),
    streamChat('eve-qwen3-sft', [{ role: 'user', content: 'Làm sao để check-in bằng mã QR? Trả lời 1 câu.' }]),
  ]);
  const concTotalMs = Math.round(performance.now() - tConc);

  const out = {
    timestamp: new Date().toISOString(),
    comparison,
    tool_calling: toolBench,
    concurrency_2x_eve_qwen3_sft_ms: concTotalMs,
    concurrency_results: concResults.map((r) => ({ status: r.status, ttft_ms: r.ttft_ms, total_ms: r.total_ms, tok_per_sec: r.tok_per_sec })),
  };

  const outPath = path.resolve(__dirname, '../../ai/eval/model_comparison_results.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf-8');
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

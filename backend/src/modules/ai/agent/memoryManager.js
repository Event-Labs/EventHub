const { sanitizeInput } = require('../../../infrastructure/ai/promptSanitizer');

/**
 * Memory Manager for Eve AI Assistant.
 * - Enforces role allowlist ('user' | 'assistant') on client history
 * - Sanitizes every historical turn to prevent indirect injection
 * - Bounds recent history to `maxTurns` and summarizes overflowed turns
 */
function buildBoundedHistory(rawHistory = [], { maxTurns = 10, maxCharsPerMsg = 12000 } = {}) {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return { recentMessages: [], summaryNote: '' };
  }

  const sanitized = rawHistory
    .filter((m) => m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({
      role: m.role,
      content: sanitizeInput(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''), maxCharsPerMsg).trim(),
    }))
    .filter((m) => m.content.length > 0);

  if (sanitized.length <= maxTurns) {
    return { recentMessages: sanitized, summaryNote: '' };
  }

  const overflow = sanitized.slice(0, sanitized.length - maxTurns);
  const recentMessages = sanitized.slice(sanitized.length - maxTurns);

  // Build concise deterministic summary of earlier user topics (avoiding PII)
  const userTopics = overflow
    .filter((m) => m.role === 'user')
    .map((m) => m.content.slice(0, 100))
    .slice(-4);

  const summaryNote = userTopics.length > 0
    ? `[Tóm tắt ngữ cảnh các lượt trước (${overflow.length} tin nhắn đã được nén)]: Người dùng đã trao đổi về: ${userTopics.join(' | ')}`
    : '';

  return { recentMessages, summaryNote };
}

module.exports = {
  buildBoundedHistory,
};

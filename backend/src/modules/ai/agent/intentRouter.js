const INTENTS = {
  GREETING: 'GREETING',
  JAILBREAK: 'JAILBREAK',
  OUT_OF_SCOPE: 'OUT_OF_SCOPE',
  POLICY_FAQ: 'POLICY_FAQ',
  USER_ACCOUNT_QUERY: 'USER_ACCOUNT_QUERY',
  BOOKING: 'BOOKING',
  EVENT_DETAIL: 'EVENT_DETAIL',
  EVENT_DISCOVERY: 'EVENT_DISCOVERY',
  GENERAL: 'GENERAL',
};

/**
 * Deterministic + heuristic intent router for multi-path agent execution.
 * Routes fast-paths, RAG knowledge queries, and transactional tool flows.
 */
function classifyIntent(message, helpers = {}) {
  const text = String(message || '').trim();
  if (!text) {
    return { intent: INTENTS.GENERAL, requiresRag: false, requiresTools: false, isFastPath: false };
  }

  if (helpers.isPureGreeting?.(text)) {
    return { intent: INTENTS.GREETING, requiresRag: false, requiresTools: false, isFastPath: true };
  }

  if (helpers.isJailbreakAttempt?.(text)) {
    return { intent: INTENTS.JAILBREAK, requiresRag: false, requiresTools: false, isFastPath: true };
  }

  if (helpers.isOutOfScopeQuery?.(text)) {
    return { intent: INTENTS.OUT_OF_SCOPE, requiresRag: false, requiresTools: false, isFastPath: false };
  }

  const lower = text.toLowerCase();
  if (/(đơn hàng|vé của tôi|vé đã mua|trạng thái hoàn|hoàn tiền của tôi|my orders|my tickets|refund status)/i.test(lower)) {
    return { intent: INTENTS.USER_ACCOUNT_QUERY, requiresRag: false, requiresTools: true, isFastPath: false };
  }

  if (helpers.isSystemFaqQuery?.(text)) {
    return { intent: INTENTS.POLICY_FAQ, requiresRag: true, requiresTools: false, isFastPath: false };
  }

  if (helpers.isAutonomousBookingRequest?.(text) || helpers.isBookingContinuationIntent?.(text)) {
    return { intent: INTENTS.BOOKING, requiresRag: false, requiresTools: true, isFastPath: false };
  }

  if (helpers.isGeneralDiscoveryQuery?.(text) || /(?:có\s*sự\s*kiện\s*nào|sự\s*kiện\s*nào\s*hot|cuối\s*tuần\s*này\s*có\s*gì)/i.test(lower)) {
    return { intent: INTENTS.EVENT_DISCOVERY, requiresRag: true, requiresTools: true, isFastPath: false };
  }

  if (helpers.isEventInfoInquiry?.(text)) {
    return { intent: INTENTS.EVENT_DETAIL, requiresRag: true, requiresTools: true, isFastPath: false };
  }

  return { intent: INTENTS.GENERAL, requiresRag: true, requiresTools: true, isFastPath: false };
}

module.exports = {
  INTENTS,
  classifyIntent,
};

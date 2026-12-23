const { validateRefundRules } = require('../refunds/refundPolicyHelper');

// Mirror the precedence and time boundaries in refundRuleEngine for both reviewers.
function refundPolicyReviewLines(policy) {
  const missing = 'Chưa có thông tin chính sách hoàn tiền.';
  if (typeof policy === 'string') return [policy.trim() || missing];
  if (!policy) return [missing];

  const allowed = policy.allow_refund ?? policy.allow_refunds;
  if (allowed == null) return [policy.description?.trim() || missing];
  if (!allowed) return ['Sự kiện không hỗ trợ hoàn tiền theo yêu cầu của khách hàng.'];

  let rules = policy.refund_rules;
  if (Array.isArray(rules) && rules.length) {
    const checked = validateRefundRules(rules.map((rule) => rule ?? {}));
    if (!checked.valid) return [checked.error];
    rules = checked.sortedRules;
  } else if (policy.deadline_days != null) {
    const days = Number(policy.deadline_days);
    const fee = Number(policy.fee_percentage ?? 0);
    if (!Number.isFinite(days) || days < 0 || !Number.isFinite(fee)) {
      return ['Cần kiểm tra lại thời hạn và phí hoàn tiền.'];
    }
    rules = [{ days_before: days, refund_rate: 100 - Math.min(100, Math.max(0, fee)) }];
  } else {
    return ['Đã bật hoàn vé nhưng chưa cấu hình mốc hoàn tiền.'];
  }

  const lines = rules.map(({ days_before: days, refund_rate: rate }, index) => {
    const upper = rules[index - 1]?.days_before;
    const range = days === 0
      ? (upper ? `Còn dưới ${upper} ngày trước khi suất diễn bắt đầu` : 'Trước khi suất diễn bắt đầu')
      : (upper ? `Còn từ ${days} đến dưới ${upper} ngày` : `Còn ít nhất ${days} ngày trước khi suất diễn bắt đầu`);
    return `${range}: hoàn ${rate}% số tiền đã thanh toán.`;
  });
  const last = rules[rules.length - 1].days_before;
  if (last > 0) lines.push(`Còn dưới ${last} ngày: không hỗ trợ hoàn tiền.`);
  if (typeof policy.refund_notes === 'string' && policy.refund_notes.trim()) {
    lines.push(`Ghi chú từ ban tổ chức: ${policy.refund_notes.trim()}`);
  }
  return lines;
}

module.exports = { refundPolicyReviewLines };

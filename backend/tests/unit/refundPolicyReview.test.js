const { refundPolicyReviewLines } = require('../../src/modules/admin/refundPolicyReview');

test('uses the configured tiers before legacy fields and shows organizer notes', () => {
  const lines = refundPolicyReviewLines({
    allow_refund: true, deadline_days: 10, description: 'old',
    refund_rules: [{ days_before: 3, refund_rate: 50 }, { days_before: 7, refund_rate: 100 }],
    refund_notes: ' Ghi chú thử nghiệm ',
  });
  expect(lines).toEqual([
    expect.stringMatching(/ít nhất 7 ngày.*100%/),
    expect.stringMatching(/từ 3 đến dưới 7 ngày.*50%/),
    expect.stringMatching(/dưới 3 ngày.*không hỗ trợ/),
    expect.stringContaining('Ghi chú thử nghiệm'),
  ]);
});

test('honors a zero-day tier and a zero rate', () => {
  const lines = refundPolicyReviewLines({
    allow_refunds: true,
    refund_rules: [{ days_before: 1, refund_rate: 80 }, { days_before: 0, refund_rate: 0 }],
  });
  expect(lines).toHaveLength(2);
  expect(lines[1]).toMatch(/dưới 1 ngày.*hoàn 0%/);
});

test('legacy fees and deadlines use the same calculation as the refund engine', () => {
  const lines = refundPolicyReviewLines({ allow_refund: true, deadline_days: 5, fee_percentage: 15 });
  expect(lines[0]).toMatch(/5 ngày.*85%/);
});

test('missing, invalid or disabled policies never imply a full refund', () => {
  for (const policy of [null, {}, { allow_refund: true }, { allow_refund: true, refund_rules: [null] },
    { allow_refund: false, refund_rules: [{ days_before: 7, refund_rate: 100 }] }]) {
    expect(refundPolicyReviewLines(policy).join(' ')).not.toContain('100%');
  }
});

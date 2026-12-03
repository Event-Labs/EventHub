const { promoCodeSchema, updatePromoCodeSchema } = require('./promotions.validation');

const basePayload = {
  applyToAllEvents: true,
  discount_type: 'PERCENTAGE',
  discount_value: 20,
  start_time: '2026-12-01T10:00:00.000Z',
  end_time: '2026-12-10T10:00:00.000Z',
};

describe('promotions.validation code format', () => {
  it('accepts alphanumeric contiguous promo codes', () => {
    const parsed = promoCodeSchema.parse({ ...basePayload, code: 'SUMMER50' });
    expect(parsed.code).toBe('SUMMER50');
  });

  it.each(['SUMMER 50', ' SUMMER50', 'SUMMER-50', 'SUMMER_50', 'GIẢM50', 'SALE@2026'])(
    'rejects code %p with spaces, diacritics, or special characters on create and update',
    (badCode) => {
      expect(promoCodeSchema.safeParse({ ...basePayload, code: badCode }).success).toBe(false);
      expect(updatePromoCodeSchema.safeParse({ code: badCode }).success).toBe(false);
    },
  );
});

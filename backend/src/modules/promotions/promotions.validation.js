const { z } = require('zod');

const uuidSchema = z.string().uuid({ message: "Invalid Event ID format" });
const eventIdsSchema = z.preprocess(
  (val) => {
    if (val === null || val === undefined || val === '') return [];
    return Array.isArray(val) ? val : [val];
  },
  z.array(uuidSchema),
);

const promoCodeSchema = z.object({
  event_id: z.preprocess((val) => (val === '' || val === 'ALL' ? null : val), uuidSchema.optional().nullable()),
  eventIds: eventIdsSchema.optional(),
  event_ids: eventIdsSchema.optional(),
  applyToAllEvents: z.coerce.boolean().optional(),
  code: z
    .string()
    .min(3, 'Mã khuyến mãi phải có ít nhất 3 ký tự')
    .max(50, 'Mã khuyến mãi tối đa 50 ký tự')
    .regex(/^[A-Za-z0-9]+$/, 'Mã khuyến mãi phải viết liền, chỉ gồm chữ và số (không dấu cách, không ký tự đặc biệt)'),
  discount_type: z.enum(['PERCENTAGE', 'FIXED'], { errorMap: () => ({ message: "Discount type must be PERCENTAGE or FIXED" }) }),
  discount_value: z.coerce.number({ invalid_type_error: "Discount value must be a number" }).positive("Discount value must be positive"),
  min_order_value: z.coerce.number().min(0).optional().nullable(),
  max_discount: z.coerce.number().positive().optional().nullable(),
  maxDiscountAmount: z.coerce.number().positive().optional().nullable(),
  maximumDiscountAmount: z.coerce.number().positive().optional().nullable(),
  usage_limit: z.preprocess((val) => (val === '' ? null : val), z.coerce.number().int().min(0).optional().nullable()),
  start_time: z.coerce.date({ invalid_type_error: "Invalid start date" }),
  end_time: z.coerce.date({ invalid_type_error: "Invalid end date" }),
  is_active: z.boolean().optional(),
  is_hidden: z.coerce.boolean().optional(),
});

const updatePromoCodeSchema = promoCodeSchema.partial();

const validatePromoCodeSchema = z.object({
  code: z.string().trim().min(1, "Vui lòng nhập mã khuyến mãi").max(50, "Code too long"),
  subtotal: z.coerce.number().min(0).optional().nullable(),
});

const listPromosQuerySchema = z.object({
  keyword: z.string().optional(),
  status: z.string().optional(),
});

module.exports = {
  promoCodeSchema,
  updatePromoCodeSchema,
  validatePromoCodeSchema,
  listPromosQuerySchema,
};

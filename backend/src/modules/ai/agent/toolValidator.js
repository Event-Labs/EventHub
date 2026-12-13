const { z } = require('zod');

const unwrap = (val) => (val && typeof val === 'object' && !Array.isArray(val) && val.value !== undefined ? val.value : val);

function unwrapArgs(rawArgs = {}) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return {};
  const out = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    out[k] = unwrap(v);
  }
  return out;
}

const TOOL_SCHEMAS = {
  searchEvents: z.object({
    query: z.string().max(200).nullish().transform((v) => v ?? ''),
    limit: z.coerce.number().int().min(1).max(20).nullish().transform((v) => v ?? 5),
  }),
  getEventDetails: z.object({
    eventId: z.string().min(1).max(200).nullish(),
    identifier: z.string().min(1).max(200).nullish(),
  }).refine((d) => Boolean(d.eventId || d.identifier), {
    message: 'eventId or identifier is required',
  }),
  getUserOrders: z.object({
    limit: z.coerce.number().int().min(1).max(20).nullish().transform((v) => v ?? 5),
  }),
  getUserTickets: z.object({
    status: z.string().max(40).nullish().transform((v) => v ?? 'ALL'),
  }),
  getRefundStatus: z.object({}),
  getRefundPolicy: z.object({
    eventId: z.string().max(200).nullish(),
  }),
  generateBookingAction: z.object({
    eventId: z.string().max(200).nullish(),
    sessionId: z.string().max(200).nullish(),
  }),
  generatePrefillBookingAction: z.object({
    eventId: z.string().max(200).nullish(),
    sessionId: z.string().max(200).nullish(),
    ticketTypeId: z.string().max(500).nullish(),
    quantity: z.coerce.number().int().min(1).max(20).nullish().transform((v) => v ?? 1),
    buyerPhone: z.string().max(30).nullish(),
    buyerName: z.string().max(120).nullish(),
    buyerEmail: z.string().max(120).nullish(),
    attendeeName: z.string().max(200).nullish(),
    attendeeEmail: z.string().max(200).nullish(),
  }),
  proposeSmartBooking: z.object({
    eventId: z.string().max(200).nullish(),
    sessionId: z.string().max(200).nullish(),
    quantity: z.coerce.number().int().min(1).max(20).nullish().transform((v) => v ?? 1),
    preferredRow: z.string().max(40).nullish(),
    excludeRow: z.string().max(40).nullish(),
    specificSeats: z.array(z.string().max(20)).max(20).nullish(),
    excludeSeats: z.array(z.string().max(20)).max(20).nullish(),
    horizontalPreference: z.enum(['CENTER', 'LEFT', 'RIGHT']).nullish(),
    ticketTypeId: z.string().max(200).nullish(),
    ticketTypeName: z.string().max(200).nullish(),
    tickets: z.array(z.object({
      ticketTypeId: z.string().max(200).nullish(),
      ticketTypeName: z.string().max(200).nullish(),
      quantity: z.coerce.number().int().min(1).max(20),
    })).max(10).nullish(),
  }),
};

/**
 * Validate and sanitize LLM-generated tool arguments against Zod schemas.
 * Returns { valid: true, args } or { valid: false, error }.
 */
function validateToolArgs(toolName, rawArgs) {
  const schema = TOOL_SCHEMAS[toolName];
  if (!schema) {
    return { valid: false, error: `Unknown tool: ${toolName}` };
  }
  const unwrapped = unwrapArgs(rawArgs);
  const parsed = schema.safeParse(unwrapped);
  if (!parsed.success) {
    return {
      valid: false,
      error: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; '),
    };
  }
  return { valid: true, args: parsed.data };
}

module.exports = {
  TOOL_SCHEMAS,
  unwrapArgs,
  validateToolArgs,
};

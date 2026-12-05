const { z } = require('zod');

const RESCHEDULE_SCOPES = ['ALL_SESSIONS', 'SINGLE_SESSION', 'MULTIPLE_SESSIONS'];

const RESCHEDULE_REASON_CODES = [
  'ORGANIZER_REASON',
  'VENUE_INCIDENT',
  'WEATHER_FORCE_MAJEURE',
  'REGULATORY_REQUEST',
  'OTHER',
];

const RESCHEDULE_REASON_LABELS = {
  ORGANIZER_REASON: {
    vi: 'Lý do từ Ban tổ chức',
    en: 'Organizer Reason',
  },
  VENUE_INCIDENT: {
    vi: 'Sự cố địa điểm',
    en: 'Venue Incident',
  },
  WEATHER_FORCE_MAJEURE: {
    vi: 'Thời tiết / Bất khả kháng',
    en: 'Weather / Force Majeure',
  },
  REGULATORY_REQUEST: {
    vi: 'Yêu cầu từ cơ quan quản lý',
    en: 'Regulatory Authority Request',
  },
  REGULATOR_REQUEST: {
    vi: 'Yêu cầu từ cơ quan quản lý',
    en: 'Regulatory Authority Request',
  },
  OTHER: {
    vi: 'Lý do khác',
    en: 'Other Reason',
  },
};

const sessionChangeSchema = z.object({
  session_id: z.string().uuid('session_id không hợp lệ'),
  new_start_time: z.string().min(1, 'Vui lòng nhập thời gian bắt đầu mới'),
  new_end_time: z.string().min(1, 'Vui lòng nhập thời gian kết thúc mới'),
  new_checkin_start_time: z.string().nullable().optional(),
  venue_change_mode: z.enum(['KEEP', 'CHANGE']).optional().default('KEEP'),
  new_venue_id: z.string().uuid().nullable().optional(),
  new_seat_map_id: z.string().uuid().nullable().optional(),
});

const submitRescheduleSchema = z.object({
  scope: z.enum(RESCHEDULE_SCOPES),
  reason_code: z.enum(RESCHEDULE_REASON_CODES),
  reason_note: z
    .string()
    .trim()
    .min(20, 'Giải trình chi tiết phải có ít nhất 20 ký tự.'),
  commitment_accepted: z.literal(true, {
    errorMap: () => ({
      message: 'Ban tổ chức bắt buộc phải xác nhận cam kết trước khi gửi yêu cầu dời lịch.',
    }),
  }),
  session_changes: z
    .array(sessionChangeSchema)
    .min(1, 'Vui lòng chọn ít nhất một phiên sự kiện để dời lịch.'),
});

const adminReviewRejectSchema = z.object({
  note: z
    .string()
    .trim()
    .min(5, 'Vui lòng nhập rõ lý do từ chối yêu cầu dời lịch (tối thiểu 5 ký tự).'),
});

const adminReviewApproveSchema = z.object({
  note: z.string().trim().max(2000).nullable().optional(),
  locale: z.enum(['vi', 'en']).optional(),
});

const adminResolveExpiredSchema = z.object({
  action: z.enum(['KEEP_TICKET', 'FORCE_REFUND']),
  note: z.string().trim().max(1000).nullable().optional(),
});

const customerAcceptSchema = z.object({
  chosen_session_seat_id: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const customerRefundSchema = z.object({
  bank_name: z.string().trim().max(120).nullable().optional(),
  bank_account_number: z.string().trim().max(64).nullable().optional(),
  bank_account_name: z.string().trim().max(160).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const compatibilityCheckSchema = z.object({
  new_venue_id: z.string().uuid('Vui lòng chọn địa điểm hợp lệ'),
  new_seat_map_id: z.string().uuid().nullable().optional(),
});

const reopenSalesSchema = z.object({
  note: z.string().trim().max(1000).nullable().optional(),
});

module.exports = {
  RESCHEDULE_SCOPES,
  RESCHEDULE_REASON_CODES,
  RESCHEDULE_REASON_LABELS,
  submitRescheduleSchema,
  adminReviewRejectSchema,
  adminReviewApproveSchema,
  adminResolveExpiredSchema,
  customerAcceptSchema,
  customerRefundSchema,
  compatibilityCheckSchema,
  reopenSalesSchema,
};

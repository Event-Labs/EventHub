const { z } = require('zod');

const deviceIdParamSchema = z.object({
  id: z.string().uuid('ID thiết bị không hợp lệ'),
});

const eventIdParamSchema = z.object({
  eventId: z.string().uuid('ID sự kiện không hợp lệ'),
});

const listDevicesQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'ACTIVE', 'DISABLED', 'REVOKED']).default('ALL'),
  online: z.enum(['ALL', 'ONLINE', 'OFFLINE']).default('ALL'),
  event_id: z.string().uuid().optional().or(z.literal('')),
  search: z.string().trim().max(100).optional().default(''),
});

const deviceHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  result: z.string().trim().max(40).optional().default('ALL'),
  search: z.string().trim().max(100).optional().default(''),
});

const approveDeviceSchema = z.object({
  name: z.string().trim().min(1, 'Vui lòng nhập tên thiết bị').max(120),
  assigned_event_id: z.string().uuid('Sự kiện được chọn không hợp lệ').nullable().optional(),
  assigned_gate_id: z.string().uuid('Cổng check-in được chọn không hợp lệ').nullable().optional(),
  auto_confirm: z.boolean().default(false),
});

const updateDeviceSchema = z.object({
  name: z.string().trim().min(1, 'Tên thiết bị không được để trống').max(120).optional(),
  assigned_event_id: z.string().uuid('Sự kiện được chọn không hợp lệ').nullable().optional(),
  assigned_gate_id: z.string().uuid('Cổng check-in được chọn không hợp lệ').nullable().optional(),
  auto_confirm: z.boolean().optional(),
}).refine(
  (data) =>
    data.name !== undefined
    || data.assigned_event_id !== undefined
    || data.assigned_gate_id !== undefined
    || data.auto_confirm !== undefined,
  { message: 'Vui lòng cung cấp ít nhất một thông tin cần cập nhật' },
);

const deviceCommandSchema = z.object({
  command: z.enum([
    'PIN_ROI',
    'TEST_LED_GREEN',
    'TEST_LED_RED',
    'TEST_BUZZER',
    'TEST_SERVO',
    'TEST_IR',
    'TEST_OLED',
    'TEST_ALL',
    'SYNC_CONFIG',
    'STREAM_START',
    'STREAM_KEEPALIVE',
    'STREAM_STOP',
    'SET_WIFI',
    'WIFI_SCAN',
  ]),
  payload: z
    .object({
      enabled: z.boolean().optional(),
      cx: z.coerce.number().int().min(0).max(1000).optional(),
      cy: z.coerce.number().int().min(0).max(1000).optional(),
      state: z.coerce.number().int().min(0).max(1).optional(),
      duration: z.coerce.number().int().min(30).max(3000).optional(),
      action: z.enum(['open', 'open_15s', 'close', 'stop']).optional(),
      angle: z.coerce.number().int().min(0).max(85).optional(),
      passed: z.coerce.number().int().min(0).max(20).optional(),
      total: z.coerce.number().int().min(1).max(20).optional(),
      ssid: z.string().trim().min(1, 'Vui lòng nhập tên Wi-Fi (SSID)').max(32).optional(),
      password: z.string().max(64).optional(),
    })
    .optional()
    .default({}),
  wait_ack_ms: z.coerce.number().int().min(0).max(10000).optional(),
}).superRefine((data, ctx) => {
  if (data.command === 'SET_WIFI' && !data.payload?.ssid) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Vui lòng nhập tên mạng Wi-Fi (SSID)',
      path: ['payload', 'ssid'],
    });
  }
});

const confirmDeviceTicketSchema = z.object({
  ticket_code: z.string().trim().min(1, 'Vui lòng cung cấp mã vé').max(255),
});

module.exports = {
  deviceIdParamSchema,
  eventIdParamSchema,
  listDevicesQuerySchema,
  deviceHistoryQuerySchema,
  approveDeviceSchema,
  updateDeviceSchema,
  deviceCommandSchema,
  confirmDeviceTicketSchema,
};


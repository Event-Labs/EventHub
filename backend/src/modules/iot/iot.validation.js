const { z } = require('zod');

const registerDeviceSchema = z.object({
  mac_address: z.string().trim().min(1, 'mac_address is required').max(32),
  hardware: z.string().trim().max(80).optional().nullable(),
  firmware_version: z.string().trim().max(64).optional().nullable(),
});

const pairingStatusQuerySchema = z.object({
  mac_address: z.string().trim().min(1, 'mac_address is required').max(32),
});

const heartbeatSchema = z.object({
  rssi: z.coerce.number().int().min(-127).max(20).optional().nullable(),
  ip: z.string().trim().max(64).optional().nullable(),
  wifi_ssid: z.string().trim().max(64).optional().nullable(),
  free_heap: z.coerce.number().int().min(0).optional().nullable(),
  uptime_sec: z.coerce.number().int().min(0).optional().nullable(),
  firmware_version: z.string().trim().max(64).optional().nullable(),
  led_green: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  led_red: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  gate_state: z.enum(['OPEN', 'CLOSED', 'open', 'closed', 'OPENED', 'CLOSE']).optional().nullable(),
  gate_open: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  ir_testing: z.boolean().optional().nullable(),
  auto_confirm_override: z.boolean().optional().nullable(),
  base_config_version: z.preprocess(
    (val) => (val === null || val === undefined || val === '' ? undefined : val),
    z.coerce.number().int().min(0).optional(),
  ),
});

const scanTicketSchema = z.object({
  qr_code: z.string().trim().min(1, 'qr_code is required').max(1024),
  action: z.enum(['auto', 'verify', 'checkin']).default('auto'),
});

const deviceHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  result: z.string().trim().max(40).optional().default('ALL'),
  source: z.enum(['ALL', 'STAFF', 'IOT']).optional().default('ALL'),
  event_only: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
});

const commandAckSchema = z.object({
  success: z.boolean().default(true),
  command: z.string().trim().min(1).max(64),
  message: z.string().trim().max(255).optional().nullable(),
  data: z.record(z.string(), z.any()).optional().nullable(),
});

const hardwareStateSchema = z.object({
  led_green: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  led_red: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  gate_state: z.enum(['OPEN', 'CLOSED', 'open', 'closed', 'OPENED', 'CLOSE']).optional().nullable(),
  gate_open: z.union([z.boolean(), z.coerce.number().int().min(0).max(1)]).optional().nullable(),
  ir_testing: z.boolean().optional().nullable(),
});

module.exports = {
  registerDeviceSchema,
  pairingStatusQuerySchema,
  heartbeatSchema,
  hardwareStateSchema,
  scanTicketSchema,
  deviceHistoryQuerySchema,
  commandAckSchema,
};


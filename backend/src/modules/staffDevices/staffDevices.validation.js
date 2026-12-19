const { z } = require('zod');
const {
  deviceIdParamSchema,
  deviceHistoryQuerySchema,
  deviceCommandSchema,
  confirmDeviceTicketSchema,
} = require('../admin/devices.validation');

const staffListDevicesQuerySchema = z.object({
  online: z.enum(['ALL', 'ONLINE', 'OFFLINE']).default('ALL'),
  event_id: z.string().uuid().optional().or(z.literal('')),
  search: z.string().trim().max(100).optional().default(''),
});

const staffUpdateDeviceSchema = z
  .object({
    name: z.string().trim().min(1, 'Tên thiết bị không được để trống').max(120).optional(),
    auto_confirm: z.boolean().optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.auto_confirm !== undefined,
    { message: 'Vui lòng cung cấp ít nhất một thông tin cần cập nhật' },
  );

module.exports = {
  deviceIdParamSchema,
  deviceHistoryQuerySchema,
  deviceCommandSchema,
  confirmDeviceTicketSchema,
  staffListDevicesQuerySchema,
  staffUpdateDeviceSchema,
};


const ApiResponse = require('../../core/response/ApiResponse');
const iotLiveHub = require('../iot/iotLiveHub');
const staffDevicesService = require('./staffDevices.service');
const {
  deviceIdParamSchema,
  deviceHistoryQuerySchema,
  deviceCommandSchema,
  confirmDeviceTicketSchema,
  staffListDevicesQuerySchema,
  staffUpdateDeviceSchema,
} = require('./staffDevices.validation');

class StaffDevicesController {
  list = async (req, res, next) => {
    try {
      const filters = staffListDevicesQuerySchema.parse(req.query);
      const data = await staffDevicesService.listDevices(req.user.sub, {
        online: filters.online,
        eventId: filters.event_id || '',
        search: filters.search,
      });
      res.status(200).json(ApiResponse.success(data, 'Lấy danh sách thiết bị check-in thành công'));
    } catch (err) {
      next(err);
    }
  };

  detail = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await staffDevicesService.getDeviceDetail(req.user.sub, id);
      res.status(200).json(ApiResponse.success(data, 'Lấy chi tiết thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  history = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const filters = deviceHistoryQuerySchema.parse(req.query);
      const data = await staffDevicesService.getDeviceHistory(req.user.sub, id, filters);
      res.status(200).json(ApiResponse.success(data, 'Lấy lịch sử quét vé của thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  update = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const payload = staffUpdateDeviceSchema.parse(req.body || {});
      const data = await staffDevicesService.updateDevice(req.user.sub, id, payload);
      res.status(200).json(ApiResponse.success(data, 'Cập nhật cấu hình thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  disable = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await staffDevicesService.disableDevice(req.user.sub, id);
      res.status(200).json(ApiResponse.success(data, 'Đã khóa thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  enable = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await staffDevicesService.enableDevice(req.user.sub, id);
      res.status(200).json(ApiResponse.success(data, 'Đã mở khóa thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  liveStatus = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      await staffDevicesService.assertStaffDeviceAccess(req.user.sub, id, { requireActive: true });
      const data = await iotLiveHub.getClusterDeviceLiveStatus(id);
      res.status(200).json(ApiResponse.success(data, 'Lấy trạng thái trực tiếp thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  sendCommand = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const { command, payload, wait_ack_ms } = deviceCommandSchema.parse(req.body || {});
      await staffDevicesService.assertStaffDeviceAccess(req.user.sub, id, { requireActive: true });
      const defaultWait = iotLiveHub.getDefaultCommandWaitAckMs(command);
      const data = await iotLiveHub.dispatchDeviceCommand(
        id,
        command,
        payload,
        wait_ack_ms !== undefined ? wait_ack_ms : defaultWait,
      );
      res.status(200).json(ApiResponse.success(data, 'Đã xử lý lệnh điều khiển thiết bị'));
    } catch (err) {
      next(err);
    }
  };

  streamVideo = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      await staffDevicesService.assertStaffDeviceAccess(req.user.sub, id, { requireActive: true });
      await iotLiveHub.pipeStreamToAdmin(id, req, res);
    } catch (err) {
      if (!res.headersSent) {
        next(err);
      }
    }
  };

  streamLiveEvents = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      await staffDevicesService.assertStaffDeviceAccess(req.user.sub, id, { requireActive: true });
      await iotLiveHub.pipeLiveEventsToAdmin(id, req, res);
    } catch (err) {
      if (!res.headersSent) {
        next(err);
      }
    }
  };

  confirmTicket = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const { ticket_code } = confirmDeviceTicketSchema.parse(req.body || {});
      const { httpStatus, body } = await staffDevicesService.confirmTicket(req.user.sub, id, ticket_code);
      res.status(httpStatus).json(body);
    } catch (err) {
      next(err);
    }
  };
}

module.exports = new StaffDevicesController();

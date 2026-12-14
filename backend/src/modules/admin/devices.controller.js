const ApiResponse = require('../../core/response/ApiResponse');
const adminDevicesService = require('./devices.service');
const iotLiveHub = require('../iot/iotLiveHub');
const iotService = require('../iot/iot.service');
const {
  deviceIdParamSchema,
  eventIdParamSchema,
  listDevicesQuerySchema,
  deviceHistoryQuerySchema,
  approveDeviceSchema,
  updateDeviceSchema,
  deviceCommandSchema,
  confirmDeviceTicketSchema,
} = require('./devices.validation');

class AdminDevicesController {
  list = async (req, res, next) => {
    try {
      const filters = listDevicesQuerySchema.parse(req.query);
      const data = await adminDevicesService.listDevices({
        status: filters.status,
        online: filters.online,
        eventId: filters.event_id || '',
        search: filters.search,
      });
      res.status(200).json(ApiResponse.success(data, 'Lấy danh sách thiết bị check-in thành công'));
    } catch (err) {
      next(err);
    }
  };

  listEvents = async (req, res, next) => {
    try {
      const data = await adminDevicesService.listAssignableEvents();
      res.status(200).json(ApiResponse.success(data, 'Lấy danh sách sự kiện khả dụng thành công'));
    } catch (err) {
      next(err);
    }
  };

  listEventGates = async (req, res, next) => {
    try {
      const { eventId } = eventIdParamSchema.parse(req.params);
      const data = await adminDevicesService.listEventGates(eventId);
      res.status(200).json(ApiResponse.success(data, 'Lấy danh sách cổng sự kiện thành công'));
    } catch (err) {
      next(err);
    }
  };

  detail = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.getDeviceDetail(id);
      res.status(200).json(ApiResponse.success(data, 'Lấy chi tiết thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  history = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const filters = deviceHistoryQuerySchema.parse(req.query);
      const data = await adminDevicesService.getDeviceHistory(id, filters);
      res.status(200).json(ApiResponse.success(data, 'Lấy lịch sử quét vé của thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  approve = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const payload = approveDeviceSchema.parse(req.body);
      const data = await adminDevicesService.approveDevice(id, req.user.sub, payload);
      res.status(200).json(ApiResponse.success(data, 'Duyệt thiết bị check-in thành công'));
    } catch (err) {
      next(err);
    }
  };

  update = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const payload = updateDeviceSchema.parse(req.body);
      const data = await adminDevicesService.updateDevice(id, payload);
      res.status(200).json(ApiResponse.success(data, 'Cập nhật cấu hình thiết bị thành công'));
    } catch (err) {
      next(err);
    }
  };

  disable = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.disableDevice(id);
      res.status(200).json(ApiResponse.success(data, 'Đã khóa thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  enable = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.enableDevice(id);
      res.status(200).json(ApiResponse.success(data, 'Đã mở khóa thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  revoke = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.revokeDevice(id);
      res.status(200).json(ApiResponse.success(data, 'Đã thu hồi quyền thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  resetPairing = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.resetDevicePairing(id);
      res.status(200).json(ApiResponse.success(data, 'Đã đặt lại trạng thái ghép nối cho thiết bị'));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      const data = await adminDevicesService.deleteDevice(id);
      res.status(200).json(ApiResponse.success(data, 'Đã xóa thiết bị check-in'));
    } catch (err) {
      next(err);
    }
  };

  liveStatus = async (req, res, next) => {
    try {
      const { id } = deviceIdParamSchema.parse(req.params);
      await adminDevicesService.getDeviceDetail(id);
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
      await adminDevicesService.getDeviceDetail(id);
      const defaultWait = ['STREAM_START', 'STREAM_KEEPALIVE', 'STREAM_STOP', 'SYNC_CONFIG', 'TEST_ALL'].includes(command)
        ? 0
        : command === 'WIFI_SCAN'
          ? 7000
          : 4500;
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
      await adminDevicesService.getDeviceDetail(id);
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
      await adminDevicesService.getDeviceDetail(id);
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
      const device = await adminDevicesService.getDeviceDetail(id);
      const { httpStatus, body } = await iotService.scanTicket(device, {
        qr_code: ticket_code,
        action: 'checkin',
      });
      res.status(httpStatus).json({
        success: Boolean(body?.success),
        message: body?.message || 'Đã xử lý check-in vé',
        data: body,
      });
    } catch (err) {
      next(err);
    }
  };
}

module.exports = new AdminDevicesController();


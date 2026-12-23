const iotService = require('./iot.service');
const iotLiveHub = require('./iotLiveHub');
const {
  registerDeviceSchema,
  pairingStatusQuerySchema,
  heartbeatSchema,
  hardwareStateSchema,
  scanTicketSchema,
  deviceHistoryQuerySchema,
  commandAckSchema,
} = require('./iot.validation');
const { extractClientIp } = require('./iot.utils');

function handleIotError(err, res) {
  if (err?.name === 'ZodError') {
    const firstIssue = err.issues?.[0];
    return res.status(400).json({
      success: false,
      result: 'VALIDATION_ERROR',
      message: firstIssue?.message || 'Du lieu gui len khong hop le',
    });
  }

  return res.status(500).json({
    success: false,
    result: 'INTERNAL_ERROR',
    message: 'Loi he thong',
  });
}

class IotController {
  register = async (req, res) => {
    try {
      const payload = registerDeviceSchema.parse(req.body || {});
      const { httpStatus, body } = await iotService.registerDevice(payload, extractClientIp(req));
      return res.status(httpStatus).json(body);
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  pairingStatus = async (req, res) => {
    try {
      const macInput = req.query?.mac_address || req.get('X-Mac-Address') || '';
      const query = pairingStatusQuerySchema.parse({ mac_address: macInput });
      const claimToken = req.get('X-Claim-Token')?.trim() || '';
      const { httpStatus, body } = await iotService.getPairingStatus({
        macAddress: query.mac_address,
        claimToken,
        clientIp: extractClientIp(req),
      });
      return res.status(httpStatus).json(body);
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  heartbeat = async (req, res) => {
    try {
      const payload = heartbeatSchema.parse(req.body || {});
      const { httpStatus, body } = await iotService.recordHeartbeat(req.device, payload, extractClientIp(req));
      return res.status(httpStatus).json(body);
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  reportHardwareState = (req, res) => {
    try {
      const payload = hardwareStateSchema.parse(req.body || {});
      const hardwareState = iotLiveHub.updateHardwareStateLocal(req.device.id, payload, true);
      return res.status(200).json({
        success: true,
        hardware_state: hardwareState,
      });
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  scanTicket = async (req, res) => {
    try {
      const payload = scanTicketSchema.parse(req.body || {});
      const { httpStatus, body } = await iotService.scanTicket(req.device, payload);
      return res.status(httpStatus).json(body);
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  history = async (req, res) => {
    try {
      const query = deviceHistoryQuerySchema.parse(req.query || {});
      const { httpStatus, body } = await iotService.getDeviceHistory(req.device, query);
      return res.status(httpStatus).json(body);
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  commandStream = (req, res) => {
    iotLiveHub.registerCommandStream(req.device.id, req, res);
  };

  commandAck = (req, res) => {
    try {
      const cmdId = String(req.params.cmdId || '').trim();
      if (!cmdId) {
        return res.status(400).json({ success: false, message: 'Missing cmdId' });
      }
      const payload = commandAckSchema.parse(req.body || {});
      iotLiveHub.resolveCommandAck(req.device.id, cmdId, payload);
      return res.status(200).json({ success: true });
    } catch (err) {
      return handleIotError(err, res);
    }
  };

  ingestStreamFrame = (req, res) => {
    const frameBuf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!frameBuf || frameBuf.length < 4) {
      return res.status(400).json({ success: false, message: 'Invalid JPEG frame' });
    }

    const qrBox = iotLiveHub.parseQrBoxHeader(req.get('X-Qr-Box'));

    const { viewerCount, active } = iotLiveHub.ingestStreamFrame(req.device.id, frameBuf, qrBox);
    return res.status(200).json({
      success: true,
      clients: viewerCount,
      active,
    });
  };
}

module.exports = new IotController();


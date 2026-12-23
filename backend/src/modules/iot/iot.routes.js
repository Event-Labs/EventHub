const express = require('express');
const iotController = require('./iot.controller');
const { requireDeviceAuth } = require('./iot.middleware');
const createRateLimiter = require('../../middlewares/rateLimiter.middleware');

const router = express.Router();

const pairingLimiter = createRateLimiter(
  60 * 1000,
  60,
  'Qua nhieu yeu cau ghep noi tu IP nay, vui long thu lai sau.',
);

const deviceTrafficLimiter = createRateLimiter(
  60 * 1000,
  300,
  'Qua nhieu yeu cau tu thiet bi, vui long giam tan suat.',
);

const streamFrameLimiter = createRateLimiter(
  60 * 1000,
  1800,
  'Tan suat gui frame vuot gioi han.',
);

router.post('/devices/register', pairingLimiter, iotController.register);
router.get('/devices/pairing-status', pairingLimiter, iotController.pairingStatus);

router.post('/devices/heartbeat', deviceTrafficLimiter, requireDeviceAuth, iotController.heartbeat);
router.post('/devices/state', deviceTrafficLimiter, requireDeviceAuth, iotController.reportHardwareState);
router.get('/devices/history', deviceTrafficLimiter, requireDeviceAuth, iotController.history);
router.post('/tickets/scan', deviceTrafficLimiter, requireDeviceAuth, iotController.scanTicket);

router.get('/devices/commands/stream', pairingLimiter, requireDeviceAuth, iotController.commandStream);
router.post('/devices/commands/:cmdId/ack', deviceTrafficLimiter, requireDeviceAuth, iotController.commandAck);
router.post(
  '/devices/stream/frame',
  streamFrameLimiter,
  requireDeviceAuth,
  express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '512kb' }),
  iotController.ingestStreamFrame,
);

module.exports = router;


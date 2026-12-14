const express = require('express');
const staffDevicesController = require('./staffDevices.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.use(protect, authorize('STAFF'));

router.get('/', staffDevicesController.list);
router.get('/:id', staffDevicesController.detail);
router.get('/:id/live-status', staffDevicesController.liveStatus);
router.get('/:id/stream', staffDevicesController.streamVideo);
router.get('/:id/stream-events', staffDevicesController.streamLiveEvents);
router.post('/:id/command', staffDevicesController.sendCommand);
router.post('/:id/confirm-ticket', staffDevicesController.confirmTicket);
router.get('/:id/history', staffDevicesController.history);
router.patch('/:id', staffDevicesController.update);
router.post('/:id/disable', staffDevicesController.disable);
router.post('/:id/enable', staffDevicesController.enable);

module.exports = router;


const express = require('express');
const waitingRoomController = require('./waitingRoom.controller');
const optionalAuth = require('../../middlewares/optionalAuth.middleware');
const { protect, authorize } = require('../../middlewares/auth.middleware');
const { createDistributedRateLimiter } = require('../../middlewares/rateLimiter.middleware');

const router = express.Router({ mergeParams: true });

const queueJoinLimiter = createDistributedRateLimiter({
  action: 'queue_join',
  windowMs: 60 * 1000,
  max: (req) => (req.user?.sub || req.user?.id ? 10 : 5),
  ipPoolMultiplier: 6,
  keyGenerator: (req) => {
    const eventId = req.params?.eventId || 'unknown';
    const sessionId = req.body?.session_id || req.query?.session_id || req.headers['x-queue-session-id'] || '';
    return `${eventId}${sessionId ? `:${sessionId}` : ''}`;
  },
  message: 'Bạn thao tác vào hàng chờ quá nhanh. Vui lòng thử lại sau giây lát.',
});

const queuePollLimiter = createDistributedRateLimiter({
  action: 'queue_poll',
  windowMs: 60 * 1000,
  max: 30,
  ipPoolMultiplier: 8,
  keyGenerator: (req) => req.params?.eventId || 'unknown',
  message: 'Quá nhiều yêu cầu cập nhật trạng thái hàng chờ. Vui lòng chờ giây lát.',
});

const queueHeartbeatLimiter = createDistributedRateLimiter({
  action: 'queue_heartbeat',
  windowMs: 60 * 1000,
  max: 15,
  ipPoolMultiplier: 8,
  keyGenerator: (req) => req.params?.eventId || 'unknown',
  message: 'Quá nhiều yêu cầu heartbeat.',
});

// Customer Queue Endpoints (optionalAuth runs BEFORE rate limiter so user_id is available)
router.post('/join', optionalAuth, queueJoinLimiter, waitingRoomController.join);
router.get('/status', optionalAuth, queuePollLimiter, waitingRoomController.status);
router.post('/heartbeat', optionalAuth, queueHeartbeatLimiter, waitingRoomController.heartbeat);
router.post('/leave', optionalAuth, waitingRoomController.leave);
router.get('/admission', optionalAuth, queuePollLimiter, waitingRoomController.admission);
router.get('/stream', optionalAuth, waitingRoomController.stream);

// Admin / Organizer Queue Management Endpoints
router.get(
  '/admin/stats',
  protect,
  authorize('ADMIN', 'SUPER_ADMIN', 'ORGANIZER'),
  waitingRoomController.getAdminStats
);
router.put(
  '/admin/config',
  protect,
  authorize('ADMIN', 'SUPER_ADMIN', 'ORGANIZER'),
  waitingRoomController.updateConfig
);
router.post(
  '/admin/pause',
  protect,
  authorize('ADMIN', 'SUPER_ADMIN', 'ORGANIZER'),
  waitingRoomController.pauseQueue
);
router.post(
  '/admin/resume',
  protect,
  authorize('ADMIN', 'SUPER_ADMIN', 'ORGANIZER'),
  waitingRoomController.resumeQueue
);

module.exports = router;

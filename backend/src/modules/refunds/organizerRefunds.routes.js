const express = require('express');
const refundsController = require('./refunds.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');
const { refundActionLimiter } = require('../../middlewares/rateLimiter.middleware');

const router = express.Router();

router.use(protect, authorize('ORGANIZER', 'organizer', 'ADMIN', 'admin'));

router.get('/', refundsController.getOrganizerRefunds);
router.post('/batch-process', refundActionLimiter, refundsController.batchProcessRefunds);
router.get('/:id', refundsController.getRefundDetail);
router.patch('/:id/process', refundActionLimiter, refundsController.processRefund);
router.post('/:id/sync-payos', refundActionLimiter, refundsController.syncPayosRefundStatus);

module.exports = router;

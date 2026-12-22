const express = require('express');
const refundsController = require('./refunds.controller');
const { protect } = require('../../middlewares/auth.middleware');
const {
  refundActionLimiter,
  refundBankUpdateLimiter,
} = require('../../middlewares/rateLimiter.middleware');

const router = express.Router();

// Public webhook endpoint for PayOS Payout confirmation (signature-verified, NEVER user rate-limited)
router.post('/payos/webhook', refundsController.payosPayoutWebhook);

router.use(protect);

router.post('/', refundActionLimiter, refundsController.submitRefundRequest);
router.post('/:id/cancel', refundActionLimiter, refundsController.cancelRefundRequest);
router.post('/payout-info', refundBankUpdateLimiter, refundsController.submitPayoutInfo);
router.post('/:id/confirm-bank', refundBankUpdateLimiter, refundsController.confirmPayoutBank);
router.post('/confirm-bank', refundBankUpdateLimiter, refundsController.confirmPayoutBank);
router.post('/:id/dispute', refundActionLimiter, refundsController.disputeRefund);
router.post('/:id/confirm', refundActionLimiter, refundsController.confirmReceivedRefund);
router.get('/preview', refundsController.previewRefund);
router.get('/my-requests', refundsController.getMyRefundRequests);
router.get('/:id', refundsController.getRefundDetail);

module.exports = router;

const express = require('express');
const { protect, authorize } = require('../../middlewares/auth.middleware');
const {
  paymentSettingsWriteLimiter,
  paymentConnectionTestLimiter,
  sensitiveOtpRequestLimiter,
  sensitiveOtpVerifyLimiter,
} = require('../../middlewares/rateLimiter.middleware');
const organizerPaymentsController = require('./organizerPayments.controller');

const router = express.Router();

router.use(protect);
router.use(authorize('organizer', 'admin', 'super_admin'));

router.post('/sensitive-otp/start', sensitiveOtpRequestLimiter, organizerPaymentsController.startSensitiveOtp);
router.post('/sensitive-otp/verify', sensitiveOtpVerifyLimiter, organizerPaymentsController.verifySensitiveOtp);

router.get('/channel', organizerPaymentsController.getChannel);
router.post('/channel', paymentSettingsWriteLimiter, organizerPaymentsController.saveChannel);
router.post('/channel/test', paymentConnectionTestLimiter, organizerPaymentsController.testConnection);
router.post('/channel/payout', paymentSettingsWriteLimiter, organizerPaymentsController.savePayoutChannel);
router.post('/channel/payout/test', paymentConnectionTestLimiter, organizerPaymentsController.testPayoutConnection);
router.post('/channel/freeze', paymentSettingsWriteLimiter, organizerPaymentsController.freezeChannel);
router.post('/channel/unfreeze', paymentSettingsWriteLimiter, organizerPaymentsController.unfreezeChannel);
router.post('/channel/disable', paymentSettingsWriteLimiter, organizerPaymentsController.disableChannel);
router.get('/egress', organizerPaymentsController.getEgressGateway);

module.exports = router;

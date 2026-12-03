const express = require('express');
const promotionsController = require('./promotions.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');
const optionalAuth = require('../../middlewares/optionalAuth.middleware');
const createRateLimiter = require('../../middlewares/rateLimiter.middleware');

const router = express.Router();

const promoValidateLimiter = createRateLimiter(5 * 60 * 1000, 25, 'Bạn đã thử quá nhiều mã ưu đãi. Vui lòng thử lại sau vài phút.');

router.get('/public/events/:eventId/available', optionalAuth, promotionsController.getAvailableEventPromos);
router.post('/public/events/:eventId/validate', optionalAuth, promoValidateLimiter, promotionsController.validateEventPromo);

router.use(protect, authorize('ORGANIZER', 'organizer')); // All promotion routes for organizer require authentication

router.get('/', promotionsController.getPromos);
router.get('/:id', promotionsController.getPromoDetail);
router.post('/', promotionsController.createPromo);
router.put('/:id', promotionsController.updatePromo);
router.delete('/:id', promotionsController.deactivatePromo);

module.exports = router;

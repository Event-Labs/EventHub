const express = require('express');
const serverHealthController = require('./serverHealth.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.use(
    protect,
    authorize('ADMIN', 'admin', 'SUPER_ADMIN', 'super_admin'),
);

router.get('/', serverHealthController.getServersHealth);

module.exports = router;


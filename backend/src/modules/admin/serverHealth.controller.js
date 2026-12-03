const ApiResponse = require('../../core/response/ApiResponse');
const ErrorCodes = require('../../core/errors/errorCodes');
const env = require('../../config/env');
const serverHealthService = require('./serverHealth.service');

class AdminServerHealthController {
    getInternalMetrics = async (req, res, next) => {
        try {
            const providedKey = req.get('x-internal-key') || '';
            const expectedKey = process.env.INTERNAL_METRICS_KEY ?? env.INTERNAL_METRICS_KEY ?? '';

            if (!serverHealthService.verifyInternalKey(providedKey, expectedKey)) {
                return res
                    .status(403)
                    .json(ApiResponse.error('Forbidden: Invalid internal metrics key', 403, ErrorCodes.AUTH_FORBIDDEN));
            }

            const metrics = await serverHealthService.getLocalServerMetrics();
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json(metrics);
        } catch (err) {
            return next(err);
        }
    };

    getServersHealth = async (req, res, next) => {
        try {
            const data = await serverHealthService.getClusterServersHealth();
            res.setHeader('Cache-Control', 'no-store');
            return res
                .status(200)
                .json(ApiResponse.success(data, 'Lấy trạng thái sức khỏe hệ thống server thành công'));
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = new AdminServerHealthController();


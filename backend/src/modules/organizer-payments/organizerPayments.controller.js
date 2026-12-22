const organizerPaymentsService = require('./organizerPayments.service');
const ApiResponse = require('../../core/response/ApiResponse');
const { getClientIp } = require('../../core/security/ipResolver');

function extractReqMeta(req) {
  return {
    ipAddress: getClientIp(req),
    userAgent: req.get('user-agent') || null,
    requestId: req.get('x-request-id') || req.id || null,
    actorRole: Array.isArray(req.user?.roles) ? req.user.roles[0] : (req.user?.role || 'ORGANIZER'),
  };
}

class OrganizerPaymentsController {
  async startSensitiveOtp(req, res, next) {
    try {
      const data = await organizerPaymentsService.startSensitiveOtp(req.user.sub, req.body);
      res.json(ApiResponse.success(data, 'Đã gửi mã OTP xác thực đến email của bạn.'));
    } catch (error) {
      next(error);
    }
  }

  async verifySensitiveOtp(req, res, next) {
    try {
      const data = await organizerPaymentsService.verifySensitiveOtp(req.user.sub, req.body);
      res.json(ApiResponse.success(data, 'Xác thực OTP thành công.'));
    } catch (error) {
      next(error);
    }
  }

  async getChannel(req, res, next) {
    try {
      const skipLiveEgressProbe = req.query?.verifyEgress !== 'true';
      const channel = await organizerPaymentsService.getChannel(req.user.sub, { skipLiveEgressProbe });
      res.json(ApiResponse.success(channel));
    } catch (error) {
      next(error);
    }
  }

  async saveChannel(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const channel = await organizerPaymentsService.saveChannel(req.user.sub, req.body, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(channel, 'Lưu và xác thực kênh thu thành công.'));
    } catch (error) {
      next(error);
    }
  }

  async testConnection(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const channel = await organizerPaymentsService.testConnection(req.user.sub, req.body, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(channel, 'Kết nối thành công. Kênh đã ACTIVE.'));
    } catch (error) {
      next(error);
    }
  }

  async savePayoutChannel(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const channel = await organizerPaymentsService.savePayoutChannel(req.user.sub, req.body, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(channel, channel.message || 'Cập nhật cài đặt Kênh chi thành công.'));
    } catch (error) {
      next(error);
    }
  }

  async testPayoutConnection(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const result = await organizerPaymentsService.testPayoutConnection(req.user.sub, req.body, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(result, result.message || 'Kết nối Kênh chi thành công.'));
    } catch (error) {
      next(error);
    }
  }

  async disableChannel(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const result = await organizerPaymentsService.disableChannel(req.user.sub, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(result, 'Đã vô hiệu hóa kênh thanh toán.'));
    } catch (error) {
      next(error);
    }
  }

  async freezeChannel(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const result = await organizerPaymentsService.freezeChannel(req.user.sub, req.body, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(result, 'Đã tạm khóa khẩn cấp kênh thanh toán.'));
    } catch (error) {
      next(error);
    }
  }

  async unfreezeChannel(req, res, next) {
    try {
      const sensitiveToken = req.get('x-organizer-sensitive-token') || null;
      const result = await organizerPaymentsService.unfreezeChannel(req.user.sub, {
        sensitiveToken,
        reqMeta: extractReqMeta(req),
      });
      res.json(ApiResponse.success(result, 'Đã mở khóa kênh thanh toán.'));
    } catch (error) {
      next(error);
    }
  }

  async getEgressGateway(req, res, next) {
    try {
      const organizerEgressService = require('../egress/organizerEgress.service');
      const organizerId = await organizerPaymentsService.getOrganizerId(req.user.sub);
      const egress = await organizerEgressService.ensureEgressGateway(organizerId);
      const status = await organizerEgressService.verifyGatewayReady(organizerId);
      res.json(ApiResponse.success({ ...egress, egress_status: status }));
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new OrganizerPaymentsController();

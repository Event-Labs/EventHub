const ApiResponse = require('../../core/response/ApiResponse');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const reschedulingService = require('./rescheduling.service');
const {
  submitRescheduleSchema,
  adminReviewRejectSchema,
  adminReviewApproveSchema,
  adminResolveExpiredSchema,
  customerAcceptSchema,
  customerRefundSchema,
  compatibilityCheckSchema,
  reopenSalesSchema,
} = require('./rescheduling.validation');

function parseOrThrow(schema, payload) {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0];
    throw new AppError(
      firstIssue?.message || 'Dữ liệu không hợp lệ.',
      400,
      ErrorCodes.VALIDATION_ERROR,
    );
  }
  return parsed.data;
}

class ReschedulingController {
  // Organizer endpoints
  getOrganizerContext = async (req, res, next) => {
    try {
      const data = await reschedulingService.getOrganizerRescheduleContext(req.user.sub, req.params.eventId);
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  checkCompatibility = async (req, res, next) => {
    try {
      const payload = parseOrThrow(compatibilityCheckSchema, req.body || {});
      const data = await reschedulingService.checkVenueSeatCompatibility(
        req.user.sub,
        req.params.eventId,
        req.params.sessionId,
        payload,
      );
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  submitRequest = async (req, res, next) => {
    try {
      const payload = parseOrThrow(submitRescheduleSchema, req.body || {});
      const data = await reschedulingService.submitRescheduleRequest(req.user.sub, req.params.eventId, payload);
      res.status(201).json(ApiResponse.success(data, 'Đã gửi yêu cầu dời lịch để Quản trị viên xét duyệt.'));
    } catch (err) {
      next(err);
    }
  };

  listOrganizerRequests = async (req, res, next) => {
    try {
      const data = await reschedulingService.listOrganizerRescheduleRequests(req.user.sub, req.params.eventId);
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  reopenSales = async (req, res, next) => {
    try {
      const payload = parseOrThrow(reopenSalesSchema, req.body || {});
      const data = await reschedulingService.reopenRescheduledSales(
        req.user.sub,
        req.params.eventId,
        req.params.requestId,
        payload,
      );
      res.status(200).json(ApiResponse.success(data, 'Đã xác nhận đồng bộ tồn kho và mở bán lại cho các phiên đã dời lịch.'));
    } catch (err) {
      next(err);
    }
  };

  // Admin endpoints
  listAdminRequests = async (req, res, next) => {
    try {
      const data = await reschedulingService.listAdminRescheduleRequests(req.query || {});
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  getAdminRequestDetail = async (req, res, next) => {
    try {
      const data = await reschedulingService.getAdminRescheduleDetail(req.params.requestId);
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  approveRequest = async (req, res, next) => {
    try {
      const payload = parseOrThrow(adminReviewApproveSchema, req.body || {});
      const data = await reschedulingService.approveRescheduleRequest(req.user.sub, req.params.requestId, payload);
      res.status(200).json(ApiResponse.success(data, 'Đã phê duyệt yêu cầu dời lịch và thông báo tới khách hàng bị ảnh hưởng.'));
    } catch (err) {
      next(err);
    }
  };

  rejectRequest = async (req, res, next) => {
    try {
      const payload = parseOrThrow(adminReviewRejectSchema, req.body || {});
      const data = await reschedulingService.rejectRescheduleRequest(req.user.sub, req.params.requestId, payload);
      res.status(200).json(ApiResponse.success(data, 'Đã từ chối yêu cầu dời lịch và khôi phục trạng thái các phiên.'));
    } catch (err) {
      next(err);
    }
  };

  completeRequest = async (req, res, next) => {
    try {
      const data = await reschedulingService.completeRescheduleRequest(req.user.sub, req.params.requestId, req.body || {});
      res.status(200).json(ApiResponse.success(data, 'Đã hoàn tất quy trình dời lịch sự kiện.'));
    } catch (err) {
      next(err);
    }
  };

  resendNotifications = async (req, res, next) => {
    try {
      const data = await reschedulingService.resendRescheduleNotifications(req.user.sub, req.params.requestId, req.body || {});
      res.status(200).json(ApiResponse.success(data, 'Đã thực hiện gửi lại thông báo dời lịch cho khách hàng chưa nhận được.'));
    } catch (err) {
      next(err);
    }
  };

  resolveExpiredResponse = async (req, res, next) => {
    try {
      const payload = parseOrThrow(adminResolveExpiredSchema, req.body || {});
      const data = await reschedulingService.resolveExpiredResponseByAdmin(req.user.sub, req.params.responseId, payload);
      res.status(200).json(ApiResponse.success(data, 'Đã xử lý trường hợp phản hồi hết hạn.'));
    } catch (err) {
      next(err);
    }
  };

  // Customer endpoints
  getCustomerResponses = async (req, res, next) => {
    try {
      const data = await reschedulingService.getCustomerRescheduleResponses(req.user.sub, req.query || {});
      res.status(200).json(ApiResponse.success(data));
    } catch (err) {
      next(err);
    }
  };

  acceptNewSchedule = async (req, res, next) => {
    try {
      const payload = parseOrThrow(customerAcceptSchema, req.body || {});
      const data = await reschedulingService.acceptNewSchedule(req.user.sub, req.params.responseId, payload);
      res.status(200).json(ApiResponse.success(data, 'Đã xác nhận tham gia lịch tổ chức mới.'));
    } catch (err) {
      next(err);
    }
  };

  requestRefund = async (req, res, next) => {
    try {
      const payload = parseOrThrow(customerRefundSchema, req.body || {});
      const data = await reschedulingService.requestRescheduleRefund(req.user.sub, req.params.responseId, payload);
      res.status(200).json(ApiResponse.success(data, 'Đã tiếp nhận yêu cầu hoàn tiền cho vé bị ảnh hưởng.'));
    } catch (err) {
      next(err);
    }
  };
}

module.exports = new ReschedulingController();

const waitingRoomService = require('./waitingRoom.service');
const AppError = require('../../core/errors/AppError');
const logger = require('../../core/logger');

/**
 * Middleware protecting Booking APIs with Virtual Waiting Room Booking Token
 * Automatically bypasses when Virtual Waiting Room is disabled for the target event.
 */
const requireBookingToken = async (req, res, next) => {
  try {
    const eventId =
      req.body?.event_id ||
      req.params?.eventId ||
      req.query?.eventId ||
      req.body?.eventId ||
      null;

    if (!eventId) {
      return next();
    }

    await waitingRoomService.recordEventTraffic(eventId);

    let config = await waitingRoomService.getEventConfig(eventId);
    if (!config || !config.enabled) {
      if (config?.auto_trigger?.auto_enabled) {
        const evalRes = await waitingRoomService.maybeEvaluateAutoTriggerOnRequest(eventId, config);
        if (evalRes?.enabled) {
          config = await waitingRoomService.getEventConfig(eventId);
        }
      }
      if (!config || !config.enabled) {
        return next();
      }
    }

    const token =
      req.headers['x-booking-token'] ||
      req.headers['x-queue-token'] ||
      req.body?.booking_token ||
      req.query?.booking_token ||
      null;

    if (!token) {
      throw new AppError(
        'Sự kiện đang áp dụng phòng chờ ảo. Vui lòng tham gia phòng chờ và lấy quyền mua vé trước khi đặt.',
        403,
        'WAITING_ROOM_TOKEN_REQUIRED'
      );
    }

    const expectedSessionId = req.headers['x-queue-session-id'] || req.body?.queue_session_id || null;
    const userId = req.user?.sub || req.user?.id || null;

    const validation = await waitingRoomService.validateBookingToken(
      token,
      eventId,
      userId,
      expectedSessionId
    );

    if (!validation.valid) {
      logger.warn(
        `[WaitingRoomMiddleware] Rejected booking token for event ${eventId}. Reason: ${validation.reason}`
      );
      const statusCode = validation.statusCode || 401;
      const errorCode =
        validation.reason === 'SERVICE_UNAVAILABLE'
          ? 'SERVICE_UNAVAILABLE'
          : validation.reason === 'TOKEN_EVENT_MISMATCH' || validation.reason === 'TOKEN_USER_MISMATCH'
          ? 'WAITING_ROOM_TOKEN_FORBIDDEN'
          : validation.reason === 'TOKEN_SESSION_MISMATCH'
          ? 'WAITING_ROOM_SESSION_CONFLICT'
          : 'WAITING_ROOM_TOKEN_EXPIRED';

      throw new AppError(
        'Phiên đặt vé trong phòng chờ của bạn đã hết hạn hoặc không hợp lệ. Vui lòng quay lại xếp hàng.',
        statusCode,
        errorCode
      );
    }

    // Strict check: if token is bound to a user_id, request MUST be authenticated as that user
    if (validation.payload?.user_id && (!userId || String(validation.payload.user_id) !== String(userId))) {
      throw new AppError(
        'Token phòng chờ không thuộc về tài khoản đang đăng nhập.',
        403,
        'WAITING_ROOM_TOKEN_FORBIDDEN'
      );
    }

    req.waitingRoomSession = validation.payload;
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = {
  requireBookingToken,
};

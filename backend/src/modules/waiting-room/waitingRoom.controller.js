const ApiResponse = require('../../core/response/ApiResponse');
const waitingRoomService = require('./waitingRoom.service');
const { getClientIp } = require('../../core/security/ipResolver');
const logger = require('../../core/logger');

class WaitingRoomController {
  join = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const existingSessionId =
        req.body?.session_id ||
        req.query?.session_id ||
        req.headers['x-queue-session-id'] ||
        null;

      const ip = getClientIp(req);
      const userAgent = req.headers['user-agent'] || null;
      const captchaToken =
        req.body?.captcha_token ||
        req.body?.captchaToken ||
        req.body?.['cf-turnstile-response'] ||
        req.headers['x-turnstile-token'] ||
        null;
      const deviceId = req.headers['x-device-id'] || req.body?.device_id || null;

      await waitingRoomService.recordEventTraffic(eventId);

      const result = await waitingRoomService.joinQueue({
        eventId,
        userId: req.user?.sub || req.user?.id || null,
        existingSessionId,
        ip,
        userAgent,
        captchaToken,
        deviceId,
      });

      const message =
        result.status === 'ACTIVE'
          ? 'Đã được cấp quyền vào phòng mua vé thành công.'
          : result.status === 'WAITING'
          ? 'Đã vào phòng chờ thành công.'
          : result.message || 'Xử lý thành công.';

      res.status(200).json(ApiResponse.success(result, message));
    } catch (err) {
      next(err);
    }
  };

  status = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const sessionId =
        req.query?.sessionId ||
        req.query?.session_id ||
        req.headers['x-queue-session-id'] ||
        null;

      const result = await waitingRoomService.getQueueStatus({
        eventId,
        sessionId,
        userId: req.user?.sub || req.user?.id || null,
      });

      res.status(200).json(ApiResponse.success(result, 'Cập nhật trạng thái phòng chờ thành công.'));
    } catch (err) {
      next(err);
    }
  };

  heartbeat = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const sessionId =
        req.body?.session_id ||
        req.query?.session_id ||
        req.headers['x-queue-session-id'] ||
        null;
      const token =
        req.headers['x-booking-token'] ||
        req.headers['x-queue-token'] ||
        req.body?.booking_token ||
        null;

      const result = await waitingRoomService.heartbeat({
        eventId,
        sessionId,
        token,
        userId: req.user?.sub || req.user?.id || null,
      });

      res.status(200).json(ApiResponse.success(result, 'Gia hạn phiên đặt vé thành công.'));
    } catch (err) {
      next(err);
    }
  };

  leave = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const sessionId =
        req.body?.session_id ||
        req.query?.session_id ||
        req.headers['x-queue-session-id'] ||
        null;

      const result = await waitingRoomService.leaveQueue({
        eventId,
        sessionId,
        userId: req.user?.sub || req.user?.id || null,
      });

      res.status(200).json(ApiResponse.success(result, 'Đã rời phòng chờ.'));
    } catch (err) {
      next(err);
    }
  };

  admission = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const sessionId =
        req.query?.sessionId ||
        req.query?.session_id ||
        req.headers['x-queue-session-id'] ||
        null;

      const result = await waitingRoomService.getQueueStatus({
        eventId,
        sessionId,
        userId: req.user?.sub || req.user?.id || null,
      });

      res.status(200).json(ApiResponse.success(result, 'Kiểm tra quyền mua vé thành công.'));
    } catch (err) {
      next(err);
    }
  };

  stream = async (req, res) => {
    const { eventId } = req.params;
    const sessionId =
      req.query?.sessionId ||
      req.query?.session_id ||
      req.headers['x-queue-session-id'] ||
      null;

    if (!sessionId) {
      res.status(400).json(ApiResponse.error('Session ID is required for stream', 400));
      return;
    }

    const userId = req.user?.sub || req.user?.id || null;
    const ownership = await waitingRoomService.verifyStreamOwnership(eventId, sessionId, userId);
    if (!ownership.allowed) {
      const code = ownership.reason === 'SESSION_OWNERSHIP_MISMATCH' ? 403 : 404;
      res.status(code).json(ApiResponse.error('Không có quyền kết nối luồng sự kiện hàng chờ.', code));
      return;
    }

    await waitingRoomService.initPubSub().catch(() => {});

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const eventKey = String(eventId);
    if (!waitingRoomService.sseClients.has(eventKey)) {
      waitingRoomService.sseClients.set(eventKey, new Map());
    }
    const eventClients = waitingRoomService.sseClients.get(eventKey);

    // Replace any stale connection for the same sessionId
    const prevEntry = eventClients.get(String(sessionId));
    if (prevEntry?.res && !prevEntry.res.writableEnded) {
      try {
        prevEntry.res.end();
      } catch (_) {}
    }

    eventClients.set(String(sessionId), {
      res,
      userId,
      connectedAt: Date.now(),
    });

    res.write(
      `id: ${Date.now()}\nevent: CONNECTED\ndata: ${JSON.stringify({ sessionId, eventId, connectedAt: Date.now() })}\n\n`
    );

    // Push immediate current status on connect/reconnect
    try {
      const currentStatus = await waitingRoomService.getQueueStatus({ eventId, sessionId, userId });
      if (!res.writableEnded) {
        const evtName = currentStatus.status === 'ACTIVE' ? 'ADMITTED' : 'STATUS';
        res.write(`id: ${Date.now()}\nevent: ${evtName}\ndata: ${JSON.stringify(currentStatus)}\n\n`);
      }
    } catch (err) {
      logger.warn(`[WaitingRoomSSE] Initial status push failed for ${sessionId}: ${err.message}`);
    }

    const keepAliveTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      } else {
        clearInterval(keepAliveTimer);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAliveTimer);
      const current = eventClients.get(String(sessionId));
      if (current && current.res === res) {
        eventClients.delete(String(sessionId));
      }
      if (eventClients.size === 0) {
        waitingRoomService.sseClients.delete(eventKey);
      }
      if (waitingRoomService.sseClients.size === 0) {
        waitingRoomService.closePubSub().catch(() => {});
      }
    });
  };

  // Admin APIs
  updateConfig = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const result = await waitingRoomService.updateConfig(eventId, req.body, req.user);
      res.status(200).json(ApiResponse.success(result, 'Cập nhật cấu hình phòng chờ thành công.'));
    } catch (err) {
      next(err);
    }
  };

  pauseQueue = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const result = await waitingRoomService.updateConfig(eventId, { is_paused: true }, req.user);
      res.status(200).json(ApiResponse.success(result, 'Đã tạm dừng phòng chờ.'));
    } catch (err) {
      next(err);
    }
  };

  resumeQueue = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const result = await waitingRoomService.updateConfig(eventId, { is_paused: false }, req.user);
      res.status(200).json(ApiResponse.success(result, 'Đã tiếp tục hoạt động phòng chờ.'));
    } catch (err) {
      next(err);
    }
  };

  getAdminStats = async (req, res, next) => {
    try {
      const { eventId } = req.params;
      const result = await waitingRoomService.getAdminStats(eventId, req.user);
      res.status(200).json(ApiResponse.success(result, 'Lấy thống kê phòng chờ thành công.'));
    } catch (err) {
      next(err);
    }
  };
}

module.exports = new WaitingRoomController();

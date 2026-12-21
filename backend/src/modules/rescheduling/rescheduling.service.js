const crypto = require('crypto');
const db = require('../../infrastructure/database/db.client');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const logger = require('../../core/logger');
const { encryptRefundBankAccount } = require('../../core/security/piiCrypto');
const { extractDirectPayerBankInfo, isIntermediaryPayerAccount } = require('../refunds/refundAccountHelper');
const refundsRepository = require('../refunds/refunds.repository');
const ordersRepository = require('../orders/orders.repository');
const notificationsService = require('../notifications/notifications.service');
const {
  SALES_BLOCK_REASONS,
  addSalesBlock,
  releaseRescheduleSalesBlock,
  computeSalesStatus,
  appendAuditTrail,
} = require('../events/eventLifecycleHelper');
const reschedulingRepository = require('./rescheduling.repository');
const {
  buildEventRescheduleEmail,
  buildCustomerChoiceConfirmationEmail,
} = require('./eventRescheduleEmail.template');
const { RESCHEDULE_REASON_LABELS } = require('./rescheduling.validation');

const MAX_RESPONSE_DAYS = 7;
const MAX_RESPONSE_WINDOW_MS = MAX_RESPONSE_DAYS * 24 * 3600 * 1000;
const SESSION_START_CUTOFF_HOURS = 24;
const SESSION_START_CUTOFF_MS = SESSION_START_CUTOFF_HOURS * 3600 * 1000;
const MIN_RESPONSE_HOURS = 48;
const MIN_RESPONSE_WINDOW_MS = MIN_RESPONSE_HOURS * 3600 * 1000;

function hasActiveSalesLockForRequest(salesBlocks, requestId) {
  if (!Array.isArray(salesBlocks) || !requestId) return false;
  return salesBlocks.some(
    (b) =>
      b &&
      !b.released_at &&
      b.reason === SALES_BLOCK_REASONS.RESCHEDULE_REQUESTED &&
      b.metadata?.scope === 'SESSIONS' &&
      String(b.metadata?.reschedule_request_id) === String(requestId),
  );
}

function buildReopenEligibilitySummary({
  request,
  sessionItems = [],
  responseStats = {},
  refundStats = {},
  salesBlocks = [],
}) {
  const activeLock = hasActiveSalesLockForRequest(salesBlocks, request?.id);
  const auditReopened = Array.isArray(request?.audit_trail)
    ? request.audit_trail.some((a) => a && a.action === 'REOPEN_RESCHEDULED_SALES')
    : false;
  const salesReopened =
    auditReopened ||
    (!activeLock && ['COMPLETED', 'AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'].includes(request?.status));

  const pendingCount = Number(responseStats?.pending || 0);
  const nowMs = Date.now();
  const hasInvalidSchedule = sessionItems.some((item) => {
    const startMs = new Date(item.new_start_time).getTime();
    const endMs = new Date(item.new_end_time).getTime();
    return Number.isNaN(startMs) || Number.isNaN(endMs) || startMs <= nowMs || endMs <= startMs;
  });

  const blockReasons = [];
  if (!['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED'].includes(request?.status)) {
    blockReasons.push('Yêu cầu dời lịch chưa được phê duyệt.');
  }
  if (!activeLock && salesReopened) {
    blockReasons.push('Các phiên thuộc đợt dời lịch này đã được mở bán lại.');
  }
  if (pendingCount > 0) {
    blockReasons.push(`Còn ${pendingCount} vé đang chờ khách hàng phản hồi trước hạn chót.`);
  }
  if (hasInvalidSchedule) {
    blockReasons.push('Thời gian tổ chức mới không hợp lệ hoặc đã bắt đầu.');
  }

  return {
    sales_reopened: salesReopened,
    has_active_sales_lock: activeLock,
    can_reopen_sales: activeLock && blockReasons.length === 0,
    reopen_block_reasons: blockReasons,
  };
}

function computeSessionResponseDeadline({ notificationSentAt, newSessionStartAt }) {
  const sentMs = new Date(notificationSentAt).getTime();
  const startMs = new Date(newSessionStartAt).getTime();
  const safeSentMs = Number.isNaN(sentMs) ? Date.now() : sentMs;
  const maxDefaultMs = safeSentMs + MAX_RESPONSE_WINDOW_MS;
  const sessionCutoffMs = Number.isNaN(startMs) ? maxDefaultMs : startMs - SESSION_START_CUTOFF_MS;
  const deadlineMs = Math.min(maxDefaultMs, sessionCutoffMs);
  const rawWindowMs = deadlineMs - safeSentMs;
  const clampedWindowMs = Math.max(0, rawWindowMs);
  const actualWindowHours = Math.round((clampedWindowMs / 3600000) * 100) / 100;
  const isEligible = rawWindowMs >= MIN_RESPONSE_WINDOW_MS;
  const shortfallHours = isEligible
    ? 0
    : Math.ceil(((MIN_RESPONSE_WINDOW_MS - rawWindowMs) / 3600000) * 100) / 100;
  const cappedBy =
    !Number.isNaN(startMs) && sessionCutoffMs < maxDefaultMs
      ? 'SESSION_START_MINUS_24H'
      : 'DEFAULT_7_DAYS';

  const warningReason = isEligible
    ? null
    : rawWindowMs <= 0
      ? 'Thời gian bắt đầu mới quá gần (chỉ còn dưới 24 giờ trước giờ bắt đầu), không đủ quỹ thời gian tối thiểu 48 giờ để khách hàng phản hồi. Yêu cầu Ban tổ chức đề xuất ngày mới xa hơn.'
      : `Thời gian phản hồi thực tế chỉ còn ${actualWindowHours} giờ (tối thiểu 48 giờ trước mốc 24 giờ trước giờ bắt đầu mới). Yêu cầu Ban tổ chức đề xuất ngày mới xa hơn.`;

  return {
    notification_sent_at: new Date(safeSentMs).toISOString(),
    new_session_start_at: Number.isNaN(startMs) ? null : new Date(startMs).toISOString(),
    response_deadline: new Date(deadlineMs).toISOString(),
    max_default_deadline: new Date(maxDefaultMs).toISOString(),
    session_cutoff_deadline: Number.isNaN(startMs) ? null : new Date(sessionCutoffMs).toISOString(),
    actual_response_window_ms: rawWindowMs,
    actual_response_window_hours: actualWindowHours,
    min_required_hours: MIN_RESPONSE_HOURS,
    max_default_days: MAX_RESPONSE_DAYS,
    cutoff_hours_before_start: SESSION_START_CUTOFF_HOURS,
    is_eligible: isEligible,
    shortfall_hours: shortfallHours,
    capped_by: cappedBy,
    warning_reason: warningReason,
  };
}

function evaluateRescheduleRequestDeadlines(sessionItems = [], referenceSentAt = new Date()) {
  const refIso = new Date(referenceSentAt).toISOString();
  const perSession = (sessionItems || []).map((item) => {
    const calc = computeSessionResponseDeadline({
      notificationSentAt: refIso,
      newSessionStartAt: item.new_start_time,
    });
    return {
      reschedule_session_item_id: item.id || null,
      event_session_id: String(item.event_session_id),
      session_name: item.session_name || null,
      ...calc,
    };
  });

  const ineligibleSessions = perSession.filter((s) => !s.is_eligible);
  const canApprove = perSession.length > 0 && ineligibleSessions.length === 0;

  const deadlineMsList = perSession
    .map((s) => new Date(s.response_deadline).getTime())
    .filter((ms) => !Number.isNaN(ms));
  const windowHoursList = perSession.map((s) => s.actual_response_window_hours);
  const distinctDeadlines = [...new Set(perSession.map((s) => s.response_deadline))];

  const earliestDeadline =
    deadlineMsList.length > 0 ? new Date(Math.min(...deadlineMsList)).toISOString() : null;
  const latestDeadline =
    deadlineMsList.length > 0 ? new Date(Math.max(...deadlineMsList)).toISOString() : null;

  let warningMessage = null;
  if (!canApprove && ineligibleSessions.length > 0) {
    const names = ineligibleSessions
      .map((s) => `${s.session_name || s.event_session_id} (${s.actual_response_window_hours}h)`)
      .join(', ');
    warningMessage = `Không thể phê duyệt dời lịch vì phiên ${names} không đạt thời gian phản hồi tối thiểu 48 giờ (tối đa 7 ngày kể từ khi thông báo và kết thúc trước giờ bắt đầu mới 24 giờ). Yêu cầu Ban tổ chức đề xuất ngày bắt đầu mới xa hơn (ít nhất sau thời điểm thông báo 72 giờ).`;
  }

  return {
    can_approve: canApprove,
    reference_sent_at: refIso,
    min_required_hours: MIN_RESPONSE_HOURS,
    max_default_days: MAX_RESPONSE_DAYS,
    cutoff_hours_before_start: SESSION_START_CUTOFF_HOURS,
    earliest_deadline: earliestDeadline,
    latest_deadline: latestDeadline,
    min_window_hours: windowHoursList.length > 0 ? Math.min(...windowHoursList) : 0,
    max_window_hours: windowHoursList.length > 0 ? Math.max(...windowHoursList) : 0,
    has_varied_session_deadlines: distinctDeadlines.length > 1,
    ineligible_sessions: ineligibleSessions,
    warning_message: warningMessage,
    sessions: perSession,
  };
}

function resolvePayerBankFallback(po, fallbackOrganizerId) {
  if (!po) return { bankAccountNumber: null, bankName: null, accountHolder: null };
  const direct = extractDirectPayerBankInfo(po, [po.organizer_id, fallbackOrganizerId, 'platform'].filter(Boolean));
  if (direct.isIntermediary) {
    return { bankAccountNumber: null, bankName: null, accountHolder: null };
  }
  return {
    bankAccountNumber: direct.accountNumber || null,
    bankName: direct.bankName || null,
    accountHolder: direct.accountHolder || null,
  };
}

function computeTicketActualPaid(ticketRow) {
  if (ticketRow.payable_price !== null && ticketRow.payable_price !== undefined && ticketRow.payable_price !== '') {
    return Math.max(0, Number(ticketRow.payable_price));
  }
  const unitPrice = Number(ticketRow.unit_price || ticketRow.final_price || ticketRow.original_price || 0);
  const subtotal = Number(ticketRow.order_subtotal || 0);
  const discountAmount = Number(ticketRow.order_discount_amount || 0);
  if (subtotal > 0 && discountAmount > 0) {
    const allocated = Math.round((unitPrice / subtotal) * discountAmount);
    return Math.max(0, unitPrice - allocated);
  }
  const totalAmount = Number(ticketRow.order_total_amount || 0);
  if (totalAmount > 0 && totalAmount < unitPrice) {
    return totalAmount;
  }
  return Math.max(0, unitPrice);
}

class ReschedulingService {
  async resolveOrganizerId(userId, client = db) {
    const org = await reschedulingRepository.findOrganizerByUserId(userId, client);
    if (!org) {
      throw new AppError('Không tìm thấy thông tin Ban tổ chức hợp lệ.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }
    return org;
  }

  async getOrganizerRescheduleContext(userId, eventId) {
    const organizer = await this.resolveOrganizerId(userId);
    const event = await reschedulingRepository.findEventForOrganizer(eventId, organizer.id);
    if (!event) {
      throw new AppError('Sự kiện không tồn tại hoặc bạn không có quyền thao tác.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const [sessions, history, venuesRes] = await Promise.all([
      reschedulingRepository.findEventSessionsWithStats(eventId),
      reschedulingRepository.findRequestsByEvent(eventId),
      db.query(
        `SELECT v.id, v.name, v.city, v.district, v.ward, v.address_line,
                COALESCE((
                  SELECT json_agg(
                    json_build_object(
                      'id', sm.id,
                      'name', sm.name,
                      'layout_type', sm.layout_type,
                      'rows_count', sm.rows_count,
                      'cols_count', sm.cols_count,
                      'seat_count', COALESCE((SELECT COUNT(*)::int FROM seats s WHERE s.seat_map_id = sm.id AND COALESCE(s.is_disabled, false) = false), 0)
                    )
                    ORDER BY sm.created_at DESC
                  )
                  FROM seat_maps sm
                  WHERE sm.venue_id = v.id AND sm.deleted_at IS NULL
                ), '[]'::json) AS seat_maps
         FROM venues v
         WHERE (v.organizer_id = $1 OR v.organizer_id IS NULL) AND v.deleted_at IS NULL
         ORDER BY v.name ASC`,
        [organizer.id],
      ),
    ]);

    const now = Date.now();
    const mappedSessions = sessions.map((s) => {
      const hasEnded = Boolean(s.end_time && new Date(s.end_time).getTime() <= now);
      const isCancelled = s.status === 'CANCELLED';
      const isLocked = Boolean(s.active_reschedule_request_id);
      return {
        ...s,
        eligible_for_reschedule: !hasEnded && !isCancelled && !isLocked,
        ineligible_reason: isCancelled
          ? 'Phiên đã bị hủy'
          : hasEnded
            ? 'Phiên đã kết thúc'
            : isLocked
              ? 'Phiên đang có yêu cầu dời lịch chờ xử lý'
              : null,
      };
    });

    const isEventCancelled = event.status === 'CANCELLED';
    const isCancelPending = event.cancel_request?.status === 'PENDING';
    const isDraftOrPending = ['DRAFT', 'PENDING_REVIEW'].includes(event.status);
    const hasEligibleSession = mappedSessions.some((s) => s.eligible_for_reschedule);
    const eventEnded = Boolean(event.end_time && new Date(event.end_time).getTime() <= now) && !hasEligibleSession;

    return {
      event: {
        id: event.id,
        title: event.title,
        slug: event.slug,
        banner_url: event.banner_url,
        thumbnail_url: event.thumbnail_url,
        start_time: event.start_time,
        end_time: event.end_time,
        status: event.status,
        display_state: event.display_state,
        sales_status: event.sales_status,
        paid_orders_count: Number(event.paid_orders_count || 0),
        total_sold_tickets: Number(event.total_sold_tickets || 0),
        total_sessions: mappedSessions.length,
        eligible_for_reschedule: !isEventCancelled && !isCancelPending && !isDraftOrPending && !eventEnded && hasEligibleSession,
      },
      sessions: mappedSessions,
      venues: venuesRes.rows,
      history,
    };
  }

  async checkVenueSeatCompatibility(userId, eventId, sessionId, payload) {
    const organizer = await this.resolveOrganizerId(userId);
    const event = await reschedulingRepository.findEventForOrganizer(eventId, organizer.id);
    if (!event) {
      throw new AppError('Sự kiện không tồn tại hoặc bạn không có quyền thao tác.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const venue = await reschedulingRepository.findVenueByIdForOrganizer(payload.new_venue_id, organizer.id);
    if (!venue) {
      throw new AppError('Địa điểm mới không tồn tại hoặc bạn không có quyền sử dụng.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (payload.new_seat_map_id) {
      const sm = await reschedulingRepository.findSeatMapForVenue(
        payload.new_seat_map_id,
        payload.new_venue_id,
        organizer.id,
        eventId,
      );
      if (!sm) {
        throw new AppError('Sơ đồ ghế không thuộc địa điểm mới hoặc không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
      }
    }

    return reschedulingRepository.analyzeSeatCompatibility(
      sessionId,
      payload.new_venue_id,
      payload.new_seat_map_id || null,
    );
  }

  async submitRescheduleRequest(userId, eventId, payload) {
    const organizer = await this.resolveOrganizerId(userId);
    const client = await db.getClient();

    try {
      await client.query('BEGIN');

      const event = await reschedulingRepository.findEventForOrganizer(eventId, organizer.id, client, true);
      if (!event) {
        throw new AppError('Sự kiện không tồn tại hoặc bạn không có quyền thao tác.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }

      if (event.status === 'CANCELLED') {
        throw new AppError('Sự kiện đã bị hủy, không thể dời lịch.', 400, ErrorCodes.EVENT_INVALID_TRANSITION);
      }
      if (['DRAFT', 'PENDING_REVIEW'].includes(event.status)) {
        throw new AppError('Sự kiện chưa được duyệt/xuất bản, vui lòng chỉnh sửa trực tiếp thay vì gửi yêu cầu dời lịch.', 400, ErrorCodes.EVENT_INVALID_TRANSITION);
      }
      if (event.cancel_request?.status === 'PENDING') {
        throw new AppError('Sự kiện đang có yêu cầu hủy chờ duyệt, không thể tạo yêu cầu dời lịch.', 400, ErrorCodes.EVENT_INVALID_TRANSITION);
      }
      if (event.display_state === 'SUSPENDED_BY_ADMIN') {
        throw new AppError('Sự kiện đang bị đình chỉ bởi Quản trị viên, không thể gửi yêu cầu dời lịch.', 403, ErrorCodes.SUSPENDED_BY_ADMIN);
      }

      const allEventSessions = await reschedulingRepository.findEventSessionsWithStats(eventId, client);
      const nowMs = Date.now();
      const eligibleSessionIds = allEventSessions
        .filter((s) => s.status !== 'CANCELLED' && (!s.end_time || new Date(s.end_time).getTime() > nowMs))
        .map((s) => String(s.id));

      if (eligibleSessionIds.length === 0) {
        throw new AppError('Sự kiện không còn phiên nào chưa kết thúc để dời lịch.', 400, ErrorCodes.EVENT_INVALID_TRANSITION);
      }

      const requestedIds = [...new Set(payload.session_changes.map((c) => String(c.session_id)))];
      if (requestedIds.length !== payload.session_changes.length) {
        throw new AppError('Danh sách phiên bị trùng lặp trong cùng một yêu cầu.', 400, ErrorCodes.INVALID_INPUT);
      }

      if (payload.scope === 'SINGLE_SESSION' && requestedIds.length !== 1) {
        throw new AppError('Phạm vi "Dời một phiên cụ thể" chỉ được chọn đúng 1 phiên.', 400, ErrorCodes.INVALID_INPUT);
      }
      if (payload.scope === 'MULTIPLE_SESSIONS' && requestedIds.length < 2) {
        throw new AppError('Phạm vi "Dời nhiều phiên" phải chọn ít nhất 2 phiên sự kiện.', 400, ErrorCodes.INVALID_INPUT);
      }
      if (payload.scope === 'ALL_SESSIONS') {
        const missing = eligibleSessionIds.filter((id) => !requestedIds.includes(id));
        if (missing.length > 0) {
          throw new AppError('Phạm vi "Dời toàn bộ sự kiện" phải bao gồm tất cả các phiên đủ điều kiện.', 400, ErrorCodes.INVALID_INPUT);
        }
      }

      // Lock selected sessions deterministically
      const lockedSessions = await reschedulingRepository.lockSessionsByIds(eventId, requestedIds, client);
      if (lockedSessions.length !== requestedIds.length) {
        throw new AppError('Một hoặc nhiều phiên được chọn không thuộc sự kiện này.', 400, ErrorCodes.INVALID_INPUT);
      }

      const existingLocks = await reschedulingRepository.findActiveLockedSessionIds(requestedIds, client);
      if (existingLocks.length > 0) {
        throw new AppError(
          'Một hoặc nhiều phiên được chọn đang có yêu cầu dời lịch chờ xử lý. Không thể tạo yêu cầu trùng phạm vi phiên.',
          409,
          ErrorCodes.REVISION_ALREADY_OPEN,
        );
      }

      const sessionById = new Map(lockedSessions.map((s) => [String(s.id), s]));
      const statsById = new Map(allEventSessions.map((s) => [String(s.id), s]));

      const preparedItems = [];
      for (const change of payload.session_changes) {
        const sid = String(change.session_id);
        const sess = sessionById.get(sid);
        const sessStats = statsById.get(sid);

        if (sess.status === 'CANCELLED') {
          throw new AppError(`Phiên "${sess.session_name || sid}" đã bị hủy.`, 400, ErrorCodes.EVENT_INVALID_TRANSITION);
        }
        if (sess.end_time && new Date(sess.end_time).getTime() <= nowMs) {
          throw new AppError(`Phiên "${sess.session_name || sid}" đã kết thúc, không thể dời lịch.`, 400, ErrorCodes.EVENT_INVALID_TRANSITION);
        }

        const newStart = new Date(change.new_start_time);
        const newEnd = new Date(change.new_end_time);
        if (Number.isNaN(newStart.getTime()) || Number.isNaN(newEnd.getTime())) {
          throw new AppError(`Thời gian mới của phiên "${sess.session_name || sid}" không hợp lệ.`, 400, ErrorCodes.INVALID_INPUT);
        }
        if (newStart.getTime() <= nowMs) {
          throw new AppError(`Thời gian bắt đầu mới của phiên "${sess.session_name || sid}" phải lớn hơn thời điểm hiện tại.`, 400, ErrorCodes.INVALID_INPUT);
        }
        if (newEnd.getTime() <= newStart.getTime()) {
          throw new AppError(`Thời gian kết thúc mới của phiên "${sess.session_name || sid}" phải sau thời gian bắt đầu.`, 400, ErrorCodes.INVALID_INPUT);
        }

        let newCheckinStart = null;
        if (change.new_checkin_start_time) {
          newCheckinStart = new Date(change.new_checkin_start_time);
          if (Number.isNaN(newCheckinStart.getTime()) || newCheckinStart.getTime() > newStart.getTime()) {
            throw new AppError('Thời gian mở check-in phải trước hoặc bằng thời gian bắt đầu phiên.', 400, ErrorCodes.INVALID_INPUT);
          }
        } else if (sess.checkin_start_time && sess.start_time) {
          const offsetMs = new Date(sess.start_time).getTime() - new Date(sess.checkin_start_time).getTime();
          newCheckinStart = new Date(newStart.getTime() - Math.max(0, offsetMs));
        }

        const venueChanged = change.venue_change_mode === 'CHANGE' && Boolean(change.new_venue_id) && String(change.new_venue_id) !== String(sess.venue_id);
        const effectiveVenueId = venueChanged ? change.new_venue_id : sess.venue_id;
        let effectiveSeatMapId = sess.seat_map_id || null;

        if (venueChanged) {
          const venue = await reschedulingRepository.findVenueByIdForOrganizer(effectiveVenueId, organizer.id, client);
          if (!venue) {
            throw new AppError('Địa điểm mới không tồn tại hoặc không thuộc quyền quản lý.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
          }
          effectiveSeatMapId = change.new_seat_map_id || null;
          if (effectiveSeatMapId) {
            const sm = await reschedulingRepository.findSeatMapForVenue(
              effectiveSeatMapId,
              effectiveVenueId,
              organizer.id,
              eventId,
              client,
            );
            if (!sm) {
              throw new AppError('Sơ đồ ghế mới không thuộc địa điểm đã chọn.', 400, ErrorCodes.INVALID_INPUT);
            }
          }
        }

        // Check conflict with other sessions (excluding sessions in this same reschedule batch)
        const conflict = await reschedulingRepository.findSessionConflictExcludingSessions(
          {
            venueId: effectiveVenueId,
            seatMapId: effectiveSeatMapId,
            startTime: newStart.toISOString(),
            endTime: newEnd.toISOString(),
            excludeSessionIds: requestedIds,
          },
          client,
        );
        if (conflict) {
          throw new AppError(
            conflict.seat_map_conflict
              ? `Sơ đồ ghế đang bị trùng lịch với "${conflict.event_title}" (${conflict.session_name || 'Phiên khác'}) trong khung giờ mới.`
              : `Địa điểm đang bị trùng lịch với "${conflict.event_title}" (${conflict.session_name || 'Phiên khác'}) trong khung giờ mới.`,
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        const seatCompatibility = await reschedulingRepository.analyzeSeatCompatibility(
          sid,
          effectiveVenueId,
          effectiveSeatMapId,
          client,
        );
        if (seatCompatibility.capacity_ok === false) {
          throw new AppError(
            seatCompatibility.reason || 'Sức chứa địa điểm/sơ đồ ghế mới không đủ đáp ứng số vé đã bán.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        preparedItems.push({
          event_session_id: sid,
          session_name: sess.session_name || null,
          old_start_time: sess.start_time,
          old_end_time: sess.end_time,
          old_checkin_start_time: sess.checkin_start_time || null,
          new_start_time: newStart.toISOString(),
          new_end_time: newEnd.toISOString(),
          new_checkin_start_time: newCheckinStart ? newCheckinStart.toISOString() : null,
          venue_changed: venueChanged,
          old_venue_id: sess.venue_id,
          new_venue_id: effectiveVenueId,
          old_seat_map_id: sess.seat_map_id || null,
          new_seat_map_id: effectiveSeatMapId,
          seat_compatibility: seatCompatibility,
          previous_session_status: sess.status || 'UPCOMING',
          previous_sales_paused: event.sales_status === 'PAUSED',
          affected_tickets_count: Number(sessStats?.sold_tickets_count ?? sessStats?.valid_tickets_count ?? 0),
          affected_orders_count: Number(sessStats?.orders_count || 0),
          affected_customers_count: Number(sessStats?.customers_count || 0),
        });
      }

      // Check intra-batch schedule conflicts when multiple sessions use same venue/seat_map
      for (let i = 0; i < preparedItems.length; i++) {
        for (let j = i + 1; j < preparedItems.length; j++) {
          const a = preparedItems[i];
          const b = preparedItems[j];
          const sameResource =
            String(a.new_venue_id) === String(b.new_venue_id) ||
            (a.new_seat_map_id && b.new_seat_map_id && String(a.new_seat_map_id) === String(b.new_seat_map_id));
          if (sameResource) {
            const overlaps =
              new Date(a.new_start_time).getTime() < new Date(b.new_end_time).getTime() &&
              new Date(a.new_end_time).getTime() > new Date(b.new_start_time).getTime();
            if (overlaps) {
              throw new AppError(
                `Hai phiên "${a.session_name || a.event_session_id}" và "${b.session_name || b.event_session_id}" bị trùng khung giờ tại cùng địa điểm/sơ đồ ghế.`,
                400,
                ErrorCodes.INVALID_INPUT,
              );
            }
          }
        }
      }

      const aggregateImpact = await reschedulingRepository.getAggregateImpactForSessions(requestedIds, client);

      // Compute projected event start/end time across ALL sessions (selected get new times, unselected keep old times)
      const projectedIntervals = allEventSessions.map((s) => {
        const matched = preparedItems.find((p) => p.event_session_id === String(s.id));
        return {
          start: new Date(matched ? matched.new_start_time : s.start_time).getTime(),
          end: new Date(matched ? matched.new_end_time : s.end_time).getTime(),
        };
      });
      const projectedEventStart = new Date(Math.min(...projectedIntervals.map((x) => x.start))).toISOString();
      const projectedEventEnd = new Date(Math.max(...projectedIntervals.map((x) => x.end))).toISOString();

      const requestAudit = [
        {
          id: crypto.randomUUID(),
          user_id: userId,
          role: 'ORGANIZER',
          action: 'SUBMIT_RESCHEDULE_REQUEST',
          scope: payload.scope,
          reason_code: payload.reason_code,
          reason_note: payload.reason_note,
          session_ids: requestedIds,
          timestamp: new Date().toISOString(),
        },
      ];

      const request = await reschedulingRepository.createRescheduleRequest(
        {
          event_id: eventId,
          organizer_id: organizer.id,
          requested_by: userId,
          scope: payload.scope,
          status: 'PENDING_REVIEW',
          reason_code: payload.reason_code,
          reason_note: payload.reason_note,
          commitment_accepted: true,
          commitment_accepted_at: new Date(),
          affected_sessions_count: preparedItems.length,
          affected_tickets_count: aggregateImpact.affected_tickets_count,
          affected_orders_count: aggregateImpact.affected_orders_count,
          affected_customers_count: aggregateImpact.affected_customers_count,
          previous_event_start_time: event.start_time,
          previous_event_end_time: event.end_time,
          new_event_start_time: projectedEventStart,
          new_event_end_time: projectedEventEnd,
          audit_trail: requestAudit,
        },
        client,
      );

      for (const item of preparedItems) {
        try {
          await reschedulingRepository.createRescheduleSessionItem(
            {
              reschedule_request_id: request.id,
              event_id: eventId,
              ...item,
            },
            client,
          );
        } catch (err) {
          if (err?.code === '23505') {
            throw new AppError(
              'Phiên sự kiện vừa được gửi yêu cầu dời lịch ở phiên làm việc khác. Vui lòng tải lại trang.',
              409,
              ErrorCodes.REVISION_ALREADY_OPEN,
            );
          }
          throw err;
        }
      }

      // Pause ONLY selected sessions via session-scoped sales block (does NOT touch unselected sessions!)
      const { updatedBlocks } = addSalesBlock(event.sales_blocks, {
        reason: SALES_BLOCK_REASONS.RESCHEDULE_REQUESTED,
        source: 'SYSTEM',
        createdBy: userId,
        metadata: {
          scope: 'SESSIONS',
          session_ids: requestedIds,
          reschedule_request_id: request.id,
          note: 'Đang chờ duyệt yêu cầu dời lịch',
        },
      });

      const eventAudit = appendAuditTrail(event.audit_trail, {
        userId,
        role: 'ORGANIZER',
        action: 'SUBMIT_RESCHEDULE_REQUEST',
        reason: `${payload.reason_code}: ${payload.reason_note}`,
        diff: { scope: payload.scope, session_ids: requestedIds, reschedule_request_id: request.id },
      });

      await client.query(
        `UPDATE events
         SET sales_blocks = $2::jsonb,
             audit_trail = $3::jsonb,
             version = version + 1,
             updated_at = NOW()
         WHERE id = $1`,
        [eventId, JSON.stringify(updatedBlocks), JSON.stringify(eventAudit)],
      );

      await client.query('COMMIT');

      notificationsService
        .notifyAdmins({
          eventId,
          title: `Yêu cầu dời lịch sự kiện: "${event.title}"`,
          content: `Ban tổ chức đã gửi yêu cầu dời lịch (${preparedItems.length} phiên, ảnh hưởng ${aggregateImpact.affected_tickets_count} vé). Vui lòng kiểm duyệt.`,
          type: 'EVENT',
          metadata: {
            reschedule_request_id: request.id,
            event_id: eventId,
            action_url: `/admin/events/review/${eventId}`,
          },
        })
        .catch((e) => logger.warn(`[NOTIFY_ADMIN_RESCHEDULE_ERR] ${e.message}`));

      return {
        request,
        session_items: preparedItems,
        impact: aggregateImpact,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listOrganizerRescheduleRequests(userId, eventId) {
    const organizer = await this.resolveOrganizerId(userId);
    const event = await reschedulingRepository.findEventForOrganizer(eventId, organizer.id);
    if (!event) {
      throw new AppError('Sự kiện không tồn tại hoặc bạn không có quyền thao tác.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const rows = await reschedulingRepository.findRequestsByEvent(eventId);
    return rows.map((row) => ({
      ...row,
      ...buildReopenEligibilitySummary({
        request: row,
        sessionItems: Array.isArray(row.session_items) ? row.session_items : [],
        responseStats: row.response_stats || {},
        refundStats: row.refund_stats || {},
        salesBlocks: row.event_sales_blocks || event.sales_blocks || [],
      }),
    }));
  }

  async listAdminRescheduleRequests(query = {}) {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(query.limit || 20)));
    const status = query.status || 'ALL';
    return reschedulingRepository.listAdminRequests({ status, page, limit });
  }

  async getAdminRescheduleDetail(requestId) {
    const request = await reschedulingRepository.findRequestById(requestId);
    if (!request) {
      throw new AppError('Không tìm thấy yêu cầu dời lịch.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const [sessionItems, allSessions, ticketResponses] = await Promise.all([
      reschedulingRepository.findSessionItemsByRequestId(requestId),
      reschedulingRepository.findEventSessionsWithStats(request.event_id),
      reschedulingRepository.findTicketResponsesByRequestId(requestId),
    ]);

    const referenceAt =
      request.status === 'PENDING_REVIEW'
        ? new Date()
        : new Date(request.reviewed_at || request.updated_at || new Date());
    const previewEval = evaluateRescheduleRequestDeadlines(sessionItems, referenceAt);
    const evalBySessionId = new Map(previewEval.sessions.map((s) => [String(s.event_session_id), s]));

    const responsesByItemId = new Map();
    for (const r of ticketResponses) {
      const key = String(r.reschedule_session_item_id || r.event_session_id);
      if (!responsesByItemId.has(key)) responsesByItemId.set(key, []);
      responsesByItemId.get(key).push(r);
    }

    const enrichedSessionItems = sessionItems.map((item) => {
      const itemResponses =
        responsesByItemId.get(String(item.id)) ||
        responsesByItemId.get(String(item.event_session_id)) ||
        [];
      const notifiedRows = itemResponses.filter((r) => r.notified_at && r.response_deadline);
      const unnotifiedPendingCount = itemResponses.filter(
        (r) => r.response_status === 'PENDING' && !r.notified_at,
      ).length;
      const baseEval = evalBySessionId.get(String(item.event_session_id)) || computeSessionResponseDeadline({
        notificationSentAt: referenceAt,
        newSessionStartAt: item.new_start_time,
      });

      let deadlineInfo;
      if (request.status === 'PENDING_REVIEW' || notifiedRows.length === 0) {
        deadlineInfo = {
          ...baseEval,
          source: request.status === 'PENDING_REVIEW' ? 'PROJECTED' : 'NO_NOTIFIED_TICKETS',
          notified_count: notifiedRows.length,
          unnotified_count: unnotifiedPendingCount,
          all_notifications_failed: itemResponses.length > 0 && notifiedRows.length === 0,
        };
      } else {
        const sortedNotified = [...notifiedRows].sort(
          (a, b) => new Date(a.notified_at).getTime() - new Date(b.notified_at).getTime(),
        );
        const earliestNotified = sortedNotified[0];
        const actualWindows = sortedNotified.map((r) =>
          Math.max(0, Math.round(((new Date(r.response_deadline).getTime() - new Date(r.notified_at).getTime()) / 3600000) * 100) / 100),
        );
        const deadlineMsList = sortedNotified.map((r) => new Date(r.response_deadline).getTime());
        const latestSessionDeadline = new Date(Math.max(...deadlineMsList)).toISOString();
        const earliestSessionDeadline = new Date(Math.min(...deadlineMsList)).toISOString();
        deadlineInfo = {
          ...baseEval,
          notification_sent_at: new Date(earliestNotified.notified_at).toISOString(),
          response_deadline: earliestSessionDeadline,
          latest_response_deadline: latestSessionDeadline,
          actual_response_window_hours: Math.min(...actualWindows),
          max_actual_response_window_hours: Math.max(...actualWindows),
          is_eligible: true,
          warning_reason: null,
          source: 'ACTUAL_NOTIFIED',
          notified_count: notifiedRows.length,
          unnotified_count: unnotifiedPendingCount,
          all_notifications_failed: false,
        };
      }

      return {
        ...item,
        deadline_info: deadlineInfo,
      };
    });

    const notifiedResponsesCount = ticketResponses.filter((r) => r.notified_at).length;
    const unnotifiedPendingCount = ticketResponses.filter(
      (r) => r.response_status === 'PENDING' && !r.notified_at,
    ).length;

    const itemDeadlines = enrichedSessionItems
      .map((i) => i.deadline_info?.response_deadline)
      .filter(Boolean)
      .map((d) => new Date(d).getTime())
      .filter((ms) => !Number.isNaN(ms));
    const itemWindows = enrichedSessionItems
      .map((i) => i.deadline_info?.actual_response_window_hours)
      .filter((h) => typeof h === 'number');
    const distinctItemDeadlines = [
      ...new Set(enrichedSessionItems.map((i) => i.deadline_info?.response_deadline).filter(Boolean)),
    ];

    const deadlineSummary = {
      ...previewEval,
      can_approve: request.status === 'PENDING_REVIEW' ? previewEval.can_approve : true,
      earliest_deadline:
        itemDeadlines.length > 0 ? new Date(Math.min(...itemDeadlines)).toISOString() : previewEval.earliest_deadline,
      latest_deadline:
        itemDeadlines.length > 0 ? new Date(Math.max(...itemDeadlines)).toISOString() : previewEval.latest_deadline,
      min_window_hours: itemWindows.length > 0 ? Math.min(...itemWindows) : previewEval.min_window_hours,
      max_window_hours: itemWindows.length > 0 ? Math.max(...itemWindows) : previewEval.max_window_hours,
      has_varied_session_deadlines: distinctItemDeadlines.length > 1,
      notification_stats: {
        total: ticketResponses.length,
        notified: notifiedResponsesCount,
        unnotified_pending: unnotifiedPendingCount,
      },
    };

    const itemBySessionId = new Map(enrichedSessionItems.map((i) => [String(i.event_session_id), i]));
    const sessionsOverview = allSessions.map((s) => {
      const item = itemBySessionId.get(String(s.id)) || null;
      return {
        ...s,
        is_affected: Boolean(item),
        reschedule_item: item,
      };
    });

    const stats = {
      total: ticketResponses.length,
      pending: ticketResponses.filter((r) => r.response_status === 'PENDING').length,
      accepted: ticketResponses.filter((r) => r.response_status === 'ACCEPTED').length,
      refund_requested: ticketResponses.filter((r) => r.response_status === 'REFUND_REQUESTED').length,
      expired: ticketResponses.filter((r) => r.response_status === 'EXPIRED').length,
      notified: notifiedResponsesCount,
      unnotified_pending: unnotifiedPendingCount,
    };

    const reopenSummary = buildReopenEligibilitySummary({
      request,
      sessionItems: enrichedSessionItems,
      responseStats: stats,
      salesBlocks: request.event_sales_blocks || [],
    });

    return {
      request: {
        ...request,
        ...reopenSummary,
      },
      session_items: enrichedSessionItems,
      sessions_overview: sessionsOverview,
      ticket_responses: ticketResponses,
      response_stats: stats,
      deadline_summary: deadlineSummary,
    };
  }

  computeSessionResponseDeadline(args) {
    return computeSessionResponseDeadline(args);
  }

  evaluateRescheduleRequestDeadlines(sessionItems, referenceSentAt = new Date()) {
    return evaluateRescheduleRequestDeadlines(sessionItems, referenceSentAt);
  }

  async approveRescheduleRequest(adminId, requestId, { note = null, locale = 'vi' } = {}) {
    const client = await db.getClient();
    let request = null;
    let sessionItems = [];
    let insertedResponses = [];

    try {
      await client.query('BEGIN');

      request = await reschedulingRepository.findRequestById(requestId, client, true);
      if (!request) {
        throw new AppError('Không tìm thấy yêu cầu dời lịch.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (request.status !== 'PENDING_REVIEW') {
        throw new AppError('Yêu cầu dời lịch này đã được xử lý trước đó.', 409, ErrorCodes.CONFLICT);
      }

      const { rows: [lockedEvent] } = await client.query(
        `SELECT * FROM events WHERE id = $1 FOR UPDATE`,
        [request.event_id],
      );

      sessionItems = await reschedulingRepository.findSessionItemsByRequestId(requestId, client);
      if (sessionItems.length === 0) {
        throw new AppError('Yêu cầu dời lịch không có phiên hợp lệ để phê duyệt.', 400, ErrorCodes.INVALID_INPUT);
      }

      const approvalCheckAt = new Date();
      const deadlineEvaluation = evaluateRescheduleRequestDeadlines(sessionItems, approvalCheckAt);
      if (!deadlineEvaluation.can_approve) {
        throw new AppError(deadlineEvaluation.warning_message, 400, ErrorCodes.INVALID_INPUT);
      }

      const affectedSessionIds = sessionItems.map((i) => String(i.event_session_id));

      await reschedulingRepository.lockSessionsByIds(request.event_id, affectedSessionIds, client);

      // 1. Update ONLY affected sessions (leave unaffected sessions completely untouched!)
      for (const item of sessionItems) {
        await client.query(
          `UPDATE event_sessions
           SET start_time = $2,
               end_time = $3,
               checkin_start_time = $4,
               venue_id = $5,
               seat_map_id = $6,
               status = 'POSTPONED',
               updated_at = NOW()
           WHERE id = $1 AND event_id = $7`,
          [
            item.event_session_id,
            item.new_start_time,
            item.new_end_time,
            item.new_checkin_start_time,
            item.new_venue_id,
            item.new_seat_map_id,
            request.event_id,
          ],
        );

        // If seat_map_id changed, block unsold old seats, ensure session_seats exist, and remap ticket_type_seats
        const seatMapChanged =
          String(item.old_seat_map_id || '') !== String(item.new_seat_map_id || '');
        if (seatMapChanged) {
          await client.query(
            `UPDATE session_seats ss
             SET status = 'BLOCKED', held_by = NULL, held_until = NULL, order_id = NULL
             FROM seats s
             WHERE ss.seat_id = s.id
               AND ss.event_session_id = $1
               AND ($2::uuid IS NULL OR s.seat_map_id = $2::uuid)
               AND ss.status IN ('AVAILABLE', 'HELD')`,
            [item.event_session_id, item.old_seat_map_id || null],
          );

          if (item.new_seat_map_id) {
            await client.query(
              `INSERT INTO session_seats (event_session_id, seat_id, status)
               SELECT $1, s.id, 'AVAILABLE'
               FROM seats s
               WHERE s.seat_map_id = $2
                 AND COALESCE(s.is_disabled, false) = false
               ON CONFLICT (event_session_id, seat_id) DO NOTHING`,
              [item.event_session_id, item.new_seat_map_id],
            );

            // Remap ticket_type_seats by matching zone names onto new_seat_map_id so future sales work accurately
            const { rows: oldZoneMappings } = await client.query(
              `SELECT DISTINCT tts.ticket_type_id, LOWER(TRIM(sz.name)) AS zone_name
               FROM ticket_type_seats tts
               JOIN ticket_types tt ON tt.id = tts.ticket_type_id
               JOIN seats s ON s.id = tts.seat_id
               LEFT JOIN seat_zones sz ON sz.id = s.zone_id
               WHERE tt.event_session_id = $1
                 AND ($2::uuid IS NULL OR s.seat_map_id = $2::uuid)`,
              [item.event_session_id, item.old_seat_map_id || null],
            );

            await client.query(
              `DELETE FROM ticket_type_seats
               WHERE ticket_type_id IN (SELECT id FROM ticket_types WHERE event_session_id = $1)`,
              [item.event_session_id],
            );

            for (const zm of oldZoneMappings) {
              if (!zm.zone_name) continue;
              await client.query(
                `INSERT INTO ticket_type_seats (ticket_type_id, seat_id)
                 SELECT $1, s_new.id
                 FROM seats s_new
                 JOIN seat_zones sz_new ON sz_new.id = s_new.zone_id
                 WHERE s_new.seat_map_id = $2
                   AND COALESCE(s_new.is_disabled, false) = false
                   AND LOWER(TRIM(sz_new.name)) = $3
                 ON CONFLICT DO NOTHING`,
                [zm.ticket_type_id, item.new_seat_map_id, zm.zone_name],
              );
            }
          }
        }

        await client.query(
          `UPDATE event_reschedule_session_items
           SET applied_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [item.id],
        );
      }

      // 2. Sync events.start_time and end_time from all non-cancelled sessions
      await client.query(
        `UPDATE events e
         SET start_time = sub.min_start,
             end_time = sub.max_end,
             updated_at = NOW()
         FROM (
           SELECT MIN(start_time) AS min_start, MAX(end_time) AS max_end
           FROM event_sessions
           WHERE event_id = $1
             AND COALESCE(status::text, 'UPCOMING') != 'CANCELLED'
         ) sub
         WHERE e.id = $1 AND sub.min_start IS NOT NULL`,
        [request.event_id],
      );

      // 3. Release ACTIVE holds & cancel PENDING unpaid orders touching affected sessions cleanly
      const { rows: releasedHoldRows } = await client.query(
        `UPDATE ticket_holds th
         SET status = 'RELEASED', released_at = NOW(), updated_at = NOW()
         FROM ticket_types tt
         WHERE th.ticket_type_id = tt.id
           AND tt.event_session_id = ANY($1::uuid[])
           AND th.status = 'ACTIVE'
         RETURNING th.hold_id`,
        [affectedSessionIds],
      );

      const touchedHoldSessionIds = [...new Set((releasedHoldRows || []).map((r) => r.hold_id).filter(Boolean))];
      if (touchedHoldSessionIds.length > 0) {
        await client.query(
          `UPDATE ticket_hold_sessions ths
           SET status = 'RELEASED', updated_at = NOW()
           WHERE ths.id = ANY($1::uuid[])
             AND ths.status = 'ACTIVE'
             AND NOT EXISTS (
               SELECT 1 FROM ticket_holds th2 WHERE th2.hold_id = ths.id AND th2.status = 'ACTIVE'
             )`,
          [touchedHoldSessionIds],
        );
      }

      await client.query(
        `UPDATE session_seats
         SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
         WHERE event_session_id = ANY($1::uuid[])
           AND status = 'HELD'`,
        [affectedSessionIds],
      );

      const { rows: cancelledOrders } = await client.query(
        `UPDATE orders o
         SET status = 'CANCELLED',
             status_reason = 'SESSION_RESCHEDULED_DURING_CHECKOUT',
             updated_at = NOW()
         WHERE o.status = 'PENDING'
           AND EXISTS (
             SELECT 1
             FROM order_items oi
             JOIN ticket_types tt ON tt.id = oi.ticket_type_id
             WHERE oi.order_id = o.id
               AND tt.event_session_id = ANY($1::uuid[])
           )
         RETURNING o.id`,
        [affectedSessionIds],
      );

      const cancelledOrderIds = (cancelledOrders || []).map((o) => o.id).filter(Boolean);
      if (cancelledOrderIds.length > 0) {
        await client.query(
          `UPDATE payment_orders SET status = 'CANCELLED', updated_at = NOW()
           WHERE order_id = ANY($1::uuid[]) AND status = 'PENDING'`,
          [cancelledOrderIds],
        );
        await client.query(
          `UPDATE ticket_holds SET status = 'RELEASED', released_at = NOW(), updated_at = NOW()
           WHERE order_id = ANY($1::uuid[]) AND status = 'ACTIVE'`,
          [cancelledOrderIds],
        );
        await client.query(
          `UPDATE ticket_hold_sessions SET status = 'RELEASED', updated_at = NOW()
           WHERE order_id = ANY($1::uuid[]) AND status = 'ACTIVE'`,
          [cancelledOrderIds],
        );
        await client.query(
          `UPDATE session_seats SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
           WHERE order_id = ANY($1::uuid[]) AND status = 'HELD'`,
          [cancelledOrderIds],
        );
      }

      // 4. Snapshot affected VALID tickets for ONLY affected sessions
      const { rows: affectedTickets } = await client.query(
        `
        SELECT DISTINCT
          t.id AS ticket_id,
          t.ticket_code,
          t.event_session_id,
          t.session_seat_id,
          t.attendee_email,
          o.id AS order_id,
          o.user_id AS customer_id,
          COALESCE(u.email, o.buyer_email, t.attendee_email) AS customer_email,
          COALESCE(u.full_name, o.buyer_name, t.attendee_name) AS customer_name,
          u.locale AS customer_locale
        FROM tickets t
        JOIN order_items oi ON oi.id = t.order_item_id
        JOIN orders o ON o.id = oi.order_id
        LEFT JOIN users u ON u.id = o.user_id
        WHERE t.event_session_id = ANY($1::uuid[])
          AND t.status = 'VALID'
          AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
        `,
        [affectedSessionIds],
      );

      // response_deadline is intentionally left NULL inside TX and stamped ONLY when notification succeeds per session.
      const itemBySessionId = new Map(sessionItems.map((i) => [String(i.event_session_id), i]));

      for (const tk of affectedTickets) {
        const sItem = itemBySessionId.get(String(tk.event_session_id));
        const compat = sItem?.seat_compatibility || {};
        const unmatchedEntry = Array.isArray(compat.unmatched_seats)
          ? compat.unmatched_seats.find((u) => String(u.ticket_id) === String(tk.ticket_id))
          : null;
        const matchedEntry = Array.isArray(compat.matched_seats)
          ? compat.matched_seats.find((m) => String(m.ticket_id) === String(tk.ticket_id))
          : null;

        let seatOption = null;
        let seatChangeRequired = false;

        if (unmatchedEntry) {
          seatChangeRequired = true;
          // Resolve session_seat_ids for suggested seats on new seat map
          const seatIds = (unmatchedEntry.suggestions || []).map((sg) => sg.seat_id).filter(Boolean);
          let mappedSuggestions = [];
          if (seatIds.length > 0) {
            const { rows: ssRows } = await client.query(
              `SELECT ss.id AS session_seat_id, s.id AS seat_id, s.row_label, s.seat_number, sz.name AS zone_name
               FROM session_seats ss
               JOIN seats s ON s.id = ss.seat_id
               LEFT JOIN seat_zones sz ON sz.id = s.zone_id
               WHERE ss.event_session_id = $1 AND ss.seat_id = ANY($2::uuid[]) AND ss.status = 'AVAILABLE'`,
              [tk.event_session_id, seatIds],
            );
            mappedSuggestions = ssRows.map((r) => ({
              session_seat_id: r.session_seat_id,
              seat_id: r.seat_id,
              label: `${r.row_label}${r.seat_number}`,
              zone_name: r.zone_name || null,
            }));
          }
          seatOption = {
            old_label: unmatchedEntry.old_label,
            zone_name: unmatchedEntry.zone_name || null,
            preserved: false,
            suggestions: mappedSuggestions,
          };
        } else if (matchedEntry) {
          // Exact seat match on new seat map: offer customer confirmation of exact mapped seat without forcing silently
          const { rows: [exactSs] } = await client.query(
            `SELECT ss.id AS session_seat_id, s.row_label, s.seat_number, sz.name AS zone_name
             FROM session_seats ss
             JOIN seats s ON s.id = ss.seat_id
             LEFT JOIN seat_zones sz ON sz.id = s.zone_id
             WHERE ss.event_session_id = $1 AND ss.seat_id = $2::uuid`,
            [tk.event_session_id, matchedEntry.new_seat_id],
          );
          if (exactSs) {
            // Reserve matched seat on the new seat map so other customers cannot take it
            await client.query(
              `UPDATE session_seats
               SET status = 'SOLD', order_id = $2, held_by = NULL, held_until = NULL
               WHERE id = $1 AND status = 'AVAILABLE'`,
              [exactSs.session_seat_id, tk.order_id],
            );
            seatChangeRequired = true;
            seatOption = {
              old_label: matchedEntry.old_label,
              zone_name: exactSs.zone_name || null,
              preserved: Boolean(matchedEntry.same_zone),
              suggestions: [
                {
                  session_seat_id: exactSs.session_seat_id,
                  seat_id: matchedEntry.new_seat_id,
                  label: `${exactSs.row_label}${exactSs.seat_number}`,
                  zone_name: exactSs.zone_name || null,
                },
              ],
            };
          }
        }

        const { rows: [respRow] } = await client.query(
          `INSERT INTO event_reschedule_ticket_responses (
            reschedule_request_id, reschedule_session_item_id,
            event_id, event_session_id, order_id, ticket_id,
            customer_id, customer_email, response_status, response_deadline,
            seat_change_required, seat_option
          )
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10,$11::jsonb)
          ON CONFLICT (reschedule_request_id, ticket_id) DO NOTHING
          RETURNING *`,
          [
            requestId,
            sItem.id,
            request.event_id,
            tk.event_session_id,
            tk.order_id,
            tk.ticket_id,
            tk.customer_id || null,
            tk.customer_email || null,
            null,
            seatChangeRequired,
            seatOption ? JSON.stringify(seatOption) : null,
          ],
        );

        if (respRow) {
          insertedResponses.push({
            ...respRow,
            ticket_code: tk.ticket_code,
            customer_name: tk.customer_name,
            customer_locale: tk.customer_locale,
            resolved_email: tk.customer_email,
          });
        }
      }

      const hasAffectedTickets = insertedResponses.length > 0;
      const nextRequestStatus = hasAffectedTickets ? 'AWAITING_CUSTOMER_RESPONSE' : 'COMPLETED';

      const existingReqAudit = Array.isArray(request.audit_trail) ? request.audit_trail : [];
      const nextReqAudit = [
        ...existingReqAudit,
        {
          id: crypto.randomUUID(),
          user_id: adminId,
          role: 'ADMIN',
          action: 'APPROVE_RESCHEDULE_REQUEST',
          note: note || null,
          affected_tickets_count: insertedResponses.length,
          next_status: nextRequestStatus,
          timestamp: new Date().toISOString(),
        },
      ];

      await client.query(
        `UPDATE event_reschedule_requests
         SET status = $2,
             reviewed_by = $3,
             reviewed_at = NOW(),
             admin_note = $4,
             response_deadline = $5,
             affected_tickets_count = $6,
             audit_trail = $7::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [
          requestId,
          nextRequestStatus,
          adminId,
          note || null,
          hasAffectedTickets ? null : deadlineEvaluation.latest_deadline,
          insertedResponses.length,
          JSON.stringify(nextReqAudit),
        ],
      );

      let updatedBlocks = lockedEvent.sales_blocks;
      if (!hasAffectedTickets) {
        // Never auto-reopen sales on Admin approval; keep RESCHEDULE_REQUESTED block active until Organizer reopens explicitly
        await this._finalizeCompletedRescheduleInTx(client, {
          request,
          sessionItems,
          actorId: adminId,
          actorRole: 'ADMIN',
          lockedEvent,
          releaseSalesBlock: false,
        });
      } else {
        const eventAudit = appendAuditTrail(lockedEvent.audit_trail, {
          userId: adminId,
          role: 'ADMIN',
          action: 'APPROVE_RESCHEDULE_REQUEST',
          reason: note || 'Admin approved rescheduling request',
          diff: { reschedule_request_id: requestId, session_ids: affectedSessionIds },
        });
        await client.query(
          `UPDATE events SET audit_trail = $2::jsonb, version = version + 1, updated_at = NOW() WHERE id = $1`,
          [request.event_id, JSON.stringify(eventAudit)],
        );
      }

      await client.query('COMMIT');

      // 5. Dispatch deduplicated notifications per customer and compute each session's response_deadline upon successful delivery
      let dispatchResult = { sentCount: 0, failedCount: 0 };
      if (hasAffectedTickets) {
        dispatchResult = await this._dispatchCustomerRescheduleNotifications(
          request,
          sessionItems,
          insertedResponses,
          null,
          locale,
          false,
        ).catch((e) => {
          logger.warn(`[NOTIFY_CUSTOMER_RESCHEDULE_ERR] ${e.message}`);
          return { sentCount: 0, failedCount: insertedResponses.length };
        });
      }

      if (request.organizer_user_id) {
        notificationsService
          .notifyOrganizer(
            request.organizer_user_id,
            {
              eventId: request.event_id,
              title: 'Yêu cầu dời lịch đã được phê duyệt',
              content: hasAffectedTickets
                ? `Yêu cầu dời lịch cho "${request.event_title}" (${sessionItems.length} phiên) đã được duyệt. Đã thông báo ${dispatchResult.sentCount}/${insertedResponses.length} vé bị ảnh hưởng (hạn phản hồi tối đa 7 ngày và kết thúc trước giờ bắt đầu từng phiên 24 giờ).`
                : `Yêu cầu dời lịch cho "${request.event_title}" (${sessionItems.length} phiên) đã được duyệt và áp dụng ngay do chưa có vé bị ảnh hưởng.`,
              type: 'EVENT',
              metadata: {
                reschedule_request_id: requestId,
                event_id: request.event_id,
                action_url: '/organizer/events',
              },
            },
            request.organizer_email ? { email: request.organizer_email } : {},
          )
          .catch((e) => logger.warn(`[NOTIFY_ORG_RESCHEDULE_APPROVE_ERR] ${e.message}`));
      }

      return this.getAdminRescheduleDetail(requestId);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async _dispatchCustomerRescheduleNotifications(
    request,
    sessionItems,
    responses,
    _legacyDeadline = null,
    defaultLocale = 'vi',
    isReminder = false,
  ) {
    const itemBySessionId = new Map(sessionItems.map((i) => [String(i.event_session_id), i]));
    const grouped = new Map();
    let sentCount = 0;
    let failedCount = 0;

    for (const r of responses) {
      if (r.notified_at && !isReminder) continue;
      const key = r.customer_id ? `u:${r.customer_id}` : `e:${r.resolved_email || r.customer_email || r.id}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          customer_id: r.customer_id,
          email: r.resolved_email || r.customer_email,
          name: r.customer_name,
          locale: r.customer_locale || defaultLocale || 'vi',
          responseIds: [],
          orderIds: new Set(),
          ticketCodes: [],
          responsesBySession: new Map(),
          sessionsMap: new Map(),
        });
      }
      const g = grouped.get(key);
      g.responseIds.push(r.id);
      if (r.order_id) g.orderIds.add(String(r.order_id));
      if (r.ticket_code) g.ticketCodes.push(r.ticket_code);

      const sid = String(r.event_session_id);
      if (!g.responsesBySession.has(sid)) {
        g.responsesBySession.set(sid, []);
      }
      g.responsesBySession.get(sid).push(r);

      if (!g.sessionsMap.has(sid)) {
        const si = itemBySessionId.get(sid);
        g.sessionsMap.set(sid, {
          event_session_id: sid,
          session_name: si?.session_name || 'Phiên sự kiện',
          old_start_time: si?.old_start_time,
          old_end_time: si?.old_end_time,
          new_start_time: si?.new_start_time,
          new_end_time: si?.new_end_time,
          venue_changed: Boolean(si?.venue_changed),
          response_deadline: r.response_deadline || null,
          old_venue: si?.old_venue_name
            ? {
                name: si.old_venue_name,
                address_line: si.old_venue_address,
                district: si.old_venue_district,
                city: si.old_venue_city,
              }
            : null,
          new_venue: si?.new_venue_name
            ? {
                name: si.new_venue_name,
                address_line: si.new_venue_address,
                district: si.new_venue_district,
                city: si.new_venue_city,
              }
            : null,
          ticket_codes: [],
          order_ids: new Set(),
        });
      }
      if (r.ticket_code) {
        g.sessionsMap.get(sid).ticket_codes.push(r.ticket_code);
      }
      if (r.order_id) {
        g.sessionsMap.get(sid).order_ids.add(String(r.order_id));
      }
    }

    for (const [, cust] of grouped.entries()) {
      const dispatchAttemptAt = new Date();
      const perSessionDeadlines = {};
      const sessionsList = Array.from(cust.sessionsMap.values()).map((s) => {
        const orderCount = s.order_ids ? s.order_ids.size : 0;
        const { order_ids: _orderIds, ...sessionRest } = s;
        if (isReminder && s.response_deadline) {
          perSessionDeadlines[s.event_session_id] = s.response_deadline;
          return {
            ...sessionRest,
            affected_tickets_count: s.ticket_codes.length,
            affected_orders_count: orderCount,
          };
        }
        const calc = computeSessionResponseDeadline({
          notificationSentAt: dispatchAttemptAt,
          newSessionStartAt: s.new_start_time,
        });
        perSessionDeadlines[s.event_session_id] = calc.response_deadline;
        return {
          ...sessionRest,
          response_deadline: calc.response_deadline,
          affected_tickets_count: s.ticket_codes.length,
          affected_orders_count: orderCount,
        };
      });

      const primaryDeadline =
        sessionsList
          .map((s) => s.response_deadline)
          .filter(Boolean)
          .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || null;

      const emailData = buildEventRescheduleEmail({
        customerName: cust.name,
        eventTitle: request.event_title,
        organizerName: request.organizer_name,
        reasonCode: request.reason_code,
        reasonNote: request.reason_note,
        responseDeadline: primaryDeadline,
        affectedTicketsCount: cust.responseIds.length,
        affectedOrdersCount: cust.orderIds.size,
        ticketCodes: cust.ticketCodes,
        sessions: sessionsList,
        locale: cust.locale,
        isReminder,
      });

      const title = isReminder
        ? `Nhắc nhở phản hồi dời lịch: "${request.event_title}"`
        : `Thông báo dời lịch sự kiện "${request.event_title}"`;
      const sessionSummaryText = sessionsList.map((s) => s.session_name).join(', ');
      const content = isReminder
        ? `Vui lòng phản hồi lựa chọn (Đồng ý lịch mới hoặc Yêu cầu hoàn tiền) cho ${sessionSummaryText} trước hạn chót.`
        : `Ban tổ chức đã thay đổi lịch cho ${sessionSummaryText}. Vui lòng vào Vé của tôi để chọn Đồng ý lịch mới hoặc Yêu cầu hoàn tiền.`;

      let notif = null;
      let notifySucceeded = false;

      if (cust.customer_id) {
        try {
          notif = await notificationsService.notifyCustomer(
            cust.customer_id,
            {
              eventId: request.event_id,
              title,
              content,
              type: 'EVENT',
              metadata: {
                kind: isReminder ? 'EVENT_RESCHEDULE_REMINDER' : 'EVENT_RESCHEDULED',
                reschedule_request_id: request.id,
                event_id: request.event_id,
                response_deadline: primaryDeadline,
                per_session_deadlines: perSessionDeadlines,
                action_url: '/my-tickets?tab=reschedules',
              },
            },
            cust.email
              ? {
                  email: cust.email,
                  subject: emailData.subject,
                  message: emailData.text,
                  html: emailData.html,
                  awaitEmail: true,
                }
              : {},
          );
          notifySucceeded = Boolean(notif) && (!cust.email || notif.email_sent !== false);
        } catch (e) {
          logger.warn(`[NOTIFY_CUST_RESCHEDULE_FAIL] ${e.message}`);
          notifySucceeded = false;
        }
      } else if (cust.email && typeof notificationsService.sendNotificationEmailSafe === 'function') {
        try {
          const emailOk = await notificationsService.sendNotificationEmailSafe({
            email: cust.email,
            subject: emailData.subject,
            message: emailData.text,
            html: emailData.html,
          });
          notifySucceeded = Boolean(emailOk);
        } catch (e) {
          logger.warn(`[NOTIFY_GUEST_RESCHEDULE_FAIL] ${e.message}`);
          notifySucceeded = false;
        }
      }

      if (!notifySucceeded) {
        failedCount += cust.responseIds.length;
        continue;
      }

      sentCount += cust.responseIds.length;
      const successSentAt = new Date();

      if (isReminder) {
        await db.query(
          `UPDATE event_reschedule_ticket_responses
           SET reminder_sent_at = NOW(), updated_at = NOW()
           WHERE id = ANY($1::uuid[]) AND reminder_sent_at IS NULL`,
          [cust.responseIds],
        );
      } else {
        for (const [sid, sessionRespList] of cust.responsesBySession.entries()) {
          const si = itemBySessionId.get(sid);
          const sessionDeadlineResult = computeSessionResponseDeadline({
            notificationSentAt: successSentAt,
            newSessionStartAt: si?.new_start_time,
          });
          const respIds = sessionRespList.map((r) => r.id);
          await db.query(
            `UPDATE event_reschedule_ticket_responses
             SET notified_at = COALESCE(notified_at, $2),
                 notification_id = COALESCE(notification_id, $3),
                 response_deadline = COALESCE(response_deadline, $4),
                 updated_at = NOW()
             WHERE id = ANY($1::uuid[])`,
            [respIds, successSentAt, notif?.id || null, sessionDeadlineResult.response_deadline],
          );
        }
      }
    }

    if (!isReminder && sentCount > 0) {
      await db.query(
        `UPDATE event_reschedule_requests rr
         SET response_deadline = COALESCE((
           SELECT MAX(rtr.response_deadline)
           FROM event_reschedule_ticket_responses rtr
           WHERE rtr.reschedule_request_id = rr.id
             AND rtr.response_deadline IS NOT NULL
         ), rr.response_deadline),
             updated_at = NOW()
         WHERE rr.id = $1`,
        [request.id],
      );
    }

    return { sentCount, failedCount };
  }

  async rejectRescheduleRequest(adminId, requestId, { note }) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      const request = await reschedulingRepository.findRequestById(requestId, client, true);
      if (!request) {
        throw new AppError('Không tìm thấy yêu cầu dời lịch.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (request.status !== 'PENDING_REVIEW') {
        throw new AppError('Yêu cầu dời lịch này đã được xử lý trước đó.', 409, ErrorCodes.CONFLICT);
      }

      const { rows: [lockedEvent] } = await client.query(
        `SELECT * FROM events WHERE id = $1 FOR UPDATE`,
        [request.event_id],
      );

      const sessionItems = await reschedulingRepository.findSessionItemsByRequestId(requestId, client);
      const affectedSessionIds = sessionItems.map((i) => String(i.event_session_id));

      // Release ONLY this request's RESCHEDULE_REQUESTED block; keep all other blocks and unrelated sessions intact
      const { updatedBlocks } = releaseRescheduleSalesBlock(lockedEvent.sales_blocks, {
        rescheduleRequestId: requestId,
        releasedBy: adminId,
      });

      const newSalesStatus = computeSalesStatus({
        status: lockedEvent.status,
        salesBlocks: updatedBlocks,
        currentSalesStatus: lockedEvent.sales_status,
      });

      const nextReqAudit = [
        ...(Array.isArray(request.audit_trail) ? request.audit_trail : []),
        {
          id: crypto.randomUUID(),
          user_id: adminId,
          role: 'ADMIN',
          action: 'REJECT_RESCHEDULE_REQUEST',
          reason: note,
          timestamp: new Date().toISOString(),
        },
      ];

      await client.query(
        `UPDATE event_reschedule_requests
         SET status = 'REJECTED',
             reviewed_by = $2,
             reviewed_at = NOW(),
             admin_note = $3,
             audit_trail = $4::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [requestId, adminId, note, JSON.stringify(nextReqAudit)],
      );

      await client.query(
        `UPDATE event_reschedule_session_items
         SET is_active_lock = FALSE, updated_at = NOW()
         WHERE reschedule_request_id = $1`,
        [requestId],
      );

      const eventAudit = appendAuditTrail(lockedEvent.audit_trail, {
        userId: adminId,
        role: 'ADMIN',
        action: 'REJECT_RESCHEDULE_REQUEST',
        reason: note,
        diff: { reschedule_request_id: requestId, session_ids: affectedSessionIds },
      });

      await client.query(
        `UPDATE events
         SET sales_status = $2,
             sales_blocks = $3::jsonb,
             audit_trail = $4::jsonb,
             version = version + 1,
             updated_at = NOW()
         WHERE id = $1`,
        [request.event_id, newSalesStatus, JSON.stringify(updatedBlocks), JSON.stringify(eventAudit)],
      );

      await client.query('COMMIT');

      if (request.organizer_user_id) {
        notificationsService
          .notifyOrganizer(
            request.organizer_user_id,
            {
              eventId: request.event_id,
              title: 'Yêu cầu dời lịch bị từ chối',
              content: `Yêu cầu dời lịch cho "${request.event_title}" đã bị Quản trị viên từ chối với lý do: "${note}". Lịch tổ chức và trạng thái bán vé của các phiên được khôi phục như trước.`,
              type: 'EVENT',
              metadata: {
                reschedule_request_id: requestId,
                event_id: request.event_id,
                action_url: '/organizer/events',
              },
            },
            request.organizer_email ? { email: request.organizer_email } : {},
          )
          .catch((e) => logger.warn(`[NOTIFY_ORG_RESCHEDULE_REJECT_ERR] ${e.message}`));
      }

      return this.getAdminRescheduleDetail(requestId);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async _finalizeCompletedRescheduleInTx(
    client,
    { request, sessionItems, actorId, actorRole, lockedEvent = null, releaseSalesBlock = false, markCompleted = true },
  ) {
    const ev =
      lockedEvent ||
      (await client.query(`SELECT * FROM events WHERE id = $1 FOR UPDATE`, [request.event_id])).rows[0];
    const items = sessionItems || (await reschedulingRepository.findSessionItemsByRequestId(request.id, client));
    const affectedSessionIds = items.map((i) => String(i.event_session_id));

    for (const item of items) {
      // NEVER flip session back to UPCOMING if another active reschedule lock exists on this session or if session is CANCELLED
      const { rows: [otherLock] } = await client.query(
        `SELECT 1 FROM event_reschedule_session_items
         WHERE event_session_id = $1 AND reschedule_request_id <> $2 AND is_active_lock = TRUE
         LIMIT 1`,
        [item.event_session_id, request.id],
      );
      if (otherLock) continue;

      const targetSessionStatus =
        item.previous_session_status && item.previous_session_status !== 'CANCELLED' && item.previous_session_status !== 'POSTPONED'
          ? item.previous_session_status
          : 'UPCOMING';
      await client.query(
        `UPDATE event_sessions
         SET status = $2::session_status_enum, updated_at = NOW()
         WHERE id = $1 AND status::text = 'POSTPONED'`,
        [item.event_session_id, targetSessionStatus],
      );
    }

    await client.query(
      `UPDATE event_reschedule_session_items
       SET is_active_lock = FALSE, updated_at = NOW()
       WHERE reschedule_request_id = $1`,
      [request.id],
    );

    let updatedBlocks = ev.sales_blocks;
    let newSalesStatus = ev.sales_status;
    if (releaseSalesBlock) {
      const released = releaseRescheduleSalesBlock(ev.sales_blocks, {
        rescheduleRequestId: request.id,
        releasedBy: actorId,
      });
      updatedBlocks = released.updatedBlocks;
      newSalesStatus = computeSalesStatus({
        status: ev.status,
        salesBlocks: updatedBlocks,
        currentSalesStatus: ev.sales_status,
      });
    }

    const actionName = releaseSalesBlock ? 'REOPEN_RESCHEDULED_SALES' : 'COMPLETE_RESCHEDULE_REQUEST';
    const eventAudit = appendAuditTrail(ev.audit_trail, {
      userId: actorId,
      role: actorRole || 'SYSTEM',
      action: actionName,
      diff: { reschedule_request_id: request.id, session_ids: affectedSessionIds },
    });

    await client.query(
      `UPDATE events
       SET sales_status = $2,
           sales_blocks = $3::jsonb,
           audit_trail = $4::jsonb,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1`,
      [request.event_id, newSalesStatus, JSON.stringify(updatedBlocks), JSON.stringify(eventAudit)],
    );

    const nextReqAudit = [
      ...(Array.isArray(request.audit_trail) ? request.audit_trail : []),
      {
        id: crypto.randomUUID(),
        user_id: actorId || null,
        role: actorRole || 'SYSTEM',
        action: actionName,
        timestamp: new Date().toISOString(),
      },
    ];

    const targetReqStatus = markCompleted ? 'COMPLETED' : 'PROCESSING_REFUNDS';
    await client.query(
      `UPDATE event_reschedule_requests
       SET status = $3, audit_trail = $2::jsonb, updated_at = NOW()
       WHERE id = $1`,
      [request.id, JSON.stringify(nextReqAudit), targetReqStatus],
    );
  }

  async syncRescheduleStatusInTx(client, rescheduleRequestId, actorId = null, actorRole = 'SYSTEM') {
    const request = await reschedulingRepository.findRequestById(rescheduleRequestId, client, true);
    if (!request || ['COMPLETED', 'REJECTED', 'PENDING_REVIEW'].includes(request.status)) {
      return request;
    }

    const { rows: [counts] } = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE response_status = 'PENDING')::int AS pending_count,
         COUNT(*) FILTER (WHERE response_status = 'EXPIRED')::int AS expired_count
       FROM event_reschedule_ticket_responses
       WHERE reschedule_request_id = $1`,
      [rescheduleRequestId],
    );

    const { rows: [openRefunds] } = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM refund_requests
       WHERE reschedule_request_id = $1
         AND status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED', 'FAILED')`,
      [rescheduleRequestId],
    );

    const pendingCount = counts?.pending_count || 0;
    const openRefundCount = openRefunds?.count || 0;

    if (pendingCount === 0 && openRefundCount === 0) {
      // Mark reschedule request COMPLETED & keep session valid for check-in, WITHOUT auto-reopening sales
      await this._finalizeCompletedRescheduleInTx(client, {
        request,
        actorId,
        actorRole,
        releaseSalesBlock: false,
      });
    } else if (openRefundCount > 0 && request.status === 'AWAITING_CUSTOMER_RESPONSE') {
      await client.query(
        `UPDATE event_reschedule_requests
         SET status = 'PROCESSING_REFUNDS', updated_at = NOW()
         WHERE id = $1`,
        [rescheduleRequestId],
      );
    }

    return request;
  }

  async completeRescheduleRequest(adminId, requestId, { note = null } = {}) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      const request = await reschedulingRepository.findRequestById(requestId, client, true);
      if (!request) {
        throw new AppError('Không tìm thấy yêu cầu dời lịch.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (!['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'].includes(request.status)) {
        throw new AppError('Chỉ có thể hoàn tất yêu cầu đang chờ phản hồi hoặc đang xử lý hoàn tiền.', 400, ErrorCodes.INVALID_INPUT);
      }

      const { rows: [respCounts] } = await client.query(
        `SELECT COUNT(*) FILTER (WHERE response_status = 'PENDING')::int AS pending_count
         FROM event_reschedule_ticket_responses
         WHERE reschedule_request_id = $1`,
        [requestId],
      );
      if ((respCounts?.pending_count || 0) > 0) {
        throw new AppError('Vẫn còn vé ở trạng thái chờ khách hàng phản hồi trước hạn chót.', 400, ErrorCodes.CONFLICT);
      }

      const { rows: [openRefunds] } = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM refund_requests
         WHERE reschedule_request_id = $1
           AND status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED', 'FAILED')`,
        [requestId],
      );
      if ((openRefunds?.count || 0) > 0) {
        throw new AppError('Vẫn còn yêu cầu hoàn tiền chưa hoàn tất hoặc bị lỗi cho đợt dời lịch này.', 400, ErrorCodes.CONFLICT);
      }

      const sessionItems = await reschedulingRepository.findSessionItemsByRequestId(requestId, client);
      await this._finalizeCompletedRescheduleInTx(client, {
        request: {
          ...request,
          audit_trail: [
            ...(Array.isArray(request.audit_trail) ? request.audit_trail : []),
            ...(note ? [{ id: crypto.randomUUID(), user_id: adminId, role: 'ADMIN', action: 'ADMIN_COMPLETE_NOTE', note, timestamp: new Date().toISOString() }] : []),
          ],
        },
        sessionItems,
        actorId: adminId,
        actorRole: 'ADMIN',
        releaseSalesBlock: false,
      });

      await client.query('COMMIT');
      return this.getAdminRescheduleDetail(requestId);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async reopenRescheduledSales(userId, eventId, requestId, { note = null } = {}) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      const organizer = await this.resolveOrganizerId(userId);
      const event = await reschedulingRepository.findEventForOrganizer(eventId, organizer.id, client);
      if (!event) {
        throw new AppError('Sự kiện không tồn tại hoặc bạn không có quyền thao tác.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }

      const request = await reschedulingRepository.findRequestById(requestId, client, true);
      if (!request || String(request.event_id) !== String(eventId)) {
        throw new AppError('Không tìm thấy yêu cầu dời lịch của sự kiện này.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (!['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED'].includes(request.status)) {
        throw new AppError('Chỉ có thể mở bán lại cho yêu cầu dời lịch đã được phê duyệt.', 400, ErrorCodes.INVALID_INPUT);
      }

      const { rows: [lockedEvent] } = await client.query(
        `SELECT * FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      if (!hasActiveSalesLockForRequest(lockedEvent.sales_blocks, requestId)) {
        throw new AppError('Đợt dời lịch này đã được mở bán lại trước đó.', 409, ErrorCodes.CONFLICT);
      }

      const sessionItems = await reschedulingRepository.findSessionItemsByRequestId(requestId, client);
      const affectedSessionIds = sessionItems.map((i) => String(i.event_session_id));
      const lockedSessions = await reschedulingRepository.lockSessionsByIds(eventId, affectedSessionIds, client);

      const nowMs = Date.now();
      for (const s of lockedSessions) {
        if (s.status === 'CANCELLED') {
          throw new AppError(`Phiên "${s.session_name || s.id}" đã bị hủy, không thể mở bán lại.`, 400, ErrorCodes.EVENT_INVALID_TRANSITION);
        }
        if (!s.start_time || !s.end_time || new Date(s.start_time).getTime() <= nowMs || new Date(s.end_time).getTime() <= new Date(s.start_time).getTime()) {
          throw new AppError(`Lịch tổ chức mới của phiên "${s.session_name || s.id}" đã bắt đầu hoặc không còn hợp lệ.`, 400, ErrorCodes.INVALID_INPUT);
        }
      }

      // Check all customer responses & refunds
      const { rows: [respCounts] } = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE response_status = 'PENDING')::int AS pending_count,
           COUNT(*) FILTER (WHERE response_status = 'REFUND_REQUESTED')::int AS refund_requested_count
         FROM event_reschedule_ticket_responses
         WHERE reschedule_request_id = $1`,
        [requestId],
      );
      if ((respCounts?.pending_count || 0) > 0) {
        throw new AppError(
          `Vẫn còn ${respCounts.pending_count} vé chưa hết hạn hoặc chưa được khách hàng phản hồi. Không thể mở bán lại lúc này.`,
          409,
          ErrorCodes.CONFLICT,
        );
      }

      const { rows: [openRefunds] } = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED'))::int AS open_count,
           COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed_count
         FROM refund_requests
         WHERE reschedule_request_id = $1`,
        [requestId],
      );
      const hasOpenOrFailedRefunds = (openRefunds?.open_count || 0) > 0 || (openRefunds?.failed_count || 0) > 0;

      // Sync holds & seats before opening sales:
      // 1) Expire any leftover stale active holds on affected sessions
      await client.query(
        `UPDATE ticket_holds th
         SET status = 'EXPIRED', updated_at = NOW()
         FROM ticket_types tt
         WHERE th.ticket_type_id = tt.id
           AND tt.event_session_id = ANY($1::uuid[])
           AND th.status = 'ACTIVE'
           AND th.expires_at <= NOW()`,
        [affectedSessionIds],
      );

      // 2) Keep ACCEPTED / EXPIRED / active tickets' seats (and pre-reserved matched new-map seats) as SOLD; release ghost SOLD seats from refunded/cancelled tickets
      await client.query(
        `UPDATE session_seats ss
         SET status = 'AVAILABLE', order_id = NULL, held_by = NULL, held_until = NULL
         FROM event_sessions es
         JOIN seats s ON s.seat_map_id = es.seat_map_id
         WHERE ss.event_session_id = ANY($1::uuid[])
           AND es.id = ss.event_session_id
           AND ss.seat_id = s.id
           AND ss.status = 'SOLD'
           AND NOT EXISTS (
             SELECT 1
             FROM tickets t_act
             JOIN order_items oi_act ON oi_act.id = t_act.order_item_id
             JOIN orders o_act ON o_act.id = oi_act.order_id
             WHERE COALESCE(t_act.session_seat_id, oi_act.session_seat_id) = ss.id
               AND t_act.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED')
               AND o_act.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
           )
           AND NOT EXISTS (
             SELECT 1
             FROM event_reschedule_ticket_responses rtr_act
             JOIN tickets t_r ON t_r.id = rtr_act.ticket_id
             WHERE rtr_act.event_session_id = ss.event_session_id
               AND rtr_act.response_status IN ('PENDING', 'ACCEPTED', 'EXPIRED')
               AND t_r.status IN ('VALID', 'USED')
               AND (rtr_act.seat_option->'suggestions'->0->>'session_seat_id')::uuid = ss.id
           )`,
        [affectedSessionIds],
      );

      // 3) Check GA & per-ticket-type capacity cannot oversell
      const { rows: capRows } = await client.query(
        `SELECT tt.id, tt.name, tt.quantity,
                COUNT(DISTINCT t.id) FILTER (
                  WHERE t.status IN ('VALID', 'USED', 'REFUND_PENDING', 'REFUND_REQUESTED')
                    AND o.status IN ('PAID', 'CONFIRMED', 'REFUND_REQUESTED')
                )::int AS active_sold
         FROM ticket_types tt
         LEFT JOIN tickets t ON t.ticket_type_id = tt.id
         LEFT JOIN order_items oi ON oi.id = t.order_item_id
         LEFT JOIN orders o ON o.id = oi.order_id
         WHERE tt.event_session_id = ANY($1::uuid[])
         GROUP BY tt.id, tt.name, tt.quantity`,
        [affectedSessionIds],
      );
      for (const cap of capRows) {
        if (Number(cap.active_sold || 0) > Number(cap.quantity || 0)) {
          throw new AppError(
            `Loại vé "${cap.name}" có số vé bảo lưu (${cap.active_sold}) vượt quá sức chứa cấu hình (${cap.quantity}). Vui lòng đồng bộ lại trước khi mở bán.`,
            409,
            ErrorCodes.CONFLICT,
          );
        }
      }

      const requestWithNote = note
        ? {
            ...request,
            audit_trail: [
              ...(Array.isArray(request.audit_trail) ? request.audit_trail : []),
              {
                id: crypto.randomUUID(),
                user_id: userId,
                role: 'ORGANIZER',
                action: 'ORGANIZER_REOPEN_NOTE',
                note,
                timestamp: new Date().toISOString(),
              },
            ],
          }
        : request;

      await this._finalizeCompletedRescheduleInTx(client, {
        request: requestWithNote,
        sessionItems,
        actorId: userId,
        actorRole: 'ORGANIZER',
        lockedEvent,
        releaseSalesBlock: true,
        markCompleted: !hasOpenOrFailedRefunds,
      });

      await client.query('COMMIT');
      const allRequests = await this.listOrganizerRescheduleRequests(userId, eventId);
      return allRequests.find((r) => String(r.id) === String(requestId)) || null;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async resendRescheduleNotifications(adminId, requestId, { responseIds = null, locale = 'vi' } = {}) {
    const request = await reschedulingRepository.findRequestById(requestId);
    if (!request) {
      throw new AppError('Không tìm thấy yêu cầu dời lịch.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (!['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'].includes(request.status)) {
      throw new AppError(
        'Chỉ có thể gửi lại thông báo cho yêu cầu đang chờ khách hàng phản hồi hoặc đang xử lý hoàn tiền.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const [sessionItems, allResponses] = await Promise.all([
      reschedulingRepository.findSessionItemsByRequestId(requestId),
      reschedulingRepository.findTicketResponsesByRequestId(requestId),
    ]);

    const filterIds = Array.isArray(responseIds) && responseIds.length > 0 ? new Set(responseIds.map(String)) : null;
    const targetResponses = allResponses.filter((r) => {
      if (r.response_status !== 'PENDING' || r.notified_at) return false;
      if (filterIds && !filterIds.has(String(r.id))) return false;
      return true;
    });

    if (targetResponses.length === 0) {
      throw new AppError('Không có vé nào đang chờ gửi lại thông báo.', 400, ErrorCodes.INVALID_INPUT);
    }

    const targetSessionIds = new Set(targetResponses.map((r) => String(r.event_session_id)));
    const targetSessionItems = sessionItems.filter((si) => targetSessionIds.has(String(si.event_session_id)));

    const retryCheckAt = new Date();
    const retryEvaluation = evaluateRescheduleRequestDeadlines(targetSessionItems, retryCheckAt);
    if (!retryEvaluation.can_approve) {
      throw new AppError(retryEvaluation.warning_message, 400, ErrorCodes.INVALID_INPUT);
    }

    const dispatchResult = await this._dispatchCustomerRescheduleNotifications(
      request,
      sessionItems,
      targetResponses,
      null,
      locale,
      false,
    );

    const nextAudit = [
      ...(Array.isArray(request.audit_trail) ? request.audit_trail : []),
      {
        id: crypto.randomUUID(),
        user_id: adminId,
        role: 'ADMIN',
        action: 'RESEND_RESCHEDULE_NOTIFICATIONS',
        targeted_count: targetResponses.length,
        sent_count: dispatchResult.sentCount,
        failed_count: dispatchResult.failedCount,
        timestamp: new Date().toISOString(),
      },
    ];

    await db.query(
      `UPDATE event_reschedule_requests SET audit_trail = $2::jsonb, updated_at = NOW() WHERE id = $1`,
      [requestId, JSON.stringify(nextAudit)],
    );

    const detail = await this.getAdminRescheduleDetail(requestId);
    return {
      dispatch_result: dispatchResult,
      ...detail,
    };
  }

  async resolveExpiredResponseByAdmin(adminId, responseId, { action, note = null }) {
    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      const resp = await reschedulingRepository.findCustomerResponseByIdForUpdate(responseId, client);
      if (!resp) {
        throw new AppError('Không tìm thấy phản hồi vé cần xử lý.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (!['PENDING', 'EXPIRED'].includes(resp.response_status)) {
        throw new AppError('Phản hồi vé này đã được xử lý trước đó.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status === 'PENDING' && resp.response_deadline && new Date(resp.response_deadline).getTime() > Date.now()) {
        throw new AppError('Chưa hết hạn phản hồi của khách hàng. Không thể cưỡng chế xử lý trước hạn.', 400, ErrorCodes.INVALID_INPUT);
      }

      if (action === 'KEEP_TICKET') {
        const nextAudit = [
          ...(Array.isArray(resp.audit_trail) ? resp.audit_trail : []),
          {
            id: crypto.randomUUID(),
            role: 'ADMIN',
            user_id: adminId,
            action: 'ADMIN_CONFIRM_KEEP_TICKET',
            note: note || null,
            timestamp: new Date().toISOString(),
          },
        ];
        await client.query(
          `UPDATE event_reschedule_ticket_responses
           SET response_status = 'ACCEPTED',
               responded_at = NOW(),
               responded_by = $2,
               customer_note = COALESCE($3, customer_note),
               audit_trail = $4::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [responseId, adminId, note, JSON.stringify(nextAudit)],
        );
      } else {
        await this._createRescheduleRefundInTx(client, resp, {
          actorId: adminId,
          actorRole: 'ADMIN',
          note: note || 'Admin khởi tạo hoàn tiền cho vé hết hạn phản hồi dời lịch',
        });
      }

      await this.syncRescheduleStatusInTx(client, resp.reschedule_request_id, adminId, 'ADMIN');
      await client.query('COMMIT');
      return this.getAdminRescheduleDetail(resp.reschedule_request_id);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getCustomerRescheduleResponses(userId, filters = {}) {
    return reschedulingRepository.findCustomerResponses(userId, filters);
  }

  async acceptNewSchedule(userId, responseId, { chosen_session_seat_id = null, note = null } = {}) {
    const client = await db.getClient();
    let resp = null;
    try {
      await client.query('BEGIN');

      resp = await reschedulingRepository.findCustomerResponseByIdForUpdate(responseId, client);
      if (!resp) {
        throw new AppError('Không tìm thấy thông báo dời lịch cho vé này.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (String(resp.customer_id || '') !== String(userId) && String(resp.order_user_id || '') !== String(userId)) {
        throw new AppError('Bạn không có quyền thao tác trên vé này.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      if (resp.response_status === 'REFUND_REQUESTED') {
        throw new AppError('Vé này đã được gửi yêu cầu hoàn tiền.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status === 'ACCEPTED') {
        await client.query('COMMIT');
        return { already_accepted: true, response_id: resp.id };
      }
      if (resp.response_status === 'EXPIRED') {
        throw new AppError('Đã quá thời hạn phản hồi cho vé này. Vé của bạn vẫn được bảo lưu hiệu lực theo lịch mới.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status !== 'PENDING') {
        throw new AppError('Phản hồi vé này không ở trạng thái chờ xác nhận.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_deadline && new Date(resp.response_deadline).getTime() <= Date.now()) {
        throw new AppError('Đã quá thời hạn phản hồi cho vé này. Vé của bạn vẫn được bảo lưu hiệu lực theo lịch mới.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.request_status && !['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'].includes(resp.request_status)) {
        throw new AppError('Đợt dời lịch này hiện không còn tiếp nhận phản hồi từ khách hàng.', 409, ErrorCodes.CONFLICT);
      }

      const { rows: [lockedTicket] } = await client.query(
        `SELECT id, status, order_item_id, session_seat_id FROM tickets WHERE id = $1 FOR UPDATE`,
        [resp.ticket_id],
      );
      if (!lockedTicket || lockedTicket.status !== 'VALID') {
        throw new AppError('Vé không còn ở trạng thái hợp lệ để xác nhận lịch mới.', 400, ErrorCodes.TICKET_NOT_VALID);
      }

      let finalSessionSeatId = lockedTicket.session_seat_id;

      // If venue/seat map changed and customer selects (or auto-confirms preserved) seat on the new seat map
      let effectiveChosenSeatId = chosen_session_seat_id;
      if (resp.seat_change_required && !effectiveChosenSeatId) {
        if (resp.seat_option?.preserved && resp.seat_option?.suggestions?.[0]?.session_seat_id) {
          effectiveChosenSeatId = resp.seat_option.suggestions[0].session_seat_id;
        } else {
          throw new AppError('Vui lòng chọn vị trí ghế phù hợp trên sơ đồ mới trước khi xác nhận.', 400, ErrorCodes.INVALID_INPUT);
        }
      }

      if (resp.seat_change_required && effectiveChosenSeatId) {
        const { rows: [newSeat] } = await client.query(
          `SELECT ss.id, ss.status, ss.order_id, ss.event_session_id, s.seat_map_id
           FROM session_seats ss
           JOIN seats s ON s.id = ss.seat_id
           WHERE ss.id = $1 AND ss.event_session_id = $2
           FOR UPDATE OF ss`,
          [effectiveChosenSeatId, resp.event_session_id],
        );
        const alreadyReservedForThisOrder =
          newSeat && newSeat.status === 'SOLD' && String(newSeat.order_id || '') === String(resp.order_id);
        if (
          !newSeat ||
          (!alreadyReservedForThisOrder && newSeat.status !== 'AVAILABLE') ||
          (resp.new_seat_map_id && String(newSeat.seat_map_id) !== String(resp.new_seat_map_id))
        ) {
          throw new AppError('Vị trí ghế đề xuất không còn trống. Vui lòng chọn ghế khác hoặc yêu cầu hoàn tiền.', 409, ErrorCodes.ORDER_TICKET_UNAVAILABLE);
        }

        await client.query(
          `UPDATE session_seats SET status = 'SOLD', order_id = $2, held_by = NULL, held_until = NULL WHERE id = $1`,
          [newSeat.id, resp.order_id],
        );
        if (lockedTicket.session_seat_id && String(lockedTicket.session_seat_id) !== String(newSeat.id)) {
          await client.query(
            `UPDATE session_seats ss
             SET status = 'AVAILABLE', order_id = NULL, held_by = NULL, held_until = NULL
             FROM seats s
             WHERE ss.id = $1
               AND ss.seat_id = s.id
               AND ss.status = 'SOLD'
               AND ($2::uuid IS NULL OR s.seat_map_id = $2::uuid)`,
            [lockedTicket.session_seat_id, resp.new_seat_map_id || null],
          );
        }
        await client.query(`UPDATE tickets SET session_seat_id = $2 WHERE id = $1`, [resp.ticket_id, newSeat.id]);
        await client.query(`UPDATE order_items SET session_seat_id = $2 WHERE id = $1 AND session_seat_id = $3`, [
          lockedTicket.order_item_id,
          newSeat.id,
          lockedTicket.session_seat_id,
        ]);
        finalSessionSeatId = newSeat.id;
      }

      const nextAudit = [
        ...(Array.isArray(resp.audit_trail) ? resp.audit_trail : []),
        {
          id: crypto.randomUUID(),
          role: 'CUSTOMER',
          user_id: userId,
          action: 'CUSTOMER_ACCEPTED_NEW_SCHEDULE',
          confirmed_session_seat_id: finalSessionSeatId || null,
          note: note || null,
          timestamp: new Date().toISOString(),
        },
      ];

      await client.query(
        `UPDATE event_reschedule_ticket_responses
         SET response_status = 'ACCEPTED',
             responded_at = NOW(),
             responded_by = $2,
             confirmed_session_seat_id = $3,
             customer_note = COALESCE($4, customer_note),
             audit_trail = $5::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [responseId, userId, finalSessionSeatId || null, note, JSON.stringify(nextAudit)],
      );

      await this.syncRescheduleStatusInTx(client, resp.reschedule_request_id, userId, 'CUSTOMER');
      await client.query('COMMIT');

      const customerEmail = resp.customer_email || resp.buyer_email;
      const emailData = buildCustomerChoiceConfirmationEmail({
        customerName: resp.buyer_name,
        eventTitle: resp.event_title,
        sessionName: resp.session_name,
        ticketCode: resp.ticket_code,
        newStartTime: resp.new_start_time,
        newEndTime: resp.new_end_time,
        venue: resp.new_venue_name
          ? {
              name: resp.new_venue_name,
              address_line: resp.new_venue_address,
              district: resp.new_venue_district,
              city: resp.new_venue_city,
            }
          : null,
        choice: 'ACCEPTED',
      });

      notificationsService
        .notifyCustomer(
          userId,
          {
            eventId: resp.event_id,
            title: 'Xác nhận tham gia lịch tổ chức mới',
            content: `Bạn đã đồng ý lịch mới cho vé ${resp.ticket_code} (${resp.event_title} - ${resp.session_name}). Mã vé và đơn hàng của bạn được giữ nguyên hiệu lực.`,
            type: 'EVENT',
            metadata: { action_url: `/tickets/${resp.ticket_id}`, event_id: resp.event_id },
          },
          customerEmail
            ? { email: customerEmail, subject: emailData.subject, message: emailData.text, html: emailData.html }
            : {},
        )
        .catch((e) => logger.warn(`[NOTIFY_ACCEPT_RESCHEDULE_ERR] ${e.message}`));

      return { accepted: true, response_id: responseId, ticket_id: resp.ticket_id };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async _createRescheduleRefundInTx(client, resp, { actorId, actorRole = 'CUSTOMER', bank_name, bank_account_number, bank_account_name, note } = {}) {
    const { rows: [lockedOrder] } = await client.query(
      `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
      [resp.order_id],
    );
    const { rows: [lockedTicket] } = await client.query(
      `SELECT * FROM tickets WHERE id = $1 FOR UPDATE`,
      [resp.ticket_id],
    );

    if (!lockedTicket || lockedTicket.status !== 'VALID') {
      throw new AppError('Vé không ở trạng thái hợp lệ để hoàn tiền.', 400, ErrorCodes.TICKET_NOT_VALID);
    }

    const existingActive = await refundsRepository.findExistingActiveRefund(resp.order_id, resp.ticket_id, client);
    if (existingActive || resp.refund_request_id) {
      throw new AppError('Vé này đã có yêu cầu hoàn tiền đang được xử lý.', 409, ErrorCodes.CONFLICT);
    }

    const actualPaid = computeTicketActualPaid({
      ...resp,
      payable_price: lockedTicket.payable_price,
      original_price: lockedTicket.original_price,
    });

    const isFreeTicket =
      actualPaid <= 0 ||
      lockedOrder.status === 'CONFIRMED' ||
      Number(lockedOrder.total_amount || 0) === 0 ||
      ['FREE', 'FULLY_DISCOUNTED', 'COMPLIMENTARY'].includes(lockedTicket.ticket_source);

    if (isFreeTicket) {
      // Cancel ONLY this ticket (never whole multi-session order unless no active tickets remain!)
      await client.query(`UPDATE tickets SET status = 'CANCELLED' WHERE id = $1`, [resp.ticket_id]);

      if (lockedTicket.session_seat_id && !resp.seat_change_required) {
        await refundsRepository.releaseSessionSeat(lockedTicket.session_seat_id, resp.order_id, client);
      }

      const remainingActive = await refundsRepository.countActiveOrderTickets(resp.order_id, client);
      if (remainingActive === 0) {
        await client.query(
          `UPDATE orders SET status = 'CANCELLED', status_reason = 'RESCHEDULE_FREE_TICKET_CANCELLED', updated_at = NOW() WHERE id = $1`,
          [resp.order_id],
        );
        if (lockedOrder.promo_code_id) {
          await ordersRepository.revertPromoCodeUsageForOrder(resp.order_id, client);
        }
      }

      const nextAudit = [
        ...(Array.isArray(resp.audit_trail) ? resp.audit_trail : []),
        {
          id: crypto.randomUUID(),
          role: actorRole,
          user_id: actorId,
          action: 'FREE_TICKET_CANCELLED_ON_RESCHEDULE',
          note: note || null,
          timestamp: new Date().toISOString(),
        },
      ];

      await client.query(
        `UPDATE event_reschedule_ticket_responses
         SET response_status = 'REFUND_REQUESTED',
             responded_at = NOW(),
             responded_by = $2,
             customer_note = COALESCE($3, customer_note),
             audit_trail = $4::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [resp.id, actorId, note || null, JSON.stringify(nextAudit)],
      );

      return { isFree: true, refundAmount: 0, refundRequest: null };
    }

    // Paid ticket: create per-ticket refund_request (status = APPROVED so Organizer processes payout directly via existing refund pipeline)
    const remainingOrderRefundable = Math.max(
      0,
      Number(lockedOrder.total_amount || 0) - Number(lockedOrder.refunded_amount || 0),
    );
    const refundAmount = Math.min(actualPaid, remainingOrderRefundable);
    if (refundAmount <= 0) {
      throw new AppError('Đơn hàng đã được hoàn tiền tối đa số tiền đã thanh toán.', 400, ErrorCodes.REFUND_EXCEEDS_PAID);
    }

    let finalBankName = bank_name ? String(bank_name).trim() : null;
    let finalBankAccount = bank_account_number ? String(bank_account_number).trim() : null;
    let finalBankHolder = bank_account_name ? String(bank_account_name).trim().toUpperCase() : null;
    let destinationSource = 'PAYER_ACCOUNT';
    let readyAt = null;
    let dueAt = null;

    if (finalBankAccount || finalBankName) {
      if (isIntermediaryPayerAccount({ accountNumber: finalBankAccount, accountHolder: finalBankHolder })) {
        throw new AppError(
          'Không thể sử dụng tài khoản ví điện tử hoặc cổng trung gian làm tài khoản nhận hoàn tiền.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
      destinationSource = 'CUSTOMER_INPUT';
      if (finalBankName && finalBankAccount && finalBankHolder) {
        readyAt = new Date();
        dueAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
      }
    } else {
      const { rows: [po] } = await client.query(
        `SELECT * FROM payment_orders WHERE order_id = $1 AND status = 'PAID' ORDER BY paid_at DESC NULLS LAST, created_at DESC LIMIT 1`,
        [resp.order_id],
      );
      const fallback = resolvePayerBankFallback(po, resp.event_organizer_id);
      if (fallback.bankName && fallback.bankAccountNumber && fallback.accountHolder) {
        finalBankName = fallback.bankName;
        finalBankAccount = fallback.bankAccountNumber;
        finalBankHolder = fallback.accountHolder;
        destinationSource = 'PAYER_ACCOUNT';
      } else {
        destinationSource = 'CUSTOMER_INPUT';
      }
    }

    const encryptedAcc = finalBankAccount
      ? encryptRefundBankAccount(finalBankAccount, resp.event_organizer_id || resp.organizer_user_id || 'platform')
      : null;

    // Lock ONLY this ticket to REFUND_REQUESTED
    await client.query(`UPDATE tickets SET status = 'REFUND_REQUESTED' WHERE id = $1 AND status = 'VALID'`, [resp.ticket_id]);

    // Update order status to REFUND_REQUESTED ONLY if PAID (sibling tickets remain VALID & check-in-able)
    await client.query(
      `UPDATE orders SET status = 'REFUND_REQUESTED', updated_at = NOW() WHERE id = $1 AND status = 'PAID'`,
      [resp.order_id],
    );

    const refundCode = `RF_RS_${String(resp.ticket_code || resp.ticket_id).slice(0, 12)}_${Date.now().toString().slice(-4)}`;
    const reasonLabel = RESCHEDULE_REASON_LABELS[resp.reason_code]?.vi || 'Ban tổ chức dời lịch sự kiện';
    const fullReason = `Dời lịch phiên "${resp.session_name || ''}" (${reasonLabel})${note ? ` – ${note}` : ''}`;

    const { rows: [createdRefund] } = await client.query(
      `INSERT INTO refund_requests (
        order_id, ticket_id, event_id, customer_id, organizer_id,
        refund_amount, refund_rate, reason, status, execution_mode,
        refund_destination_source, ready_at, due_at,
        refund_code, bank_name, bank_account_number, bank_account_name,
        reschedule_request_id, refund_origin, requested_at, created_at, updated_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,100,$7,'APPROVED','ORGANIZER_MANUAL',$8,$9,$10,$11,$12,$13,$14,$15,'EVENT_RESCHEDULED',NOW(),NOW(),NOW())
      RETURNING *`,
      [
        resp.order_id,
        resp.ticket_id,
        resp.event_id,
        resp.customer_id || lockedOrder.user_id,
        resp.organizer_user_id,
        refundAmount,
        fullReason,
        destinationSource,
        readyAt,
        dueAt,
        refundCode,
        finalBankName,
        encryptedAcc,
        finalBankHolder,
        resp.reschedule_request_id,
      ],
    );

    const nextAudit = [
      ...(Array.isArray(resp.audit_trail) ? resp.audit_trail : []),
      {
        id: crypto.randomUUID(),
        role: actorRole,
        user_id: actorId,
        action: 'CUSTOMER_REQUESTED_RESCHEDULE_REFUND',
        refund_request_id: createdRefund.id,
        refund_amount: refundAmount,
        timestamp: new Date().toISOString(),
      },
    ];

    await client.query(
      `UPDATE event_reschedule_ticket_responses
       SET response_status = 'REFUND_REQUESTED',
           responded_at = NOW(),
           responded_by = $2,
           refund_request_id = $3,
           customer_note = COALESCE($4, customer_note),
           audit_trail = $5::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [resp.id, actorId, createdRefund.id, note || null, JSON.stringify(nextAudit)],
    );

    await client.query(
      `UPDATE event_reschedule_requests
       SET status = CASE WHEN status = 'AWAITING_CUSTOMER_RESPONSE' THEN 'PROCESSING_REFUNDS' ELSE status END,
           updated_at = NOW()
       WHERE id = $1`,
      [resp.reschedule_request_id],
    );

    return { isFree: false, refundAmount, refundRequest: createdRefund };
  }

  async requestRescheduleRefund(userId, responseId, payload = {}) {
    const client = await db.getClient();
    let resp = null;
    let outcome = null;

    try {
      await client.query('BEGIN');
      resp = await reschedulingRepository.findCustomerResponseByIdForUpdate(responseId, client);
      if (!resp) {
        throw new AppError('Không tìm thấy thông báo dời lịch cho vé này.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (String(resp.customer_id || '') !== String(userId) && String(resp.order_user_id || '') !== String(userId)) {
        throw new AppError('Bạn không có quyền thao tác trên vé này.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      if (resp.response_status === 'REFUND_REQUESTED') {
        throw new AppError('Vé này đã gửi yêu cầu hoàn tiền trước đó.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status === 'ACCEPTED') {
        throw new AppError('Bạn đã xác nhận đồng ý lịch mới cho vé này.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status === 'EXPIRED') {
        throw new AppError('Đã quá thời hạn phản hồi cho vé này. Vé của bạn vẫn được bảo lưu hiệu lực theo lịch mới.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_status !== 'PENDING') {
        throw new AppError('Phản hồi vé này không ở trạng thái cho phép yêu cầu hoàn tiền.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.response_deadline && new Date(resp.response_deadline).getTime() <= Date.now()) {
        throw new AppError('Đã quá thời hạn phản hồi cho vé này. Vé của bạn vẫn được bảo lưu hiệu lực theo lịch mới.', 409, ErrorCodes.CONFLICT);
      }
      if (resp.request_status && !['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS'].includes(resp.request_status)) {
        throw new AppError('Đợt dời lịch này hiện không còn tiếp nhận yêu cầu hoàn tiền.', 409, ErrorCodes.CONFLICT);
      }

      outcome = await this._createRescheduleRefundInTx(client, resp, {
        actorId: userId,
        actorRole: 'CUSTOMER',
        bank_name: payload.bank_name,
        bank_account_number: payload.bank_account_number,
        bank_account_name: payload.bank_account_name,
        note: payload.note,
      });

      await this.syncRescheduleStatusInTx(client, resp.reschedule_request_id, userId, 'CUSTOMER');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const customerEmail = resp.customer_email || resp.buyer_email;
    const emailData = buildCustomerChoiceConfirmationEmail({
      customerName: resp.buyer_name,
      eventTitle: resp.event_title,
      sessionName: resp.session_name,
      ticketCode: resp.ticket_code,
      choice: 'REFUND_REQUESTED',
      refundAmount: outcome.refundAmount,
    });

    notificationsService
      .notifyCustomer(
        userId,
        {
          eventId: resp.event_id,
          title: 'Đã tiếp nhận yêu cầu hoàn tiền do dời lịch',
          content: outcome.isFree
            ? `Vé miễn phí ${resp.ticket_code} đã được hủy theo yêu cầu dời lịch.`
            : `Yêu cầu hoàn tiền ${Number(outcome.refundAmount).toLocaleString('vi-VN')} VND cho vé ${resp.ticket_code} đã được tạo. Bạn có thể theo dõi trong mục Hoàn tiền.`,
          type: 'PAYMENT',
          metadata: {
            refund_id: outcome.refundRequest?.id || null,
            action_url: outcome.refundRequest ? `/tickets/${resp.ticket_id}` : '/my-tickets',
            event_id: resp.event_id,
          },
        },
        customerEmail
          ? { email: customerEmail, subject: emailData.subject, message: emailData.text, html: emailData.html }
          : {},
      )
      .catch((e) => logger.warn(`[NOTIFY_REFUND_RESCHEDULE_ERR] ${e.message}`));

    if (resp.organizer_user_id && !outcome.isFree && outcome.refundRequest) {
      notificationsService
        .notifyOrganizer(resp.organizer_user_id, {
          eventId: resp.event_id,
          title: 'Khách hàng yêu cầu hoàn tiền do dời lịch',
          content: `Vé ${resp.ticket_code} (${resp.event_title} - ${resp.session_name}) đã chọn hoàn tiền (${Number(outcome.refundAmount).toLocaleString('vi-VN')} VND).`,
          type: 'PAYMENT',
          metadata: {
            refund_id: outcome.refundRequest.id,
            action_url: `/organizer/refunds/${outcome.refundRequest.id}`,
            event_id: resp.event_id,
          },
        })
        .catch((e) => logger.warn(`[NOTIFY_ORG_RESCHEDULE_REFUND_ERR] ${e.message}`));
    }

    return {
      refund_requested: true,
      is_free: outcome.isFree,
      refund_amount: outcome.refundAmount,
      refund_request_id: outcome.refundRequest?.id || null,
    };
  }

  async processRescheduleDeadlines() {
    let remindersSent = 0;
    let expiredCount = 0;

    // 1. Send 24-hour reminder for PENDING responses
    const { rows: dueReminders } = await db.query(
      `SELECT rtr.*,
              t.ticket_code,
              COALESCE(u.full_name, o.buyer_name, t.attendee_name) AS customer_name,
              COALESCE(u.email, o.buyer_email, t.attendee_email) AS resolved_email,
              u.locale AS customer_locale
       FROM event_reschedule_ticket_responses rtr
       JOIN event_reschedule_requests rr ON rr.id = rtr.reschedule_request_id
       JOIN tickets t ON t.id = rtr.ticket_id
       JOIN orders o ON o.id = rtr.order_id
       LEFT JOIN users u ON u.id = rtr.customer_id
       WHERE rtr.response_status = 'PENDING'
         AND rtr.reminder_sent_at IS NULL
         AND rtr.response_deadline IS NOT NULL
         AND rtr.response_deadline > NOW()
         AND rtr.response_deadline <= NOW() + INTERVAL '24 hours'
         AND rr.status IN ('AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS')
       LIMIT 200`,
    );

    if (dueReminders.length > 0) {
      const byReq = new Map();
      for (const r of dueReminders) {
        if (!byReq.has(r.reschedule_request_id)) byReq.set(r.reschedule_request_id, []);
        byReq.get(r.reschedule_request_id).push(r);
      }
      for (const [reqId, list] of byReq.entries()) {
        const request = await reschedulingRepository.findRequestById(reqId);
        const sessionItems = await reschedulingRepository.findSessionItemsByRequestId(reqId);
        if (request) {
          const dispatchRes = await this._dispatchCustomerRescheduleNotifications(
            request,
            sessionItems,
            list,
            null,
            'vi',
            true,
          );
          remindersSent += dispatchRes?.sentCount || 0;
        }
      }
    }

    // 2. Expire overdue PENDING responses idempotently WITHOUT invalidating tickets, seats, or inventory
    const nowIso = new Date().toISOString();
    const { rows: expiredRows } = await db.query(
      `UPDATE event_reschedule_ticket_responses
       SET response_status = 'EXPIRED',
           audit_trail = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'id', $1::text,
             'role', 'SYSTEM',
             'action', 'EXPIRE_NO_RESPONSE',
             'note', 'Hết hạn phản hồi mà khách hàng chưa chọn phương án; bảo lưu vé và vị trí ghế theo lịch mới.',
             'timestamp', $2::text
           )),
           updated_at = NOW()
       WHERE response_status = 'PENDING'
         AND response_deadline IS NOT NULL
         AND response_deadline <= NOW()
       RETURNING id, reschedule_request_id, event_id, ticket_id, customer_id, customer_email`,
      [crypto.randomUUID(), nowIso],
    );
    expiredCount = expiredRows.length;

    if (expiredRows.length > 0) {
      // Notify affected customers that deadline passed and ticket remains preserved for the new schedule
      for (const expRow of expiredRows) {
        if (expRow.customer_id) {
          notificationsService
            .notifyCustomer(
              expRow.customer_id,
              {
                eventId: expRow.event_id,
                title: 'Hết hạn phản hồi dời lịch — Vé vẫn được bảo lưu',
                content:
                  'Thời hạn lựa chọn phương án dời lịch cho vé của bạn đã kết thúc. Vé và vị trí ghế (nếu có) vẫn được bảo lưu hiệu lực theo lịch tổ chức mới.',
                type: 'EVENT',
                metadata: {
                  kind: 'EVENT_RESCHEDULE_EXPIRED',
                  reschedule_request_id: expRow.reschedule_request_id,
                  ticket_id: expRow.ticket_id,
                  event_id: expRow.event_id,
                  action_url: `/tickets/${expRow.ticket_id}`,
                },
              },
              expRow.customer_email
                ? {
                    email: expRow.customer_email,
                    subject: '[EventHub] Thông báo bảo lưu vé sau khi hết hạn phản hồi dời lịch',
                    message:
                      'Thời hạn lựa chọn phương án dời lịch cho vé của bạn đã kết thúc. Vé và vị trí ghế (nếu có) vẫn được bảo lưu hiệu lực theo lịch tổ chức mới.',
                  }
                : {},
            )
            .catch((e) => logger.warn(`[NOTIFY_EXPIRED_RESCHEDULE_ERR] ${e.message}`));
        } else if (expRow.customer_email && typeof notificationsService.sendNotificationEmailSafe === 'function') {
          notificationsService
            .sendNotificationEmailSafe({
              email: expRow.customer_email,
              subject: '[EventHub] Thông báo bảo lưu vé sau khi hết hạn phản hồi dời lịch',
              message:
                'Thời hạn lựa chọn phương án dời lịch cho vé của bạn đã kết thúc. Vé và vị trí ghế (nếu có) vẫn được bảo lưu hiệu lực theo lịch tổ chức mới.',
              html: '<p>Thời hạn lựa chọn phương án dời lịch cho vé của bạn đã kết thúc. Vé và vị trí ghế (nếu có) vẫn được bảo lưu hiệu lực theo lịch tổ chức mới.</p>',
            })
            .catch((e) => logger.warn(`[NOTIFY_GUEST_EXPIRED_RESCHEDULE_ERR] ${e.message}`));
        }
      }

      // Sync parent reschedule requests when running against live PostgreSQL client
      const uniqueReqIds = [...new Set(expiredRows.map((r) => r.reschedule_request_id).filter(Boolean))];
      const syncClient = typeof db.getClient === 'function' ? await db.getClient() : null;
      if (syncClient) {
        try {
          await syncClient.query('BEGIN');
          for (const reqId of uniqueReqIds) {
            await this.syncRescheduleStatusInTx(syncClient, reqId, null, 'SYSTEM');
          }
          await syncClient.query('COMMIT');
        } catch (syncErr) {
          await syncClient.query('ROLLBACK').catch(() => {});
          logger.warn(`[SYNC_EXPIRED_RESCHEDULE_STATUS_ERR] ${syncErr.message}`);
        } finally {
          syncClient.release();
        }
      }
    }

    return { remindersSent, expiredCount };
  }
}

module.exports = new ReschedulingService();

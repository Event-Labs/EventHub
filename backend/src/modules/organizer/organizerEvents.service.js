const { clearCachePattern } = require('../../middlewares/cache.middleware');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const crypto = require('crypto');
const db = require('../../infrastructure/database/db.client');
const authRepository = require('../auth/auth.repository');
const authService = require('../auth/auth.service');
const organizerEventsRepository = require('./organizerEvents.repository');
const seatMapsRepository = require('./seatMaps.repository');
const eventsRepository = require('../events/events.repository');
const organizerPaymentsRepository = require('../organizer-payments/organizerPayments.repository');
const { acquireOrganizerPaymentConfigLock } = require('../organizer-payments/paymentSettingsLock.service');
const subscriptionGuard = require('../organizer-subscriptions/subscriptionGuard.service');
const { validateRefundRules } = require('../refunds/refundPolicyHelper');
const {
  classifyEventChanges,
  calculateMinQuota,
  appendAuditTrail,
  isSessionSalesBlocked,
} = require('../events/eventLifecycleHelper');
const aiImageReviewService = require('../ai/aiImageReview.service');
const logger = require('../../core/logger');
const notificationsService = require('../notifications/notifications.service');
const ollamaClient = require('../../infrastructure/ai/ollama.client');
const { escapeHtml, sanitizeRichHtml } = require('../../core/security/htmlSanitizer');
const {
  decryptIdentityNumber,
  decryptKycOcrData,
} = require('../../core/security/piiCrypto');
const {
  unwrapPrivateDocumentUrl,
  signDocumentUrlForView,
} = require('../uploads/uploads.service');

const ORGANIZER_PROFILE_OTP_KEY = 'organizer_profile_sensitive_otp';
const ORGANIZER_PROFILE_ACCESS_KEY = 'organizer_profile_sensitive_access';
const ORGANIZER_PROFILE_ACCESS_SECONDS = 10 * 60;
const SENSITIVE_PROFILE_FIELDS = [
  'tax_code',
  'legal_document_url',
  'business_license_url',
  'legal_representative_name',
  'legal_representative_position',
  'legal_representative_id_url',
  'authorization_letter_url',
  'individual_full_name',
  'individual_identity_number',
  'individual_id_front_url',
  'individual_id_back_url',
  'individual_selfie_url',
  'individual_tax_code',
  'kyc_ocr_data',
];

function redactSensitiveProfileFields(record) {
  if (!record) return record;
  const safe = { ...record };
  SENSITIVE_PROFILE_FIELDS.forEach((field) => {
    if (field in safe) safe[field] = null;
  });
  return safe;
}

function mapPermitFilesForView(permitFiles) {
  if (!Array.isArray(permitFiles)) return permitFiles;
  return permitFiles.map((item) => {
    if (!item) return item;
    if (typeof item === 'string') return signDocumentUrlForView(item);
    if (typeof item === 'object') {
      const signedUrl = item.url ? signDocumentUrlForView(item.url) : item.url;
      const signedSecure = item.secure_url ? signDocumentUrlForView(item.secure_url) : item.secure_url;
      return {
        ...item,
        ...(signedUrl !== undefined ? { url: signedUrl } : {}),
        ...(signedSecure !== undefined ? { secure_url: signedSecure } : {}),
      };
    }
    return item;
  });
}

function normalizePermitFilesForStorage(permitFiles) {
  if (!Array.isArray(permitFiles)) return permitFiles;
  return permitFiles.map((item) => {
    if (!item) return item;
    if (typeof item === 'string') return unwrapPrivateDocumentUrl(item);
    if (typeof item === 'object') {
      const cleanUrl = item.canonical_url
        ? unwrapPrivateDocumentUrl(item.canonical_url)
        : item.url
          ? unwrapPrivateDocumentUrl(item.url)
          : item.url;
      const { canonical_url: _dropCanonical, ...rest } = item;
      return {
        ...rest,
        ...(cleanUrl !== undefined ? { url: cleanUrl, secure_url: cleanUrl } : {}),
      };
    }
    return item;
  });
}

function signKycDocumentFields(record) {
  if (!record || typeof record !== 'object') return record;
  return {
    ...record,
    legal_document_url: signDocumentUrlForView(record.legal_document_url),
    business_license_url: signDocumentUrlForView(record.business_license_url),
    legal_representative_id_url: signDocumentUrlForView(record.legal_representative_id_url),
    authorization_letter_url: signDocumentUrlForView(record.authorization_letter_url),
    individual_id_front_url: signDocumentUrlForView(record.individual_id_front_url),
    individual_id_back_url: signDocumentUrlForView(record.individual_id_back_url),
    individual_selfie_url: signDocumentUrlForView(record.individual_selfie_url),
  };
}

function mapEvent(row) {
  if (!row) return null;
  const seatingRulesRaw =
    typeof row.seating_rules === 'string'
      ? JSON.parse(row.seating_rules)
      : row.seating_rules || {};

  const sessions = row.sessions || [];
  const firstSessionVenue = sessions.find((s) => s && s.venue)?.venue || null;
  const venueName =
    row.venue_name ||
    firstSessionVenue?.name ||
    (typeof row.venue === 'string' ? row.venue : row.venue?.name) ||
    null;
  const address =
    row.address ||
    row.address_line ||
    firstSessionVenue?.address_line ||
    null;
  const venue = row.venue || firstSessionVenue || null;

  const eventTicketTypes = (row.ticket_types || []).map((tt) => ({
    ...tt,
    price: Number(tt.price),
  }));

  const mappedSessions = sessions.map((s) => {
    const sName = s.session_name || s.name || '';
    const rawSTickets = (Array.isArray(s.ticket_types) && s.ticket_types.length > 0)
      ? s.ticket_types
      : eventTicketTypes.filter((tt) => String(tt.event_session_id) === String(s.id));
    const sTickets = rawSTickets.map((tt) => ({
      ...tt,
      price: Number(tt.price),
    }));
    return {
      ...s,
      name: sName,
      session_name: sName,
      ticket_types: sTickets,
    };
  });

  const refundPolicyRaw =
    typeof row.refund_policy === 'string'
      ? JSON.parse(row.refund_policy)
      : row.refund_policy || {};
  const signedPermitFiles = Array.isArray(refundPolicyRaw.permit_files)
    ? mapPermitFilesForView(refundPolicyRaw.permit_files)
    : refundPolicyRaw.permit_files;
  const signedPolicyFileUrl = refundPolicyRaw.policy_file_url
    ? signDocumentUrlForView(refundPolicyRaw.policy_file_url)
    : refundPolicyRaw.policy_file_url;
  const refundPolicy = {
    ...refundPolicyRaw,
    ...(signedPermitFiles !== undefined ? { permit_files: signedPermitFiles } : {}),
    ...(signedPolicyFileUrl !== undefined ? { policy_file_url: signedPolicyFileUrl } : {}),
  };

  return {
    ...row,
    venue_name: venueName,
    address,
    venue,
    tags: row.tags || [],
    seating_rules: {
      require_adjacent_seats: Boolean(seatingRulesRaw.require_adjacent_seats),
      require_same_row: Boolean(seatingRulesRaw.require_same_row),
      disallow_single_seat_left: Boolean(seatingRulesRaw.disallow_single_seat_left),
      max_tickets_per_order: Number.isInteger(Number(seatingRulesRaw.max_tickets_per_order)) && Number(seatingRulesRaw.max_tickets_per_order) > 0
        ? Number(seatingRulesRaw.max_tickets_per_order)
        : 10,
    },
    permits: Array.isArray(signedPermitFiles) ? signedPermitFiles : [],
    refund_policy: refundPolicy,
    sessions: mappedSessions,
    ticket_types: eventTicketTypes,
  };
}

function sanitizeEventPayload(payload) {
  const data = { ...payload };
  if (data.category_id === '') data.category_id = null;
  if (data.description !== undefined && data.description !== null) {
    data.description = sanitizeRichHtml(data.description);
  }
  if (data.seating_rules !== undefined) {
    const input =
      typeof data.seating_rules === 'string'
        ? JSON.parse(data.seating_rules)
        : data.seating_rules || {};
    data.seating_rules = {
      require_adjacent_seats: Boolean(input.require_adjacent_seats),
      require_same_row: Boolean(input.require_same_row),
      disallow_single_seat_left: Boolean(input.disallow_single_seat_left),
      max_tickets_per_order: Number.isInteger(Number(input.max_tickets_per_order)) && Number(input.max_tickets_per_order) > 0
        ? Math.min(Math.max(1, Number(input.max_tickets_per_order)), 100)
        : 10,
    };
  }
  if (data.require_attendee_info !== undefined) {
    data.require_attendee_info = Boolean(data.require_attendee_info);
  }
  if (data.refund_policy !== undefined) {
    const rawInput =
      typeof data.refund_policy === 'string'
        ? JSON.parse(data.refund_policy)
        : data.refund_policy || {};
    const input = Array.isArray(rawInput.permit_files)
      ? { ...rawInput, permit_files: normalizePermitFilesForStorage(rawInput.permit_files) }
      : rawInput;
    const allowRefund = Boolean(input.allow_refund);
    if (!allowRefund) {
      data.refund_policy = {
        ...input,
        allow_refund: false,
        refund_rules: [],
        refund_notes: typeof input.refund_notes === 'string' ? input.refund_notes.trim() : '',
      };
    } else {
      const validation = validateRefundRules(input.refund_rules);
      if (!validation.isValid) {
        throw new AppError(validation.error || 'Cấu hình quy tắc hoàn vé không hợp lệ', 400, ErrorCodes.INVALID_INPUT);
      }
      data.refund_policy = {
        ...input,
        allow_refund: true,
        refund_rules: validation.rules,
        refund_notes: typeof input.refund_notes === 'string' ? input.refund_notes.trim() : '',
      };
    }
  }
  return data;
}

function cleanOptionalText(value, maxLength) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.slice(0, maxLength);
}

function toVietnamDateString(dateInput) {
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
}

function assertValidSessionTimes(startTime, endTime, validatePast = true, checkinStartTime = null) {
  if (!startTime || !endTime) {
    throw new AppError('Thời gian bắt đầu và kết thúc là bắt buộc.', 400, ErrorCodes.INVALID_INPUT);
  }
  const startDate = new Date(startTime);
  const endDate = new Date(endTime);
  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    throw new AppError('Thời gian bắt đầu hoặc kết thúc không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
  }
  if (startDate >= endDate) {
    throw new AppError('Thời gian kết thúc phải diễn ra sau thời gian bắt đầu.', 400, ErrorCodes.INVALID_INPUT);
  }
  if (toVietnamDateString(startDate) !== toVietnamDateString(endDate)) {
    throw new AppError('Mỗi phiên sự kiện phải bắt đầu và kết thúc trong cùng một ngày.', 400, ErrorCodes.INVALID_INPUT);
  }
  if (validatePast && startDate.getTime() < Date.now() - 60000) {
    throw new AppError('Thời gian bắt đầu sự kiện không được ở trong quá khứ.', 400, ErrorCodes.INVALID_INPUT);
  }
  if (checkinStartTime) {
    const checkinDate = new Date(checkinStartTime);
    if (isNaN(checkinDate.getTime())) {
      throw new AppError('Thời gian check-in không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }
    if (validatePast && checkinDate.getTime() < Date.now() - 60000) {
      throw new AppError('Thời gian check-in không được ở trong quá khứ.', 400, ErrorCodes.INVALID_INPUT);
    }
    const checkinDay = toVietnamDateString(checkinDate);
    const startDay = toVietnamDateString(startDate);
    if (checkinDay > startDay) {
      throw new AppError('Ngày check-in không được sau ngày diễn ra sự kiện.', 400, ErrorCodes.INVALID_INPUT);
    }
    if (checkinDate.getTime() > startDate.getTime()) {
      throw new AppError('Thời gian check-in phải trước hoặc bằng thời gian bắt đầu sự kiện.', 400, ErrorCodes.INVALID_INPUT);
    }
  }
}

function assertValidDirectSaleTimes(directSaleStartTime, directSaleEndTime) {
  if (directSaleStartTime) {
    const dsStart = new Date(directSaleStartTime);
    if (isNaN(dsStart.getTime())) {
      throw new AppError('Thời gian bắt đầu bán vé trực tiếp không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }
  }
  if (directSaleEndTime) {
    const dsEnd = new Date(directSaleEndTime);
    if (isNaN(dsEnd.getTime())) {
      throw new AppError('Thời gian kết thúc bán vé trực tiếp không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }
  }
  if (directSaleStartTime && directSaleEndTime) {
    const dsStart = new Date(directSaleStartTime);
    const dsEnd = new Date(directSaleEndTime);
    if (dsEnd <= dsStart) {
      throw new AppError('Thời gian kết thúc bán vé trực tiếp phải diễn ra sau thời gian bắt đầu.', 400, ErrorCodes.INVALID_INPUT);
    }
  }
}

function assertNoOverlappingSessions(sessions) {
  if (!Array.isArray(sessions) || sessions.length <= 1) return;
  for (let i = 0; i < sessions.length; i++) {
    const sA = sessions[i];
    const startA = new Date(sA.start_time).getTime();
    const endA = new Date(sA.end_time).getTime();
    if (isNaN(startA) || isNaN(endA)) continue;

    for (let j = i + 1; j < sessions.length; j++) {
      const sB = sessions[j];
      const startB = new Date(sB.start_time).getTime();
      const endB = new Date(sB.end_time).getTime();
      if (isNaN(startB) || isNaN(endB)) continue;

      if (startA < endB && startB < endA) {
        const nameA = sA.session_name || `Phiên ${i + 1}`;
        const nameB = sB.session_name || `Phiên ${j + 1}`;
        throw new AppError(
          `Phiên "${nameA}" và phiên "${nameB}" bị trùng lặp thời gian. Các phiên sự kiện không được diễn ra đồng thời.`,
          400,
          ErrorCodes.INVALID_INPUT
        );
      }
    }
  }
}

const EDIT_LOCK_WINDOW_MS = 48 * 60 * 60 * 1000;
const SOLD_EVENT_CRITICAL_FIELDS = new Set([
  'start_time', 'end_time', 'seating_rules', 'require_attendee_info',
]);
const SOLD_TICKET_IMMUTABLE_FIELDS = new Set([
  'name', 'description', 'price', 'sale_start', 'sale_end', 'is_seated',
]);

function hasChanged(current, next) {
  if (next === undefined) return false;
  if (current instanceof Date || next instanceof Date) {
    return new Date(current).getTime() !== new Date(next).getTime();
  }
  const timestampPattern = /^\d{4}-\d{2}-\d{2}T/;
  if (timestampPattern.test(String(current || '')) && timestampPattern.test(String(next || ''))) {
    return new Date(current).getTime() !== new Date(next).getTime();
  }
  if (current && typeof current === 'object') return JSON.stringify(current) !== JSON.stringify(next);
  return String(current ?? '') !== String(next ?? '');
}

function buildEditPermissions(context, now = Date.now()) {
  const startAt = context?.start_time ? new Date(context.start_time).getTime() : null;
  const hoursUntilStart = startAt === null ? null : (startAt - now) / (60 * 60 * 1000);
  return {
    can_edit: true,
    is_time_locked: false,
    has_paid_tickets: false,
    paid_tickets: Number(context?.paid_tickets || 0),
    hours_until_start: hoursUntilStart,
    lock_window_hours: 0,
    event_status: context?.status || null,
  };
}

class OrganizerEventsService {
  async assertProfileTwoFactorEnabled(userId) {
    const user = await authRepository.findUserById(userId);
    if (!user) {
      throw new AppError('User not found', 404, ErrorCodes.AUTH_USER_NOT_FOUND);
    }
    if (!user.two_factor_enabled) {
      throw new AppError(
        'Two-factor authentication is required to view the organizer profile',
        403,
        ErrorCodes.TWO_FACTOR_REQUIRED,
      );
    }
    return user;
  }

  async hasSensitiveProfileAccess(userId, accessToken) {
    if (!accessToken) return null;
    const access = await authRepository.getOtpChallenge(ORGANIZER_PROFILE_ACCESS_KEY, accessToken);
    if (!access || access.userId !== userId || new Date(access.expiresAt).getTime() <= Date.now()) {
      return null;
    }
    return access;
  }

  async getOrganizerProfileForView(userId, accessToken) {
    if (accessToken) {
      await this.assertProfileTwoFactorEnabled(userId);
    }
    const profile = await this.getActiveOrganizerProfile(userId);
    const access = await this.hasSensitiveProfileAccess(userId, accessToken);
    const sensitiveAccess = {
      unlocked: Boolean(access),
      expires_at: access?.expiresAt || null,
    };

    if (access) return { ...profile, sensitive_access: sensitiveAccess };

    return {
      ...redactSensitiveProfileFields(profile),
      source_request: redactSensitiveProfileFields(profile.source_request),
      request_history: (profile.request_history || []).map(redactSensitiveProfileFields),
      sensitive_access: sensitiveAccess,
    };
  }

  async startSensitiveProfileAccess(userId) {
    const user = await this.assertProfileTwoFactorEnabled(userId);
    await this.getActiveOrganizerProfile(userId);
    return authService.createOtpChallenge(ORGANIZER_PROFILE_OTP_KEY, {
      userId,
      email: user.email,
      subject: 'Ma OTP xem ho so xac minh Organizer EventHub',
    });
  }

  async verifySensitiveProfileAccess(userId, challengeId, otp) {
    const user = await this.assertProfileTwoFactorEnabled(userId);
    const challenge = await authService.consumeOtpChallenge(ORGANIZER_PROFILE_OTP_KEY, challengeId, otp);
    if (challenge.userId !== userId) {
      throw new AppError('Ma OTP khong hop le', 403, ErrorCodes.AUTH_FORBIDDEN);
    }

    const accessToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ORGANIZER_PROFILE_ACCESS_SECONDS * 1000);
    await authRepository.saveOtpChallenge(ORGANIZER_PROFILE_ACCESS_KEY, accessToken, {
      userId,
      email: user.email,
      expiresAt: expiresAt.toISOString(),
    }, expiresAt);

    return { accessToken, expiresAt: expiresAt.toISOString() };
  }

  async getEditContext(eventId) {
    const context = await organizerEventsRepository.findEventEditContext(eventId);
    return { context, permissions: buildEditPermissions(context) };
  }

  assertNotTimeLocked(permissions) {
    // Edit restrictions removed for normal draft/published metadata: session reschedule locks are checked via assertSessionMutableForDirectEdit
  }

  async assertSessionMutableForDirectEdit(eventId, sessionId) {
    const { rows: [sessionRow] } = await db.query(
      `SELECT es.id, es.status,
              e.sales_blocks,
              EXISTS (
                SELECT 1
                FROM event_reschedule_session_items rsi
                WHERE rsi.event_session_id = es.id
                  AND rsi.is_active_lock = TRUE
              ) AS has_active_reschedule_lock
       FROM event_sessions es
       JOIN events e ON e.id = es.event_id
       WHERE es.id = $1 AND es.event_id = $2`,
      [sessionId, eventId],
    );
    if (!sessionRow) return;
    if (
      sessionRow.status === 'POSTPONED' ||
      sessionRow.has_active_reschedule_lock ||
      isSessionSalesBlocked(sessionRow.sales_blocks, sessionId)
    ) {
      throw new AppError(
        'Phiên sự kiện đang trong quá trình dời lịch hoặc khóa bán do dời lịch. Vui lòng quản lý thông qua quy trình Dời lịch sự kiện.',
        409,
        ErrorCodes.CONFLICT,
      );
    }
  }

  async getActiveOrganizerProfile(userId) {
    const rawOrganizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!rawOrganizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const organizer = signKycDocumentFields({
      ...rawOrganizer,
      individual_identity_number: rawOrganizer.individual_identity_number
        ? decryptIdentityNumber(rawOrganizer.individual_identity_number, [rawOrganizer.user_id, userId, 'kyc'])
        : rawOrganizer.individual_identity_number,
      kyc_ocr_data: rawOrganizer.kyc_ocr_data
        ? decryptKycOcrData(rawOrganizer.kyc_ocr_data, [rawOrganizer.user_id, userId, 'kyc'])
        : rawOrganizer.kyc_ocr_data,
    });
    const rawRequestHistory = await organizerEventsRepository.findProfileRequests(userId, organizer);
    const requestHistory = rawRequestHistory.map((r) =>
      signKycDocumentFields({
        ...r,
        individual_identity_number: r.individual_identity_number
          ? decryptIdentityNumber(r.individual_identity_number, [r.user_id, userId, 'kyc'])
          : r.individual_identity_number,
        kyc_ocr_data: r.kyc_ocr_data
          ? decryptKycOcrData(r.kyc_ocr_data, [r.user_id, userId, 'kyc'])
          : r.kyc_ocr_data,
      }),
    );
    const sourceRequest =
      [...requestHistory]
        .reverse()
        .find((request) => request.status === 'APPROVED') ||
      requestHistory[requestHistory.length - 1] ||
      null;

    return {
      ...organizer,
      source_request: sourceRequest,
      request_history: requestHistory,
    };
  }

  async updateActiveOrganizerProfile(userId, payload = {}, accessToken = null) {
    await this.assertProfileTwoFactorEnabled(userId);
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const updates = {
      description: cleanOptionalText(payload.description, 5000),
      website_url: cleanOptionalText(payload.website_url, 2000),
      social_url: cleanOptionalText(payload.social_url, 2000),
    };

    Object.keys(updates).forEach((key) => {
      if (updates[key] === undefined) {
        delete updates[key];
      }
    });

    if (!Object.keys(updates).length) {
      throw new AppError('No valid fields to update', 400, ErrorCodes.INVALID_INPUT);
    }

    await organizerEventsRepository.updateOrganizerProfileByUserId(userId, updates);
    return this.getOrganizerProfileForView(userId, accessToken);
  }

  async resolveOrganizerId(userId) {
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return organizer.id;
  }

  async assertOwnsEvent(organizerId, eventId) {
    const event = await organizerEventsRepository.findEventById(eventId, organizerId);
    if (!event) {
      throw new AppError('Event not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return event;
  }

  async assertVenueAccessible(organizerId, venueId) {
    if (!venueId) {
      throw new AppError('venue_id is required', 400, ErrorCodes.INVALID_INPUT);
    }
    const venue = await organizerEventsRepository.findVenueById(venueId, organizerId);
    if (!venue) {
      throw new AppError('Venue not found or not accessible', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return venue;
  }

  async resolveAccessibleSeatMap(organizerId, eventId, seatMapId) {
    const { rows } = await db.query(
      `SELECT sm.id, sm.event_id, sm.name, sm.venue_id, v.organizer_id AS venue_organizer_id
       FROM seat_maps sm
       LEFT JOIN venues v ON v.id = sm.venue_id AND v.deleted_at IS NULL
       WHERE sm.id = $1 AND sm.deleted_at IS NULL
       LIMIT 1`,
      [seatMapId],
    );
    const sm = rows[0];
    if (!sm) return null;

    const belongsToEvent = Boolean(sm.event_id && eventId && String(sm.event_id) === String(eventId));
    const isSharedTemplate = !sm.venue_organizer_id;
    const ownsVenue = Boolean(sm.venue_organizer_id && String(sm.venue_organizer_id) === String(organizerId));

    if (!belongsToEvent && !isSharedTemplate && !ownsVenue) {
      throw new AppError('Bạn không có quyền sử dụng sơ đồ ghế này.', 403, ErrorCodes.AUTH_FORBIDDEN);
    }
    return sm;
  }

  async assertNoVenueOrSeatMapConflict({ venueId, seatMapId = null, startTime, endTime, excludeEventId = null }) {
    if (!venueId || !startTime || !endTime) return;
    const conflict = await organizerEventsRepository.findSessionResourceConflict({
      venueId,
      seatMapId: seatMapId || null,
      startTime,
      endTime,
      excludeEventId,
    });
    if (!conflict) return;

    if (conflict.seat_map_conflict && seatMapId) {
      throw new AppError(
        `Sơ đồ ghế đang được sử dụng bởi sự kiện "${conflict.event_title}" trong khung giờ trùng lặp.`,
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    throw new AppError(
      `Địa điểm đang được sử dụng bởi sự kiện "${conflict.event_title}" trong khung giờ trùng lặp.`,
      400,
      ErrorCodes.INVALID_INPUT,
    );
  }

  async getOccupiedSlots(userId, excludeEventId = null) {
    const organizerId = await this.resolveOrganizerId(userId);
    return organizerEventsRepository.findOccupiedSessionSlots(organizerId, excludeEventId);
  }

  async getVenues(userId) {
    const organizerId = await this.resolveOrganizerId(userId);
    return organizerEventsRepository.findVenuesByOrganizer(organizerId);
  }

  async listEvents(userId) {
    const organizerId = await this.resolveOrganizerId(userId);
    const rows = await organizerEventsRepository.findEventsByOrganizer(organizerId);
    return rows.map(mapEvent);
  }

  async getEvent(userId, eventId) {
    const organizerId = await this.resolveOrganizerId(userId);
    const event = await this.assertOwnsEvent(organizerId, eventId);
    const mapped = mapEvent(event);
    const { permissions } = await this.getEditContext(eventId);
    mapped.edit_permissions = permissions;
    return mapped;
  }

  async createEvent(userId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    const data = sanitizeEventPayload(payload);

    if (!data.title?.trim()) {
      throw new AppError('Title is required', 400, ErrorCodes.INVALID_INPUT);
    }

    const event = await organizerEventsRepository.createEvent(organizerId, data);

    // Kích hoạt AI Review hình ảnh (Poster, Banner, HTML Description) bất đồng bộ
    aiImageReviewService.triggerAsyncImageReview(event.id, {
      title: event.title,
      category_id: event.category_id,
      thumbnail_url: event.thumbnail_url,
      banner_url: event.banner_url,
      description: event.description,
      short_description: event.short_description,
    });

    return mapEvent(event);
  }

  async updateEvent(userId, eventId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    const data = sanitizeEventPayload(payload);
    const currentEvent = await this.assertOwnsEvent(organizerId, eventId);

    // 1. Optimistic Locking (AC-UE-08, BR-UE-09)
    if (payload.version !== undefined && Number(payload.version) !== Number(currentEvent.version || 1)) {
      throw new AppError('Xung đột phiên bản khi cập nhật. Dữ liệu đã thay đổi bởi phiên làm việc khác.', 409, ErrorCodes.EVENT_VERSION_CONFLICT);
    }

    // 2. Lifecycle & Suspended checks (BR-UE-02, AC-HE-05)
    const isEnded = ['CANCELLED', 'ENDED', 'COMPLETED'].includes(currentEvent.status) ||
      (currentEvent.end_time && new Date(currentEvent.end_time) < new Date());
    if (isEnded) {
      throw new AppError('Sự kiện đã kết thúc hoặc đã hủy, không thể cập nhật.', 400, ErrorCodes.EVENT_INVALID_TRANSITION);
    }
    if (currentEvent.display_state === 'SUSPENDED_BY_ADMIN') {
      throw new AppError('Sự kiện đang bị đình chỉ bởi Quản trị viên, không thể chỉnh sửa.', 403, ErrorCodes.SUSPENDED_BY_ADMIN);
    }

    // 3 & 4. Classify changes if Event is PUBLISHED or APPROVED
    if (currentEvent.status === 'PUBLISHED' || currentEvent.status === 'APPROVED') {
      const finSummary = await organizerEventsRepository.getEventFinancialSummary(eventId);
      const hasFinancialOrders = Number(finSummary.paid_orders_count || 0) > 0 || Number(finSummary.issued_tickets_count || 0) > 0;
      const { changeClass, changes } = classifyEventChanges(currentEvent, data, { hasFinancialOrders });

      // Critical Change check (Section 4.5, AC-UE-04, AC-UE-10)
      if (changeClass === 'CRITICAL') {
        if (!payload.is_critical_change) {
          throw new AppError(
            'Sự kiện đã có người mua vé. Thay đổi ngày/giờ, địa điểm hoặc hình thức bắt buộc qua quy trình Critical Change.',
            400,
            ErrorCodes.CRITICAL_CHANGE_REQUIRED,
          );
        }
        if (!payload.commitment_accepted) {
          throw new AppError(
            'Ban tổ chức phải cam kết hoàn tiền trước khi gửi yêu cầu Critical Change.',
            400,
            ErrorCodes.REFUND_COMMITMENT_REQUIRED,
          );
        }
        if (currentEvent.pending_revision && currentEvent.pending_revision.status === 'SUBMITTED') {
          throw new AppError('Đã có một yêu cầu xét duyệt đang mở cho sự kiện này.', 400, ErrorCodes.REVISION_ALREADY_OPEN);
        }

        const revision = {
          id: crypto.randomUUID(),
          change_class: 'CRITICAL',
          status: 'SUBMITTED',
          payload_before: currentEvent,
          payload_after: data,
          diff: changes,
          proposed_changes: changes,
          reason: payload.reason || 'Critical Event Update',
          note: payload.note || '',
          commitment_accepted_at: new Date().toISOString(),
          commitment_accepted_by: userId,
          submitted_by: userId,
          submitted_at: new Date().toISOString(),
          sla_due_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        };

        const auditTrail = appendAuditTrail(currentEvent.audit_trail, {
          userId,
          role: 'ORGANIZER',
          action: 'SUBMIT_CRITICAL_CHANGE',
          reason: payload.reason,
          diff: changes,
        });

        await db.query(
          `UPDATE events SET pending_revision = $1::jsonb, audit_trail = $2::jsonb, version = version + 1, updated_at = NOW() WHERE id = $3`,
          [JSON.stringify(revision), JSON.stringify(auditTrail), eventId],
        );

        notificationsService.notifyAdmins({
          title: `Yêu cầu duyệt thay đổi sự kiện: "${currentEvent.title}"`,
          content: `Nhà tổ chức đã gửi yêu cầu xét duyệt thay đổi (${revision.change_class}) cho sự kiện "${currentEvent.title}". Vui lòng kiểm tra.`,
          type: 'EVENT',
          eventId,
          metadata: {
            event_id: eventId,
            revision_id: revision.id,
            action_url: `/admin/events/review/${eventId}`,
          },
        }).catch((err) => logger.warn(`[NOTIFY_ADMIN_REVISION_FAIL] ${err.message}`));

        return {
          ...mapEvent(currentEvent),
          pending_revision: revision,
          message: 'Yêu cầu Critical Change đã được gửi và đang chờ Quản trị viên xét duyệt.',
        };
      }

      // Revision check for published/approved events (Section 4.4, AC-UE-03)
      if (changeClass === 'MAJOR' || (changeClass === 'MINOR' && changes.length > 0)) {
        if (currentEvent.pending_revision && currentEvent.pending_revision.status === 'SUBMITTED') {
          throw new AppError('Đã có một Revision đang mở cho sự kiện này.', 400, ErrorCodes.REVISION_ALREADY_OPEN);
        }

        const revision = {
          id: crypto.randomUUID(),
          change_class: changeClass,
          status: 'SUBMITTED',
          payload_before: currentEvent,
          payload_after: data,
          diff: changes,
          proposed_changes: changes,
          reason: payload.reason || (changeClass === 'MAJOR' ? 'Major Event Update' : 'Event Content Update'),
          submitted_by: userId,
          submitted_at: new Date().toISOString(),
          sla_due_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        };

        const auditTrail = appendAuditTrail(currentEvent.audit_trail, {
          userId,
          role: 'ORGANIZER',
          action: 'SUBMIT_MAJOR_REVISION',
          reason: payload.reason,
          diff: changes,
        });

        await db.query(
          `UPDATE events SET pending_revision = $1::jsonb, audit_trail = $2::jsonb, version = version + 1, updated_at = NOW() WHERE id = $3`,
          [JSON.stringify(revision), JSON.stringify(auditTrail), eventId],
        );

        notificationsService.notifyAdmins({
          title: `Yêu cầu duyệt thay đổi sự kiện: "${currentEvent.title}"`,
          content: `Nhà tổ chức đã gửi yêu cầu xét duyệt thay đổi (${revision.change_class}) cho sự kiện "${currentEvent.title}". Vui lòng kiểm tra.`,
          type: 'EVENT',
          eventId,
          metadata: {
            event_id: eventId,
            revision_id: revision.id,
            action_url: `/admin/events/review/${eventId}`,
          },
        }).catch((err) => logger.warn(`[NOTIFY_ADMIN_REVISION_FAIL] ${err.message}`));

        return {
          ...mapEvent(currentEvent),
          pending_revision: revision,
          message: 'Thay đổi đã được gửi tới Quản trị viên xét duyệt. Bản sự kiện đang chạy được giữ nguyên.',
        };
      }

      // Minor Change - Quota check against min_quota (AC-UE-06)
      const commitmentStats = await organizerEventsRepository.getTicketTypeCommitmentStats(eventId);
      const statsMap = new Map(commitmentStats.map((cs) => [cs.ticket_type_id, cs]));
      if (Array.isArray(data.ticket_types)) {
        for (const tt of data.ticket_types) {
          if (tt.id && statsMap.has(tt.id) && tt.quantity !== undefined) {
            const stat = statsMap.get(tt.id);
            const minQuota = calculateMinQuota({
              validCount: stat.issued_tickets_count,
              activeHoldCount: stat.active_holds_count,
            });
            if (Number(tt.quantity) < minQuota) {
              const err = new AppError(
                `Số lượng vé mới không được nhỏ hơn số vé đã cam kết (${minQuota} vé).`,
                400,
                ErrorCodes.QUOTA_BELOW_COMMITTED,
              );
              err.min_quota = minQuota;
              throw err;
            }
          }
        }
      }
    }

    const eventFields = { version: Number(currentEvent.version || 1) + 1 };
    [
      'title',
      'category_id',
      'short_description',
      'description',
      'thumbnail_url',
      'banner_url',
      'visibility',
      'format',
      'tags',
      'seating_rules',
      'refund_policy',
      'additional_terms',
      'require_attendee_info',
      'start_time',
      'end_time',
    ].forEach((key) => {
      if (data[key] !== undefined) eventFields[key] = data[key];
    });

    if (Object.keys(eventFields).length) {
      await organizerEventsRepository.updateEvent(eventId, organizerId, eventFields);

      // Kích hoạt lại AI Review nếu có thay đổi ảnh, mô tả hoặc tiêu đề
      if (
        eventFields.thumbnail_url !== undefined ||
        eventFields.banner_url !== undefined ||
        eventFields.description !== undefined ||
        eventFields.short_description !== undefined ||
        eventFields.title !== undefined ||
        eventFields.category_id !== undefined
      ) {
        aiImageReviewService.triggerAsyncImageReview(eventId, {
          title: eventFields.title || currentEvent.title,
          category_id: eventFields.category_id !== undefined ? eventFields.category_id : currentEvent.category_id,
          category_name: eventFields.category_id === undefined ? currentEvent.category_name : undefined,
          thumbnail_url: eventFields.thumbnail_url !== undefined ? eventFields.thumbnail_url : currentEvent.thumbnail_url,
          banner_url: eventFields.banner_url !== undefined ? eventFields.banner_url : currentEvent.banner_url,
          description: eventFields.description !== undefined ? eventFields.description : currentEvent.description,
          short_description: eventFields.short_description !== undefined ? eventFields.short_description : currentEvent.short_description,
        });
      }
    }

    let latestSessions = currentEvent.sessions || [];

    if (Array.isArray(data.sessions)) {
      assertNoOverlappingSessions(data.sessions);
      const existingSessions = currentEvent.sessions || [];
      const existingSessionMap = new Map(existingSessions.map((s) => [s.id, s]));
      const payloadIds = new Set(data.sessions.filter((s) => s.id).map((s) => s.id));

      const sessionsToDelete = existingSessions.filter((session) => !payloadIds.has(session.id));
      if (sessionsToDelete.length) {
        await Promise.all(
          sessionsToDelete.map((session) => organizerEventsRepository.deleteSession(session.id, eventId)),
        );
      }

      // Cache bản sao sơ đồ ghế riêng cho sự kiện: các session trong cùng sự kiện dùng chung một bản sao (Requirement 1)
      const resolvedSeatMapCache = new Map();
      for (const session of data.sessions) {
        if (session.seat_map_id) {
          if (resolvedSeatMapCache.has(session.seat_map_id)) {
            session.seat_map_id = resolvedSeatMapCache.get(session.seat_map_id);
          } else {
            const sm = await this.resolveAccessibleSeatMap(organizerId, eventId, session.seat_map_id);
            if (sm) {
              if (sm.event_id && sm.event_id === eventId) {
                resolvedSeatMapCache.set(session.seat_map_id, session.seat_map_id);
              } else {
                const cloned = await seatMapsRepository.cloneSeatMap(session.seat_map_id, {
                  venueId: session.venue_id || sm.venue_id,
                  eventId,
                  name: `${currentEvent.title || 'Sự kiện'} - ${sm.name}`,
                });
                resolvedSeatMapCache.set(session.seat_map_id, cloned.newSeatMapId);
                session.seat_map_id = cloned.newSeatMapId;
              }
            }
          }
        }
      }

      const toTimeMs = (val) => (val ? new Date(val).getTime() : 0);
      const isSameText = (a, b) => String(a || '') === String(b || '');

      const sessionEntries = data.sessions.map((session) => {
        const existingSession = session.id ? existingSessionMap.get(session.id) || null : null;
        const isNewOrChangedStartTime =
          !existingSession ||
          toTimeMs(existingSession.start_time) !== toTimeMs(session.start_time) ||
          toTimeMs(existingSession.checkin_start_time) !== toTimeMs(session.checkin_start_time);

        assertValidSessionTimes(session.start_time, session.end_time, isNewOrChangedStartTime, session.checkin_start_time);
        assertValidDirectSaleTimes(session.direct_sale_start_time, session.direct_sale_end_time);

        if (!session.venue_id) {
          throw new AppError('venue_id is required', 400, ErrorCodes.INVALID_INPUT);
        }

        const hasChanged =
          !existingSession ||
          !isSameText(existingSession.session_name, session.session_name) ||
          toTimeMs(existingSession.start_time) !== toTimeMs(session.start_time) ||
          toTimeMs(existingSession.end_time) !== toTimeMs(session.end_time) ||
          !isSameText(existingSession.venue_id, session.venue_id) ||
          !isSameText(existingSession.seat_map_id, session.seat_map_id) ||
          toTimeMs(existingSession.checkin_start_time) !== toTimeMs(session.checkin_start_time) ||
          toTimeMs(existingSession.direct_sale_start_time) !== toTimeMs(session.direct_sale_start_time) ||
          toTimeMs(existingSession.direct_sale_end_time) !== toTimeMs(session.direct_sale_end_time);

        const needsSeatSync = Boolean(
          session.seat_map_id &&
          (!existingSession || !isSameText(existingSession.seat_map_id, session.seat_map_id)),
        );

        return { session, existingSession, hasChanged, needsSeatSync };
      });

      const uniqueVenueIds = [...new Set(data.sessions.map((s) => s.venue_id).filter(Boolean))];
      await Promise.all(uniqueVenueIds.map((venueId) => this.assertVenueAccessible(organizerId, venueId)));

      await Promise.all(
        sessionEntries
          .filter((entry) => entry.hasChanged)
          .map((entry) =>
            this.assertNoVenueOrSeatMapConflict({
              venueId: entry.session.venue_id,
              seatMapId: entry.session.seat_map_id || null,
              startTime: entry.session.start_time,
              endTime: entry.session.end_time,
              excludeEventId: eventId,
            }),
          ),
      );

      const savedSessions = await Promise.all(
        sessionEntries.map(async (entry) => {
          if (!entry.hasChanged) return entry.existingSession;
          const { session, existingSession } = entry;
          const sessionData = {
            session_name: session.session_name,
            start_time: session.start_time,
            end_time: session.end_time,
            venue_id: session.venue_id,
            seat_map_id: session.seat_map_id || null,
            checkin_start_time: session.checkin_start_time || null,
            direct_sale_start_time: session.direct_sale_start_time || null,
            direct_sale_end_time: session.direct_sale_end_time || null,
          };

          if (existingSession) {
            return organizerEventsRepository.updateSession(session.id, eventId, sessionData);
          }
          return organizerEventsRepository.createSession(eventId, sessionData);
        }),
      );

      // Tự động khởi tạo session_seats cho session mới/cập nhật sơ đồ (Requirement 2)
      const seatSyncIds = savedSessions
        .filter((saved, idx) => saved?.id && saved.seat_map_id && sessionEntries[idx].needsSeatSync)
        .map((saved) => saved.id);
      if (seatSyncIds.length) {
        await Promise.all(seatSyncIds.map((id) => eventsRepository.ensureSessionSeats(id)));
      }

      if (sessionsToDelete.length > 0 || sessionEntries.some((entry) => entry.hasChanged)) {
        await organizerEventsRepository.syncEventTimesFromSessions(eventId);
      }
      latestSessions = savedSessions.filter(Boolean);
    }

    if (Array.isArray(data.ticket_types)) {
      const sessionIdSet = new Set(latestSessions.map((s) => String(s.id)));
      const existingTickets = (currentEvent.ticket_types || []).filter((tt) =>
        sessionIdSet.has(String(tt.event_session_id)),
      );
      const existingTicketKeySet = new Set(
        existingTickets.map((tt) => `${tt.event_session_id}:${tt.id}`),
      );
      const payloadIds = new Set(data.ticket_types.filter((tt) => tt.id).map((tt) => tt.id));

      const ticketTasks = data.ticket_types.map((tt) => {
        const sessionId = tt.event_session_id || tt.session_id;
        if (!sessionId || !sessionIdSet.has(String(sessionId))) {
          throw new AppError('Invalid session for ticket type', 400, ErrorCodes.INVALID_INPUT);
        }

        if (!tt.name?.trim()) {
          throw new AppError('Ticket type name is required', 400, ErrorCodes.INVALID_INPUT);
        }
        if (tt.price === undefined || Number(tt.price) < 0) {
          throw new AppError('Ticket price must be >= 0', 400, ErrorCodes.INVALID_INPUT);
        }
        if (!tt.quantity || Number(tt.quantity) <= 0) {
          throw new AppError('Ticket quantity must be > 0', 400, ErrorCodes.INVALID_INPUT);
        }

        return {
          id: tt.id,
          sessionId,
          ttData: {
            name: tt.name,
            description: tt.description,
            price: tt.price,
            quantity: tt.quantity,
            max_per_order: tt.max_per_order,
            sale_start: tt.sale_start,
            sale_end: tt.sale_end,
            is_seated: tt.is_seated,
          },
        };
      });

      const ticketsToDelete = existingTickets.filter((existing) => !payloadIds.has(existing.id));
      if (ticketsToDelete.length) {
        await Promise.all(
          ticketsToDelete.map((existing) =>
            organizerEventsRepository.deleteTicketType(existing.id, existing.event_session_id),
          ),
        );
      }

      if (ticketTasks.length) {
        await Promise.all(
          ticketTasks.map(({ id, sessionId, ttData }) => {
            if (id && existingTicketKeySet.has(`${sessionId}:${id}`)) {
              return organizerEventsRepository.updateTicketType(id, sessionId, ttData);
            }
            return organizerEventsRepository.createTicketType(sessionId, ttData);
          }),
        );
      }
    }

    return mapEvent(await organizerEventsRepository.findEventById(eventId, organizerId));
  }

  async submitEvent(userId, eventId) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);

    const fullEvent = await organizerEventsRepository.findEventById(eventId, organizerId);
    if (!fullEvent.sessions?.length) {
      throw new AppError('Event must have at least one session before submit', 400, ErrorCodes.INVALID_INPUT);
    }
    if (!fullEvent.ticket_types?.length) {
      throw new AppError('Event must have at least one ticket type before submit', 400, ErrorCodes.INVALID_INPUT);
    }

    for (const session of fullEvent.sessions) {
      await this.assertNoVenueOrSeatMapConflict({
        venueId: session.venue_id,
        seatMapId: session.seat_map_id || null,
        startTime: session.start_time,
        endTime: session.end_time,
        excludeEventId: eventId,
      });
    }

    // Business Rule: Thời điểm nộp duyệt sự kiện phải cách thời điểm bắt đầu sự kiện tối thiểu 72 giờ (Lead Time >= 72h)
    const validSessionStarts = (fullEvent.sessions || [])
      .map((s) => new Date(s.start_time).getTime())
      .filter((time) => !Number.isNaN(time));

    if (validSessionStarts.length > 0) {
      const earliestStart = Math.min(...validSessionStarts);
      const leadTimeMs = earliestStart - Date.now();
      const requiredLeadTimeMs = 72 * 60 * 60 * 1000;

      if (leadTimeMs < requiredLeadTimeMs) {
        const hoursLeft = Math.max(0, Math.round((leadTimeMs / (60 * 60 * 1000)) * 10) / 10);
        throw new AppError(
          `Sự kiện phải được nộp duyệt trước thời điểm bắt đầu tối thiểu 72 giờ (hiện tại còn ${hoursLeft} giờ). Vui lòng điều chỉnh lịch trình sự kiện để đảm bảo thời gian xét duyệt.`,
          400,
          'EVENT_SUBMIT_LEAD_TIME_INSUFFICIENT',
          { lead_time_hours: hoursLeft, required_hours: 72 }
        );
      }
    }

    await subscriptionGuard.assertEventSubmitAllowed(organizerId, eventId);

    const hasPaidTickets = fullEvent.ticket_types.some((tt) => Number(tt.price) > 0);
    let event;
    if (hasPaidTickets) {
      const lockClient = await db.getClient();
      try {
        await lockClient.query('BEGIN');
        await acquireOrganizerPaymentConfigLock(lockClient, organizerId);
        const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId, lockClient);
        if (!channel || channel.status !== 'ACTIVE') {
          throw new AppError(
            channel?.status === 'FROZEN'
              ? 'Kênh thanh toán của bạn đang tạm khóa khẩn cấp. Vui lòng mở khóa hoặc xoay vòng khóa trước khi gửi duyệt sự kiện có phí.'
              : 'Bạn cần cấu hình kênh thanh toán PayOS trước khi mở bán vé cho sự kiện này.',
            400,
            channel?.status === 'FROZEN' ? 'PAYMENT_CHANNEL_FROZEN' : 'PAYOS_NOT_CONFIGURED'
          );
        }
        event = await organizerEventsRepository.submitEvent(eventId, organizerId, lockClient);
        await lockClient.query('COMMIT');
      } catch (err) {
        await lockClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        lockClient.release();
      }
    } else {
      event = await organizerEventsRepository.submitEvent(eventId, organizerId);
    }

    if (!event) {
      throw new AppError('Event cannot be submitted', 400, ErrorCodes.INVALID_INPUT);
    }

    // Kích hoạt AI Image Review khi submit sự kiện
    aiImageReviewService.triggerAsyncImageReview(eventId, {
      title: fullEvent.title,
      category_id: fullEvent.category_id,
      category_name: fullEvent.category_name,
      thumbnail_url: fullEvent.thumbnail_url,
      banner_url: fullEvent.banner_url,
      description: fullEvent.description,
      short_description: fullEvent.short_description,
    });

    // Kích hoạt AI Auto-Review & Auto-Decision pipeline (chạy nền bất đồng bộ)
    setTimeout(() => {
      try {
        const eventsAdminService = require('../admin/events.service');
        eventsAdminService.processAutoReviewForEvent(eventId).catch((err) => {
          // eslint-disable-next-line no-console
          console.warn(`[submitEvent] Auto-review background job failed for event ${eventId}: ${err.message}`);
        });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(`[submitEvent] Failed to initialize auto-review for event ${eventId}: ${err.message}`);
      }
    }, 1000);

    // Gửi thông báo cho Admin có sự kiện mới nộp duyệt
    notificationsService.notifyAdmins({
      title: `Yêu cầu duyệt sự kiện: "${fullEvent.title}"`,
      content: `Nhà tổ chức đã gửi yêu cầu phê duyệt cho sự kiện "${fullEvent.title}". Vui lòng kiểm tra và xét duyệt nội dung.`,
      type: 'EVENT',
      eventId,
      metadata: {
        event_id: eventId,
        action_url: `/admin/events/review/${eventId}`,
      },
    }).catch((err) => logger.warn(`[NOTIFY_ADMIN_SUBMIT_EVENT_FAIL] ${err.message}`));

    // Gửi thông báo xác nhận cho Organizer
    notificationsService.notifyOrganizer(userId, {
      title: `Sự kiện "${fullEvent.title}" đã gửi phê duyệt`,
      content: `Sự kiện "${fullEvent.title}" của bạn đã được gửi tới Ban Quản Trị. Hệ thống sẽ phản hồi kết quả xét duyệt sớm nhất.`,
      type: 'EVENT',
      eventId,
      metadata: {
        event_id: eventId,
        action_url: `/organizer/events/${eventId}`,
      },
    }).catch((err) => logger.warn(`[NOTIFY_ORGANIZER_SUBMIT_EVENT_FAIL] ${err.message}`));

    return mapEvent(event);
  }

  async publishEvent(userId, eventId) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);
    await subscriptionGuard.assertPublishAllowed(organizerId);

    // Chỉ có thể publish khi Admin đã duyệt (status = COMPLETED, approval_status = APPROVED)
    const fullEvent = await organizerEventsRepository.findEventById(eventId, organizerId);
    if (fullEvent.status !== 'COMPLETED' || fullEvent.approval_status !== 'APPROVED') {
      throw new AppError(
        'Sự kiện chưa được Admin phê duyệt. Vui lòng chờ Admin duyệt trước khi xuất bản.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const hasPaidTickets = (fullEvent.ticket_types || []).some((tt) => Number(tt.price) > 0);
    let event;
    if (hasPaidTickets) {
      const lockClient = await db.getClient();
      try {
        await lockClient.query('BEGIN');
        await acquireOrganizerPaymentConfigLock(lockClient, organizerId);
        const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId, lockClient);
        if (!channel || channel.status !== 'ACTIVE') {
          throw new AppError(
            channel?.status === 'FROZEN'
              ? 'Kênh thanh toán PayOS đang tạm khóa khẩn cấp. Vui lòng mở khóa trước khi xuất bản sự kiện có bán vé.'
              : 'Bạn cần kích hoạt kênh thanh toán PayOS hợp lệ trước khi xuất bản sự kiện có bán vé.',
            400,
            channel?.status === 'FROZEN' ? 'PAYMENT_CHANNEL_FROZEN' : 'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
          );
        }
        event = await organizerEventsRepository.publishEvent(eventId, organizerId, lockClient);
        await lockClient.query('COMMIT');
      } catch (err) {
        await lockClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        lockClient.release();
      }
    } else {
      event = await organizerEventsRepository.publishEvent(eventId, organizerId);
    }
    if (!event) {
      throw new AppError('Không thể xuất bản sự kiện này', 400, ErrorCodes.INVALID_INPUT);
    }
    await clearCachePattern();
    return mapEvent(event);
  }

  async cancelEvent(userId, eventId) {
    const organizerId = await this.resolveOrganizerId(userId);
    const currentEvent = await this.assertOwnsEvent(organizerId, eventId);

    // Chỉ cho phép hủy event đang PUBLISHED hoặc COMPLETED (đã duyệt chưa public)
    if (!['PUBLISHED', 'COMPLETED'].includes(currentEvent.status)) {
      throw new AppError(
        `Không thể hủy sự kiện ở trạng thái "${currentEvent.status}". Chỉ có thể hủy sự kiện đang xuất bản hoặc đã được duyệt.`,
        400,
        ErrorCodes.EVENT_NOT_CANCELLABLE,
      );
    }

    // Kiểm tra xem có đơn hàng đã thanh toán không
    const paidOrderCount = await organizerEventsRepository.countPaidOrders(eventId);
    if (paidOrderCount > 0) {
      throw new AppError(
        `Không thể hủy sự kiện này vì đã có ${paidOrderCount} đơn hàng được thanh toán. Vui lòng liên hệ hỗ trợ để xử lý hoàn tiền trước khi hủy.`,
        400,
        ErrorCodes.EVENT_HAS_PAID_ORDERS,
      );
    }

    const event = await organizerEventsRepository.cancelEvent(eventId, organizerId);
    if (!event) {
      throw new AppError('Không thể hủy sự kiện này', 400, ErrorCodes.EVENT_NOT_CANCELLABLE);
    }
    return mapEvent(event);
  }

  async deleteDraftEvent(userId, eventId) {
    const organizerId = await this.resolveOrganizerId(userId);
    const event = await organizerEventsRepository.findEventById(eventId, organizerId);
    if (!event) {
      throw new AppError('Không tìm thấy sự kiện', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (event.status !== 'DRAFT') {
      throw new AppError('Chỉ có thể xóa sự kiện ở trạng thái bản nháp.', 400, ErrorCodes.INVALID_INPUT);
    }

    const deleted = await organizerEventsRepository.deleteDraftEvent(eventId, organizerId);
    if (!deleted) {
      throw new AppError('Không thể xóa bản nháp sự kiện này', 400, ErrorCodes.INVALID_INPUT);
    }
    return deleted;
  }

  async addSession(userId, eventId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);
    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);

    if (!payload.venue_id || !payload.start_time || !payload.end_time) {
      throw new AppError('venue_id, start_time and end_time are required', 400, ErrorCodes.INVALID_INPUT);
    }

    if (payload.seat_map_id) {
      const sm = await this.resolveAccessibleSeatMap(organizerId, eventId, payload.seat_map_id);
      if (sm && sm.event_id !== eventId) {
        const currentEvent = await organizerEventsRepository.findEventById(eventId, organizerId);
        const cloned = await seatMapsRepository.cloneSeatMap(payload.seat_map_id, {
          venueId: payload.venue_id || sm.venue_id,
          eventId,
          name: `${currentEvent?.title || 'Sự kiện'} - ${sm.name}`,
        });
        payload.seat_map_id = cloned.newSeatMapId;
      }
    }

    assertValidSessionTimes(payload.start_time, payload.end_time, true, payload.checkin_start_time);
    await this.assertVenueAccessible(organizerId, payload.venue_id);
    await this.assertNoVenueOrSeatMapConflict({
      venueId: payload.venue_id,
      seatMapId: payload.seat_map_id || null,
      startTime: payload.start_time,
      endTime: payload.end_time,
      excludeEventId: eventId,
    });

    const session = await organizerEventsRepository.createSession(eventId, payload);
    if (session?.id && session.seat_map_id) {
      await eventsRepository.ensureSessionSeats(session.id);
    }
    await organizerEventsRepository.syncEventTimesFromSessions(eventId);
    return session;
  }

  async updateSession(userId, eventId, sessionId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);

    const session = await organizerEventsRepository.findSession(eventId, sessionId);
    if (!session) {
      throw new AppError('Session not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    if (payload.seat_map_id) {
      const sm = await this.resolveAccessibleSeatMap(organizerId, eventId, payload.seat_map_id);
      if (sm && sm.event_id !== eventId) {
        const currentEvent = await organizerEventsRepository.findEventById(eventId, organizerId);
        const cloned = await seatMapsRepository.cloneSeatMap(payload.seat_map_id, {
          venueId: payload.venue_id || sm.venue_id,
          eventId,
          name: `${currentEvent?.title || 'Sự kiện'} - ${sm.name}`,
        });
        payload.seat_map_id = cloned.newSeatMapId;
      }
    }

    if (payload.venue_id) {
      await this.assertVenueAccessible(organizerId, payload.venue_id);
    }
    if (payload.start_time || payload.end_time || payload.checkin_start_time !== undefined) {
      const startTime = payload.start_time || session.start_time;
      const endTime = payload.end_time || session.end_time;
      const checkinTime = payload.checkin_start_time !== undefined ? payload.checkin_start_time : session.checkin_start_time;
      const isChanged = Boolean(
        (payload.start_time &&
          new Date(payload.start_time).getTime() !== new Date(session.start_time).getTime()) ||
        (payload.checkin_start_time !== undefined &&
          new Date(payload.checkin_start_time || 0).getTime() !== new Date(session.checkin_start_time || 0).getTime()),
      );
      assertValidSessionTimes(startTime, endTime, isChanged, checkinTime);
    }

    const effectiveVenueId = payload.venue_id || session.venue_id;
    const effectiveSeatMapId = payload.seat_map_id !== undefined ? payload.seat_map_id : session.seat_map_id;
    const effectiveStartTime = payload.start_time || session.start_time;
    const effectiveEndTime = payload.end_time || session.end_time;
    await this.assertNoVenueOrSeatMapConflict({
      venueId: effectiveVenueId,
      seatMapId: effectiveSeatMapId || null,
      startTime: effectiveStartTime,
      endTime: effectiveEndTime,
      excludeEventId: eventId,
    });

    const updated = await organizerEventsRepository.updateSession(sessionId, eventId, payload);
    if (updated?.id && updated.seat_map_id) {
      await eventsRepository.ensureSessionSeats(sessionId);
    }
    await organizerEventsRepository.syncEventTimesFromSessions(eventId);
    return updated;
  }

  async deleteSession(userId, eventId, sessionId) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);
    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    const deleted = await organizerEventsRepository.deleteSession(sessionId, eventId);
    if (!deleted) {
      throw new AppError('Session not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    await organizerEventsRepository.syncEventTimesFromSessions(eventId);
    return { deleted: true };
  }

  async addTicketType(userId, eventId, sessionId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);
    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    const session = await organizerEventsRepository.findSession(eventId, sessionId);
    if (!session) {
      throw new AppError('Session not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (!payload.name?.trim() || payload.price === undefined || !payload.quantity) {
      throw new AppError('name, price and quantity are required', 400, ErrorCodes.INVALID_INPUT);
    }
    if (Number(payload.price) < 0) {
      throw new AppError('Ticket price must be >= 0', 400, ErrorCodes.INVALID_INPUT);
    }
    if (Number(payload.quantity) <= 0) {
      throw new AppError('Ticket quantity must be > 0', 400, ErrorCodes.INVALID_INPUT);
    }
    if (Number(payload.price) > 0) {
      const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
      if (!channel || channel.status !== 'ACTIVE') {
        throw new AppError(
          'Bạn cần kích hoạt kênh thanh toán PayOS hợp lệ trước khi tạo loại vé có phí.',
          400,
          'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
        );
      }
    }

    return organizerEventsRepository.createTicketType(sessionId, payload);
  }

  async updateTicketType(userId, eventId, sessionId, ticketTypeId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);

    const ticketType = await organizerEventsRepository.findTicketType(sessionId, ticketTypeId);
    if (!ticketType) {
      throw new AppError('Ticket type not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    if (payload?.price !== undefined && Number(payload.price) > 0) {
      const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
      if (!channel || channel.status !== 'ACTIVE') {
        throw new AppError(
          'Bạn cần kích hoạt kênh thanh toán PayOS hợp lệ trước khi đặt giá vé có phí.',
          400,
          'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
        );
      }
    }

    const updated = await organizerEventsRepository.updateTicketType(ticketTypeId, sessionId, payload);
    return updated;
  }

  async deleteTicketType(userId, eventId, sessionId, ticketTypeId) {
    const organizerId = await this.resolveOrganizerId(userId);
    await this.assertOwnsEvent(organizerId, eventId);
    const { permissions } = await this.getEditContext(eventId);
    this.assertNotTimeLocked(permissions);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    const deleted = await organizerEventsRepository.deleteTicketType(ticketTypeId, sessionId);
    if (!deleted) {
      throw new AppError('Ticket type not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return { deleted: true };
  }

  async assignZoneTicketTypes(userId, eventId, sessionId, payload) {
    const organizerId = await this.resolveOrganizerId(userId);
    const event = await this.assertOwnsEvent(organizerId, eventId);
    await this.assertSessionMutableForDirectEdit(eventId, sessionId);

    const session = (event.sessions || []).find((s) => String(s.id) === String(sessionId));
    if (!session) {
      throw new AppError('Session not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (!session.seat_map_id) {
      throw new AppError('Session has no seat map assigned', 400, ErrorCodes.INVALID_INPUT);
    }

    const assignments = Array.isArray(payload) ? payload : (payload?.assignments || []);
    const disabledSeatIds = payload && !Array.isArray(payload)
      ? (Array.isArray(payload.disabled_seat_ids) ? payload.disabled_seat_ids : (Array.isArray(payload.disabledSeatIds) ? payload.disabledSeatIds : null))
      : null;

    if (!Array.isArray(assignments)) {
      throw new AppError('Zone assignments must be an array', 400, ErrorCodes.INVALID_INPUT);
    }
    if (!assignments.length && !disabledSeatIds) {
      throw new AppError('Zone assignments are required', 400, ErrorCodes.INVALID_INPUT);
    }

    const validTicketTypeIds = new Set(
      (event.ticket_types || [])
        .filter((tt) => String(tt.event_session_id) === String(sessionId))
        .map((tt) => String(tt.id)),
    );

    for (const item of assignments) {
      if (!item.zone_id || !item.ticket_type_id) {
        throw new AppError('Each assignment needs zone_id and ticket_type_id', 400, ErrorCodes.INVALID_INPUT);
      }
      if (!validTicketTypeIds.has(String(item.ticket_type_id))) {
        throw new AppError('Invalid ticket type for session', 400, ErrorCodes.INVALID_INPUT);
      }
    }

    await organizerEventsRepository.assignZonesToTicketTypes(sessionId, assignments, disabledSeatIds);
    return { assigned: assignments.length, disabled_seats: disabledSeatIds ? disabledSeatIds.length : undefined };
  }

  async getLatestAiContentGeneration(userId, _eventId) {
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 403, ErrorCodes.AUTH_FORBIDDEN);
    }
    return null;
  }

  async generateAiEventContent(userId, payload = {}) {
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 403, ErrorCodes.AUTH_FORBIDDEN);
    }
    await subscriptionGuard.assertAiEventCreationAllowed(organizer.id);

    const {
      topic = '',
      category_name = '',
      target_audience = '',
      key_highlights = '',
      tone = 'Chuyên nghiệp',
      event_id = null,
    } = payload;

    if (!topic || !topic.trim()) {
      throw new AppError('Chủ đề hoặc tên ý tưởng sự kiện là bắt buộc', 400, ErrorCodes.INVALID_INPUT);
    }

    const cleanTopic = topic.trim();
    const audienceText = target_audience?.trim()
      ? `dành riêng cho ${target_audience.trim()}`
      : 'dành cho tất cả khách tham dự quan tâm';
    const highlightText = key_highlights?.trim() ? ` Điểm nhấn: ${key_highlights.trim()}.` : '';

    let generatedContent = null;

    try {
      const prompt = `Bạn là Trợ lý AI chuyên sáng tạo nội dung sự kiện chuyên nghiệp cho nền tảng EventHub.
Hãy tạo nội dung sự kiện hấp dẫn dựa trên các thông tin sau:
- Chủ đề / Ý tưởng: "${cleanTopic}"
- Danh mục: "${category_name || 'Sự kiện văn hóa / giải trí'}"
- Đối tượng khán giả mục tiêu: "${target_audience || 'Khách tham gia quan tâm'}"
- Điểm nhấn đặc sắc: "${key_highlights || 'Hoạt động trải nghiệm độc đáo'}"
- Phong cách ngôn từ (Tone): "${tone || 'Chuyên nghiệp'}"

QUY TẮC BẮT BUỘC:
1. "suggested_titles": Mảng gồm 3 tiêu đề sáng tạo, hấp dẫn, không trùng lặp, viết hoa chữ cái đầu.
2. "short_description": Câu tóm tắt thật lôi cuốn, súc tích DƯỚI 140 KÝ TỰ (tối đa 150 ký tự).
3. "content_html": Nội dung mô tả chi tiết chuẩn HTML (sử dụng <h3>, <p>, <strong>, <ul>, <li>). Bao gồm: Giới thiệu sự kiện, Lịch trình & Hoạt động nổi bật, Lưu ý tham dự.
4. "tags": Mảng từ 3-5 từ khóa liên quan.
5. Xuất ra DUY NHẤT một khối JSON hợp lệ theo cấu trúc mẫu:
{
  "suggested_titles": ["Tiêu đề 1", "Tiêu đề 2", "Tiêu đề 3"],
  "selected_title": "Tiêu đề 1",
  "short_description": "Tóm tắt dưới 140 ký tự",
  "content_html": "<p>...</p>",
  "tags": ["Tag1", "Tag2"]
}`;

      const raw = await Promise.race([
        ollamaClient.generate(prompt, {
          model: process.env.OLLAMA_EXTRACTION_MODEL || 'qwen3-eventhub-Q4_K_M.gguf',
          format: 'json',
          think: false,
          temperature: 0.3,
          max_tokens: 2000,
          num_ctx: 4096,
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('AI generation timeout')), 120000)
        ),
      ]);

      const parsed = ollamaClient.extractJSON(raw);
      if (parsed && Array.isArray(parsed.suggested_titles) && parsed.suggested_titles.length > 0) {
        generatedContent = {
          suggested_titles: parsed.suggested_titles.slice(0, 5),
          selected_title: parsed.selected_title || parsed.suggested_titles[0],
          short_description: (parsed.short_description || '').slice(0, 150),
          content_html: sanitizeRichHtml(parsed.content_html || ''),
          tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6) : ['EventHub', cleanTopic],
        };
      }
    } catch (aiErr) {
      logger.warn(`[OrganizerEventsService] Gọi AI tạo nội dung thất bại: ${aiErr.message}. Sử dụng bộ sinh dự phòng.`);
    }

    if (!generatedContent) {
      const suggested_titles = [
        `${cleanTopic}: Khám Phá & Đột Phá 2026`,
        `Hội Tụ Đam Mê - ${cleanTopic}`,
        `Đại Hội ${cleanTopic} & Trải Nghiệm Đỉnh Cao`,
      ];

      const short_description = `Chào mừng bạn đến với ${cleanTopic} ${audienceText}.${highlightText}`.slice(0, 150);
      const safeTopicHtml = escapeHtml(cleanTopic);
      const safeAudienceHtml = escapeHtml(audienceText);
      const safeHighlightsHtml = escapeHtml(key_highlights || 'Các chuyên gia, nghệ sĩ và diễn giả có tầm ảnh hưởng.');

      const content_html = sanitizeRichHtml(`<p><strong>Chào mừng bạn đến với sự kiện ${safeTopicHtml}!</strong></p>
<p>Sự kiện mang đến không gian trải nghiệm đẳng cấp ${safeAudienceHtml}. Đây là cơ hội tuyệt vời để giao lưu, học hỏi và kết nối những giá trị mới.</p>
<br/>
<p><strong>🌟 Hoạt động và Điểm nhấn nổi bật:</strong></p>
<ul>
  <li><strong>Chương trình chính:</strong> Trình diễn, chia sẻ kiến thức chuyên sâu và giao lưu trực tiếp.</li>
  <li><strong>Khách mời đặc biệt:</strong> ${safeHighlightsHtml}</li>
  <li><strong>Trải nghiệm độc quyền:</strong> Khu vực tương tác, nhận quà lưu niệm và networking dành riêng cho người tham gia.</li>
</ul>
<br/>
<p><strong>📋 Thông tin quan trọng:</strong></p>
<ul>
  <li>Vui lòng mang theo mã vé QR khi đến cổng check-in.</li>
  <li>Tuân thủ quy định và hướng dẫn của Ban tổ chức trong suốt thời gian diễn ra sự kiện.</li>
</ul>`);

      const words = cleanTopic.split(/\s+/).filter((w) => w.length > 2);
      const tags = Array.from(
        new Set([category_name || 'Sự kiện', 'EventHub', '2026', ...words.slice(0, 3)]),
      ).filter(Boolean);

      generatedContent = {
        suggested_titles,
        selected_title: suggested_titles[0],
        short_description,
        content_html,
        tags,
      };
    }

    const promptData = {
      topic: cleanTopic,
      category_name,
      target_audience,
      key_highlights,
      tone,
    };

    return {
      organizer_id: organizer.id,
      event_id: event_id || null,
      prompt_data: promptData,
      generated_content: generatedContent,
    };
  }
}

module.exports = new OrganizerEventsService();



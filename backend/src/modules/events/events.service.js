function cleanHtmlSpaces(str) {
  if (!str || typeof str !== 'string') return str;
  return str.replace(/&nbsp;/gi, ' ').replace(/\u00A0/g, ' ');
}

const eventLifecycleHelper = require('./eventLifecycleHelper');
const eventsRepository = require('./events.repository');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const { normalizeRules, validateSelectedSeats } = require('./seatingRules');
const { clearCachePattern } = require('../../middlewares/cache.middleware');
const logger = require('../../core/logger');
const riskScoringService = require('../../core/security/riskScoring.service');
const { logSecurityEvent, SecurityActions } = require('../../core/security/securityLogger');

function toNumber(value) {
  if (value === null || value === undefined) return null;
  return Number(value);
}

function formatVenue(row) {
  return [row.venue_name, row.address_line, row.district, row.city]
    .filter(Boolean)
    .join(', ');
}

function mapCard(row) {
  const minPrice = toNumber(row.min_price);
  const maxPrice = toNumber(row.max_price);

  const salesBlocks = Array.isArray(row.sales_blocks) ? row.sales_blocks : [];
  const activeEventBlock = salesBlocks.find(
    (b) => !b.released_at && !eventLifecycleHelper.isScopedSalesBlock(b)
  );
  const isPaused = Boolean(activeEventBlock);

  const SYSTEM_CODES = ['ORGANIZER_PAUSE', 'HIDE', 'SUSPENDED', 'ADMIN_PAUSE', 'REFUND_OVERDUE', 'CANCELLATION_REQUESTED', 'CANCELLING', 'RESCHEDULE_REQUESTED'];
  const rawNote = activeEventBlock
    ? (activeEventBlock.metadata?.note || activeEventBlock.note || activeEventBlock.metadata?.reason || null)
    : null;
  const humanPauseNote = rawNote && !SYSTEM_CODES.includes(String(rawNote).trim())
    ? String(rawNote).trim()
    : null;

  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    short_description: cleanHtmlSpaces(row.short_description),
    thumbnail_url: row.thumbnail_url,
    banner_url: row.banner_url,
    status: row.status,
    display_state: row.display_state || 'VISIBLE',
    sales_status: isPaused ? 'PAUSED' : (row.sales_status === 'PAUSED' && !activeEventBlock ? 'ON_SALE' : (row.sales_status || 'ON_SALE')),
    sales_blocks: salesBlocks,
    is_paused: isPaused,
    pause_reason: humanPauseNote,
    pause_note: humanPauseNote,
    cancel_reason_note: row.cancel_reason_note || null,
    cancel_reason_code: row.cancel_reason_code || null,
    category: row.category_id
      ? { id: row.category_id, name: row.category_name, slug: row.category_slug }
      : null,
    start_time: row.start_time,
    end_time: row.end_time,
    location: formatVenue(row) || 'Địa điểm cập nhật sau',
    venue: {
      name: row.venue_name || null,
      city: row.city || null,
      district: row.district || null,
      address_line: row.address_line || null,
      summary: formatVenue(row) || 'Địa điểm cập nhật sau',
    },
    organizer: row.organizer_id
      ? {
          id: row.organizer_id,
          full_name: row.organizer_name,
          organization_name: row.organizer_name,
          avatar_url: row.organizer_avatar_url || null,
        }
      : null,
    is_priority_support: Boolean(row.is_priority_support),
    organizer_plan_name: row.organizer_plan_name || null,
    min_price: minPrice,
    max_price: maxPrice,
    price_range: { min: minPrice, max: maxPrice },
    is_favorited: Boolean(row.is_favorited),
    favorited_at: row.favorited_at,
  };
}

function sanitizePublicRefundPolicy(refundPolicy) {
  if (!refundPolicy) return null;
  const parsed = typeof refundPolicy === 'string' ? JSON.parse(refundPolicy) : refundPolicy;
  if (!parsed || typeof parsed !== 'object') return null;
  const { permit_files, permits, ...publicPolicy } = parsed;
  return publicPolicy;
}

function resolveStandingAreaColor(ticketType) {
  if (ticketType.color) return ticketType.color;
  const areas = Array.isArray(ticketType.standing_areas) ? ticketType.standing_areas : null;
  if (!areas || !ticketType.name) return null;
  const targetName = String(ticketType.name).trim().toLowerCase();
  const matched = areas.find((area) => String(area?.name || '').trim().toLowerCase() === targetName);
  return matched?.color || null;
}

function mapDetail(row) {
  return {
    ...mapCard(row),
    description: row.description != null ? cleanHtmlSpaces(row.description) : null,
    has_description: Boolean(row.has_description ?? (row.description && row.description.length > 0)),
    additional_terms: row.additional_terms || null,
    seating_rules: normalizeRules(row.seating_rules),
    require_attendee_info: Boolean(row.require_attendee_info),
    refund_policy: sanitizePublicRefundPolicy(row.refund_policy),
    organizer: row.organizer,
    sessions: row.sessions || [],
    venues: Array.from(
      new Map(
        (row.sessions || [])
          .map((session) => session.venue)
          .filter(Boolean)
          .map((venue) => [venue.id, venue]),
      ).values(),
    ),
    ticket_types: (row.ticket_types || []).map(({ standing_areas, ...ticketType }) => ({
      ...ticketType,
      color: resolveStandingAreaColor({ ...ticketType, standing_areas }),
      price: toNumber(ticketType.price),
      quantity: Number(ticketType.quantity || 0),
      sold_quantity: Number(ticketType.sold_quantity || 0),
      active_hold_quantity: Number(ticketType.active_hold_quantity || 0),
      available_quantity: Math.max(0, Number(ticketType.available_quantity || 0)),
    })),
  };
}

const DESCRIPTION_CACHE_MAX_EVENTS = 40;
const DESCRIPTION_CACHE_MAX_BYTES = 80 * 1024 * 1024;
const DESCRIPTION_CACHE_TTL_MS = 5 * 60 * 1000;
const descriptionCache = new Map();
const descriptionIdentifierIndex = new Map();
let descriptionCacheTotalBytes = 0;

function evictDescriptionEntry(eventId) {
  const existing = descriptionCache.get(eventId);
  if (!existing) return;
  descriptionCacheTotalBytes = Math.max(0, descriptionCacheTotalBytes - (existing.totalBytes || 0));
  descriptionCache.delete(eventId);
}

function getCachedDescriptionEntry(identifier) {
  const key = String(identifier || '').trim();
  if (!key) return null;
  const resolvedId = descriptionCache.has(key) ? key : descriptionIdentifierIndex.get(key);
  if (!resolvedId) return null;
  const entry = descriptionCache.get(resolvedId);
  if (!entry) {
    descriptionIdentifierIndex.delete(key);
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    evictDescriptionEntry(resolvedId);
    descriptionIdentifierIndex.delete(key);
    return null;
  }
  descriptionCache.delete(resolvedId);
  descriptionCache.set(resolvedId, entry);
  return entry;
}

function setCachedDescriptionEntry(identifier, entry) {
  const eventId = entry.id;
  if (descriptionCache.has(eventId)) {
    evictDescriptionEntry(eventId);
  }
  while (
    descriptionCache.size >= DESCRIPTION_CACHE_MAX_EVENTS ||
    (descriptionCache.size > 0 && descriptionCacheTotalBytes + entry.totalBytes > DESCRIPTION_CACHE_MAX_BYTES)
  ) {
    const oldestKey = descriptionCache.keys().next().value;
    if (!oldestKey) break;
    evictDescriptionEntry(oldestKey);
  }
  descriptionCache.set(eventId, entry);
  descriptionCacheTotalBytes += entry.totalBytes;

  if (descriptionIdentifierIndex.size > DESCRIPTION_CACHE_MAX_EVENTS * 4) {
    descriptionIdentifierIndex.clear();
  }
  descriptionIdentifierIndex.set(eventId, eventId);
  if (entry.slug) descriptionIdentifierIndex.set(entry.slug, eventId);
  if (identifier) descriptionIdentifierIndex.set(String(identifier).trim(), eventId);
}

function extractInlineDescriptionImages(rawHtml, eventId, versionHash) {
  const source = String(rawHtml || '');
  if (!source) {
    return { html: '', images: [], totalBytes: 0 };
  }

  const crypto = require('crypto');
  const images = [];
  let totalBytes = 0;

  const rewritten = source.replace(/<img\b([^>]*)>/gi, (fullTag, attrs) => {
    const isSelfClosing = /\/\s*$/.test(attrs);
    let nextAttrs = attrs.replace(/\/\s*$/, '');
    nextAttrs = nextAttrs.replace(
      /\bsrc\s*=\s*(["'])(data:image\/([a-z0-9.+-]+);base64,([^"']*))\1/i,
      (_m, quote, _dataUri, rawSubtype, base64Body) => {
        const cleanBase64 = String(base64Body || '').replace(/\s+/g, '');
        if (!cleanBase64) return `src=${quote}${quote}`;
        const buffer = Buffer.from(cleanBase64, 'base64');
        const normalizedSub = rawSubtype.toLowerCase() === 'jpg' ? 'jpeg' : rawSubtype.toLowerCase();
        const mimeType = `image/${normalizedSub}`;
        const etag = `"${crypto.createHash('sha1').update(buffer).digest('hex')}"`;
        const index = images.length;
        images.push({ buffer, mimeType, etag });
        totalBytes += buffer.length;
        const imagePath = `/api/events/${encodeURIComponent(eventId)}/description-image/${index}?v=${versionHash}`;
        return `src=${quote}__EVENT_IMAGE_BASE__${imagePath}${quote}`;
      },
    );

    if (!/\bloading\s*=/i.test(nextAttrs)) {
      nextAttrs += ' loading="lazy"';
    }
    if (!/\bdecoding\s*=/i.test(nextAttrs)) {
      nextAttrs += ' decoding="async"';
    }
    return isSelfClosing ? `<img${nextAttrs} />` : `<img${nextAttrs}>`;
  });

  return {
    html: cleanHtmlSpaces(rewritten) || '',
    images,
    totalBytes,
  };
}

const ENSURED_SESSION_TTL_MS = 5 * 60 * 1000;
const ENSURED_SESSION_MAX_ENTRIES = 500;
const ensuredSessionsCache = new Map(); // sessionId -> expiresAt
const ensuringSessionPromises = new Map(); // sessionId -> Promise<void>

async function ensureSessionSeatsCached(sessionId, { force = false } = {}) {
  const key = String(sessionId || '');
  if (!key) return;
  const now = Date.now();
  if (!force) {
    const expiresAt = ensuredSessionsCache.get(key);
    if (expiresAt && expiresAt > now) {
      return;
    }
  }
  if (ensuringSessionPromises.has(key)) {
    return ensuringSessionPromises.get(key);
  }
  const promise = (async () => {
    await eventsRepository.ensureSessionSeats(sessionId);
    if (ensuredSessionsCache.size >= ENSURED_SESSION_MAX_ENTRIES) {
      const oldest = ensuredSessionsCache.keys().next().value;
      if (oldest !== undefined) ensuredSessionsCache.delete(oldest);
    }
    ensuredSessionsCache.set(key, Date.now() + ENSURED_SESSION_TTL_MS);
  })().finally(() => {
    ensuringSessionPromises.delete(key);
  });
  ensuringSessionPromises.set(key, promise);
  return promise;
}

class EventsService {
  async getPublicCategories() {
    return eventsRepository.findPublicCategories();
  }

  async getPublicOrganizers() {
    return eventsRepository.findPublicOrganizers();
  }

  async getPublicEvents(query, userId) {
    if (query.start_date && query.end_date && query.start_date > query.end_date) {
      throw new AppError('start_date must be before end_date', 400, ErrorCodes.INVALID_INPUT);
    }

    if (
      query.min_price !== undefined &&
      query.max_price !== undefined &&
      query.min_price > query.max_price
    ) {
      throw new AppError('min_price must be less than or equal to max_price', 400, ErrorCodes.INVALID_INPUT);
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Number(query.limit) || 10);
    const hasKeyword = Boolean(query.keyword && String(query.keyword).trim());
    const shouldFilterUpcoming = Boolean(query.strict_upcoming) || (Boolean(query.upcoming_only) && !hasKeyword);

    const { rows, total } = await eventsRepository.findPublicEvents({
      userId,
      keyword: query.keyword,
      categoryId: query.category_id,
      categorySlug: query.category_slug,
      location: query.location,
      startDate: query.start_date,
      endDate: query.end_date,
      activeAt: shouldFilterUpcoming ? new Date() : undefined,
      minPrice: query.min_price,
      maxPrice: query.max_price,
      sortBy: query.sort_by,
      sortOrder: query.sort_order,
      limit,
      offset: (page - 1) * limit,
    });

    return {
      items: rows.map(mapCard),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit),
      },
    };
  }

  async getPublicEventDetail(identifier, userId, { includeDescription = true } = {}) {
    const event = await eventsRepository.findPublicEventByIdentifier(identifier, userId, { includeDescription });
    if (!event) {
      throw new AppError('Event not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return mapDetail(event);
  }

  async getPublicEventDescription(identifier, { baseUrl = '' } = {}) {
    const cached = getCachedDescriptionEntry(identifier);
    if (cached) {
      return {
        id: cached.id,
        slug: cached.slug,
        short_description: cached.short_description,
        description: cached.html.replace(/__EVENT_IMAGE_BASE__/g, baseUrl),
        image_count: cached.images.length,
        updated_at: cached.updated_at,
      };
    }

    const row = await eventsRepository.findPublicEventDescriptionByIdentifier(identifier);
    if (!row) {
      throw new AppError('Event not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const versionHash = row.updated_at
      ? String(new Date(row.updated_at).getTime())
      : String(Date.now());
    const extracted = extractInlineDescriptionImages(row.description, row.id, versionHash);

    const entry = {
      id: row.id,
      slug: row.slug,
      short_description: row.short_description || null,
      html: extracted.html,
      images: extracted.images,
      totalBytes: extracted.totalBytes,
      updated_at: row.updated_at || null,
      expiresAt: Date.now() + DESCRIPTION_CACHE_TTL_MS,
    };
    setCachedDescriptionEntry(identifier, entry);

    return {
      id: entry.id,
      slug: entry.slug,
      short_description: entry.short_description,
      description: entry.html.replace(/__EVENT_IMAGE_BASE__/g, baseUrl),
      image_count: entry.images.length,
      updated_at: entry.updated_at,
    };
  }

  async getPublicEventDescriptionImage(identifier, imageIndex) {
    const idx = Number.parseInt(String(imageIndex), 10);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new AppError('Image not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    let entry = getCachedDescriptionEntry(identifier);
    if (!entry) {
      await this.getPublicEventDescription(identifier);
      entry = getCachedDescriptionEntry(identifier);
    }

    const image = entry?.images?.[idx];
    if (!image) {
      throw new AppError('Image not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return image;
  }

  async getSessionSeats(sessionId, query) {
    await ensureSessionSeatsCached(sessionId);
    let rows = await eventsRepository.findSessionSeats(sessionId, query.ticket_type_id);
    if (rows.length === 0 && !query.ticket_type_id) {
      await ensureSessionSeatsCached(sessionId, { force: true });
      rows = await eventsRepository.findSessionSeats(sessionId, query.ticket_type_id);
    }
    const first = rows[0];
    return {
      seat_map: first
        ? {
            rows_count: first.rows_count,
            cols_count: first.cols_count,
            canvas_width: first.canvas_width,
            canvas_height: first.canvas_height,
            stage_position: first.stage_position,
            custom_stage_x: first.custom_stage_x,
            custom_stage_y: first.custom_stage_y,
            custom_stage_width: first.custom_stage_width,
            custom_stage_height: first.custom_stage_height,
            config: first.seat_map_config || {},
          }
        : null,
      seats: rows.map((row) => {
        const holdExpired =
          row.status === 'HELD' &&
          row.held_until &&
          new Date(row.held_until).getTime() <= Date.now();
        return {
          session_seat_id: row.session_seat_id,
          seat_id: row.seat_id,
          row_label: row.row_label,
          seat_number: row.seat_number,
          label: `${row.row_label}${row.seat_number}`,
          x_position: row.x_position,
          y_position: row.y_position,
          is_disabled: Boolean(row.is_disabled),
          ticket_type_ids: row.ticket_type_ids || [],
          status: row.is_disabled ? 'BLOCKED' : holdExpired ? 'AVAILABLE' : row.status,
          held_until: row.held_until,
          seat_type: row.seat_type_name
            ? { name: row.seat_type_name, color: row.seat_type_color }
            : null,
          zone: row.zone_id
            ? { id: row.zone_id, name: row.zone_name, color: row.zone_color }
            : null,
        };
      }),
    };
  }

  async checkTicketAvailability(payload, userId = null) {
    const rows = await eventsRepository.checkTicketAvailability(payload.event_id, payload.items);
    const itemResults = [];
    for (const row of rows) {
      const issues = [];
      const now = Date.now();
      const saleStart = row.sale_start ? new Date(row.sale_start).getTime() : null;
      const saleEnd = row.sale_end ? new Date(row.sale_end).getTime() : null;
      const eventEnd = row.event_end_time ? new Date(row.event_end_time).getTime() : null;
      const sessionEnd = row.session_end_time ? new Date(row.session_end_time).getTime() : null;
      const selectedSeats = row.selected_seats || [];

      if (!row.ticket_type_id || row.event_id !== payload.event_id) {
        issues.push('V\u00e9 kh\u00f4ng thu\u1ed9c s\u1ef1 ki\u1ec7n n\u00e0y.')
      }

      if (
        row.deleted_at ||
        row.event_status !== 'PUBLISHED' ||
        row.visibility !== 'PUBLIC' ||
        row.approval_status !== 'APPROVED' ||
        row.display_state === 'SUSPENDED_BY_ADMIN' ||
        row.display_state === 'HIDDEN' ||
        !['UPCOMING', 'ONGOING'].includes(row.session_status) ||
        eventLifecycleHelper.isSalesPaused(row.sales_blocks, row.sales_status) ||
        eventLifecycleHelper.isSessionSalesBlocked(row.sales_blocks, row.event_session_id)
      ) {
        issues.push('S\u1ef1 ki\u1ec7n ho\u1eb7c su\u1ea5t di\u1ec5n hi\u1ec7n kh\u00f4ng kh\u1ea3 d\u1ee5ng.')
      }

      if ((eventEnd && eventEnd <= now) || (sessionEnd && sessionEnd <= now)) {
        issues.push('Event or session has ended and tickets can no longer be sold.');
      }

      if ((saleStart && saleStart > now) || (saleEnd && saleEnd < now)) {
        issues.push('V\u00e9 ch\u01b0a m\u1edf b\u00e1n ho\u1eb7c \u0111\u00e3 h\u1ebft th\u1eddi gian b\u00e1n.')
      }
      if (row.max_per_order && row.requested_quantity > Number(row.max_per_order)) {
        issues.push(`B\u1ea1n ch\u1ec9 \u0111\u01b0\u1ee3c mua t\u1ed1i \u0111a ${Number(row.max_per_order)} v\u00e9 cho lo\u1ea1i v\u00e9 n\u00e0y trong m\u1ed9t \u0111\u01a1n h\u00e0ng.`);
      }

      if (row.is_seated || selectedSeats.length > 0) {
        if (selectedSeats.length !== Number(row.requested_quantity)) {
          issues.push('S\u1ed1 gh\u1ebf \u0111\u00e3 ch\u1ecdn ch\u01b0a kh\u1edbp v\u1edbi s\u1ed1 l\u01b0\u1ee3ng v\u00e9.')
        }

        for (const seat of selectedSeats) {
          const heldStillValid =
            seat.status === 'HELD' &&
            seat.held_until &&
            new Date(seat.held_until).getTime() > now &&
            String(seat.held_by) !== String(userId);
          const unavailable =
            seat.is_disabled ||
            ['SOLD', 'BLOCKED', 'BOOKED', 'LOCKED'].includes(seat.status) ||
            heldStillValid ||
            (seat.requires_mapping && !seat.has_mapping);

          if (unavailable) {
            issues.push(`Gh\u1ebf ${seat.label || ''} kh\u00f4ng c\u00f2n kh\u1ea3 d\u1ee5ng.`.trim())
          }
        }
        if (!issues.length) {
          const eligibleSeats = await eventsRepository.findEligibleSeatsForTicketType(row.ticket_type_id);
          issues.push(
            ...validateSelectedSeats({
              rules: row.seating_rules,
              selectedSeats,
              eligibleSeats,
            }),
          );
        }
      } else if (Number(row.requested_quantity) > Number(row.available_quantity || 0)) {
        issues.push(`V\u00e9 "${row.name || '\u0111\u00e3 ch\u1ecdn'}" ch\u1ec9 c\u00f2n ${Math.max(0, Number(row.available_quantity || 0))} v\u00e9.`);
      }

      itemResults.push({
        ticket_type_id: row.ticket_type_id,
        name: row.name,
        is_seated: Boolean(row.is_seated || selectedSeats.length > 0),
        requested_quantity: Number(row.requested_quantity || 0),
        available_quantity: row.is_seated || selectedSeats.length > 0 ? null : Math.max(0, Number(row.available_quantity || 0)),
        selected_seats: selectedSeats,
        available: issues.length === 0,
        message: issues[0] || null,
        issues,
      });
    }

    const firstUnavailable = itemResults.find((item) => !item.available);
    return {
      available: !firstUnavailable,
      message: firstUnavailable?.message || null,
      items: itemResults,
    };
  }

  async holdSeats(userId, payload, reqMeta = {}) {
    // Check if user already has an active hold session on this event to distinguish safe update vs new creation
    const existingHold =
      reqMeta.existingHold !== undefined
        ? reqMeta.existingHold
        : await eventsRepository.findActiveHoldByUserAndEvent(userId, payload.event_id);
    const isUpdate = Boolean(existingHold?.hasActiveHold);

    // 1. Behavioral Risk Scoring & anti-hoarding check (distinguishes new hold vs safe hold update)
    const riskResult = await riskScoringService.recordHoldCreation(userId, payload.event_id, {
      ...reqMeta,
      isUpdate,
    });

    // 2. Ticket availability check
    const availability = await this.checkTicketAvailability(payload, userId);
    if (!availability.available) {
      throw new AppError(
        availability.message || 'Các ghế hoặc loại vé đã chọn không khả dụng.',
        400,
        ErrorCodes.ORDER_INVALID_ITEMS,
      );
    }

    // 3. Perform hold creation / update in repository
    const result = await eventsRepository.holdSeats(userId, payload);

    // 4. Log security audit event
    logSecurityEvent({
      userId,
      eventId: payload.event_id,
      action: isUpdate ? SecurityActions.UPDATE_HOLD : SecurityActions.CREATE_HOLD,
      riskScore: riskResult?.riskScore || 0,
      ipAddress: reqMeta.ip || null,
      userAgent: reqMeta.userAgent || null,
      deviceId: reqMeta.deviceId || null,
      details: {
        holdId: result.hold_id,
        seatCount: result.seats?.length || 0,
        isExistingHold: Boolean(result.is_existing_hold),
        isUpdate,
      },
    }).catch(() => {});

    return result;
  }

  async getActiveHold(userId, identifier) {
    return eventsRepository.findActiveHoldByUserAndEvent(userId, identifier);
  }

  async cancelActiveHold(userId, identifier, reqMeta = {}) {
    const result = await eventsRepository.releaseSeatHolds(userId, { event_id: identifier });
    await riskScoringService.recordHoldCancellation(userId, identifier, reqMeta);
    return result;
  }

  async releaseSeatHolds(userId, payload, reqMeta = {}) {
    const result = await eventsRepository.releaseSeatHolds(userId, payload);
    if (payload?.event_id) {
      await riskScoringService.recordHoldCancellation(userId, payload.event_id, reqMeta);
    }
    return result;
  }
  async getFavoriteEvents(userId) {
    const rows = await eventsRepository.findFavoriteEvents(userId);
    return rows.map(mapCard);
  }

  async addFavorite(userId, eventId) {
    await this.getPublicEventDetail(eventId, userId);
    await eventsRepository.createFavorite(userId, eventId);
    await clearCachePattern(`*u_${userId}*`);
    return { event_id: eventId, is_favorited: true };
  }

  async removeFavorite(userId, eventId) {
    await this.getPublicEventDetail(eventId, userId);
    await eventsRepository.deleteFavorite(userId, eventId);
    await clearCachePattern(`*u_${userId}*`);
    return { event_id: eventId, is_favorited: false };
  }

  async toggleFavorite(userId, eventId) {
    await this.getPublicEventDetail(eventId, userId);
    const existing = await eventsRepository.findFavorite(userId, eventId);
    if (existing) {
      await eventsRepository.deleteFavorite(userId, eventId);
      await clearCachePattern(`*u_${userId}*`);
      return { event_id: eventId, is_favorited: false };
    }

    await eventsRepository.createFavorite(userId, eventId);
    await clearCachePattern(`*u_${userId}*`);
    return { event_id: eventId, is_favorited: true };
  }

  async getOrganizerEvents(userId) {
    return eventsRepository.findByOrganizer(userId);
  }
}

module.exports = new EventsService();





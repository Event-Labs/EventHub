const promotionsRepository = require('./promotions.repository');
const eventsRepository = require('../events/events.repository');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const subscriptionGuard = require('../organizer-subscriptions/subscriptionGuard.service');

class PromotionsService {
  async _getOrganizerId(userId) {
    const organizer = await eventsRepository.findOrganizerByUserId(userId);
    if (organizer) return organizer.id;

    throw new AppError('Chưa tìm thấy hồ sơ nhà tổ chức. Vui lòng hoàn tất thông tin nhà tổ chức.', 403, ErrorCodes.FORBIDDEN);
  }

  async getAllPromos(userId, query) {
    const organizerId = await this._getOrganizerId(userId);
    const promos = await promotionsRepository.findAllByOrganizer(organizerId, query);
    return promos.map(this._calculateStatusAndUsage);
  }

  async getPromoById(id, userId) {
    const organizerId = await this._getOrganizerId(userId);
    const promo = await promotionsRepository.findById(id);
    if (!promo) {
      throw new AppError('Không tìm thấy mã khuyến mãi.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    
    if (promo.organizer_id !== organizerId) {
      throw new AppError('Bạn không có quyền xem mã khuyến mãi này.', 403, ErrorCodes.FORBIDDEN);
    }
    return this._calculateStatusAndUsage(promo);
  }

  async getAvailablePromosForPublicEvent(eventId, userId = null) {
    const promos = await promotionsRepository.findAvailableForPublicEvent(eventId, userId);
    return promos
      .map((promo) => this._calculateStatusAndUsage(promo))
      .filter((promo) => promo.status === 'Active');
  }

  /**
   * Validates a manually entered promo code (including hidden codes) for a public event,
   * enforcing exact start_time, end_time, usage_limit, and min_order_value.
   */
  async validatePromoForPublicEvent(eventId, { code, subtotal } = {}, userId = null) {
    const promo = await promotionsRepository.findByCodeForPublicEvent(eventId, code);
    if (!promo) {
      throw new AppError(
        'Mã khuyến mãi không tồn tại hoặc không áp dụng cho sự kiện này.',
        404,
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }

    const now = new Date();
    const startTime = promo.start_time ? new Date(promo.start_time) : null;
    const endTime = promo.end_time ? new Date(promo.end_time) : null;

    if (startTime && now < startTime) {
      const formattedStart = startTime.toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      throw new AppError(
        `Mã khuyến mãi chưa đến thời gian áp dụng (bắt đầu lúc ${formattedStart}).`,
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    if (!endTime || now > endTime) {
      throw new AppError('Mã khuyến mãi đã hết hạn.', 400, ErrorCodes.INVALID_INPUT);
    }

    const usedCount = Math.max(Number(promo.used_count || 0), Number(promo.usage_count || 0));
    const usageLimit = (promo.usage_limit !== null && promo.usage_limit !== undefined) ? Number(promo.usage_limit) : null;
    if (usageLimit !== null && usedCount >= usageLimit) {
      throw new AppError('Mã khuyến mãi đã hết lượt sử dụng.', 400, ErrorCodes.INVALID_INPUT);
    }

    if (userId) {
      const alreadyUsed = await promotionsRepository.hasUserUsedPromo(promo.id, userId);
      if (alreadyUsed) {
        throw new AppError(
          'Bạn đã sử dụng mã khuyến mãi này cho một đơn hàng trước đó. Mỗi tài khoản chỉ được sử dụng 1 lần.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
    }

    const minOrderValue = Number(promo.min_order_value || 0);
    if (subtotal !== null && subtotal !== undefined && Number(subtotal) < minOrderValue) {
      throw new AppError(
        `Đơn hàng cần tối thiểu ${minOrderValue.toLocaleString('vi-VN')} ₫ để áp dụng mã này.`,
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    return this._calculateStatusAndUsage(promo);
  }

  _getEventIds(data) {
    if (Array.isArray(data.eventIds)) return data.eventIds;
    if (Array.isArray(data.event_ids)) return data.event_ids;
    if (data.event_id) return [data.event_id];
    return [];
  }

  _isEligiblePromoEvent(event) {
    if (!event) return false;
    const status = String(event.status || '').toUpperCase();
    const approvalStatus = String(event.approval_status || '').toUpperCase();
    const visibility = String(event.visibility || 'PUBLIC').toUpperCase();
    const displayState = String(event.display_state || 'VISIBLE').toUpperCase();
    const salesStatus = String(event.sales_status || '').toUpperCase();

    if (status !== 'PUBLISHED') return false;
    if (approvalStatus !== 'APPROVED') return false;
    if (visibility !== 'PUBLIC') return false;
    if (displayState !== 'VISIBLE') return false;
    if (['ENDED', 'CANCELLED'].includes(salesStatus)) return false;

    const now = Date.now();
    const startMs = event.start_time ? new Date(event.start_time).getTime() : null;
    const endMs = event.end_time
      ? new Date(event.end_time).getTime()
      : (startMs !== null ? startMs + 4 * 3600000 : null);

    if (endMs !== null && now > endMs) return false;

    return true;
  }

  async _assertOrganizerEvents(eventIds, organizerId, allowedExistingIds = new Set()) {
    const uniqueEventIds = [...new Set(eventIds.filter(Boolean))];
    if (!uniqueEventIds.length) return [];

    const events = await promotionsRepository.findEventsByIds(uniqueEventIds, organizerId);
    if (events.length !== uniqueEventIds.length) {
      throw new AppError('Tất cả các sự kiện được chọn phải thuộc quyền sở hữu của nhà tổ chức.', 400, ErrorCodes.INVALID_INPUT);
    }

    const ineligibleEvents = events.filter(
      (event) => !allowedExistingIds.has(String(event.id)) && !this._isEligiblePromoEvent(event),
    );
    if (ineligibleEvents.length > 0) {
      throw new AppError(
        'Chỉ được tạo hoặc áp dụng mã khuyến mãi cho các sự kiện đã được duyệt, công khai và chưa kết thúc.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    return uniqueEventIds;
  }

  async _normalizePromoData(data, organizerId, existingPromo = null) {
    const isCreate = !existingPromo;
    const normalized = {
      ...data,
    };

    if (normalized.maxDiscountAmount !== undefined) {
      normalized.max_discount = normalized.maxDiscountAmount;
    }
    if (normalized.maximumDiscountAmount !== undefined) {
      normalized.max_discount = normalized.maximumDiscountAmount;
    }

    const discountType = normalized.discount_type || existingPromo?.discount_type;
    if (discountType === 'FIXED') {
      normalized.max_discount = null;
    }

    const hasApplyToAllEvents = Object.prototype.hasOwnProperty.call(normalized, 'applyToAllEvents');
    const explicitEventIds = this._getEventIds(normalized);
    const hasEventPayload =
      hasApplyToAllEvents ||
      Object.prototype.hasOwnProperty.call(normalized, 'eventIds') ||
      Object.prototype.hasOwnProperty.call(normalized, 'event_ids') ||
      Object.prototype.hasOwnProperty.call(normalized, 'event_id');

    if (hasEventPayload || isCreate) {
      const applyToAllEvents =
        normalized.applyToAllEvents === true ||
        (normalized.event_id === null && explicitEventIds.length === 0);

      if (applyToAllEvents) {
        normalized.event_id = null;
        normalized.eventIds = [];
      } else {
        const allowedExistingIds = isCreate
          ? new Set()
          : new Set(this._getEventIds(existingPromo || {}).map(String));
        const eventIds = await this._assertOrganizerEvents(explicitEventIds, organizerId, allowedExistingIds);
        if (!eventIds.length) {
          throw new AppError('Vui lòng chọn ít nhất một sự kiện cho chương trình khuyến mãi.', 400, ErrorCodes.INVALID_INPUT);
        }
        normalized.eventIds = eventIds;
        normalized.event_id = eventIds[0];
      }
    }

    delete normalized.applyToAllEvents;
    delete normalized.event_ids;
    delete normalized.maxDiscountAmount;
    delete normalized.maximumDiscountAmount;

    return normalized;
  }

  _assertValidTimeRange(data, existingPromo = null) {
    const isCreate = !existingPromo;
    const startTime = data.start_time !== undefined ? data.start_time : existingPromo?.start_time;
    const endTime = data.end_time !== undefined ? data.end_time : existingPromo?.end_time;

    const currentMinuteStart = new Date();
    currentMinuteStart.setSeconds(0, 0);

    const startDate = startTime ? new Date(startTime) : null;
    const endDate = endTime ? new Date(endTime) : null;

    if (startDate && Number.isNaN(startDate.getTime())) {
      throw new AppError('Thời gian bắt đầu không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }
    if (endDate && Number.isNaN(endDate.getTime())) {
      throw new AppError('Thời gian kết thúc không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }

    if (isCreate) {
      if (!startDate) {
        throw new AppError('Vui lòng chọn thời gian bắt đầu.', 400, ErrorCodes.INVALID_INPUT);
      }
      if (startDate < currentMinuteStart) {
        throw new AppError(
          'Thời gian bắt đầu phải từ thời điểm hiện tại trở đi, không được trong quá khứ.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
    } else if (data.start_time !== undefined && data.start_time !== null && startDate) {
      const existingStart = existingPromo?.start_time ? new Date(existingPromo.start_time) : null;
      const isUnchangedStart =
        existingStart &&
        !Number.isNaN(existingStart.getTime()) &&
        Math.abs(startDate.getTime() - existingStart.getTime()) < 60000;
      if (!isUnchangedStart && startDate < currentMinuteStart) {
        throw new AppError(
          'Thời gian bắt đầu phải từ thời điểm hiện tại trở đi, không được trong quá khứ.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
    }

    if (startDate && endDate && endDate <= startDate) {
      throw new AppError('Thời gian kết thúc phải sau thời gian bắt đầu.', 400, ErrorCodes.INVALID_INPUT);
    }
  }

  async createPromo(data, userId) {
    const organizerId = await this._getOrganizerId(userId);
    this._assertValidTimeRange(data);
    const normalizedData = await this._normalizePromoData(data, organizerId);
    if (!normalizedData.eventIds || normalizedData.eventIds.length === 0) {
      const eligibleCount = await promotionsRepository.countEligibleEventsByOrganizer(organizerId);
      if (eligibleCount === 0) {
        throw new AppError(
          'Bạn chưa có sự kiện nào đã được duyệt, công khai và chưa kết thúc để tạo mã khuyến mãi.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
    }
    await subscriptionGuard.assertPromoCreationAllowed(organizerId, normalizedData.eventIds || []);
    
    const promoData = {
      ...normalizedData,
      organizer_id: organizerId
    };
    
    return promotionsRepository.create(promoData);
  }

  async updatePromo(id, data, userId) {
    const organizerId = await this._getOrganizerId(userId);
    const plan = await subscriptionGuard.assertActivePlan(organizerId, 'update promo code');
    if (!plan.promo_code_enabled) {
      throw new AppError(
        'Gói hiện tại không hỗ trợ mã khuyến mãi. Vui lòng nâng cấp gói để sử dụng tính năng này.',
        403,
        ErrorCodes.AUTH_FORBIDDEN,
      );
    }

    const promo = await promotionsRepository.findById(id);
    if (!promo) {
      throw new AppError('Không tìm thấy mã khuyến mãi.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (promo.organizer_id !== organizerId) {
      throw new AppError('Bạn không có quyền chỉnh sửa mã khuyến mãi này.', 403, ErrorCodes.FORBIDDEN);
    }

    this._assertValidTimeRange(data, promo);
    const normalizedData = await this._normalizePromoData(data, organizerId, promo);

    return promotionsRepository.update(id, normalizedData);
  }

  async deactivatePromo(id, userId) {
    const organizerId = await this._getOrganizerId(userId);
    const promo = await promotionsRepository.findById(id);
    if (!promo) {
      throw new AppError('Không tìm thấy mã khuyến mãi.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (promo.organizer_id !== organizerId) {
      throw new AppError('Bạn không có quyền dừng mã khuyến mãi này.', 403, ErrorCodes.FORBIDDEN);
    }

    const usageCount = Number(promo.usage_count || promo.used_count || 0);
    if (usageCount > 0) {
      throw new AppError(
        'Mã khuyến mãi đã được sử dụng và không thể xóa.',
        409,
        ErrorCodes.PROMO_CODE_IN_USE,
      );
    }

    return promotionsRepository.softDelete(id);
  }

  _calculateStatusAndUsage(promo) {
    const now = new Date();
    const startTime = new Date(promo.start_time);
    const endTime = new Date(promo.end_time);
    const usedCount = parseInt(promo.used_count || 0);
    const usageLimit = (promo.usage_limit !== null && promo.usage_limit !== undefined) ? parseInt(promo.usage_limit) : null;

    let status = 'Active';
    if (!promo.is_active) {
      status = 'Inactive';
    } else if (now < startTime) {
      status = 'Scheduled';
    } else if (now > endTime || (usageLimit !== null && usedCount >= usageLimit)) {
      status = 'Expired';
    }

    const usagePercentage = usageLimit ? Math.min(100, Math.round((usedCount / usageLimit) * 100)) : null;

    return {
      ...promo,
      status,
      usage_percentage: usagePercentage,
      remaining_usage: usageLimit !== null ? Math.max(0, usageLimit - usedCount) : null
    };
  }
}

module.exports = new PromotionsService();

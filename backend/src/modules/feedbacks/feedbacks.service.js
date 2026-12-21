const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const feedbacksRepository = require('./feedbacks.repository');

function mapFeedback(row) {
  if (!row) return null;

  return {
    id: row.id,
    event_id: row.event_id,
    user_id: row.user_id,
    rating: row.rating,
    content: row.content,
    created_at: row.created_at,
    user: {
      full_name: row.user_full_name,
      email: row.user_email,
    },
  };
}

function mapEligibleEvent(row) {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    start_time: row.start_time,
    end_time: row.end_time,
    thumbnail_url: row.thumbnail_url,
  };
}

function mapOrganizerEvent(row) {
  return {
    id: row.id,
    title: row.title,
    start_time: row.start_time,
    end_time: row.end_time,
    status: row.status,
    display_state: row.display_state,
    approval_status: row.approval_status,
    thumbnail_url: row.thumbnail_url,
    category_name: row.category_name,
  };
}

class FeedbacksService {
  async getActiveOrganizerProfile(userId) {
    const organizer = await feedbacksRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Không tìm thấy hồ sơ nhà tổ chức.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return organizer;
  }

  async assertOrganizerOwnsEvent(organizerId, eventId) {
    const event = await feedbacksRepository.findEventById(eventId);
    if (!event || event.deleted_at) {
      throw new AppError('Không tìm thấy sự kiện.', 404, ErrorCodes.FEEDBACK_EVENT_NOT_FOUND);
    }
    if (event.organizer_id !== organizerId) {
      throw new AppError(
        'Bạn không có quyền xem phản hồi của sự kiện này.',
        403,
        ErrorCodes.AUTH_FORBIDDEN,
      );
    }
    return event;
  }

  async getEligibleEvents(userId) {
    const rows = await feedbacksRepository.findEligibleEventsForUser(userId);
    return rows.map(mapEligibleEvent);
  }

  async submitFeedback(userId, payload) {
    const event = await feedbacksRepository.findEventById(payload.event_id);
    if (!event || event.deleted_at) {
      throw new AppError('Không tìm thấy sự kiện.', 404, ErrorCodes.FEEDBACK_EVENT_NOT_FOUND);
    }

    if (!['PUBLISHED', 'COMPLETED'].includes(event.status) || event.approval_status !== 'APPROVED') {
      throw new AppError(
        'Sự kiện này hiện chưa cho phép gửi phản hồi.',
        400,
        ErrorCodes.FEEDBACK_NOT_ELIGIBLE,
      );
    }

    const hasCheckedIn = await feedbacksRepository.userHasCheckedInTicket(userId, payload.event_id);
    const eventStartTime = event.start_time ? new Date(event.start_time) : (event.end_time ? new Date(event.end_time) : null);
    if (!hasCheckedIn && eventStartTime && eventStartTime > new Date()) {
      throw new AppError(
        'Bạn chỉ có thể gửi phản hồi khi sự kiện bắt đầu diễn ra.',
        400,
        ErrorCodes.FEEDBACK_NOT_ELIGIBLE,
      );
    }

    const hasTicket = await feedbacksRepository.userHasTicketForEvent(userId, payload.event_id);
    if (!hasTicket) {
      throw new AppError(
        'Bạn cần có vé hợp lệ hoặc vé đã check-in để gửi phản hồi cho sự kiện này.',
        403,
        ErrorCodes.FEEDBACK_NOT_ELIGIBLE,
      );
    }

    const existing = await feedbacksRepository.findByUserAndEvent(userId, payload.event_id);
    if (existing) {
      throw new AppError(
        'Bạn đã gửi phản hồi cho sự kiện này rồi.',
        400,
        ErrorCodes.FEEDBACK_ALREADY_EXISTS,
      );
    }

    try {
      const row = await feedbacksRepository.create({
        userId,
        eventId: payload.event_id,
        rating: payload.rating,
        content: payload.content,
      });
      return mapFeedback(row);
    } catch (error) {
      if (error.code === '23505') {
        throw new AppError(
          'Bạn đã gửi phản hồi cho sự kiện này rồi.',
          400,
          ErrorCodes.FEEDBACK_ALREADY_EXISTS,
        );
      }
      throw error;
    }
  }

  async getOrganizerEvents(organizerId) {
    const organizer = await this.getActiveOrganizerProfile(organizerId);
    const rows = await feedbacksRepository.findOrganizerEvents(organizer.id);
    return rows.map(mapOrganizerEvent);
  }

  async getEventFeedbackReport(organizerId, eventId) {
    const organizer = await this.getActiveOrganizerProfile(organizerId);
    const event = await this.assertOrganizerOwnsEvent(organizer.id, eventId);
    const summary = await feedbacksRepository.getReportSummary(eventId);
    const feedbacks = await feedbacksRepository.findByEventForOrganizer(eventId);

    const total = summary?.total_feedbacks || 0;
    const averageRating = summary?.average_rating ? Number(summary.average_rating) : null;

    return {
      event: {
        id: event.id,
        title: event.title,
        start_time: event.start_time,
        end_time: event.end_time,
        status: event.status,
        display_state: event.display_state,
        approval_status: event.approval_status,
      },
      summary: {
        total_feedbacks: total,
        average_rating: averageRating,
        satisfaction_percent:
          total > 0
            ? Math.round(
                (((summary.rating_4 || 0) + (summary.rating_5 || 0)) / total) * 100,
              )
            : null,
        distribution: {
          5: summary?.rating_5 || 0,
          4: summary?.rating_4 || 0,
          3: summary?.rating_3 || 0,
          2: summary?.rating_2 || 0,
          1: summary?.rating_1 || 0,
        },
      },
      feedbacks: feedbacks.map(mapFeedback),
    };
  }
}

module.exports = new FeedbacksService();

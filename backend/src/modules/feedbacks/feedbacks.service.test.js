jest.mock('./feedbacks.repository', () => ({
  findOrganizerByUserId: jest.fn(),
  findEventById: jest.fn(),
  findOrganizerEvents: jest.fn(),
  getReportSummary: jest.fn(),
  findByEventForOrganizer: jest.fn(),
}));

const feedbacksRepository = require('./feedbacks.repository');
const feedbacksService = require('./feedbacks.service');

describe('FeedbacksService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getOrganizerEvents', () => {
    it('returns only the required event fields for the feedback picker', async () => {
      feedbacksRepository.findOrganizerByUserId.mockResolvedValue({ id: 'org-1' });
      feedbacksRepository.findOrganizerEvents.mockResolvedValue([
        {
          id: 'evt-1',
          title: 'Vietnam Acoustic Nights 2029',
          slug: 'should-not-appear',
          start_time: '2026-12-20T01:00:00.000Z',
          end_time: '2026-12-20T05:00:00.000Z',
          status: 'PUBLISHED',
          display_state: 'PUBLIC',
          approval_status: 'APPROVED',
          thumbnail_url: 'https://example.com/thumb.jpg',
          category_name: 'Âm nhạc',
          feedback_count: 10,
          average_rating: '4.50',
        },
      ]);

      const result = await feedbacksService.getOrganizerEvents('user-1');

      expect(feedbacksRepository.findOrganizerByUserId).toHaveBeenCalledWith('user-1');
      expect(feedbacksRepository.findOrganizerEvents).toHaveBeenCalledWith('org-1');
      expect(result).toEqual([
        {
          id: 'evt-1',
          title: 'Vietnam Acoustic Nights 2029',
          start_time: '2026-12-20T01:00:00.000Z',
          end_time: '2026-12-20T05:00:00.000Z',
          status: 'PUBLISHED',
          display_state: 'PUBLIC',
          approval_status: 'APPROVED',
          thumbnail_url: 'https://example.com/thumb.jpg',
          category_name: 'Âm nhạc',
        },
      ]);
      expect(result[0]).not.toHaveProperty('slug');
      expect(result[0]).not.toHaveProperty('feedback_count');
      expect(result[0]).not.toHaveProperty('average_rating');
    });
  });

  describe('getEventFeedbackReport', () => {
    it('returns start_time, end_time, status, display_state, and approval_status on event', async () => {
      feedbacksRepository.findOrganizerByUserId.mockResolvedValue({ id: 'org-1' });
      feedbacksRepository.findEventById.mockResolvedValue({
        id: 'evt-1',
        title: 'Vietnam Acoustic Nights 2029',
        slug: 'should-not-appear',
        organizer_id: 'org-1',
        start_time: '2026-12-20T01:00:00.000Z',
        end_time: '2026-12-20T05:00:00.000Z',
        status: 'HIDDEN',
        display_state: 'HIDDEN_BY_ORGANIZER',
        approval_status: 'APPROVED',
        deleted_at: null,
      });
      feedbacksRepository.getReportSummary.mockResolvedValue({
        total_feedbacks: 2,
        average_rating: '4.50',
        rating_5: 1,
        rating_4: 1,
        rating_3: 0,
        rating_2: 0,
        rating_1: 0,
      });
      feedbacksRepository.findByEventForOrganizer.mockResolvedValue([]);

      const result = await feedbacksService.getEventFeedbackReport('user-1', 'evt-1');

      expect(result.event).toEqual({
        id: 'evt-1',
        title: 'Vietnam Acoustic Nights 2029',
        start_time: '2026-12-20T01:00:00.000Z',
        end_time: '2026-12-20T05:00:00.000Z',
        status: 'HIDDEN',
        display_state: 'HIDDEN_BY_ORGANIZER',
        approval_status: 'APPROVED',
      });
      expect(result.event).not.toHaveProperty('slug');
      expect(result.summary.satisfaction_percent).toBe(100);
    });
  });
});


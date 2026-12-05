const eventLifecycleHelper = require('../../src/modules/events/eventLifecycleHelper');
const {
  submitRescheduleSchema,
  adminReviewRejectSchema,
} = require('../../src/modules/rescheduling/rescheduling.validation');
const {
  buildEventRescheduleEmail,
} = require('../../src/modules/rescheduling/eventRescheduleEmail.template');

jest.mock('../../src/infrastructure/database/db.client', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
}));

jest.mock('../../src/modules/rescheduling/rescheduling.repository', () => ({
  findOrganizerByUserId: jest.fn(),
  findEventForOrganizer: jest.fn(),
  findEventSessionsWithStats: jest.fn(),
  lockSessionsByIds: jest.fn(),
  findActiveLockedSessionIds: jest.fn(),
  findVenueByIdForOrganizer: jest.fn(),
  findSeatMapForVenue: jest.fn(),
  findSessionConflictExcludingSessions: jest.fn(),
  analyzeSeatCompatibility: jest.fn(),
  getAggregateImpactForSessions: jest.fn(),
  createRescheduleRequest: jest.fn(),
  createRescheduleSessionItem: jest.fn(),
  findRequestsByEvent: jest.fn(),
  listAdminRequests: jest.fn(),
  findRequestById: jest.fn(),
  findSessionItemsByRequestId: jest.fn(),
  findTicketResponsesByRequestId: jest.fn(),
  findCustomerResponseByIdForUpdate: jest.fn(),
  findCustomerResponses: jest.fn(),
}));

jest.mock('../../src/modules/notifications/notifications.service', () => ({
  notifyAdmins: jest.fn().mockResolvedValue([]),
  notifyOrganizer: jest.fn().mockResolvedValue([]),
  notifyCustomer: jest.fn().mockResolvedValue([]),
  sendNotificationEmailSafe: jest.fn().mockResolvedValue(true),
  emitRealtimeToUser: jest.fn(),
}));

jest.mock('../../src/modules/refunds/refunds.repository', () => ({
  findExistingActiveRefund: jest.fn(),
  releaseSessionSeat: jest.fn(),
  countActiveOrderTickets: jest.fn(),
}));

jest.mock('../../src/modules/orders/orders.repository', () => ({
  revertPromoCodeUsageForOrder: jest.fn(),
}));

jest.mock('../../src/modules/tickets/tickets.repository', () => ({
  findTicketAccessForStaff: jest.fn(),
  insertStaffScanLog: jest.fn(),
}));

jest.mock('../../src/modules/events/events.repository', () => ({
  findEventVenueId: jest.fn(),
}));

const db = require('../../src/infrastructure/database/db.client');
const reschedulingRepository = require('../../src/modules/rescheduling/rescheduling.repository');
const notificationsService = require('../../src/modules/notifications/notifications.service');
const refundsRepository = require('../../src/modules/refunds/refunds.repository');
const ordersRepository = require('../../src/modules/orders/orders.repository');
const ticketsRepository = require('../../src/modules/tickets/tickets.repository');
const reschedulingService = require('../../src/modules/rescheduling/rescheduling.service');
const ticketsService = require('../../src/modules/tickets/tickets.service');

describe('EventHub Event Rescheduling Architecture & Business Rules', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockResolvedValue({ rows: [] });
  });

  describe('1. Session-scoped sales_blocks isolation (eventLifecycleHelper)', () => {
    const req1 = '11111111-1111-4111-8111-111111111111';
    const session1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const session2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    test('session-scoped RESCHEDULE_REQUESTED block pauses only targeted session, NOT event-wide sales', () => {
      const { updatedBlocks: blocks } = eventLifecycleHelper.addSalesBlock([], {
        reason: 'RESCHEDULE_REQUESTED',
        source: 'ORGANIZER',
        createdBy: 'org-1',
        metadata: {
          scope: 'SESSIONS',
          session_ids: [session1],
          reschedule_request_id: req1,
        },
      });

      // Event-wide pause MUST remain false so Session 2 and Session 3 continue selling normally
      expect(eventLifecycleHelper.isSalesPaused(blocks, 'OPEN')).toBe(false);
      expect(eventLifecycleHelper.getActiveSalesBlocks(blocks)).toHaveLength(1);

      // Targeted session check
      expect(eventLifecycleHelper.isSessionSalesBlocked(blocks, session1)).toBe(true);
      expect(eventLifecycleHelper.isSessionSalesBlocked(blocks, session2)).toBe(false);
    });

    test('releaseRescheduleSalesBlock removes only matching reschedule_request_id block while preserving SPECIFIC blocks', () => {
      let { updatedBlocks: blocks } = eventLifecycleHelper.addSalesBlock([], {
        reason: 'ORGANIZER_PAUSED',
        source: 'ORGANIZER',
        createdBy: 'org-1',
        metadata: { scope: 'SPECIFIC', ticket_type_id: 'tt-9' },
      });
      ({ updatedBlocks: blocks } = eventLifecycleHelper.addSalesBlock(blocks, {
        reason: 'RESCHEDULE_REQUESTED',
        source: 'ORGANIZER',
        createdBy: 'org-1',
        metadata: { scope: 'SESSIONS', session_ids: [session1], reschedule_request_id: req1 },
      }));

      const { updatedBlocks: released, isChanged } = eventLifecycleHelper.releaseRescheduleSalesBlock(blocks, {
        rescheduleRequestId: req1,
        releasedBy: 'admin-1',
      });

      expect(isChanged).toBe(true);
      expect(eventLifecycleHelper.isSessionSalesBlocked(released, session1)).toBe(false);
      expect(released.find((b) => b.reason === 'ORGANIZER_PAUSED').released_at).toBeNull();
      expect(released.find((b) => b.reason === 'RESCHEDULE_REQUESTED').released_at).toBeTruthy();
    });
  });

  describe('2. Zod validation schemas', () => {
    const validFutureStart = new Date(Date.now() + 7 * 86400000).toISOString();
    const validFutureEnd = new Date(Date.now() + 7 * 86400000 + 7200000).toISOString();

    test('rejects short reason_note (<20 chars), missing commitment, or short reject note', () => {
      const shortNote = submitRescheduleSchema.safeParse({
        scope: 'SINGLE_SESSION',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Too short',
        commitment_accepted: true,
        sessions: [
          {
            event_session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            new_start_time: validFutureStart,
            new_end_time: validFutureEnd,
          },
        ],
      });
      expect(shortNote.success).toBe(false);

      const noCommitment = submitRescheduleSchema.safeParse({
        scope: 'SINGLE_SESSION',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Detailed operational reschedule explanation over twenty chars.',
        commitment_accepted: false,
        sessions: [
          {
            event_session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            new_start_time: validFutureStart,
            new_end_time: validFutureEnd,
          },
        ],
      });
      expect(noCommitment.success).toBe(false);

      const badReject = adminReviewRejectSchema.safeParse({ note: 'no' });
      expect(badReject.success).toBe(false);
    });
  });

  describe('3. Organizer submitRescheduleRequest isolation & lock conflict guard', () => {
    const userId = 'user-org-1';
    const orgId = 'org-1';
    const eventId = 'event-1';
    const s1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const s2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const s3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const futureOldStart1 = new Date(Date.now() + 5 * 86400000).toISOString();
    const futureOldEnd1 = new Date(Date.now() + 5 * 86400000 + 7200000).toISOString();
    const futureNewStart1 = new Date(Date.now() + 12 * 86400000).toISOString();
    const futureNewEnd1 = new Date(Date.now() + 12 * 86400000 + 7200000).toISOString();

    function makeMockClient() {
      return {
        query: jest.fn(async () => ({ rows: [] })),
        release: jest.fn(),
      };
    }

    test('SINGLE_SESSION submits request for Session 1 only, does NOT overwrite Session 1 dates before Admin review, and leaves Session 2 & 3 untouched', async () => {
      const client = makeMockClient();
      db.getClient.mockResolvedValue(client);

      reschedulingRepository.findOrganizerByUserId.mockResolvedValue({ id: orgId });
      reschedulingRepository.findEventForOrganizer.mockResolvedValue({
        id: eventId,
        organizer_id: orgId,
        title: 'Concert 3 Sessions',
        status: 'PUBLISHED',
        sales_status: 'OPEN',
        sales_blocks: [],
      });
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([
        { id: s1, name: 'Session 1', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', seat_map_id: 'sm1', status: 'UPCOMING' },
        { id: s2, name: 'Session 2', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', seat_map_id: 'sm1', status: 'UPCOMING' },
        { id: s3, name: 'Session 3', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', seat_map_id: 'sm1', status: 'UPCOMING' },
      ]);
      reschedulingRepository.lockSessionsByIds.mockResolvedValue([
        {
          id: s1,
          session_name: 'Session 1',
          start_time: new Date(Date.now() + 5 * 86400000).toISOString(),
          end_time: new Date(Date.now() + 5 * 86400000 + 7200000).toISOString(),
          venue_id: 'v1',
          seat_map_id: 'sm1',
          status: 'UPCOMING',
        },
      ]);
      reschedulingRepository.findActiveLockedSessionIds.mockResolvedValue([]);
      reschedulingRepository.findSessionConflictExcludingSessions.mockResolvedValue(null);
      reschedulingRepository.analyzeSeatCompatibility.mockResolvedValue({
        venue_changed: false,
        seat_map_changed: false,
        seat_compatibility_status: 'COMPATIBLE_SAME_MAP',
        seat_compatibility_summary: {},
      });
      reschedulingRepository.getAggregateImpactForSessions.mockResolvedValue({
        affected_tickets_count: 120,
        affected_orders_count: 45,
        affected_customers_count: 40,
      });
      reschedulingRepository.createRescheduleRequest.mockResolvedValue({
        id: 'req-123',
        event_id: eventId,
        scope: 'SINGLE_SESSION',
        status: 'PENDING_REVIEW',
      });
      reschedulingRepository.createRescheduleSessionItem.mockResolvedValue({
        id: 'item-1',
        event_session_id: s1,
        session_name: 'Session 1',
      });

      const result = await reschedulingService.submitRescheduleRequest(userId, eventId, {
        scope: 'SINGLE_SESSION',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Cần điều chỉnh lịch phiên 1 vì lịch nghệ sĩ thay đổi.',
        commitment_accepted: true,
        session_changes: [
          {
            session_id: s1,
            new_start_time: futureNewStart1,
            new_end_time: futureNewEnd1,
          },
        ],
      });

      expect(result.request.status).toBe('PENDING_REVIEW');
      // Must NOT update event_sessions immediately upon submission
      const sessionUpdateCalls = client.query.mock.calls.filter(([q]) => q.includes('UPDATE event_sessions'));
      expect(sessionUpdateCalls).toHaveLength(0);
      // Must create session item ONLY for Session 1
      expect(reschedulingRepository.createRescheduleSessionItem).toHaveBeenCalledTimes(1);
      expect(reschedulingRepository.createRescheduleSessionItem.mock.calls[0][0].event_session_id).toBe(s1);
      // Must NOT alter event-wide sales_status and must scope sales_blocks to SESSIONS
      const eventUpdateCall = client.query.mock.calls.find(([q]) => q.includes('UPDATE events'));
      expect(eventUpdateCall[0]).not.toContain('sales_status');
      const savedBlocks = JSON.parse(eventUpdateCall[1][1]);
      expect(savedBlocks[0].metadata.scope).toBe('SESSIONS');
      expect(savedBlocks[0].metadata.session_ids).toEqual([s1]);
      // Must notify admins
      expect(notificationsService.notifyAdmins).toHaveBeenCalledTimes(1);
    });

    test('rejects duplicate request overlapping an already-locked session', async () => {
      const client = makeMockClient();
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findOrganizerByUserId.mockResolvedValue({ id: orgId });
      reschedulingRepository.findEventForOrganizer.mockResolvedValue({
        id: eventId,
        organizer_id: orgId,
        status: 'PUBLISHED',
        sales_blocks: [],
      });
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([
        { id: s1, name: 'Session 1', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', seat_map_id: 'sm1', status: 'UPCOMING' },
      ]);
      reschedulingRepository.lockSessionsByIds.mockResolvedValue([
        {
          id: s1,
          session_name: 'Session 1',
          start_time: new Date(Date.now() + 5 * 86400000).toISOString(),
          end_time: new Date(Date.now() + 5 * 86400000 + 7200000).toISOString(),
          venue_id: 'v1',
          seat_map_id: 'sm1',
          status: 'UPCOMING',
        },
      ]);
      reschedulingRepository.findActiveLockedSessionIds.mockResolvedValue([
        { event_session_id: s1, reschedule_request_id: 'existing-req', session_name: 'Session 1' },
      ]);

      await expect(
        reschedulingService.submitRescheduleRequest(userId, eventId, {
          scope: 'SINGLE_SESSION',
          reason_code: 'VENUE_INCIDENT',
          reason_note: 'Trùng lịch phiên đang có yêu cầu chờ duyệt rồi.',
          commitment_accepted: true,
          session_changes: [{ session_id: s1, new_start_time: futureNewStart1, new_end_time: futureNewEnd1 }],
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    test('ALL_SESSIONS rejects partial subset when non-ended sessions are omitted', async () => {
      const client = makeMockClient();
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findOrganizerByUserId.mockResolvedValue({ id: orgId });
      reschedulingRepository.findEventForOrganizer.mockResolvedValue({
        id: eventId,
        organizer_id: orgId,
        status: 'PUBLISHED',
        sales_blocks: [],
      });
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([
        { id: s1, name: 'Session 1', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', status: 'UPCOMING' },
        { id: s2, name: 'Session 2', start_time: futureOldStart1, end_time: futureOldEnd1, venue_id: 'v1', status: 'UPCOMING' },
      ]);
      reschedulingRepository.lockSessionsByIds.mockResolvedValue([
        {
          id: s1,
          session_name: 'Session 1',
          start_time: new Date(Date.now() + 5 * 86400000).toISOString(),
          end_time: new Date(Date.now() + 5 * 86400000 + 7200000).toISOString(),
          venue_id: 'v1',
          seat_map_id: 'sm1',
          status: 'UPCOMING',
        },
      ]);
      reschedulingRepository.findActiveLockedSessionIds.mockResolvedValue([]);

      await expect(
        reschedulingService.submitRescheduleRequest(userId, eventId, {
          scope: 'ALL_SESSIONS',
          reason_code: 'ORGANIZER_REASON',
          reason_note: 'Thử gửi ALL_SESSIONS nhưng thiếu một phiên.',
          commitment_accepted: true,
          session_changes: [{ session_id: s1, new_start_time: futureNewStart1, new_end_time: futureNewEnd1 }],
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
    });
  });

  describe('4. Admin approveRescheduleRequest & rejectRescheduleRequest', () => {
    const reqId = 'req-approve-1';
    const eventId = 'event-1';
    const s1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const newStart = new Date(Date.now() + 15 * 86400000).toISOString();
    const newEnd = new Date(Date.now() + 15 * 86400000 + 7200000).toISOString();

    test('approveRescheduleRequest updates ONLY affected sessions, sets status POSTPONED, creates per-ticket responses, and preserves IDs', async () => {
      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT * FROM events WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: eventId, title: 'Multi Session Fest', sales_blocks: [], audit_trail: [] }] };
          }
          if (sql.includes('FROM tickets t') && sql.includes("t.status = 'VALID'")) {
            return {
              rows: [
                {
                  ticket_id: 'tk-1',
                  event_session_id: s1,
                  order_id: 'ord-1',
                  customer_id: 'cust-1',
                  session_seat_id: null,
                  resolved_email: 'cust1@example.com',
                  customer_name: 'Customer 1',
                  ticket_code: 'EH-T1',
                  customer_locale: 'vi',
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO event_reschedule_ticket_responses')) {
            return {
              rows: [{ id: 'rtr-1', ticket_id: 'tk-1', customer_id: 'cust-1', response_status: 'PENDING', event_session_id: s1 }],
            };
          }
          if (sql.includes('MIN(start_time)')) {
            return { rows: [{ min_start: newStart, max_end: newEnd }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);

      reschedulingRepository.findRequestById.mockResolvedValue({
        id: reqId,
        event_id: eventId,
        organizer_id: 'org-1',
        organizer_user_id: 'user-org-1',
        event_title: 'Multi Session Fest',
        status: 'PENDING_REVIEW',
        scope: 'SINGLE_SESSION',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Cập nhật lại lịch trình phiên 1.',
        audit_trail: [],
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([
        {
          id: 'rsi-1',
          event_session_id: s1,
          session_name: 'Session 1',
          old_start_time: new Date(Date.now() + 5 * 86400000).toISOString(),
          old_end_time: new Date(Date.now() + 5 * 86400000 + 7200000).toISOString(),
          new_start_time: newStart,
          new_end_time: newEnd,
          new_checkin_start_time: newStart,
          old_venue_id: 'v1',
          new_venue_id: 'v1',
          old_seat_map_id: 'sm1',
          new_seat_map_id: 'sm1',
          seat_compatibility_status: 'COMPATIBLE_SAME_MAP',
          seat_compatibility_summary: {},
        },
      ]);
      reschedulingRepository.lockSessionsByIds.mockResolvedValue([
        {
          id: s1,
          session_name: 'Session 1',
          start_time: new Date(Date.now() + 5 * 86400000).toISOString(),
          end_time: new Date(Date.now() + 5 * 86400000 + 7200000).toISOString(),
          venue_id: 'v1',
          seat_map_id: 'sm1',
          status: 'UPCOMING',
        },
      ]);
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([]);
      reschedulingRepository.findTicketResponsesByRequestId.mockResolvedValue([]);

      await reschedulingService.approveRescheduleRequest('admin-1', reqId, {
        note: 'Approved after verification',
        response_deadline_days: 7,
      });

      const sessionUpdates = client.query.mock.calls.filter(([q]) => q.includes('UPDATE event_sessions'));
      expect(sessionUpdates).toHaveLength(1);
      expect(sessionUpdates[0][1][0]).toBe(s1);
      expect(sessionUpdates[0][1][1]).toBe(newStart);
      const responseInserts = client.query.mock.calls.filter(([q]) =>
        q.includes('INSERT INTO event_reschedule_ticket_responses'),
      );
      expect(responseInserts).toHaveLength(1);
      expect(notificationsService.notifyCustomer).toHaveBeenCalledTimes(1);
    });

    test('rejectRescheduleRequest releases lock & keeps original session schedules unchanged', async () => {
      const { updatedBlocks: blocks } = eventLifecycleHelper.addSalesBlock([], {
        reason: 'RESCHEDULE_REQUESTED',
        source: 'ORGANIZER',
        createdBy: 'user-org-1',
        metadata: { scope: 'SESSIONS', session_ids: [s1], reschedule_request_id: reqId },
      });

      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT * FROM events WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: eventId, status: 'PUBLISHED', sales_blocks: blocks, audit_trail: [] }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findRequestById.mockResolvedValue({
        id: reqId,
        event_id: eventId,
        organizer_user_id: 'user-org-1',
        event_title: 'Multi Session Fest',
        status: 'PENDING_REVIEW',
        audit_trail: [],
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([{ id: 'rsi-1', event_session_id: s1 }]);
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([]);
      reschedulingRepository.findTicketResponsesByRequestId.mockResolvedValue([]);

      await reschedulingService.rejectRescheduleRequest('admin-1', reqId, {
        note: 'Không đủ điều kiện dời lịch trong thời điểm này.',
      });

      const sessionUpdates = client.query.mock.calls.filter(([q]) => q.includes('UPDATE event_sessions'));
      expect(sessionUpdates).toHaveLength(0);
      const unlockCalls = client.query.mock.calls.filter(([q]) =>
        q.includes('SET is_active_lock = FALSE'),
      );
      expect(unlockCalls).toHaveLength(1);
      expect(notificationsService.notifyOrganizer).toHaveBeenCalledTimes(1);
    });
  });

  describe('5. Multi-Session Partial Order Refund & Ticket Choice + Deadline Expiry', () => {
    test('requestRescheduleRefund on one session creates per-ticket refund, keeps multi-session Order active and does NOT revert promo code when sibling ticket in Session 2 remains VALID', async () => {
      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT * FROM orders WHERE id = $1 FOR UPDATE')) {
            return {
              rows: [
                {
                  id: 'ord-multi',
                  order_code: 'EH-MULTI',
                  status: 'PAID',
                  total_amount: 400000,
                  refunded_amount: 0,
                  promo_code_id: 'promo-1',
                  user_id: 'cust-1',
                },
              ],
            };
          }
          if (sql.includes('SELECT * FROM tickets WHERE id = $1 FOR UPDATE')) {
            return {
              rows: [
                {
                  id: 'tk-s1',
                  status: 'VALID',
                  payable_price: 200000,
                  original_price: 250000,
                  session_seat_id: null,
                  ticket_source: 'PAID',
                },
              ],
            };
          }
          if (sql.includes('FROM payment_orders')) {
            return { rows: [{ id: 'po-1', provider: 'PAYOS', provider_payload: {}, status: 'PAID' }] };
          }
          if (sql.includes('INSERT INTO refund_requests')) {
            return { rows: [{ id: 'rf-s1', refund_code: 'RF-RESCHED-1', refund_amount: 200000, status: 'APPROVED' }] };
          }
          if (sql.includes('COUNT(*)::int AS total') && sql.includes('FROM event_reschedule_ticket_responses')) {
            return { rows: [{ total: 1, pending: 0, expired: 0, accepted: 0, refund_requested: 1, active_refunds: 1 }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findCustomerResponseByIdForUpdate.mockResolvedValue({
        id: 'resp-s1',
        reschedule_request_id: 'req-1',
        event_id: 'event-1',
        event_session_id: 's1',
        ticket_id: 'tk-s1',
        order_id: 'ord-multi',
        customer_id: 'cust-1',
        order_user_id: 'cust-1',
        organizer_id: 'org-1',
        organizer_user_id: 'user-org-1',
        event_title: 'Multi Fest',
        ticket_code: 'TK-S1',
        response_status: 'PENDING',
        seat_change_required: false,
        payable_price: 200000,
        audit_trail: [],
      });
      refundsRepository.findExistingActiveRefund.mockResolvedValue(null);
      refundsRepository.countActiveOrderTickets.mockResolvedValue(1); // Sibling ticket tk-s2 in Session 2 stays VALID!

      const out = await reschedulingService.requestRescheduleRefund('cust-1', 'resp-s1', {
        bank_name: 'Vietcombank',
        bank_account_number: '1012345678',
        bank_account_name: 'NGUYEN VAN A',
        note: 'Cannot attend new date for Session 1',
      });

      expect(out.refund_amount).toBe(200000);
      expect(ordersRepository.revertPromoCodeUsageForOrder).not.toHaveBeenCalled();

      // Must mark ONLY tk-s1 as REFUND_REQUESTED
      const ticketUpdates = client.query.mock.calls.filter(([q]) => q.includes("UPDATE tickets SET status = 'REFUND_REQUESTED'"));
      expect(ticketUpdates).toHaveLength(1);
      expect(ticketUpdates[0][1][0]).toBe('tk-s1');

      // Because sibling ticket in Session 2 stays VALID, order keeps REFUND_REQUESTED without cancelling tk-s2
      const orderStatusUpdate = client.query.mock.calls.find(([q]) => q.includes("UPDATE orders SET status = 'REFUND_REQUESTED'"));
      expect(orderStatusUpdate[1][0]).toBe('ord-multi');
    });

    test('processRescheduleDeadlines marks overdue PENDING responses as EXPIRED without deleting or auto-accepting tickets', async () => {
      db.query
        .mockResolvedValueOnce({ rows: [] }) // No due 24h reminders
        .mockResolvedValueOnce({ rows: [{ id: 'resp-expired', reschedule_request_id: 'req-1' }] });

      const summary = await reschedulingService.processRescheduleDeadlines();
      expect(summary).toEqual({ remindersSent: 0, expiredCount: 1 });
      const expireSql = db.query.mock.calls[1][0];
      expect(expireSql).toContain("SET response_status = 'EXPIRED'");
      expect(expireSql).not.toContain('UPDATE tickets');
    });
  });

  describe('6. Staff Check-in enforcement on POSTPONED sessions', () => {
    test('blocks QR verify when session is POSTPONED and ticket still has PENDING reschedule choice', async () => {
      ticketsRepository.findTicketAccessForStaff.mockResolvedValue({
        id: 'tk-pending',
        ticket_code: 'EH-PENDING-1',
        event_id: 'ev-1',
        event_session_id: 's1',
        event_status: 'PUBLISHED',
        session_status: 'POSTPONED',
        has_pending_reschedule_response: true,
        has_staff_access: true,
        status: 'VALID',
        session_start_time: new Date(Date.now() + 1800000).toISOString(),
        checkin_start_time: new Date(Date.now() - 1800000).toISOString(),
        session_end_time: new Date(Date.now() + 7200000).toISOString(),
      });

      await expect(
        ticketsService.staffVerifyTicketByQr('staff-1', { qrCode: 'EH-PENDING-1' }, { skipLog: true }),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining('chưa xác nhận'),
      });
    });

    test('allows QR verify on POSTPONED session once customer accepted the new schedule', async () => {
      ticketsRepository.findTicketAccessForStaff.mockResolvedValue({
        id: 'tk-accepted',
        ticket_code: 'EH-ACCEPTED-1',
        event_id: 'ev-1',
        event_title: 'Rescheduled Fest',
        event_session_id: 's1',
        event_status: 'PUBLISHED',
        session_status: 'POSTPONED',
        has_pending_reschedule_response: false,
        has_staff_access: true,
        status: 'VALID',
        session_start_time: new Date(Date.now() + 1800000).toISOString(),
        checkin_start_time: new Date(Date.now() - 1800000).toISOString(),
        session_end_time: new Date(Date.now() + 7200000).toISOString(),
      });

      const res = await ticketsService.staffVerifyTicketByQr('staff-1', { qrCode: 'EH-ACCEPTED-1' }, { skipLog: true });
      expect(res.ticket_code).toBe('EH-ACCEPTED-1');
      expect(res.status).toBe('VALID');
    });
  });

  describe('7. Per-session Response Deadline Formula (2d, 3d, 7d, 14d, 30d), 48h Guard, Multi-session & Notification Failure/Resend', () => {
    const HOUR_MS = 3600 * 1000;
    const DAY_MS = 24 * HOUR_MS;
    const fixedNow = new Date('2026-12-10T00:00:00.000Z');

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(fixedNow);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test('2-day reschedule (+48h): actual window is 24h (<48h) -> rejected by formula and blocked from Admin approval', async () => {
      const start2d = new Date(fixedNow.getTime() + 2 * DAY_MS).toISOString();
      const end2d = new Date(fixedNow.getTime() + 2 * DAY_MS + 2 * HOUR_MS).toISOString();

      const calc = reschedulingService.computeSessionResponseDeadline({
        notificationSentAt: fixedNow,
        newSessionStartAt: start2d,
      });

      expect(calc.actual_response_window_hours).toBe(24);
      expect(calc.is_eligible).toBe(false);
      expect(calc.shortfall_hours).toBe(24);
      expect(calc.capped_by).toBe('SESSION_START_MINUS_24H');
      expect(calc.warning_reason).toContain('48 giờ');

      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT * FROM events WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: 'ev-2d', title: '2d Event', sales_blocks: [], audit_trail: [] }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findRequestById.mockResolvedValue({
        id: 'req-2d',
        event_id: 'ev-2d',
        status: 'PENDING_REVIEW',
        event_title: '2d Event',
        audit_trail: [],
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([
        {
          id: 'rsi-2d',
          event_session_id: 'sess-2d',
          session_name: 'Phiên dời 2 ngày',
          new_start_time: start2d,
          new_end_time: end2d,
          seat_compatibility_summary: {},
        },
      ]);

      await expect(
        reschedulingService.approveRescheduleRequest('admin-1', 'req-2d', { note: 'Attempt approve 2d' }),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining('48 giờ'),
      });

      const sessionUpdates = client.query.mock.calls.filter(([sql]) => sql.includes('UPDATE event_sessions'));
      expect(sessionUpdates).toHaveLength(0);
    });

    test('3-day reschedule (+72h): actual window is exactly 48h (>=48h) -> allowed and deadline = new_start - 24h', async () => {
      const start3d = new Date(fixedNow.getTime() + 3 * DAY_MS).toISOString();
      const end3d = new Date(fixedNow.getTime() + 3 * DAY_MS + 2 * HOUR_MS).toISOString();
      const expectedDeadline = new Date(fixedNow.getTime() + 48 * HOUR_MS).toISOString();

      const calc = reschedulingService.computeSessionResponseDeadline({
        notificationSentAt: fixedNow,
        newSessionStartAt: start3d,
      });

      expect(calc.actual_response_window_hours).toBe(48);
      expect(calc.is_eligible).toBe(true);
      expect(calc.response_deadline).toBe(expectedDeadline);
      expect(calc.capped_by).toBe('SESSION_START_MINUS_24H');

      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT * FROM events WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: 'ev-3d', title: '3d Event', sales_blocks: [], audit_trail: [] }] };
          }
          if (sql.includes('FROM tickets t') && sql.includes("t.status = 'VALID'")) {
            return {
              rows: [
                {
                  ticket_id: 'tk-3d',
                  event_session_id: 'sess-3d',
                  order_id: 'ord-3d',
                  customer_id: 'cust-3d',
                  resolved_email: 'c3d@example.com',
                  customer_name: 'Customer 3d',
                  ticket_code: 'EH-3D',
                  customer_locale: 'vi',
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO event_reschedule_ticket_responses')) {
            return {
              rows: [{ id: 'rtr-3d', ticket_id: 'tk-3d', customer_id: 'cust-3d', resolved_email: 'c3d@example.com', event_session_id: 'sess-3d', response_status: 'PENDING' }],
            };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);
      reschedulingRepository.findRequestById.mockResolvedValue({
        id: 'req-3d',
        event_id: 'ev-3d',
        organizer_id: 'org-1',
        organizer_user_id: 'user-org-1',
        event_title: '3d Event',
        status: 'PENDING_REVIEW',
        audit_trail: [],
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([
        {
          id: 'rsi-3d',
          event_session_id: 'sess-3d',
          session_name: 'Phiên dời 3 ngày',
          old_start_time: new Date(fixedNow.getTime() + 1 * DAY_MS).toISOString(),
          old_end_time: new Date(fixedNow.getTime() + 1 * DAY_MS + 2 * HOUR_MS).toISOString(),
          new_start_time: start3d,
          new_end_time: end3d,
          new_checkin_start_time: start3d,
          seat_compatibility_summary: {},
        },
      ]);
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([]);
      reschedulingRepository.findTicketResponsesByRequestId.mockResolvedValue([]);
      notificationsService.notifyCustomer.mockResolvedValue({ id: 'notif-3d' });

      await reschedulingService.approveRescheduleRequest('admin-1', 'req-3d', {});

      const deadlineUpdates = db.query.mock.calls.filter(([sql]) =>
        sql.includes('UPDATE event_reschedule_ticket_responses') && sql.includes('response_deadline ='),
      );
      expect(deadlineUpdates).toHaveLength(1);
      expect(deadlineUpdates[0][1][3]).toBe(expectedDeadline);
    });

    test.each([
      { label: '7-day reschedule', daysOffset: 7, expectedHours: 144, expectedCappedBy: 'SESSION_START_MINUS_24H' },
      { label: '14-day reschedule', daysOffset: 14, expectedHours: 168, expectedCappedBy: 'DEFAULT_7_DAYS' },
      { label: '30-day reschedule', daysOffset: 30, expectedHours: 168, expectedCappedBy: 'DEFAULT_7_DAYS' },
    ])('$label (+${daysOffset}d): computes $expectedHours hours ($expectedCappedBy)', ({ daysOffset, expectedHours, expectedCappedBy }) => {
      const newStart = new Date(fixedNow.getTime() + daysOffset * DAY_MS).toISOString();
      const expectedDeadline = new Date(fixedNow.getTime() + expectedHours * HOUR_MS).toISOString();

      const calc = reschedulingService.computeSessionResponseDeadline({
        notificationSentAt: fixedNow,
        newSessionStartAt: newStart,
      });

      expect(calc.is_eligible).toBe(true);
      expect(calc.actual_response_window_hours).toBe(expectedHours);
      expect(calc.capped_by).toBe(expectedCappedBy);
      expect(calc.response_deadline).toBe(expectedDeadline);
    });

    test('multi-session request calculates and stores independent per-session deadlines without clamping later session to earliest session', async () => {
      const startA = new Date(fixedNow.getTime() + 4 * DAY_MS).toISOString(); // cutoff: +3d (72h)
      const endA = new Date(fixedNow.getTime() + 4 * DAY_MS + 2 * HOUR_MS).toISOString();
      const startB = new Date(fixedNow.getTime() + 20 * DAY_MS).toISOString(); // cutoff: +7d (168h)
      const endB = new Date(fixedNow.getTime() + 20 * DAY_MS + 2 * HOUR_MS).toISOString();

      const client = {
        query: jest.fn(async (sql, params) => {
          if (sql.includes('SELECT * FROM events WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: 'ev-multi', title: 'Multi Deadline Fest', sales_blocks: [], audit_trail: [] }] };
          }
          if (sql.includes('FROM tickets t') && sql.includes("t.status = 'VALID'")) {
            return {
              rows: [
                {
                  ticket_id: 'tk-a',
                  event_session_id: 'sess-a',
                  order_id: 'ord-a',
                  customer_id: 'cust-1',
                  resolved_email: 'c1@example.com',
                  customer_name: 'Multi Buyer',
                  ticket_code: 'EH-A',
                },
                {
                  ticket_id: 'tk-b',
                  event_session_id: 'sess-b',
                  order_id: 'ord-b',
                  customer_id: 'cust-1',
                  resolved_email: 'c1@example.com',
                  customer_name: 'Multi Buyer',
                  ticket_code: 'EH-B',
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO event_reschedule_ticket_responses')) {
            const ticketId = params[5];
            const sessionId = params[3];
            return {
              rows: [{
                id: `rtr-${ticketId}`,
                ticket_id: ticketId,
                event_session_id: sessionId,
                customer_id: 'cust-1',
                resolved_email: 'c1@example.com',
                response_status: 'PENDING',
              }],
            };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      db.getClient.mockResolvedValue(client);

      reschedulingRepository.findRequestById.mockResolvedValue({
        id: 'req-multi',
        event_id: 'ev-multi',
        organizer_id: 'org-1',
        organizer_user_id: 'user-org-1',
        event_title: 'Multi Deadline Fest',
        status: 'PENDING_REVIEW',
        audit_trail: [],
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([
        {
          id: 'rsi-a',
          event_session_id: 'sess-a',
          session_name: 'Session Early (+4d)',
          old_start_time: new Date(fixedNow.getTime() + DAY_MS).toISOString(),
          old_end_time: new Date(fixedNow.getTime() + DAY_MS + 2 * HOUR_MS).toISOString(),
          new_start_time: startA,
          new_end_time: endA,
          new_checkin_start_time: startA,
          seat_compatibility_summary: {},
        },
        {
          id: 'rsi-b',
          event_session_id: 'sess-b',
          session_name: 'Session Late (+20d)',
          old_start_time: new Date(fixedNow.getTime() + 2 * DAY_MS).toISOString(),
          old_end_time: new Date(fixedNow.getTime() + 2 * DAY_MS + 2 * HOUR_MS).toISOString(),
          new_start_time: startB,
          new_end_time: endB,
          new_checkin_start_time: startB,
          seat_compatibility_summary: {},
        },
      ]);
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([]);
      reschedulingRepository.findTicketResponsesByRequestId.mockResolvedValue([]);
      notificationsService.notifyCustomer.mockResolvedValue({ id: 'notif-multi' });

      await reschedulingService.approveRescheduleRequest('admin-1', 'req-multi', {});

      const deadlineUpdates = db.query.mock.calls.filter(([sql]) =>
        sql.includes('UPDATE event_reschedule_ticket_responses') && sql.includes('response_deadline ='),
      );
      expect(deadlineUpdates).toHaveLength(2);

      const expectedDeadlineA = new Date(fixedNow.getTime() + 3 * DAY_MS).toISOString();
      const expectedDeadlineB = new Date(fixedNow.getTime() + 7 * DAY_MS).toISOString();

      const updateA = deadlineUpdates.find(([, params]) => params[0].includes('rtr-tk-a'));
      const updateB = deadlineUpdates.find(([, params]) => params[0].includes('rtr-tk-b'));

      expect(updateA[1][3]).toBe(expectedDeadlineA);
      expect(updateB[1][3]).toBe(expectedDeadlineB);

      // Email metadata includes independent per-session deadlines
      const meta = notificationsService.notifyCustomer.mock.calls[0][1].metadata;
      expect(meta.per_session_deadlines['sess-a']).toBe(expectedDeadlineA);
      expect(meta.per_session_deadlines['sess-b']).toBe(expectedDeadlineB);
    });

    test('notification failure leaves notified_at & response_deadline NULL; subsequent resend calculates deadline from resend success timestamp', async () => {
      const start14d = new Date(fixedNow.getTime() + 14 * DAY_MS).toISOString();
      const end14d = new Date(fixedNow.getTime() + 14 * DAY_MS + 2 * HOUR_MS).toISOString();

      const reqObj = {
        id: 'req-fail-retry',
        event_id: 'ev-retry',
        event_title: 'Retry Event',
        status: 'AWAITING_CUSTOMER_RESPONSE',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Cần gửi lại thông báo cho khách hàng chưa nhận được.',
        audit_trail: [],
      };
      const sessItems = [
        {
          id: 'rsi-14',
          event_session_id: 'sess-14',
          session_name: 'Phiên +14 ngày',
          old_start_time: new Date(fixedNow.getTime() + DAY_MS).toISOString(),
          old_end_time: new Date(fixedNow.getTime() + DAY_MS + 2 * HOUR_MS).toISOString(),
          new_start_time: start14d,
          new_end_time: end14d,
          seat_compatibility_summary: {},
        },
      ];
      const responseRow = {
        id: 'rtr-fail',
        reschedule_request_id: 'req-fail-retry',
        reschedule_session_item_id: 'rsi-14',
        event_session_id: 'sess-14',
        ticket_id: 'tk-fail',
        ticket_code: 'EH-FAIL',
        customer_id: 'cust-fail',
        resolved_email: 'fail@example.com',
        customer_name: 'Retry Customer',
        response_status: 'PENDING',
        notified_at: null,
        response_deadline: null,
      };

      // Step 1: Initial notification FAILS -> must NOT update notified_at or response_deadline
      notificationsService.notifyCustomer.mockRejectedValueOnce(new Error('SMTP/DB temporary failure'));
      const failResult = await reschedulingService._dispatchCustomerRescheduleNotifications(
        reqObj,
        sessItems,
        [responseRow],
      );
      expect(failResult).toEqual({ sentCount: 0, failedCount: 1 });
      const updatesAfterFail = db.query.mock.calls.filter(([sql]) =>
        sql.includes('UPDATE event_reschedule_ticket_responses'),
      );
      expect(updatesAfterFail).toHaveLength(0);

      // Step 2: 24 hours later, Admin triggers resend -> SUCCEEDS -> deadline starts from resend timestamp
      const retryTime = new Date(fixedNow.getTime() + 1 * DAY_MS);
      jest.setSystemTime(retryTime);
      reschedulingRepository.findRequestById.mockResolvedValue(reqObj);
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue(sessItems);
      reschedulingRepository.findTicketResponsesByRequestId.mockResolvedValue([responseRow]);
      reschedulingRepository.findEventSessionsWithStats.mockResolvedValue([]);
      notificationsService.notifyCustomer.mockResolvedValueOnce({ id: 'notif-retry-ok' });

      const retryOut = await reschedulingService.resendRescheduleNotifications('admin-1', 'req-fail-retry');
      expect(retryOut.dispatch_result).toEqual({ sentCount: 1, failedCount: 0 });

      const retryUpdates = db.query.mock.calls.filter(([sql]) =>
        sql.includes('UPDATE event_reschedule_ticket_responses') && sql.includes('response_deadline ='),
      );
      expect(retryUpdates).toHaveLength(1);
      // retryTime = fixedNow + 1d, session start = fixedNow + 14d => +13d > +7d -> deadline = retryTime + 7d
      const expectedRetryDeadline = new Date(retryTime.getTime() + 7 * DAY_MS).toISOString();
      expect(new Date(retryUpdates[0][1][1]).toISOString()).toBe(retryTime.toISOString());
      expect(retryUpdates[0][1][3]).toBe(expectedRetryDeadline);
    });

    test('processRescheduleDeadlines strictly expires only PENDING overdue responses, preserving ACCEPTED/REFUND_REQUESTED and passing per-ticket deadlines for reminders', async () => {
      const deadlineSess1 = new Date(fixedNow.getTime() + 12 * HOUR_MS).toISOString();
      db.query
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'rtr-rem-1',
              reschedule_request_id: 'req-rem',
              event_session_id: 'sess-rem-1',
              customer_id: 'cust-rem',
              resolved_email: 'rem@example.com',
              customer_name: 'Rem Customer',
              ticket_code: 'EH-REM-1',
              response_status: 'PENDING',
              response_deadline: deadlineSess1,
            },
          ],
        })
        .mockResolvedValueOnce({ rows: [] }) // reminder update
        .mockResolvedValueOnce({ rows: [{ id: 'rtr-exp-1', reschedule_request_id: 'req-rem' }] }); // expire update

      reschedulingRepository.findRequestById.mockResolvedValue({
        id: 'req-rem',
        event_id: 'ev-rem',
        event_title: 'Reminder Fest',
        reason_code: 'ORGANIZER_REASON',
        reason_note: 'Nhắc phản hồi theo hạn từng phiên.',
        response_deadline: new Date(fixedNow.getTime() + 5 * DAY_MS).toISOString(), // Different from sess-rem-1!
      });
      reschedulingRepository.findSessionItemsByRequestId.mockResolvedValue([
        {
          id: 'rsi-rem-1',
          event_session_id: 'sess-rem-1',
          session_name: 'Phiên sắp hết hạn',
          old_start_time: fixedNow.toISOString(),
          old_end_time: new Date(fixedNow.getTime() + 2 * HOUR_MS).toISOString(),
          new_start_time: new Date(fixedNow.getTime() + 36 * HOUR_MS).toISOString(),
          new_end_time: new Date(fixedNow.getTime() + 38 * HOUR_MS).toISOString(),
        },
      ]);
      notificationsService.notifyCustomer.mockResolvedValueOnce({ id: 'notif-rem-1' });

      const summary = await reschedulingService.processRescheduleDeadlines();
      expect(summary).toEqual({ remindersSent: 1, expiredCount: 1 });

      // Reminder uses ticket's own session deadline, NOT request-level response_deadline
      const remMeta = notificationsService.notifyCustomer.mock.calls[0][1].metadata;
      expect(remMeta.per_session_deadlines['sess-rem-1']).toBe(deadlineSess1);
      expect(remMeta.response_deadline).toBe(deadlineSess1);

      // Expiry SQL never overrides ACCEPTED or REFUND_REQUESTED
      const expireSql = db.query.mock.calls[2][0];
      expect(expireSql).toContain("WHERE response_status = 'PENDING'");
      expect(expireSql).toContain("SET response_status = 'EXPIRED'");
    });
  });

  describe('8. Approved Reschedule Customer Email Template & Real Data', () => {
    it('renders structured 4-section schedule adjustment email from real session/ticket/order/organizer data', () => {
      const { subject, html, text } = buildEventRescheduleEmail({
        customerName: 'Nguyễn Thị Anh Thư',
        eventTitle: 'Van Gogh Timeless - Triển lãm bản quyền',
        organizerName: 'Công Ty Thái Dương',
        reasonCode: 'ORGANIZER_REASON',
        reasonNote: 'Chúng tôi cần bảo trì phòng triển lãm để đảm bảo trải nghiệm tốt nhất.',
        affectedTicketsCount: 2,
        affectedOrdersCount: 1,
        ticketCodes: ['EH-1D95774049', 'EH-B7728C8CD8'],
        sessions: [
          {
            session_name: 'Phiên 12',
            old_start_time: '2026-12-14T02:00:00.000Z',
            old_end_time: '2026-12-14T15:00:00.000Z',
            new_start_time: '2026-12-28T02:00:00.000Z',
            new_end_time: '2026-12-28T15:00:00.000Z',
            venue_changed: false,
            old_venue: { name: 'Tầng 1, Sảnh B2, UDIC Westlake Building' },
            new_venue: { name: 'Tầng 1, Sảnh B2, UDIC Westlake Building' },
            ticket_codes: ['EH-1D95774049', 'EH-B7728C8CD8'],
            response_deadline: '2026-12-11T14:37:00.000Z',
          },
        ],
        locale: 'vi',
      });

      expect(subject).toBe('[EventHub] Thông báo điều chỉnh lịch sự kiện: "Van Gogh Timeless - Triển lãm bản quyền"');
      expect(html).toContain('THÔNG BÁO ĐIỀU CHỈNH LỊCH SỰ KIỆN');
      expect(html).toContain('1. Lý do điều chỉnh lịch');
      expect(html).toContain('2. Chi tiết các phiên bị ảnh hưởng');
      expect(html).toContain('3. Các phương án dành cho bạn');
      expect(html).toContain('4. Lưu ý quan trọng');
      expect(html).toContain('09:00 - 22:00, 14/12/2026');
      expect(html).toContain('09:00 - 22:00, 28/12/2026');
      expect(html).toContain('Không thay đổi');
      expect(html).toContain('2 vé thuộc 1 đơn hàng (EH-1D95774049, EH-B7728C8CD8)');
      expect(html).toContain('21:37, ngày 11/12/2026');
      expect(html).toContain('Công Ty Thái Dương - EventHub');
      expect(html).not.toContain('8 vé thuộc 5 đơn hàng');
      expect(text).toContain('Phiên 12');
      expect(text).toContain('Không thay đổi');
    });

    it('renders new venue name when venue_changed is true and keeps per-session deadlines cleanly', () => {
      const { html } = buildEventRescheduleEmail({
        customerName: 'Khách hàng B',
        eventTitle: 'Acoustic Night',
        reasonCode: 'VENUE_INCIDENT',
        reasonNote: 'Chuyển địa điểm để mở rộng sân khấu phục vụ khách tham dự.',
        affectedTicketsCount: 1,
        affectedOrdersCount: 1,
        ticketCodes: ['EH-NEWVENUE'],
        sessions: [
          {
            session_name: 'Đêm 1',
            old_start_time: '2026-12-20T12:00:00.000Z',
            old_end_time: '2026-12-20T15:00:00.000Z',
            new_start_time: '2026-12-27T12:00:00.000Z',
            new_end_time: '2026-12-27T15:00:00.000Z',
            venue_changed: true,
            old_venue: { name: 'Nhà hát cũ', city: 'Hà Nội' },
            new_venue: { name: 'Cung Văn Hóa Hữu Nghị', city: 'Hà Nội' },
            ticket_codes: ['EH-NEWVENUE'],
            response_deadline: '2026-12-18T12:00:00.000Z',
          },
        ],
        locale: 'vi',
      });

      expect(html).toContain('Nhà hát cũ, Hà Nội');
      expect(html).toContain('Cung Văn Hóa Hữu Nghị, Hà Nội');
      expect(html).toContain('Ban tổ chức sự kiện - EventHub');
    });
  });
});

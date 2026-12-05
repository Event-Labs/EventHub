const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });

jest.mock('../../src/infrastructure/email/email.service', () => ({
  sendEmail: jest.fn().mockResolvedValue({ messageId: 'mock-smtp-ok' }),
}));

const db = require('../../src/infrastructure/database/db.client');
const { client: redisClient } = require('../../src/infrastructure/redis/redis.client');
const emailService = require('../../src/infrastructure/email/email.service');
const reschedulingService = require('../../src/modules/rescheduling/rescheduling.service');
const { runRescheduleDeadlineJobSafely } = require('../../src/modules/notifications/notifications.scheduler');
const eventsService = require('../../src/modules/events/events.service');
const eventsRepository = require('../../src/modules/events/events.repository');
const ordersRepository = require('../../src/modules/orders/orders.repository');
const refundsService = require('../../src/modules/refunds/refunds.service');
const ticketsRepository = require('../../src/modules/tickets/tickets.repository');
const organizerEventsService = require('../../src/modules/organizer/organizerEvents.service');

jest.setTimeout(45000);

describe('Event Rescheduling Full Lifecycle Integration Suite (15 Mandatory Scenarios)', () => {
  const createdUserIds = [];
  const createdEventIds = [];
  const createdVenueIds = [];
  const createdSeatMapIds = [];
  const createdOrganizerIds = [];

  let adminUserId;
  let orgUserId;
  let organizerId;
  let staffUserId;
  let custAId;
  let custBId;
  let custCId;
  let venueId;

  const uniqueSlug = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  async function createTestUser(roleName, label) {
    const email = `${uniqueSlug(label)}@test.eventhub.local`;
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified, locale)
       VALUES ($1, $2, 'ACTIVE', true, 'vi')
       RETURNING id, email, full_name`,
      [email, `Test ${label}`],
    );
    createdUserIds.push(user.id);
    return user;
  }

  async function createSeatMapWithSeats(targetVenueId, label, seatSpecs) {
    const { rows: [sm] } = await db.query(
      `INSERT INTO seat_maps (venue_id, name, rows_count, cols_count)
       VALUES ($1, $2, 5, 10) RETURNING id`,
      [targetVenueId, label],
    );
    createdSeatMapIds.push(sm.id);

    const zones = {};
    const seats = {};
    for (const spec of seatSpecs) {
      if (!zones[spec.zone]) {
        const { rows: [z] } = await db.query(
          `INSERT INTO seat_zones (seat_map_id, name, color) VALUES ($1, $2, '#C99A47') RETURNING id`,
          [sm.id, spec.zone],
        );
        zones[spec.zone] = z.id;
      }
      const { rows: [s] } = await db.query(
        `INSERT INTO seats (seat_map_id, zone_id, row_label, seat_number, is_disabled)
         VALUES ($1, $2, $3, $4, false) RETURNING id`,
        [sm.id, zones[spec.zone], spec.row, spec.num],
      );
      seats[`${spec.row}${spec.num}`] = s.id;
    }
    return { seatMapId: sm.id, zones, seats };
  }

  async function createPublishedEventWithSessions(sessionsConfig) {
    const { rows: [ev] } = await db.query(
      `INSERT INTO events (
         title, slug, organizer_id, status, visibility, approval_status, sales_status,
         display_state, start_time, end_time, sales_blocks
       )
       VALUES (
         $1, $2, $3, 'PUBLISHED', 'PUBLIC', 'APPROVED', 'ON_SALE',
         'VISIBLE', NOW() + INTERVAL '8 days', NOW() + INTERVAL '30 days', '[]'::jsonb
       )
       RETURNING *`,
      [`Resched Test ${uniqueSlug('ev')}`, uniqueSlug('resched-ev'), organizerId],
    );
    createdEventIds.push(ev.id);

    await db.query(
      `INSERT INTO event_staffs (event_id, staff_id, assigned_by)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [ev.id, staffUserId, orgUserId],
    );

    const sessions = [];
    for (const cfg of sessionsConfig) {
      const startOffsetDays = cfg.startOffsetDays ?? 10;
      const { rows: [sess] } = await db.query(
        `INSERT INTO event_sessions (
           event_id, venue_id, seat_map_id, session_name,
           start_time, end_time, checkin_start_time, status
         )
         VALUES (
           $1, $2, $3, $4,
           NOW() + ($5 || ' days')::interval,
           NOW() + ($5 || ' days')::interval + INTERVAL '3 hours',
           NOW() + ($5 || ' days')::interval - INTERVAL '1 hour',
           'UPCOMING'
         )
         RETURNING *`,
        [ev.id, cfg.venueId || venueId, cfg.seatMapId || null, cfg.name, String(startOffsetDays)],
      );

      let gaTicketType = null;
      if (cfg.gaCapacity && cfg.gaCapacity > 0) {
        const { rows: [ttGa] } = await db.query(
          `INSERT INTO ticket_types (event_session_id, name, price, quantity, max_per_order, is_seated, sale_start, sale_end)
           VALUES ($1, $2, $3, $4, 10, false, NOW() - INTERVAL '1 day', NOW() + INTERVAL '25 days')
           RETURNING *`,
          [sess.id, `${cfg.name} GA`, cfg.gaPrice ?? 100000, cfg.gaCapacity],
        );
        gaTicketType = ttGa;
      }

      let seatedTicketType = null;
      const sessionSeatsByLabel = {};
      if (cfg.seatMapId && cfg.seats) {
        const { rows: [ttSeated] } = await db.query(
          `INSERT INTO ticket_types (event_session_id, name, price, quantity, max_per_order, is_seated, sale_start, sale_end)
           VALUES ($1, $2, $3, $4, 10, true, NOW() - INTERVAL '1 day', NOW() + INTERVAL '25 days')
           RETURNING *`,
          [sess.id, `${cfg.name} VIP`, cfg.seatedPrice ?? 250000, Object.keys(cfg.seats).length],
        );
        seatedTicketType = ttSeated;
        for (const [label, seatId] of Object.entries(cfg.seats)) {
          const { rows: [ss] } = await db.query(
            `INSERT INTO session_seats (event_session_id, seat_id, status)
             VALUES ($1, $2, 'AVAILABLE') RETURNING *`,
            [sess.id, seatId],
          );
          await db.query(
            `INSERT INTO ticket_type_seats (ticket_type_id, seat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [ttSeated.id, seatId],
          );
          sessionSeatsByLabel[label] = ss;
        }
      }

      sessions.push({
        session: sess,
        gaTicketType,
        seatedTicketType,
        sessionSeatsByLabel,
      });
    }

    return { event: ev, sessions };
  }

  async function issuePaidOrderWithTickets({ user, eventId, items }) {
    const subtotal = items.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity || 1), 0);
    const { rows: [order] } = await db.query(
      `INSERT INTO orders (
         user_id, organizer_id, buyer_name, buyer_email, order_code,
         status, payment_method, subtotal, discount_amount, platform_fee, total_amount
       )
       VALUES ($1, $2, $3, $4, $5, 'PAID', 'PAYOS', $6, 0, 0, $6)
       RETURNING *`,
      [user.id, organizerId, user.full_name, user.email, uniqueSlug('ORD').toUpperCase(), subtotal],
    );

    const { rows: [paymentOrder] } = await db.query(
      `INSERT INTO payment_orders (
         order_id, organizer_id, payment_owner_type, reference_type, reference_id,
         provider, provider_order_code, amount, currency, description, status,
         payer_bank_id, payer_account_number, payer_account_name, paid_at
       )
       VALUES ($1, $2, 'ORGANIZER', 'TICKET_ORDER', $1, 'PAYOS', $3, $4, 'VND', 'Test Order', 'PAID', '970422', '1012345668', $5, NOW())
       RETURNING *`,
      [order.id, organizerId, Math.floor(100000000 + Math.random() * 899999999), subtotal, user.full_name.toUpperCase()],
    );

    const tickets = [];
    for (const item of items) {
      const qty = item.sessionSeatId ? 1 : Number(item.quantity || 1);
      const { rows: [oi] } = await db.query(
        `INSERT INTO order_items (order_id, ticket_type_id, session_seat_id, quantity, unit_price, final_price)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [order.id, item.ticketTypeId, item.sessionSeatId || null, qty, item.price, Number(item.price) * qty],
      );

      for (let idx = 0; idx < qty; idx++) {
        const tCode = `EH-${uniqueSlug('TK').toUpperCase().slice(0, 14)}`;
        const { rows: [t] } = await db.query(
          `INSERT INTO tickets (
             order_item_id, event_id, event_session_id, ticket_type_id, session_seat_id,
             ticket_code, qr_code, attendee_name, attendee_email, status, ticket_source,
             original_price, discount_allocated, payable_price
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'VALID', 'PAID', $10, 0, $10)
           RETURNING *`,
          [oi.id, eventId, item.sessionId, item.ticketTypeId, item.sessionSeatId || null, tCode, tCode, user.full_name, user.email, item.price],
        );
        tickets.push(t);
      }

      if (item.sessionSeatId) {
        await db.query(
          `UPDATE session_seats SET status = 'SOLD', order_id = $1, held_by = NULL, held_until = NULL WHERE id = $2`,
          [order.id, item.sessionSeatId],
        );
      }
    }

    return { order, paymentOrder, tickets };
  }

  beforeAll(async () => {
    const admin = await createTestUser('ADMIN', 'admin');
    const orgUser = await createTestUser('ORGANIZER', 'org');
    const staffUser = await createTestUser('STAFF', 'staff');
    const custA = await createTestUser('CUSTOMER', 'custA');
    const custB = await createTestUser('CUSTOMER', 'custB');
    const custC = await createTestUser('CUSTOMER', 'custC');

    adminUserId = admin.id;
    orgUserId = orgUser.id;
    staffUserId = staffUser.id;
    custAId = custA.id;
    custBId = custB.id;
    custCId = custC.id;

    const { rows: [org] } = await db.query(
      `INSERT INTO organizers (user_id, organization_name)
       VALUES ($1, 'Integration Test Organizer')
       RETURNING id`,
      [orgUserId],
    );
    organizerId = org.id;
    createdOrganizerIds.push(org.id);

    const { rows: [venue] } = await db.query(
      `INSERT INTO venues (organizer_id, name, address_line, district, city, country)
       VALUES ($1, 'Resched Integration Arena', '100 Test Blvd', 'Tay Ho', 'Ha Noi', 'Viet Nam')
       RETURNING id`,
      [organizerId],
    );
    venueId = venue.id;
    createdVenueIds.push(venue.id);
  });

  afterAll(async () => {
    try {
      if (createdEventIds.length > 0) {
        await db.query(`DELETE FROM staff_scan_logs WHERE event_id = ANY($1::uuid[])`, [createdEventIds]).catch(() => {});
        await db.query(`DELETE FROM notifications WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM event_reschedule_ticket_responses WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM refund_requests WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM event_reschedule_session_items WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM event_reschedule_requests WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(
          `DELETE FROM ticket_holds WHERE ticket_type_id IN (
             SELECT tt.id FROM ticket_types tt JOIN event_sessions es ON es.id = tt.event_session_id WHERE es.event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(`DELETE FROM ticket_hold_sessions WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM tickets WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(
          `UPDATE session_seats SET order_id = NULL WHERE event_session_id IN (
             SELECT id FROM event_sessions WHERE event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(
          `DELETE FROM payment_orders WHERE order_id IN (
             SELECT DISTINCT oi.order_id FROM order_items oi
             JOIN ticket_types tt ON tt.id = oi.ticket_type_id
             JOIN event_sessions es ON es.id = tt.event_session_id
             WHERE es.event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(
          `DELETE FROM orders WHERE id IN (
             SELECT DISTINCT oi.order_id FROM order_items oi
             JOIN ticket_types tt ON tt.id = oi.ticket_type_id
             JOIN event_sessions es ON es.id = tt.event_session_id
             WHERE es.event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(
          `DELETE FROM session_seats WHERE event_session_id IN (
             SELECT id FROM event_sessions WHERE event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(
          `DELETE FROM ticket_type_seats WHERE ticket_type_id IN (
             SELECT tt.id FROM ticket_types tt JOIN event_sessions es ON es.id = tt.event_session_id WHERE es.event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(
          `DELETE FROM ticket_types WHERE event_session_id IN (
             SELECT id FROM event_sessions WHERE event_id = ANY($1::uuid[])
           )`,
          [createdEventIds],
        );
        await db.query(`DELETE FROM event_staffs WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM event_sessions WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
        await db.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [createdEventIds]);
      }
      if (createdSeatMapIds.length > 0) {
        await db.query(`DELETE FROM seats WHERE seat_map_id = ANY($1::uuid[])`, [createdSeatMapIds]);
        await db.query(`DELETE FROM seat_zones WHERE seat_map_id = ANY($1::uuid[])`, [createdSeatMapIds]);
        await db.query(`DELETE FROM seat_maps WHERE id = ANY($1::uuid[])`, [createdSeatMapIds]);
      }
      if (createdVenueIds.length > 0) {
        await db.query(`DELETE FROM venues WHERE id = ANY($1::uuid[])`, [createdVenueIds]);
      }
      if (createdOrganizerIds.length > 0) {
        await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdOrganizerIds]);
      }
      if (createdUserIds.length > 0) {
        await db.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
    } catch (cleanupErr) {
      console.error('Cleanup error:', cleanupErr.message);
    } finally {
      await db.pool.end().catch(() => {});
      if (redisClient && typeof redisClient.quit === 'function') {
        await redisClient.quit().catch(() => {});
      }
    }
  });

  test('Scenarios 1 & 15 & Organizer Direct Edit Guard: Single-session event reschedule locks sales, blocks all booking/edit paths, never auto-reopens on Admin approve', async () => {
    const sm = await createSeatMapWithSeats(venueId, 'S1 Map', [
      { zone: 'VIP', row: 'A', num: '01' },
      { zone: 'VIP', row: 'A', num: '02' },
    ]);
    const { event, sessions } = await createPublishedEventWithSessions([
      { name: 'Single Session', startOffsetDays: 10, gaCapacity: 5, gaPrice: 100000, seatMapId: sm.seatMapId, seats: sm.seats },
    ]);
    const s1 = sessions[0];

    const newStart = new Date(Date.now() + 20 * 86400000).toISOString();
    const newEnd = new Date(Date.now() + 20 * 86400000 + 3 * 3600000).toISOString();

    const submitted = await reschedulingService.submitRescheduleRequest(orgUserId, event.id, {
      scope: 'ALL_SESSIONS',
      reason_code: 'ORGANIZER_REASON',
      reason_note: 'Dời lịch sự kiện 1 phiên để nâng cấp hệ thống âm thanh ánh sáng.',
      commitment_accepted: true,
      session_changes: [{ session_id: s1.session.id, new_start_time: newStart, new_end_time: newEnd, venue_change_mode: 'KEEP' }],
    });
    expect(submitted.request.status).toBe('PENDING_REVIEW');

    // Scenario 15: Direct edit, availability check, hold, checkout, zero-amount, complimentary booking MUST all be blocked while locked
    await expect(
      organizerEventsService.updateSession(orgUserId, event.id, s1.session.id, { session_name: 'Hijack' }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const avail = await eventsService.checkTicketAvailability({
      event_id: event.id,
      items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1 }],
    });
    expect(avail.available).toBe(false);

    await expect(
      eventsRepository.holdSeats(custAId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      ordersRepository.createPendingCheckout({
        userId: custAId,
        eventId: event.id,
        buyer: { name: 'A', email: 'a@example.com' },
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      ordersRepository.createStaffComplimentaryBooking({
        staffId: staffUserId,
        staffRoles: ['ORGANIZER'],
        eventId: event.id,
        buyer: { name: 'VIP Guest', email: 'vip@example.com' },
        complimentaryReason: 'Press pass test',
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Admin approves (with 0 sold tickets) -> sales MUST STILL NOT auto-reopen
    await reschedulingService.approveRescheduleRequest(adminUserId, submitted.request.id, { note: 'Approved single session' });
    const reqs = await reschedulingService.listOrganizerRescheduleRequests(orgUserId, event.id);
    expect(reqs[0].status).toBe('COMPLETED');
    expect(reqs[0].sales_reopened).toBe(false);
    expect(reqs[0].can_reopen_sales).toBe(true);

    // Booking still blocked until Organizer explicitly reopens sales
    await expect(
      eventsRepository.holdSeats(custAId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('Scenarios 2, 3, 4, 5, 7, 9: Multi-session partial reschedule, multi-session order, Accept + Refund + Seat release + Reopen Sales', async () => {
    const sm1 = await createSeatMapWithSeats(venueId, 'M1 Map', [
      { zone: 'VIP', row: 'A', num: '01' },
      { zone: 'VIP', row: 'A', num: '02' },
    ]);
    const sm2 = await createSeatMapWithSeats(venueId, 'M2 Map', [
      { zone: 'STD', row: 'B', num: '01' },
    ]);
    const { event, sessions } = await createPublishedEventWithSessions([
      { name: 'Phiên 1 (Sẽ dời)', startOffsetDays: 10, gaCapacity: 2, gaPrice: 100000, seatMapId: sm1.seatMapId, seats: sm1.seats },
      { name: 'Phiên 2 (Giữ nguyên)', startOffsetDays: 12, gaCapacity: 5, gaPrice: 100000, seatMapId: sm2.seatMapId, seats: sm2.seats },
    ]);
    const s1 = sessions[0];
    const s2 = sessions[1];

    const { rows: [userA] } = await db.query(`SELECT id, email, full_name FROM users WHERE id = $1`, [custAId]);
    const { rows: [userB] } = await db.query(`SELECT id, email, full_name FROM users WHERE id = $1`, [custBId]);

    // Scenario 3: Cust A buys ONE multi-session order: 1 GA on S1 + 1 Seated on S2
    const multiOrder = await issuePaidOrderWithTickets({
      user: userA,
      eventId: event.id,
      items: [
        { sessionId: s1.session.id, ticketTypeId: s1.gaTicketType.id, price: 100000, quantity: 1 },
        { sessionId: s2.session.id, ticketTypeId: s2.seatedTicketType.id, sessionSeatId: s2.sessionSeatsByLabel.B01.id, price: 250000, quantity: 1 },
      ],
    });
    // Cust B buys 1 Seated A01 on S1
    await issuePaidOrderWithTickets({
      user: userB,
      eventId: event.id,
      items: [
        { sessionId: s1.session.id, ticketTypeId: s1.seatedTicketType.id, sessionSeatId: s1.sessionSeatsByLabel.A01.id, price: 250000, quantity: 1 },
      ],
    });
    // Cust B also buys 1 GA on S1 (so GA S1 sold = 2/2, full capacity)
    await issuePaidOrderWithTickets({
      user: userB,
      eventId: event.id,
      items: [
        { sessionId: s1.session.id, ticketTypeId: s1.gaTicketType.id, price: 100000, quantity: 1 },
      ],
    });

    const newStartS1 = new Date(Date.now() + 25 * 86400000).toISOString();
    const newEndS1 = new Date(Date.now() + 25 * 86400000 + 3 * 3600000).toISOString();

    // Reschedule ONLY Session 1
    const sub = await reschedulingService.submitRescheduleRequest(orgUserId, event.id, {
      scope: 'SINGLE_SESSION',
      reason_code: 'VENUE_INCIDENT',
      reason_note: 'Phiên 1 dời lịch do sửa chữa sảnh chính tầng 1, Phiên 2 giữ nguyên.',
      commitment_accepted: true,
      session_changes: [{ session_id: s1.session.id, new_start_time: newStartS1, new_end_time: newEndS1, venue_change_mode: 'KEEP' }],
    });

    const detail = await reschedulingService.approveRescheduleRequest(adminUserId, sub.request.id, { note: 'Approve S1 only' });

    // Scenario 2: Session 1 is POSTPONED, Session 2 stays UPCOMING & bookable
    const { rows: sessRows } = await db.query(`SELECT id, status FROM event_sessions WHERE event_id = $1`, [event.id]);
    const s1Db = sessRows.find((r) => r.id === s1.session.id);
    const s2Db = sessRows.find((r) => r.id === s2.session.id);
    expect(s1Db.status).toBe('POSTPONED');
    expect(s2Db.status).toBe('UPCOMING');

    // Public card must NOT treat S1 reschedule lock as event-wide pause
    const cardAvailS2 = await eventsService.checkTicketAvailability({
      event_id: event.id,
      items: [{ ticket_type_id: s2.gaTicketType.id, quantity: 1 }],
    });
    expect(cardAvailS2.available).toBe(true);

    // Only S1 tickets received responses (CustA S1 GA, CustB S1 Seated A01, CustB S1 GA = 3); CustA S2 B01 is unaffected
    expect(detail.ticket_responses).toHaveLength(3);
    const respCustA_S1 = detail.ticket_responses.find((r) => r.customer_id === custAId && r.event_session_id === s1.session.id);
    const respCustB_Seated = detail.ticket_responses.find((r) => r.customer_id === custBId && r.ticket_code);
    const responsesB = detail.ticket_responses.filter((r) => r.customer_id === custBId);
    const respCustB_A01 = responsesB.find((r) => r.seat_label === 'A01' || r.ticket_id);
    expect(respCustA_S1).toBeTruthy();

    // Scenario 4: Cust A ACCEPTS S1 GA ticket
    await reschedulingService.acceptNewSchedule(custAId, respCustA_S1.id, { note: 'OK S1' });
    const { rows: [tA_after] } = await db.query(`SELECT status FROM tickets WHERE id = $1`, [respCustA_S1.ticket_id]);
    expect(tA_after.status).toBe('VALID');

    // Scenario 5: Cust B requests REFUND on ALL their S1 tickets (including A01 seated + 1 GA)
    for (const rB of responsesB) {
      await reschedulingService.requestRescheduleRefund(custBId, rB.id, {
        bank_name: 'Vietcombank',
        bank_account_number: '1019998888',
        bank_account_name: 'TEST CUSTB',
      });
    }

    // Seat A01 & GA capacity MUST still stay SOLD/occupied while refund is only APPROVED (not yet REFUNDED)
    // Early reopen is allowed once PENDING === 0 because inventory is isolated, yet REFUND_REQUESTED seat A01 must NOT be buyable!
    const { rows: [seatA01Mid] } = await db.query(`SELECT status FROM session_seats WHERE id = $1`, [s1.sessionSeatsByLabel.A01.id]);
    expect(seatA01Mid.status).toBe('SOLD');
    const orgReqsMid = await reschedulingService.listOrganizerRescheduleRequests(orgUserId, event.id);
    expect(orgReqsMid[0].can_reopen_sales).toBe(true);

    // Scenario 9 (Early Reopen while refunds are in-progress): Organizer reopens sales -> A01 & refunded GA stay locked, only unsold A02 is buyable!
    const reopened = await reschedulingService.reopenRescheduledSales(orgUserId, event.id, sub.request.id, { note: 'Early reopen S1' });
    expect(reopened.sales_reopened).toBe(true);
    expect(reopened.status).toBe('PROCESSING_REFUNDS');

    await expect(
      eventsRepository.holdSeats(custCId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.A01.id] }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Scenario 7: Complete refunds cleanly via RefundsService
    const { rows: refundRows } = await db.query(
      `SELECT id, refund_amount FROM refund_requests WHERE reschedule_request_id = $1`,
      [sub.request.id],
    );
    expect(refundRows).toHaveLength(responsesB.length);
    for (const rf of refundRows) {
      await refundsService.processRefundByOrganizer(
        orgUserId,
        rf.id,
        { action: 'CONFIRM_REFUNDED', refund_method: 'MANUAL_BANK_TRANSFER', transaction_ref: `TX-${rf.id.slice(0, 6)}` },
        orgUserId,
        'ORGANIZER',
      );
    }

    // Seat A01 must now be RELEASED to 'AVAILABLE' and request transitions to COMPLETED
    const { rows: [seatA01Released] } = await db.query(`SELECT status FROM session_seats WHERE id = $1`, [s1.sessionSeatsByLabel.A01.id]);
    expect(seatA01Released.status).toBe('AVAILABLE');
    const orgReqsAfterRefund = await reschedulingService.listOrganizerRescheduleRequests(orgUserId, event.id);
    expect(orgReqsAfterRefund[0].status).toBe('COMPLETED');

    // Verify Cust A's Session 2 ticket inside same multi-session order remained VALID & order is back to PAID
    const { rows: [ordAfter] } = await db.query(`SELECT status FROM orders WHERE id = $1`, [multiOrder.order.id]);
    expect(ordAfter.status).toBe('PAID');
    const tkA_S2 = multiOrder.tickets.find((t) => t.event_session_id === s2.session.id);
    const { rows: [tkS2Db] } = await db.query(`SELECT status FROM tickets WHERE id = $1`, [tkA_S2.id]);
    expect(tkS2Db.status).toBe('VALID');

    // After reopen & refund completion: Cust C can buy freed seat A01 AND 1 freed GA slot (1/2 was kept by Cust A; trying to buy 2 GA fails!)
    await expect(
      eventsRepository.holdSeats(custCId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 2, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const holdFreed = await eventsRepository.holdSeats(custCId, {
      event_id: event.id,
      items: [
        { ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] },
        { ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.A01.id] },
      ],
    });
    expect(holdFreed.items.length).toBeGreaterThanOrEqual(1);
    expect(holdFreed.seats.map((s) => s.session_seat_id)).toContain(s1.sessionSeatsByLabel.A01.id);
    await eventsRepository.releaseSeatHolds(custCId, { event_id: event.id });
  });

  test('Scenarios 6, 10, 14: Deadline job expires idempotently (notifications sent, seat/ticket kept VALID, check-in succeeds even WITHOUT reopening sales)', async () => {
    const sm = await createSeatMapWithSeats(venueId, 'Exp Map', [{ zone: 'VIP', row: 'C', num: '01' }]);
    const { event, sessions } = await createPublishedEventWithSessions([
      { name: 'Expiry Session', startOffsetDays: 10, gaCapacity: 1, gaPrice: 100000, seatMapId: sm.seatMapId, seats: sm.seats },
    ]);
    const s1 = sessions[0];
    const { rows: [userA] } = await db.query(`SELECT id, email, full_name FROM users WHERE id = $1`, [custAId]);

    const ord = await issuePaidOrderWithTickets({
      user: userA,
      eventId: event.id,
      items: [
        { sessionId: s1.session.id, ticketTypeId: s1.seatedTicketType.id, sessionSeatId: s1.sessionSeatsByLabel.C01.id, price: 250000, quantity: 1 },
      ],
    });

    const newStart = new Date(Date.now() + 35 * 86400000).toISOString();
    const newEnd = new Date(Date.now() + 35 * 86400000 + 3 * 3600000).toISOString();
    const sub = await reschedulingService.submitRescheduleRequest(orgUserId, event.id, {
      scope: 'ALL_SESSIONS',
      reason_code: 'WEATHER_FORCE_MAJEURE',
      reason_note: 'Chuyển ngày tổ chức do thời tiết xấu theo cảnh báo khu vực.',
      commitment_accepted: true,
      session_changes: [{ session_id: s1.session.id, new_start_time: newStart, new_end_time: newEnd, venue_change_mode: 'KEEP' }],
    });
    const approved = await reschedulingService.approveRescheduleRequest(adminUserId, sub.request.id, {});
    const respId = approved.ticket_responses[0].id;

    // Backdate response_deadline to past so scheduled job catches it
    await db.query(
      `UPDATE event_reschedule_ticket_responses SET response_deadline = NOW() - INTERVAL '1 hour' WHERE id = $1`,
      [respId],
    );

    // Scenario 14: Run scheduled job multiple times (concurrent + repeat) -> idempotent!
    const run1 = await reschedulingService.processRescheduleDeadlines();
    await runRescheduleDeadlineJobSafely();
    expect(run1.expiredCount).toBe(1);

    const { rows: [expResp] } = await db.query(`SELECT response_status, audit_trail FROM event_reschedule_ticket_responses WHERE id = $1`, [respId]);
    expect(expResp.response_status).toBe('EXPIRED');
    const expireAudits = expResp.audit_trail.filter((a) => a.action === 'EXPIRE_NO_RESPONSE');
    expect(expireAudits).toHaveLength(1);

    // Scenario 6: Customer cannot accept or refund after EXPIRED, ticket & seat stay VALID/SOLD
    await expect(reschedulingService.acceptNewSchedule(custAId, respId, {})).rejects.toMatchObject({ statusCode: 409 });
    await expect(reschedulingService.requestRescheduleRefund(custAId, respId, {})).rejects.toMatchObject({ statusCode: 409 });

    const { rows: [tDb] } = await db.query(`SELECT status FROM tickets WHERE id = $1`, [ord.tickets[0].id]);
    const { rows: [sDb] } = await db.query(`SELECT status FROM session_seats WHERE id = $1`, [s1.sessionSeatsByLabel.C01.id]);
    expect(tDb.status).toBe('VALID');
    expect(sDb.status).toBe('SOLD');

    // Scenario 10: Organizer does NOT reopen sales -> sales remain blocked, yet EXPIRED ticket CAN check in once session window opens!
    await expect(
      eventsRepository.holdSeats(custBId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.gaTicketType.id, quantity: 1, session_seat_ids: [] }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await db.query(
      `UPDATE event_sessions SET checkin_start_time = NOW() - INTERVAL '30 minutes' WHERE id = $1`,
      [s1.session.id],
    );
    const checkInRes = await ticketsRepository.checkInTicket(ord.tickets[0].id, staffUserId, 'QR');
    expect(checkInRes.state).toBe('CHECKED_IN');
    expect(checkInRes.ticket.status).toBe('USED');
  });

  test('Scenario 8: Failed reschedule refund & Organizer Reject attempt keep ticket REFUND_REQUESTED, seat SOLD, and block Reopen Sales', async () => {
    const sm = await createSeatMapWithSeats(venueId, 'Fail Map', [{ zone: 'VIP', row: 'D', num: '01' }]);
    const { event, sessions } = await createPublishedEventWithSessions([
      { name: 'Fail Refund Session', startOffsetDays: 10, gaCapacity: 1, gaPrice: 100000, seatMapId: sm.seatMapId, seats: sm.seats },
    ]);
    const s1 = sessions[0];
    const { rows: [userA] } = await db.query(`SELECT id, email, full_name FROM users WHERE id = $1`, [custAId]);

    const ord = await issuePaidOrderWithTickets({
      user: userA,
      eventId: event.id,
      items: [
        { sessionId: s1.session.id, ticketTypeId: s1.seatedTicketType.id, sessionSeatId: s1.sessionSeatsByLabel.D01.id, price: 250000, quantity: 1 },
      ],
    });

    const newStart = new Date(Date.now() + 45 * 86400000).toISOString();
    const newEnd = new Date(Date.now() + 45 * 86400000 + 3 * 3600000).toISOString();
    const sub = await reschedulingService.submitRescheduleRequest(orgUserId, event.id, {
      scope: 'ALL_SESSIONS',
      reason_code: 'ORGANIZER_REASON',
      reason_note: 'Dời lịch để kiểm tra kịch bản hoàn tiền thất bại và giữ tồn kho.',
      commitment_accepted: true,
      session_changes: [{ session_id: s1.session.id, new_start_time: newStart, new_end_time: newEnd, venue_change_mode: 'KEEP' }],
    });
    const approved = await reschedulingService.approveRescheduleRequest(adminUserId, sub.request.id, {});
    const rfOut = await reschedulingService.requestRescheduleRefund(custAId, approved.ticket_responses[0].id, {
      bank_name: 'Vietcombank',
      bank_account_number: '1017776666',
      bank_account_name: 'TEST FAIL',
    });

    // Organizer MUST be blocked from rejecting an EVENT_RESCHEDULED refund
    await expect(
      refundsService.processRefundByOrganizer(orgUserId, rfOut.refund_request_id, { action: 'REJECT', reject_reason: 'No' }, orgUserId, 'ORGANIZER'),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Simulate PayOS payout FAILED
    await db.query(`UPDATE refund_requests SET status = 'FAILED', failure_code = 'PAYOUT_BANK_ERROR' WHERE id = $1`, [rfOut.refund_request_id]);

    // Ticket & Seat remain locked/SOLD; even if reopened early, FAILED refund seat D01 cannot be booked and request stays PROCESSING_REFUNDS!
    const { rows: [tDb] } = await db.query(`SELECT status FROM tickets WHERE id = $1`, [ord.tickets[0].id]);
    const { rows: [sDb] } = await db.query(`SELECT status FROM session_seats WHERE id = $1`, [s1.sessionSeatsByLabel.D01.id]);
    expect(tDb.status).toBe('REFUND_REQUESTED');
    expect(sDb.status).toBe('SOLD');

    const reopenedFailed = await reschedulingService.reopenRescheduledSales(orgUserId, event.id, sub.request.id, {});
    expect(reopenedFailed.status).toBe('PROCESSING_REFUNDS');

    await expect(
      eventsRepository.holdSeats(custBId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.D01.id] }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test('Scenarios 11, 12, 13: Concurrent seat race, pre-reschedule active hold cancellation, and PayOS callback arriving after POSTPONED', async () => {
    const sm = await createSeatMapWithSeats(venueId, 'Race Map', [
      { zone: 'VIP', row: 'E', num: '01' },
      { zone: 'VIP', row: 'E', num: '02' },
    ]);
    const { event, sessions } = await createPublishedEventWithSessions([
      { name: 'Race Session', startOffsetDays: 10, gaCapacity: 5, gaPrice: 100000, seatMapId: sm.seatMapId, seats: sm.seats },
    ]);
    const s1 = sessions[0];

    // Scenario 11: Two customers concurrently book exact same seat E01 -> strictly 1 succeeds, 1 fails 409
    const [hA, hB] = await Promise.allSettled([
      eventsRepository.holdSeats(custAId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.E01.id] }],
      }),
      eventsRepository.holdSeats(custBId, {
        event_id: event.id,
        items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.E01.id] }],
      }),
    ]);
    const fulfilledCount = [hA, hB].filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = [hA, hB].filter((r) => r.status === 'rejected').length;
    expect(fulfilledCount).toBe(1);
    expect(rejectedCount).toBe(1);

    const winnerUserId = hA.status === 'fulfilled' ? custAId : custBId;
    const { rows: [winner] } = await db.query(`SELECT id, email, full_name FROM users WHERE id = $1`, [winnerUserId]);

    // Winner creates a PENDING checkout order (Scenario 13 + Scenario 12 setup)
    const pendingCheckout = await ordersRepository.createPendingCheckout({
      userId: winner.id,
      eventId: event.id,
      buyer: { name: winner.full_name, email: winner.email },
      items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.E01.id] }],
    });
    const providerCode = pendingCheckout.paymentOrder.provider_order_code;

    // Meanwhile Cust C has a standalone ACTIVE hold on E02
    await eventsRepository.holdSeats(custCId, {
      event_id: event.id,
      items: [{ ticket_type_id: s1.seatedTicketType.id, quantity: 1, session_seat_ids: [s1.sessionSeatsByLabel.E02.id] }],
    });

    // Submit & Admin approve reschedule while active holds + PENDING order exist
    const newStart = new Date(Date.now() + 55 * 86400000).toISOString();
    const newEnd = new Date(Date.now() + 55 * 86400000 + 3 * 3600000).toISOString();
    const sub = await reschedulingService.submitRescheduleRequest(orgUserId, event.id, {
      scope: 'ALL_SESSIONS',
      reason_code: 'ORGANIZER_REASON',
      reason_note: 'Dời lịch khi đang có khách giữ ghế và chờ thanh toán.',
      commitment_accepted: true,
      session_changes: [{ session_id: s1.session.id, new_start_time: newStart, new_end_time: newEnd, venue_change_mode: 'KEEP' }],
    });
    await reschedulingService.approveRescheduleRequest(adminUserId, sub.request.id, {});

    // Scenario 13 verification: Active holds (E01, E02) released, PENDING order + payment_order cancelled
    const { rows: [seatE02] } = await db.query(`SELECT status FROM session_seats WHERE id = $1`, [s1.sessionSeatsByLabel.E02.id]);
    const { rows: [ordDb] } = await db.query(`SELECT status, status_reason FROM orders WHERE id = $1`, [pendingCheckout.order.id]);
    expect(seatE02.status).toBe('AVAILABLE');
    expect(ordDb.status).toBe('CANCELLED');
    expect(ordDb.status_reason).toBe('SESSION_RESCHEDULED_DURING_CHECKOUT');

    // Scenario 12 verification: PayOS callback arrives AFTER session became POSTPONED -> must NOT issue VALID tickets, must create EVENT_RESCHEDULED refund
    const cbRes = await ordersRepository.confirmPayment({
      providerOrderCode: providerCode,
      amount: pendingCheckout.order.total_amount,
      transactionId: `PAYOS-LATE-${Date.now()}`,
      rawPayload: {
        data: {
          counterAccountBankId: '970422',
          counterAccountBankName: 'MB',
          counterAccountNumber: '1012345668',
          counterAccountName: 'WINNER TEST',
        },
      },
    });
    expect(cbRes.lateRescheduledSession).toBe(true);
    expect(cbRes.tickets).toHaveLength(0);

    const { rows: lateTickets } = await db.query(
      `SELECT t.id FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = $1`,
      [pendingCheckout.order.id],
    );
    expect(lateTickets).toHaveLength(0);

    const { rows: [lateRefund] } = await db.query(
      `SELECT status, refund_origin, reschedule_request_id FROM refund_requests WHERE order_id = $1`,
      [pendingCheckout.order.id],
    );
    expect(lateRefund.status).toBe('APPROVED');
    expect(lateRefund.refund_origin).toBe('EVENT_RESCHEDULED');
    expect(lateRefund.reschedule_request_id).toBe(sub.request.id);
    expect(emailService.sendEmail).toHaveBeenCalled();
  });
});

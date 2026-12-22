'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.USE_MEMORY_REDIS = 'true';

jest.mock('../../src/infrastructure/email/email.service', () => ({
  sendEmail: jest.fn().mockResolvedValue({ messageId: 'mock-msg-id' }),
}));

const db = require('../../src/infrastructure/database/db.client');
const eventBusinessRulesService = require('../../src/modules/events/eventBusinessRules.service');
const reschedulingService = require('../../src/modules/rescheduling/rescheduling.service');
const organizerOrdersRepository = require('../../src/modules/organizer/organizerOrders.repository');
const adminAnalyticsRepository = require('../../src/modules/admin/analytics.repository');
const ticketsRepository = require('../../src/modules/tickets/tickets.repository');

jest.setTimeout(35000);

describe('Group F: Event Cancellation Isolation, Rescheduling Multi-Cycle & Revenue Analytics Accuracy', () => {
  const createdIds = { users: [], orgs: [], events: [] };
  let orgUser, org, custUser, venue;

  beforeAll(async () => {
    const { rows: [ou] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'Org F', 'ACTIVE') RETURNING *`, [`org-f-${Date.now()}@test.local`]);
    orgUser = ou; createdIds.users.push(ou.id);

    const { rows: [cu] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'Cust F', 'ACTIVE') RETURNING *`, [`cust-f-${Date.now()}@test.local`]);
    custUser = cu; createdIds.users.push(cu.id);

    const { rows: [o] } = await db.query(`INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'Org F Co', 'ORGANIZATION', 'ACTIVE') RETURNING *`, [ou.id]);
    org = o; createdIds.orgs.push(o.id);

    const { rows: [v] } = await db.query(`INSERT INTO venues (organizer_id, name) VALUES ($1, 'Venue F') RETURNING *`, [o.id]);
    venue = v;
  });

  afterAll(async () => {
    if (createdIds.events.length) {
      await db.query(`DELETE FROM refund_requests WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM tickets WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
    }
    if (createdIds.orgs.length) {
      await db.query(`DELETE FROM orders WHERE organizer_id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
    }
    if (createdIds.users.length) {
      await db.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdIds.users]).catch(() => {});
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdIds.users]).catch(() => {});
    }
    await db.pool.end();
  });

  async function seedEvent(title, status = 'PUBLISHED') {
    const { rows: [ev] } = await db.query(
      `INSERT INTO events (organizer_id, title, slug, status, approval_status, start_time, end_time)
       VALUES ($1, $2, $3, $4, 'APPROVED', NOW() + interval '10 days', NOW() + interval '11 days') RETURNING *`,
      [org.id, title, `${title.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, status]
    );
    createdIds.events.push(ev.id);

    const { rows: [es] } = await db.query(
      `INSERT INTO event_sessions (event_id, venue_id, session_name, start_time, end_time, status)
       VALUES ($1, $2, 'S1', NOW() + interval '10 days', NOW() + interval '10 days 3 hours', 'UPCOMING') RETURNING *`,
      [ev.id, venue.id]
    );

    const { rows: [tt] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'Standard', 100000, 50) RETURNING *`,
      [es.id]
    );

    return { ev, es, tt };
  }

  test('F103: Cancelling Event A NEVER modifies Event B PENDING orders or ACTIVE ticket_holds', async () => {
    const evA = await seedEvent('Event A Cancel');
    const evB = await seedEvent('Event B Safe');

    // Event A has 1 PENDING order + 1 ACTIVE hold
    const { rows: [ordA] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal, expired_at)
       VALUES ($1, $2, 'Cust', 'c@t.local', $3, 'PENDING', 100000, 100000, NOW() + interval '15 minutes') RETURNING *`,
      [custUser.id, org.id, `ODA-${Date.now()}`]
    );
    await db.query(`INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price) VALUES ($1, $2, 1, 100000, 100000)`, [ordA.id, evA.tt.id]);
    const { rows: [holdA] } = await db.query(
      `INSERT INTO ticket_holds (user_id, ticket_type_id, quantity, status, expires_at) VALUES ($1, $2, 1, 'ACTIVE', NOW() + interval '10 minutes') RETURNING *`,
      [custUser.id, evA.tt.id]
    );

    // Event B has 1 PENDING order + 1 ACTIVE hold
    const { rows: [ordB] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal, expired_at)
       VALUES ($1, $2, 'Cust', 'c@t.local', $3, 'PENDING', 100000, 100000, NOW() + interval '15 minutes') RETURNING *`,
      [custUser.id, org.id, `ODB-${Date.now()}`]
    );
    await db.query(`INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price) VALUES ($1, $2, 1, 100000, 100000)`, [ordB.id, evB.tt.id]);
    const { rows: [holdB] } = await db.query(
      `INSERT INTO ticket_holds (user_id, ticket_type_id, quantity, status, expires_at) VALUES ($1, $2, 1, 'ACTIVE', NOW() + interval '10 minutes') RETURNING *`,
      [custUser.id, evB.tt.id]
    );

    await eventBusinessRulesService.cancelEventNormalFlow(orgUser.id, evA.ev.id, { reason_code: 'ORG_VOLUNTARY', note: 'Test' });

    const { rows: [afterOrdA] } = await db.query(`SELECT status FROM orders WHERE id = $1`, [ordA.id]);
    const { rows: [afterHoldA] } = await db.query(`SELECT status FROM ticket_holds WHERE id = $1`, [holdA.id]);
    const { rows: [afterOrdB] } = await db.query(`SELECT status FROM orders WHERE id = $1`, [ordB.id]);
    const { rows: [afterHoldB] } = await db.query(`SELECT status FROM ticket_holds WHERE id = $1`, [holdB.id]);

    expect(afterOrdA.status).toBe('CANCELLED');
    expect(afterHoldA.status).toBe('RELEASED');
    expect(afterOrdB.status).toBe('PENDING');
    expect(afterHoldB.status).toBe('ACTIVE');
  });

  test('F101: Cancelling event with Guest order (user_id IS NULL) succeeds with EVENT_CANCELLED origin', async () => {
    const evGuest = await seedEvent('Event Guest Cancel');
    const { rows: [ordGuest] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal)
       VALUES (NULL, $1, 'Guest Buyer', 'guest@test.local', $2, 'PAID', 200000, 200000) RETURNING *`,
      [org.id, `ODG-${Date.now()}`]
    );
    const { rows: [oi] } = await db.query(
      `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price) VALUES ($1, $2, 2, 100000, 200000) RETURNING *`,
      [ordGuest.id, evGuest.tt.id]
    );
    await db.query(
      `INSERT INTO tickets (order_item_id, event_id, event_session_id, ticket_type_id, ticket_code, status)
       VALUES ($1, $2, $3, $4, $5, 'VALID')`,
      [oi.id, evGuest.ev.id, evGuest.es.id, evGuest.tt.id, `TKG-${Date.now()}`]
    );

    const { rows: [admin] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'Admin F', 'ACTIVE') RETURNING *`, [`admin-f-${Date.now()}@test.local`]);
    createdIds.users.push(admin.id);

    await eventBusinessRulesService.submitCancellationRequest(orgUser.id, evGuest.ev.id, {
      reason_code: 'ORG_VOLUNTARY',
      note: 'Cancel guest event',
      commitment_accepted: true,
    });
    await eventBusinessRulesService.approveCancellationRequest(admin.id, evGuest.ev.id, { note: 'Approved' });

    const { rows: [rf] } = await db.query(`SELECT customer_id, refund_origin, refund_amount, status FROM refund_requests WHERE order_id = $1`, [ordGuest.id]);
    expect(rf.customer_id).toBeNull();
    expect(rf.refund_origin).toBe('EVENT_CANCELLED');
    expect(Number(rf.refund_amount)).toBe(200000);
    expect(rf.status).toBe('APPROVED');
  });

  test('F95: 1st reschedule completion NEVER overwrites 2nd reschedule POSTPONED session status', async () => {
    const evR = await seedEvent('Event Resched 2x');
    const { rows: [rr1] } = await db.query(
      `INSERT INTO event_reschedule_requests (event_id, organizer_id, requested_by, scope, status, reason_code, reason_note) VALUES ($1, $2, $3, 'SINGLE_SESSION', 'PROCESSING_REFUNDS', 'ORGANIZER_REQUEST', 'R1') RETURNING *`,
      [evR.ev.id, org.id, orgUser.id]
    );
    const { rows: [rr2] } = await db.query(
      `INSERT INTO event_reschedule_requests (event_id, organizer_id, requested_by, scope, status, reason_code, reason_note) VALUES ($1, $2, $3, 'SINGLE_SESSION', 'AWAITING_CUSTOMER_RESPONSE', 'ORGANIZER_REQUEST', 'R2') RETURNING *`,
      [evR.ev.id, org.id, orgUser.id]
    );
    await db.query(`UPDATE event_sessions SET status = 'POSTPONED' WHERE id = $1`, [evR.es.id]);
    await db.query(
      `INSERT INTO event_reschedule_session_items (reschedule_request_id, event_id, event_session_id, old_start_time, old_end_time, new_start_time, new_end_time, previous_session_status, is_active_lock)
       VALUES ($1, $4, $3, NOW(), NOW() + interval '2h', NOW() + interval '5d', NOW() + interval '5d 2h', 'UPCOMING', FALSE),
              ($2, $4, $3, NOW() + interval '5d', NOW() + interval '5d 2h', NOW() + interval '9d', NOW() + interval '9d 2h', 'UPCOMING', TRUE)`,
      [rr1.id, rr2.id, evR.es.id, evR.ev.id]
    );

    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      await reschedulingService._finalizeCompletedRescheduleInTx(client, {
        request: rr1,
        actorId: orgUser.id,
        actorRole: 'SYSTEM',
        releaseSalesBlock: false,
        markCompleted: true,
      });
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { rows: [sessAfter] } = await db.query(`SELECT status FROM event_sessions WHERE id = $1`, [evR.es.id]);
    expect(sessAfter.status).toBe('POSTPONED');
  });

  test('F107-F108: Organizer & Admin Revenue Analytics accurately reflect Gross, Completed Refund, Net Revenue without Cartesian fan-out', async () => {
    // Seed dedicated organizer with 3 events + 1 partial-refunded order (100k gross, 40k refunded => 60k net)
    const { rows: [uRev] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'Rev Org', 'ACTIVE') RETURNING *`, [`rev-${Date.now()}@test.local`]);
    createdIds.users.push(uRev.id);
    const { rows: [oRev] } = await db.query(`INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'Rev Co', 'ORGANIZATION', 'ACTIVE') RETURNING *`, [uRev.id]);
    createdIds.orgs.push(oRev.id);

    const evIds = [];
    for (let i = 0; i < 3; i++) {
      const { rows: [e] } = await db.query(
        `INSERT INTO events (organizer_id, title, slug, status) VALUES ($1, $2, $3, 'PUBLISHED') RETURNING *`,
        [oRev.id, `Rev Ev ${i}`, `rev-ev-${i}-${Date.now()}`]
      );
      evIds.push(e.id);
      createdIds.events.push(e.id);
    }

    const { rows: [es] } = await db.query(
      `INSERT INTO event_sessions (event_id, venue_id, session_name, start_time, end_time, status)
       VALUES ($1, $2, 'S1', NOW() + interval '5 days', NOW() + interval '5 days 2h', 'UPCOMING') RETURNING *`,
      [evIds[0], venue.id]
    );
    const { rows: [tt] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'T1', 50000, 10) RETURNING *`,
      [es.id]
    );
    const { rows: [ord] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal, refunded_amount)
       VALUES ($1, $2, 'Rev Cust', 'rc@t.local', $3, 'PAID', 100000, 100000, 40000) RETURNING *`,
      [custUser.id, oRev.id, `ORDREV-${Date.now()}`]
    );
    await db.query(`INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price, refunded_amount) VALUES ($1, $2, 2, 50000, 100000, 40000)`, [ord.id, tt.id]);

    const revStats = await organizerOrdersRepository.getRevenueStats(oRev.id, {});
    expect(Number(revStats.overall.gross_revenue)).toBe(100000);
    expect(Number(revStats.overall.completed_refund_amount)).toBe(40000);
    expect(Number(revStats.overall.ticket_net_revenue)).toBe(60000);

    const topOrgs = await adminAnalyticsRepository.getTopOrganizers({ limit: 50 });
    const row = topOrgs.find((r) => r.organizer_id === oRev.id);
    expect(row).toBeDefined();
    expect(Number(row.total_events)).toBe(3);
    expect(Number(row.gross_revenue)).toBe(100000); // NOT 300,000!
    expect(Number(row.net_revenue)).toBe(60000);
  });
});

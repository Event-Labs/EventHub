'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.PLATFORM_PAYOS_CLIENT_ID = 'plat-client-id';
process.env.PLATFORM_PAYOS_API_KEY = 'plat-api-key-12345678';
process.env.PLATFORM_PAYOS_CHECKSUM_KEY = 'plat-checksum-key-12345678';

jest.mock('../../src/infrastructure/email/email.service', () => ({
  sendEmail: jest.fn().mockResolvedValue({ messageId: 'mock-msg-id' }),
}));

const db = require('../../src/infrastructure/database/db.client');
const payosClient = require('../../src/infrastructure/payos/payos.client');
const paymentsService = require('../../src/modules/payments/payments.service');
const ordersRepository = require('../../src/modules/orders/orders.repository');
const idempotencyService = require('../../src/core/security/idempotency.service');
const fieldCrypto = require('../../src/core/security/fieldCrypto');
const organizerSubscriptionsPaymentRepo = require('../../src/modules/organizer-subscriptions/organizerSubscriptions.payment.repository');

jest.setTimeout(30000);

describe('Group C: Payment Processing, Webhooks, Late Payments, Credential Rotation & No Platform Fallback', () => {
  const createdIds = { users: [], orgs: [], events: [], orders: [] };
  let custUser, orgUser, org, venue, seatMap, seat1, seat2, event, session, ttSeated, ttGA, channel;

  beforeAll(async () => {
    const { rows: [cu] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Cust C', 'ACTIVE', true) RETURNING *`,
      [`cust-c-${Date.now()}@test.local`]
    );
    custUser = cu;
    createdIds.users.push(cu.id);

    const { rows: [ou] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Org C', 'ACTIVE', true) RETURNING *`,
      [`org-c-${Date.now()}@test.local`]
    );
    orgUser = ou;
    createdIds.users.push(ou.id);

    const { rows: [o] } = await db.query(
      `INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'Org C Co', 'ORGANIZATION', 'ACTIVE') RETURNING *`,
      [ou.id]
    );
    org = o;
    createdIds.orgs.push(o.id);

    const apiEnc = fieldCrypto.encrypt('org-c-apikey-12345678', org.id, 'payos_api_key');
    const csEnc = fieldCrypto.encrypt('org-c-checksum-v1-123456', org.id, 'payos_checksum_key');
    const { rows: [ch] } = await db.query(
      `INSERT INTO organizer_payment_channels (
        organizer_id, provider, client_id, api_key_encrypted, checksum_key_encrypted,
        bank_name, bank_account_number, bank_account_holder, status, is_default, config_version, key_version_history
      ) VALUES ($1, 'PAYOS', 'org-c-client', $2, $3, 'MB Bank', $4, 'ORG C CO', 'ACTIVE', true, 1, $5::jsonb) RETURNING *`,
      [
        org.id,
        apiEnc,
        csEnc,
        fieldCrypto.encrypt('1122334455', org.id, 'bank_account_number'),
        JSON.stringify([{
          channel_type: 'INBOUND',
          version: 1,
          client_id: 'org-c-client',
          api_key_encrypted: apiEnc,
          checksum_key_encrypted: csEnc,
          status: 'ACTIVE',
        }]),
      ]
    );
    channel = ch;

    const { rows: [v] } = await db.query(`INSERT INTO venues (organizer_id, name) VALUES ($1, 'Venue C') RETURNING *`, [org.id]);
    venue = v;
    const { rows: [sm] } = await db.query(`INSERT INTO seat_maps (venue_id, name, rows_count, cols_count) VALUES ($1, 'SM C', 2, 2) RETURNING *`, [v.id]);
    seatMap = sm;
    const { rows: [sz] } = await db.query(`INSERT INTO seat_zones (seat_map_id, name, color) VALUES ($1, 'VIP', '#fff') RETURNING *`, [sm.id]);
    const { rows: [s1] } = await db.query(`INSERT INTO seats (seat_map_id, zone_id, row_label, seat_number) VALUES ($1, $2, 'A', '1') RETURNING *`, [sm.id, sz.id]);
    const { rows: [s2] } = await db.query(`INSERT INTO seats (seat_map_id, zone_id, row_label, seat_number) VALUES ($1, $2, 'A', '2') RETURNING *`, [sm.id, sz.id]);
    seat1 = s1; seat2 = s2;

    const { rows: [ev] } = await db.query(
      `INSERT INTO events (organizer_id, title, slug, status, approval_status, start_time, end_time)
       VALUES ($1, 'Event C', $2, 'PUBLISHED', 'APPROVED', NOW() + interval '5 days', NOW() + interval '6 days') RETURNING *`,
      [org.id, `event-c-${Date.now()}`]
    );
    event = ev;
    createdIds.events.push(ev.id);

    const { rows: [es] } = await db.query(
      `INSERT INTO event_sessions (event_id, venue_id, seat_map_id, session_name, start_time, end_time, status)
       VALUES ($1, $2, $3, 'Session 1', NOW() + interval '5 days', NOW() + interval '5 days 3 hours', 'UPCOMING') RETURNING *`,
      [ev.id, v.id, sm.id]
    );
    session = es;

    const { rows: [ttS] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'Seated VIP', 200000, 10) RETURNING *`,
      [es.id]
    );
    const { rows: [ttG] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'GA Standard', 100000, 10) RETURNING *`,
      [es.id]
    );
    ttSeated = ttS; ttGA = ttG;
  });

  afterAll(async () => {
    if (createdIds.events.length) {
      await db.query(`DELETE FROM refund_requests WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM tickets WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
    }
    if (createdIds.orgs.length) {
      await db.query(`DELETE FROM payment_orders WHERE organizer_id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
      await db.query(`DELETE FROM orders WHERE organizer_id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizer_payment_channels WHERE organizer_id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
    }
    if (createdIds.users.length) {
      await db.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdIds.users]).catch(() => {});
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdIds.users]).catch(() => {});
    }
    await db.pool.end();
  });

  async function seedPendingOrder({ status = 'PENDING', amount = 100000, expiredAt = new Date(Date.now() + 600000), isGA = true, channelVersion = 1 }) {
    const providerOrderCode = Number(`8${Date.now().toString().slice(-7)}${Math.floor(10 + Math.random() * 89)}`);
    const { rows: [ord] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal, expired_at)
       VALUES ($1, $2, 'Cust C', $3, $4, $5, $6, $6, $7) RETURNING *`,
      [custUser.id, org.id, custUser.email, `ORD-${providerOrderCode}`, status, amount, expiredAt]
    );
    createdIds.orders.push(ord.id);

    let ssId = null;
    if (!isGA) {
      const { rows: [ss] } = await db.query(
        `INSERT INTO session_seats (event_session_id, seat_id, status, order_id) VALUES ($1, $2, 'HELD', $3) RETURNING *`,
        [session.id, seat1.id, ord.id]
      );
      ssId = ss.id;
    }

    const { rows: [oi] } = await db.query(
      `INSERT INTO order_items (order_id, ticket_type_id, session_seat_id, quantity, unit_price, final_price)
       VALUES ($1, $2, $3, 1, $4, $4) RETURNING *`,
      [ord.id, isGA ? ttGA.id : ttSeated.id, ssId, amount]
    );

    const { rows: [po] } = await db.query(
      `INSERT INTO payment_orders (
        order_id, organizer_id, payment_owner_type, payment_channel_id, payment_channel_version,
        reference_type, reference_id, provider, provider_order_code, amount, status, expired_at
      ) VALUES ($1, $2, 'ORGANIZER', $3, $4, 'TICKET_ORDER', $1, 'PAYOS', $5, $6, $7, $8) RETURNING *`,
      [ord.id, org.id, channel.id, channelVersion, providerOrderCode, amount, status === 'EXPIRED' ? 'EXPIRED' : 'PENDING', expiredAt]
    );

    return { ord, oi, po, providerOrderCode };
  }

  test('C27-C33: Normal webhook, duplicate/concurrent webhook, invalid signature, and amount mismatch', async () => {
    const { ord, po, providerOrderCode } = await seedPendingOrder({ isGA: true, amount: 100000 });
    const data = { orderCode: providerOrderCode, amount: 100000, currency: 'VND', code: '00', reference: `TX-${providerOrderCode}` };
    const validSig = payosClient.createSignature(data, 'org-c-checksum-v1-123456');

    // C33: Invalid signature rejected
    await expect(paymentsService.handlePayosWebhook({ code: '00', data, signature: 'bad-sig' })).rejects.toMatchObject({ statusCode: 400 });

    // C33b: Amount mismatch rejected
    const badData = { ...data, amount: 50000 };
    const badSig = payosClient.createSignature(badData, 'org-c-checksum-v1-123456');
    await expect(paymentsService.handlePayosWebhook({ code: '00', data: badData, signature: badSig })).rejects.toMatchObject({ statusCode: 400 });

    // C31-C32: Two concurrent webhooks process idempotently and issue exactly 1 ticket!
    const [r1, r2] = await Promise.all([
      paymentsService.handlePayosWebhook({ code: '00', data, signature: validSig }),
      paymentsService.handlePayosWebhook({ code: '00', data, signature: validSig }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    const { rows: tickets } = await db.query(
      `SELECT t.id FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = $1`,
      [ord.id]
    );
    expect(tickets.length).toBe(1);
  });

  test('C35: EXPIRED GA order paid within 3-minute grace window succeeds without GROUP BY + FOR UPDATE crash', async () => {
    const expired1MinAgo = new Date(Date.now() - 60 * 1000);
    const { ord, providerOrderCode } = await seedPendingOrder({
      status: 'EXPIRED',
      amount: 100000,
      expiredAt: expired1MinAgo,
      isGA: true,
    });

    const data = { orderCode: providerOrderCode, amount: 100000, currency: 'VND', code: '00', reference: `TX-GRACE-${providerOrderCode}` };
    const sig = payosClient.createSignature(data, 'org-c-checksum-v1-123456');
    const res = await paymentsService.handlePayosWebhook({ code: '00', data, signature: sig });
    expect(res.ok).toBe(true);

    const { rows: [updatedOrd] } = await db.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
    expect(updatedOrd.status).toBe('PAID');
  });

  test('C36: EXPIRED order paid outside grace window creates mandatory PAID_AFTER_EXPIRY refund without tickets', async () => {
    const expired10MinAgo = new Date(Date.now() - 10 * 60 * 1000);
    const { ord, providerOrderCode } = await seedPendingOrder({
      status: 'EXPIRED',
      amount: 100000,
      expiredAt: expired10MinAgo,
      isGA: true,
    });

    const res = await ordersRepository.confirmPayment({
      providerOrderCode,
      amount: 100000,
      transactionId: `TX-LATE-${providerOrderCode}`,
      rawPayload: { data: { orderCode: providerOrderCode, amount: 100000, counterAccountNumber: '987654321' } },
    });
    expect(res.paidAfterExpiry).toBe(true);

    const { rows: [rf] } = await db.query(`SELECT refund_origin, status FROM refund_requests WHERE order_id = $1`, [ord.id]);
    expect(rf.refund_origin).toBe('PAID_AFTER_EXPIRY');
    expect(rf.status).toBe('APPROVED');
  });

  test('C40: Credential rotation preserves webhook verification for historical v1 orders', async () => {
    const { ord, providerOrderCode } = await seedPendingOrder({ status: 'PENDING', amount: 100000, channelVersion: 1 });
    // Rotate channel to v2
    const v2CsEnc = fieldCrypto.encrypt('org-c-checksum-v2-999999', org.id, 'payos_checksum_key');
    const rotatedHistory = [
      {
        channel_type: 'INBOUND',
        version: 1,
        client_id: 'org-c-client',
        api_key_encrypted: channel.api_key_encrypted,
        checksum_key_encrypted: channel.checksum_key_encrypted,
        status: 'SUPERSEDED',
      },
      {
        channel_type: 'INBOUND',
        version: 2,
        client_id: 'org-c-client',
        api_key_encrypted: channel.api_key_encrypted,
        checksum_key_encrypted: v2CsEnc,
        status: 'ACTIVE',
      },
    ];
    await db.query(
      `UPDATE organizer_payment_channels SET checksum_key_encrypted = $2, config_version = 2, key_version_history = $3::jsonb WHERE id = $1`,
      [channel.id, v2CsEnc, JSON.stringify(rotatedHistory)]
    );

    const data = { orderCode: providerOrderCode, amount: 100000, currency: 'VND', code: '00', reference: `TX-ROT-${providerOrderCode}` };
    const v1Sig = payosClient.createSignature(data, 'org-c-checksum-v1-123456');
    const res = await paymentsService.handlePayosWebhook({ code: '00', data, signature: v1Sig });
    expect(res.ok).toBe(true);

    const { rows: [updated] } = await db.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
    expect(updated.status).toBe('PAID');
  });

  test('C41-C42: No Platform Fallback for Organizer paid events; Subscription still uses Platform Channel', async () => {
    // Create second organizer with NO payment channel
    const { rows: [u2] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'NoChan Org', 'ACTIVE') RETURNING id`, [`nochan-${Date.now()}@test.local`]);
    createdIds.users.push(u2.id);
    const { rows: [o2] } = await db.query(`INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'NoChan Co', 'INDIVIDUAL', 'ACTIVE') RETURNING id`, [u2.id]);
    createdIds.orgs.push(o2.id);
    const { rows: [ev2] } = await db.query(
      `INSERT INTO events (organizer_id, title, slug, status, approval_status) VALUES ($1, 'Ev NoChan', $2, 'PUBLISHED', 'APPROVED') RETURNING id`,
      [o2.id, `ev-nochan-${Date.now()}`]
    );
    createdIds.events.push(ev2.id);

    await expect(paymentsService.getOrganizerPayosChannelForEvent(ev2.id)).rejects.toMatchObject({
      errorCode: 'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
    });

    const plat = await organizerSubscriptionsPaymentRepo.getPlatformChannel();
    expect(plat.client_id).toBe('plat-client-id');
  });

  test('C-Idempotency: clearLock without matching lockToken NEVER deletes active lock', async () => {
    const key = `k-${Date.now()}`;
    const lock = await idempotencyService.lockOrGetCached(key, custUser.id, 'POST', '/api/orders/checkout', { a: 1 });
    expect(lock.isCached).toBe(false);

    // Attacker / concurrent failed request with missing or wrong lockToken
    await idempotencyService.clearLock(key, null, custUser.id);
    await idempotencyService.clearLock(key, 'wrong-token', custUser.id);

    // Lock MUST still be active!
    await expect(
      idempotencyService.lockOrGetCached(key, custUser.id, 'POST', '/api/orders/checkout', { a: 1 })
    ).rejects.toMatchObject({ statusCode: 409 });

    await idempotencyService.clearLock(key, lock.lockToken, custUser.id);
  });
});

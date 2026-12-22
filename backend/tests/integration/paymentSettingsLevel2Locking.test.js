'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
process.env.PAYOS_EGRESS_MODE = 'direct_nat';
delete process.env.PAYOS_STATIC_PROXY_URL;
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
process.env.PAYOS_EGRESS_MODE = 'direct_nat';
delete process.env.PAYOS_STATIC_PROXY_URL;

const crypto = require('crypto');
const axios = require('axios');

jest.mock('../../src/infrastructure/email/email.service', () => ({
  sendEmail: jest.fn().mockResolvedValue({ messageId: 'mock-msg-id' }),
}));

const db = require('../../src/infrastructure/database/db.client');
const emailService = require('../../src/infrastructure/email/email.service');
const { client: redisClient } = require('../../src/infrastructure/redis/redis.client');
const organizerPaymentsService = require('../../src/modules/organizer-payments/organizerPayments.service');
const sensitiveOtpService = require('../../src/modules/organizer-payments/sensitiveOtp.service');
const { SensitiveScopes } = sensitiveOtpService;
const organizerEventsService = require('../../src/modules/organizer/organizerEvents.service');
const paymentsService = require('../../src/modules/payments/payments.service');
const payosClient = require('../../src/infrastructure/payos/payos.client');
const refundsService = require('../../src/modules/refunds/refunds.service');
const { evaluatePaymentSettingsRestrictions } = require('../../src/modules/organizer-payments/paymentSettingsLock.service');

jest.setTimeout(35000);

describe('Level 2 Payment Settings Governance, Emergency Freeze & Concurrency', () => {
  const created = { users: [], orgs: [], events: [], orders: [] };
  let orgUser, org, custUser, venue;

  async function mintOtpToken(userId, organizerId, scope) {
    await redisClient.del(`pay:otp:cd:${userId}:${organizerId}:${scope}`);
    let capturedOtp = null;
    emailService.sendEmail.mockImplementationOnce(async (opts) => {
      const m = String(opts.message || opts.html || '').match(/\b(\d{6})\b/);
      if (m) capturedOtp = m[1];
      return { messageId: 'mock-msg-id' };
    });
    const ch = await sensitiveOtpService.startChallenge({
      userId,
      organizerId,
      email: 'verified-l2@test.local',
      scope,
    });
    const verified = await sensitiveOtpService.verifyChallenge({
      userId,
      organizerId,
      challengeId: ch.challengeId,
      otp: capturedOtp,
      scope,
    });
    return verified.sensitiveToken;
  }

  function mockPayosInboundOk() {
    jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/v2/payment-requests')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: '00', data: { id: 'mock-link', paymentLinkId: 'mock-link' } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: '00', data: {} }) };
    });
  }

  function mockPayosPayoutOk() {
    jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).includes('api.ipify.org')) return { status: 200, data: { ip: '203.0.113.50' } };
      if (String(url).includes('/v1/payouts-account/balance')) return { status: 200, data: { code: '00', data: { balance: 5000000 } } };
      return { status: 200, data: {} };
    });
  }

  async function seedEvent({ title, status = 'DRAFT', approvalStatus = 'PENDING', price = 100000, hoursOffset = 48 }) {
    const startAt = new Date(Date.now() + hoursOffset * 3600 * 1000);
    const endAt = new Date(startAt.getTime() + 3 * 3600 * 1000);
    const { rows: [ev] } = await db.query(
      `INSERT INTO events (organizer_id, title, slug, status, approval_status, start_time, end_time)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [org.id, title, `slug-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, status, approvalStatus, startAt, endAt]
    );
    created.events.push(ev.id);
    const { rows: [es] } = await db.query(
      `INSERT INTO event_sessions (event_id, venue_id, session_name, start_time, end_time, status)
       VALUES ($1, $2, 'S1', $3, $4, 'UPCOMING') RETURNING *`,
      [ev.id, venue.id, startAt, endAt]
    );
    const { rows: [tt] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'Standard', $2, 50) RETURNING *`,
      [es.id, price]
    );
    return { ev, es, tt };
  }

  beforeAll(async () => {
    const { rows: [ou] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Org L2', 'ACTIVE', true) RETURNING *`,
      [`org-l2-${Date.now()}@test.local`]
    );
    orgUser = ou; created.users.push(ou.id);

    const { rows: [cu] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Cust L2', 'ACTIVE', true) RETURNING *`,
      [`cust-l2-${Date.now()}@test.local`]
    );
    custUser = cu; created.users.push(cu.id);

    const { rows: [o] } = await db.query(
      `INSERT INTO organizers (user_id, organization_name, request_type, individual_full_name, status, business_email)
       VALUES ($1, 'Org L2 Co', 'INDIVIDUAL', 'NGUYEN VAN L2', 'ACTIVE', $2) RETURNING *`,
      [ou.id, ou.email]
    );
    org = o; created.orgs.push(o.id);

    const { rows: [v] } = await db.query(`INSERT INTO venues (organizer_id, name) VALUES ($1, 'Venue L2') RETURNING *`, [o.id]);
    venue = v;
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    mockPayosInboundOk();
    mockPayosPayoutOk();
  });

  afterAll(async () => {
    if (created.events.length) {
      await db.query(`DELETE FROM refund_requests WHERE event_id = ANY($1::uuid[])`, [created.events]).catch(() => {});
      await db.query(`DELETE FROM tickets WHERE event_id = ANY($1::uuid[])`, [created.events]).catch(() => {});
      await db.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [created.events]).catch(() => {});
    }
    if (created.orgs.length) {
      await db.query(`DELETE FROM security_activity_logs WHERE details->>'organizer_id' = ANY($1::text[])`, [created.orgs.map(String)]).catch(() => {});
      await db.query(`DELETE FROM payment_orders WHERE organizer_id = ANY($1::uuid[])`, [created.orgs]).catch(() => {});
      await db.query(`DELETE FROM orders WHERE organizer_id = ANY($1::uuid[])`, [created.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizer_egress_gateways WHERE organizer_id = ANY($1::uuid[])`, [created.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizer_payment_channels WHERE organizer_id = ANY($1::uuid[])`, [created.orgs]).catch(() => {});
      await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [created.orgs]).catch(() => {});
    }
    if (created.users.length) {
      await db.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [created.users]).catch(() => {});
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [created.users]).catch(() => {});
    }
    await db.pool.end();
  });

  test('1. Free events and DRAFT paid events do NOT lock Client ID, Bank Info, or disableChannel', async () => {
    const tok1 = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_SETTINGS_WRITE);
    await organizerPaymentsService.saveChannel(orgUser.id, {
      client_id: 'l2-client-v1',
      api_key: 'l2_api_key_v1_12345678',
      checksum_key: 'l2_cs_key_v1_12345678',
      bank_name: 'Vietcombank',
      bank_account_number: '1111222233',
      bank_account_holder: 'NGUYEN VAN L2',
    }, { sensitiveToken: tok1 });

    await seedEvent({ title: 'Free Event', status: 'PUBLISHED', approvalStatus: 'APPROVED', price: 0 });
    await seedEvent({ title: 'Draft Paid Event', status: 'DRAFT', approvalStatus: 'PENDING', price: 150000 });

    const view = await organizerPaymentsService.getChannel(orgUser.id);
    expect(view.restrictions.inbound_identity_locked).toBe(false);
    expect(view.restrictions.disable_channel_allowed).toBe(true);

    // Changing bank name is ALLOWED when only free/draft events exist
    const tok2 = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_SETTINGS_WRITE);
    const updated = await organizerPaymentsService.saveChannel(orgUser.id, {
      client_id: 'l2-client-v1',
      bank_name: 'MB Bank',
      bank_account_number: '1111222233',
      bank_account_holder: 'NGUYEN VAN L2',
    }, { sensitiveToken: tok2 });
    expect(updated.bank_name).toBe('MB Bank');
  });

  test('2-4. Paid PENDING_REVIEW/APPROVED/PUBLISHED events lock identity & disable, allow key rotation & first-time Payout setup', async () => {
    const paidEv = await seedEvent({ title: 'Paid Pending Review', status: 'PENDING_REVIEW', approvalStatus: 'PENDING', price: 200000 });

    const view = await organizerPaymentsService.getChannel(orgUser.id);
    expect(view.restrictions.inbound_identity_locked).toBe(true);
    expect(view.restrictions.disable_channel_allowed).toBe(false);

    // Blocked: change Client ID
    const tokCid = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_SETTINGS_WRITE);
    await expect(
      organizerPaymentsService.saveChannel(orgUser.id, {
        client_id: 'l2-client-NEW',
        api_key: 'l2_api_key_v2_12345678',
        checksum_key: 'l2_cs_key_v2_12345678',
        bank_name: 'MB Bank',
        bank_account_number: '1111222233',
        bank_account_holder: 'NGUYEN VAN L2',
      }, { sensitiveToken: tokCid })
    ).rejects.toMatchObject({ errorCode: 'PAYMENT_SETTINGS_IDENTITY_LOCKED', statusCode: 409 });

    // Blocked: change Bank Info
    await expect(
      organizerPaymentsService.saveChannel(orgUser.id, {
        client_id: 'l2-client-v1',
        api_key: 'l2_api_key_v2_12345678',
        checksum_key: 'l2_cs_key_v2_12345678',
        bank_name: 'ACB',
        bank_account_number: '9999888877',
        bank_account_holder: 'NGUYEN VAN L2',
      }, { sensitiveToken: tokCid })
    ).rejects.toMatchObject({ errorCode: 'PAYMENT_SETTINGS_BANK_LOCKED', statusCode: 409 });

    // Blocked: disableChannel
    const tokDis = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_CHANNEL_DISABLE);
    await expect(
      organizerPaymentsService.disableChannel(orgUser.id, { sensitiveToken: tokDis })
    ).rejects.toMatchObject({ errorCode: 'PAYMENT_CHANNEL_DISABLE_BLOCKED', statusCode: 409 });

    // ALLOWED: rotate API Key + Checksum Key for SAME Client ID & SAME bank
    const rotated = await organizerPaymentsService.saveChannel(orgUser.id, {
      client_id: 'l2-client-v1',
      api_key: 'l2_api_key_v2_12345678',
      checksum_key: 'l2_cs_key_v2_12345678',
      bank_name: 'MB Bank',
      bank_account_holder: 'NGUYEN VAN L2',
    }, { sensitiveToken: tokCid });
    expect(rotated.config_version).toBe(2);

    // ALLOWED: first-time Payout setup during active paid event
    const tokPay1 = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYOUT_SETTINGS_WRITE);
    const payoutSaved = await organizerPaymentsService.savePayoutChannel(orgUser.id, {
      use_inbound_for_payout: false,
      payout_client_id: 'l2-payout-v1',
      payout_api_key: 'l2_p_api_v1_12345678',
      payout_checksum_key: 'l2_p_cs_v1_12345678',
    }, { sensitiveToken: tokPay1 });
    expect(payoutSaved.payout_status).toBe('ACTIVE');

    // End the paid event -> now UNLOCKED
    await db.query(`UPDATE events SET status = 'COMPLETED', end_time = NOW() - interval '1 hour' WHERE id = $1`, [paidEv.ev.id]);
    await db.query(`UPDATE event_sessions SET end_time = NOW() - interval '1 hour' WHERE event_id = $1`, [paidEv.ev.id]);
    const rAfter = await evaluatePaymentSettingsRestrictions(org.id);
    expect(rAfter.inbound_identity_locked).toBe(false);
    expect(rAfter.disable_channel_allowed).toBe(true);
  });

  test('5-6. Ended/Cancelled event with open PENDING payment or open refund keeps lock; Emergency Freeze halts new orders while preserving webhooks', async () => {
    const evEnded = await seedEvent({ title: 'Ended With Open Payment', status: 'COMPLETED', approvalStatus: 'APPROVED', price: 100000, hoursOffset: -10 });

    const { rows: [ord] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal)
       VALUES ($1, $2, 'Cust L2', $3, $4, 'PENDING', 100000, 100000) RETURNING *`,
      [custUser.id, org.id, custUser.email, `ORD-L2-${Date.now()}`]
    );
    created.orders.push(ord.id);
    await db.query(`INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price) VALUES ($1, $2, 1, 100000, 100000)`, [ord.id, evEnded.tt.id]);

    const providerCode = Number(String(Date.now()).slice(-10));
    const { rows: [chRow] } = await db.query(`SELECT id, config_version FROM organizer_payment_channels WHERE organizer_id = $1`, [org.id]);
    await db.query(
      `INSERT INTO payment_orders (order_id, organizer_id, payment_channel_id, payment_channel_version, payment_owner_type, provider, provider_order_code, amount, status, expired_at)
       VALUES ($1, $2, $3, $4, 'ORGANIZER', 'PAYOS', $5, 100000, 'PENDING', NOW() + interval '15 minutes')`,
      [ord.id, org.id, chRow.id, chRow.config_version, providerCode]
    );

    const rPending = await evaluatePaymentSettingsRestrictions(org.id);
    expect(rPending.inbound_identity_locked).toBe(true);
    expect(rPending.open_payments_count).toBe(1);

    // Emergency Freeze IS allowed while locked!
    const tokFreeze = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_CHANNEL_FREEZE);
    const frozen = await organizerPaymentsService.freezeChannel(orgUser.id, { reason: 'Suspected key leak' }, { sensitiveToken: tokFreeze });
    expect(frozen.status).toBe('FROZEN');

    // New payment link is BLOCKED with PAYMENT_CHANNEL_FROZEN
    await expect(paymentsService.getOrganizerPayosChannelForEvent(evEnded.ev.id)).rejects.toMatchObject({
      errorCode: 'PAYMENT_CHANNEL_FROZEN',
    });

    // Existing order webhook STILL works while FROZEN!
    const whData = {
      orderCode: providerCode,
      amount: 100000,
      currency: 'VND',
      code: '00',
      reference: `TX-FRZ-${providerCode}`,
    };
    const sig = payosClient.createSignature(whData, 'l2_cs_key_v2_12345678');
    const whRes = await paymentsService.handlePayosWebhook({ code: '00', data: whData, signature: sig });
    expect(whRes.ok).toBe(true);

    // Add an open refund (e.g., from EVENT_CANCELLED / LATE_PAYMENT) -> Payout identity change is BLOCKED, rotation is ALLOWED
    const { rows: [tk] } = await db.query(
      `SELECT t.id FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = $1 LIMIT 1`,
      [ord.id]
    );
    await db.query(
      `INSERT INTO refund_requests (
        order_id, ticket_id, event_id, customer_id, organizer_id,
        refund_amount, refund_rate, refund_origin, status, reason
      ) VALUES ($1, $2, $3, $4, $5, 100000, 100, 'EVENT_CANCELLED', 'APPROVED', 'Huy su kien')`,
      [ord.id, tk.id, evEnded.ev.id, custUser.id, org.id]
    );

    const tokPay2 = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYOUT_SETTINGS_WRITE);
    await expect(
      organizerPaymentsService.savePayoutChannel(orgUser.id, {
        use_inbound_for_payout: false,
        payout_client_id: 'l2-payout-DIFFERENT',
        payout_api_key: 'l2_p_api_v2_12345678',
        payout_checksum_key: 'l2_p_cs_v2_12345678',
      }, { sensitiveToken: tokPay2 })
    ).rejects.toMatchObject({ errorCode: 'PAYOUT_SETTINGS_IDENTITY_LOCKED', statusCode: 409 });

    // Unfreeze restores ACTIVE
    const tokUnfreeze = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_CHANNEL_FREEZE);
    const unfrozen = await organizerPaymentsService.unfreezeChannel(orgUser.id, { sensitiveToken: tokUnfreeze });
    expect(unfrozen.status).toBe('ACTIVE');

    // Clean up open refund so subsequent test starts clean
    await db.query(`UPDATE refund_requests SET status = 'REJECTED' WHERE order_id = $1`, [ord.id]);
  });

  test('7. Concurrent submitEvent vs disableChannel serialized via advisory lock (both never succeed inconsistently)', async () => {
    const draftEv = await seedEvent({ title: 'Concurrent Race Paid', status: 'DRAFT', approvalStatus: 'PENDING', price: 250000 });
    const tokDis = await mintOtpToken(orgUser.id, org.id, SensitiveScopes.PAYMENT_CHANNEL_DISABLE);

    const [submitRes, disableRes] = await Promise.allSettled([
      organizerEventsService.submitEvent(orgUser.id, draftEv.ev.id),
      organizerPaymentsService.disableChannel(orgUser.id, { sensitiveToken: tokDis }),
    ]);

    // Either submit won (so disable failed with 409) OR disable won (so submit failed with PAYOS_NOT_CONFIGURED). NEVER both fulfilled!
    const bothFulfilled = submitRes.status === 'fulfilled' && disableRes.status === 'fulfilled';
    expect(bothFulfilled).toBe(false);
    expect(submitRes.status === 'fulfilled' || disableRes.status === 'fulfilled').toBe(true);
  });
});

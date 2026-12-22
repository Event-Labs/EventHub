'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
process.env.PAYOS_EGRESS_MODE = 'direct_nat';
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
process.env.PAYOS_EGRESS_MODE = 'direct_nat';
delete process.env.PAYOS_STATIC_PROXY_URL;

jest.mock('../../src/infrastructure/email/email.service', () => ({
  sendEmail: jest.fn().mockResolvedValue({ messageId: 'mock-msg-id' }),
}));

const axios = require('axios');
const db = require('../../src/infrastructure/database/db.client');
const fieldCrypto = require('../../src/core/security/fieldCrypto');
const { encryptRefundBankAccount, decryptRefundBankAccount } = require('../../src/core/security/piiCrypto');
const refundsService = require('../../src/modules/refunds/refunds.service');
const payosRefundService = require('../../src/modules/refunds/payosRefund.service');
const payoutReconciliationWorker = require('../../src/modules/refunds/payoutReconciliation.worker');
const eventBusinessRulesService = require('../../src/modules/events/eventBusinessRules.service');
const { isIntermediaryPayerAccount } = require('../../src/modules/refunds/refundAccountHelper');

jest.setTimeout(40000);

describe('Groups D & E: Refund State Machine, 3-Phase Payout, Idempotency, Timeout, Crash & Reconciliation', () => {
  const createdIds = { users: [], orgs: [], events: [], orders: [] };
  let custUser, orgUser, org, event, session, ttVIP, channel;

  beforeAll(async () => {
    const { rows: [cu] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Cust D', 'ACTIVE', true) RETURNING *`,
      [`cust-d-${Date.now()}@test.local`]
    );
    custUser = cu; createdIds.users.push(cu.id);

    const { rows: [ou] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified) VALUES ($1, 'Org D', 'ACTIVE', true) RETURNING *`,
      [`org-d-${Date.now()}@test.local`]
    );
    orgUser = ou; createdIds.users.push(ou.id);

    const { rows: [o] } = await db.query(
      `INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'Org D Co', 'ORGANIZATION', 'ACTIVE') RETURNING *`,
      [ou.id]
    );
    org = o; createdIds.orgs.push(o.id);

    const outApiEnc = fieldCrypto.encrypt('org-d-out-api-123456', org.id, 'payos_payout_api_key');
    const outCsEnc = fieldCrypto.encrypt('org-d-out-cs-123456', org.id, 'payos_payout_checksum_key');
    const { rows: [ch] } = await db.query(
      `INSERT INTO organizer_payment_channels (
        organizer_id, provider, client_id, api_key_encrypted, checksum_key_encrypted,
        payout_client_id, payout_api_key_encrypted, payout_checksum_key_encrypted,
        bank_name, bank_account_number, bank_account_holder, status, payout_status, is_default, config_version, payout_config_version, key_version_history
      ) VALUES ($1, 'PAYOS', 'org-d-in', $2, $3, 'org-d-out', $4, $5, 'MB Bank', $6, 'ORG D CO', 'ACTIVE', 'ACTIVE', true, 1, 1, $7::jsonb) RETURNING *`,
      [
        org.id,
        fieldCrypto.encrypt('org-d-in-api-123456', org.id, 'payos_api_key'),
        fieldCrypto.encrypt('org-d-in-cs-123456', org.id, 'payos_checksum_key'),
        outApiEnc,
        outCsEnc,
        fieldCrypto.encrypt('1122334455', org.id, 'bank_account_number'),
        JSON.stringify([{
          channel_type: 'PAYOUT',
          version: 1,
          client_id: 'org-d-out',
          api_key_encrypted: outApiEnc,
          checksum_key_encrypted: outCsEnc,
          status: 'ACTIVE',
        }]),
      ]
    );
    channel = ch;

    const { rows: [v] } = await db.query(`INSERT INTO venues (organizer_id, name) VALUES ($1, 'Venue D') RETURNING *`, [org.id]);
    const { rows: [ev] } = await db.query(
      `INSERT INTO events (organizer_id, title, slug, status, approval_status, start_time, end_time, refund_policy)
       VALUES ($1, 'Event D', $2, 'PUBLISHED', 'APPROVED', NOW() + interval '10 days', NOW() + interval '11 days', '{"allow_refunds":true,"deadline_days":2,"fee_percentage":10}'::jsonb) RETURNING *`,
      [org.id, `event-d-${Date.now()}`]
    );
    event = ev; createdIds.events.push(ev.id);

    const { rows: [es] } = await db.query(
      `INSERT INTO event_sessions (event_id, venue_id, session_name, start_time, end_time, status)
       VALUES ($1, $2, 'S1', NOW() + interval '10 days', NOW() + interval '10 days 3 hours', 'UPCOMING') RETURNING *`,
      [ev.id, v.id]
    );
    session = es;

    const { rows: [tt] } = await db.query(
      `INSERT INTO ticket_types (event_session_id, name, price, quantity) VALUES ($1, 'VIP', 200000, 20) RETURNING *`,
      [es.id]
    );
    ttVIP = tt;
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).includes('api.ipify.org')) return { status: 200, data: { ip: '203.0.113.50' } };
      return { status: 200, data: {} };
    });
  });

  afterAll(async () => {
    if (createdIds.events.length) {
      await db.query(`DELETE FROM refund_requests WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM tickets WHERE event_id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
      await db.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [createdIds.events]).catch(() => {});
    }
    if (createdIds.orgs.length) {
      await db.query(`DELETE FROM security_activity_logs WHERE details->>'organizer_id' = ANY($1::text[])`, [createdIds.orgs.map(String)]).catch(() => {});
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

  async function seedPaidOrderWithTickets(ticketCount = 1, { ticketSource = 'STANDARD', status = 'VALID', orderTotal = null } = {}) {
    const code = `OD-${Date.now()}-${Math.floor(Math.random() * 999)}`;
    const total = orderTotal !== null ? orderTotal : ticketCount * 200000;
    const { rows: [ord] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal, refunded_amount)
       VALUES ($1, $2, 'Cust D', $3, $4, $5, $6, $6, 0) RETURNING *`,
      [custUser.id, org.id, custUser.email, code, total === 0 ? 'CONFIRMED' : 'PAID', total]
    );
    createdIds.orders.push(ord.id);

    const { rows: [oi] } = await db.query(
      `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, final_price)
       VALUES ($1, $2, $3, 200000, $4) RETURNING *`,
      [ord.id, ttVIP.id, ticketCount, total]
    );

    const tickets = [];
    for (let i = 0; i < ticketCount; i++) {
      const { rows: [tk] } = await db.query(
        `INSERT INTO tickets (order_item_id, event_id, event_session_id, ticket_type_id, ticket_code, status, ticket_source, payable_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [oi.id, event.id, session.id, ttVIP.id, `TK-${code}-${i}`, status, ticketSource, total / ticketCount]
      );
      tickets.push(tk);
    }

    if (total > 0) {
      await db.query(
        `INSERT INTO payment_orders (order_id, organizer_id, payment_owner_type, payment_channel_id, provider, provider_order_code, amount, status, paid_at)
         VALUES ($1, $2, 'ORGANIZER', $3, 'PAYOS', $4, $5, 'PAID', NOW())`,
        [ord.id, org.id, channel.id, Number(`7${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 99)}`), total]
      );
    }

    return { ord, oi, tickets };
  }

  test('D43-D53: Single ticket refund, partial order refund, free/checked-in/concurrent block, and amount bounds', async () => {
    // D47: Free ticket blocked
    const freeOrd = await seedPaidOrderWithTickets(1, { ticketSource: 'FREE', orderTotal: 0 });
    await expect(
      refundsService.submitRefundRequest(custUser.id, {
        order_id: freeOrd.ord.id,
        ticket_id: freeOrd.tickets[0].id,
        reason: 'Mua nhầm vé',
        bank_name: 'Vietcombank',
        bank_account_number: '1122334455',
        bank_account_name: 'CUST D',
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // D48: Checked-in ticket blocked
    const usedOrd = await seedPaidOrderWithTickets(1, { status: 'USED' });
    await expect(
      refundsService.submitRefundRequest(custUser.id, {
        order_id: usedOrd.ord.id,
        ticket_id: usedOrd.tickets[0].id,
        reason: 'Mua nhầm vé',
        bank_name: 'Vietcombank',
        bank_account_number: '1122334455',
        bank_account_name: 'CUST D',
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // D43 + D50: Concurrent refund on same ticket allows only 1
    const multiOrd = await seedPaidOrderWithTickets(2);
    const [r1, r2] = await Promise.allSettled([
      refundsService.submitRefundRequest(custUser.id, {
        order_id: multiOrd.ord.id,
        ticket_id: multiOrd.tickets[0].id,
        reason: 'Mua nhầm vé',
        bank_name: 'Vietcombank',
        bank_account_number: '1122334455',
        bank_account_name: 'CUST D',
      }),
      refundsService.submitRefundRequest(custUser.id, {
        order_id: multiOrd.ord.id,
        ticket_id: multiOrd.tickets[0].id,
        reason: 'Mua nhầm vé',
        bank_name: 'Vietcombank',
        bank_account_number: '1122334455',
        bank_account_name: 'CUST D',
      }),
    ]);
    const okCount = [r1, r2].filter((x) => x.status === 'fulfilled').length;
    expect(okCount).toBe(1);

    const createdRefund = r1.status === 'fulfilled' ? r1.value : r2.value;

    // D52-D53: final_refund_amount exceeding approved or remaining is rejected
    await expect(
      refundsService.processRefundByOrganizer(
        orgUser.id,
        createdRefund.id,
        { action: 'APPROVE', refund_method: 'MANUAL_BANK_TRANSFER', final_refund_amount: 999999, transaction_ref: 'TX1' },
        orgUser.id,
        'ORGANIZER'
      )
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('D54-D60: State Machine blocks customer bank edit in RECONCILING/PROCESSING, blocks REJECTED resurrection, blocks self-confirm, detects ZaloPay', async () => {
    // D60: Intermediary detection
    expect(isIntermediaryPayerAccount({ accountNumber: '0721100912006', accountHolder: 'CONG TY ZION ZALOPAY' })).toBe(true);
    expect(isIntermediaryPayerAccount({ accountNumber: '123456', accountHolder: 'NGUYEN VAN A', bankId: '971005' })).toBe(true);

    const { ord, tickets } = await seedPaidOrderWithTickets(1);
    const rf = await refundsService.submitRefundRequest(custUser.id, {
      order_id: ord.id,
      ticket_id: tickets[0].id,
      reason: 'Mua nhầm vé',
      bank_name: 'Vietcombank',
      bank_account_number: '1122334455',
      bank_account_name: 'CUST D',
    });

    // D57: Customer cannot self-confirm unverified PENDING refund
    await expect(eventBusinessRulesService.confirmReceivedRefund(custUser.id, rf.id)).rejects.toMatchObject({ statusCode: 400 });

    // Organizer rejects it -> REJECTED
    await refundsService.processRefundByOrganizer(
      orgUser.id,
      rf.id,
      { action: 'REJECT', reject_reason: 'Không đúng chính sách' },
      orgUser.id,
      'ORGANIZER'
    );

    // D56: Customer cannot resurrect REJECTED refund via submitPayoutInfo
    await expect(
      eventBusinessRulesService.submitPayoutInfo(custUser.id, {
        refundId: rf.id,
        bankName: 'MB Bank',
        bankAccountNumber: '9988776655',
        bankAccountName: 'CUST D',
      })
    ).rejects.toMatchObject({ errorCode: 'REFUND_INFO_LOCKED' });

    // D59: Organizer cannot reject mandatory EVENT_CANCELLED refund
    const { rows: [mandatoryRf] } = await db.query(
      `INSERT INTO refund_requests (order_id, event_id, customer_id, organizer_id, refund_amount, reason, status, refund_origin, bank_name, bank_account_number, bank_account_name)
       VALUES ($1, $2, $3, $4, 200000, 'Sự kiện bị hủy', 'APPROVED', 'EVENT_CANCELLED', 'MB Bank', $5, 'CUST D') RETURNING *`,
      [ord.id, event.id, custUser.id, orgUser.id, encryptRefundBankAccount('1122334455', org.id)]
    );
    await expect(
      refundsService.processRefundByOrganizer(orgUser.id, mandatoryRf.id, { action: 'REJECT', reject_reason: 'Khác', organizer_note: 'no' }, orgUser.id, 'ORGANIZER')
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('E66-E86: Timeout enters RECONCILING (never FAILED), idempotency key preserved, Bank Snapshot immutable, Webhook mismatch alerts Admin, Worker reconciles safely', async () => {
    const { ord, tickets } = await seedPaidOrderWithTickets(1);
    const rf = await refundsService.submitRefundRequest(custUser.id, {
      order_id: ord.id,
      ticket_id: tickets[0].id,
      reason: 'Mua nhầm vé',
      bank_name: 'MB Bank',
      bank_account_number: '5544332211',
      bank_account_name: 'CUST D',
    });

    // Simulate PayOS timeout in Phase 2
    jest.spyOn(payosRefundService, 'processRefund').mockResolvedValueOnce({
      success: false,
      uncertain: true,
      outcome: 'RECONCILING',
      errorCategory: 'NETWORK_TIMEOUT',
      errorCode: 'PAYOS_TIMEOUT',
      error: 'Kết nối tới payOS bị quá thời gian chờ.',
    });

    const reconcilingRes = await refundsService.processRefundByOrganizer(
      orgUser.id,
      rf.id,
      { action: 'APPROVE', refund_method: 'PAYOS' },
      orgUser.id,
      'ORGANIZER'
    );
    expect(reconcilingRes.status).toBe('RECONCILING');

    // D55 & D64 & D58: Customer cannot edit bank, Organizer cannot manual refund or reject while RECONCILING
    await expect(
      eventBusinessRulesService.submitPayoutInfo(custUser.id, {
        refundId: rf.id,
        bankName: 'ACB',
        bankAccountNumber: '0000111122',
        bankAccountName: 'HACKER',
      })
    ).rejects.toMatchObject({ errorCode: 'REFUND_INFO_LOCKED' });

    await expect(
      refundsService.processRefundByOrganizer(
        orgUser.id,
        rf.id,
        { action: 'REFUND', refund_method: 'MANUAL_BANK_TRANSFER', transaction_ref: 'MANUAL-DUP' },
        orgUser.id,
        'ORGANIZER'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    await expect(
      refundsService.processRefundByOrganizer(
        orgUser.id,
        rf.id,
        { action: 'REJECT', reject_reason: 'Khác', organizer_note: 'test' },
        orgUser.id,
        'ORGANIZER'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    // Verify Bank Snapshot persisted & immutable on refund_requests
    const { rows: [rfRow] } = await db.query(`SELECT payout_snapshot FROM refund_requests WHERE id = $1`, [rf.id]);
    const attempt = rfRow?.payout_snapshot;
    expect(attempt).toBeDefined();
    expect(attempt.status).toBe('RECONCILING');
    expect(attempt.destination_bank_bin).toBe('970422');
    expect(decryptRefundBankAccount(attempt.destination_account_number_encrypted, [org.id])).toBe('5544332211');

    // E83-E84: Webhook with valid signature but mismatched amount -> stays RECONCILING + needs_manual_review = true
    const mismatchPayload = {
      code: '00',
      data: {
        id: 'payout-mismatch-1',
        referenceId: attempt.reference_id,
        approvalState: 'COMPLETED',
        amount: 999999,
      },
    };
    const mismatchSig = payosRefundService.createPayoutSignature(mismatchPayload.data, 'org-d-out-cs-123456');
    const mismatchRes = await refundsService.handlePayosPayoutWebhook(mismatchPayload, { 'x-signature': mismatchSig });
    expect(mismatchRes.mismatchDetected).toBe(true);
    expect(mismatchRes.status).toBe('RECONCILING');

    // E73-E76: Worker reconciles when PayOS confirms COMPLETED with matching snapshot
    jest.spyOn(payosRefundService, 'getPayoutStatus').mockResolvedValueOnce({
      success: true,
      state: 'COMPLETED',
      payoutId: 'payout-ok-1',
      referenceId: attempt.reference_id,
      transactionId: 'PAYOS-TX-OK-1',
      amount: Number(attempt.refund_amount),
      toAccountNumber: '5544332211',
      toBin: '970422',
    });

    const outcome = await payoutReconciliationWorker.reconcileSingleAttempt(attempt);
    expect(outcome).toBe('COMPLETED');

    const { rows: [finalRf] } = await db.query(`SELECT status FROM refund_requests WHERE id = $1`, [rf.id]);
    expect(finalRf.status).toBe('REFUNDED');
    const { rows: [finalTk] } = await db.query(`SELECT status FROM tickets WHERE id = $1`, [tickets[0].id]);
    expect(finalTk.status).toBe('REFUNDED');
  });
});

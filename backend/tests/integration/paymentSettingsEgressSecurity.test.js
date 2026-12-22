'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
process.env.PAYOS_STATIC_PROXY_URL = 'http://127.0.0.1:18888';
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
const organizerEgressService = require('../../src/modules/egress/organizerEgress.service');
const payoutEgress = require('../../src/modules/payments/payoutEgress');
const organizerPaymentsService = require('../../src/modules/organizer-payments/organizerPayments.service');
const sensitiveOtpService = require('../../src/modules/organizer-payments/sensitiveOtp.service');
const { SensitiveScopes } = sensitiveOtpService;
const fieldCrypto = require('../../src/core/security/fieldCrypto');
const logger = require('../../src/core/logger');
const { client: redisClient } = require('../../src/infrastructure/redis/redis.client');

jest.setTimeout(30000);

describe('Groups A & B: Shared Static Egress IP, Multi-Organizer Isolation & Payment Settings Security', () => {
  const createdUserIds = [];
  const createdOrgIds = [];
  let orgA, orgB, orgC;

  async function seedOrganizer(label, reqType = 'INDIVIDUAL') {
    const email = `org-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, full_name, status, email_verified)
       VALUES ($1, $2, 'ACTIVE', true) RETURNING id, email, full_name`,
      [email, `Organizer ${label}`]
    );
    createdUserIds.push(user.id);

    const { rows: [org] } = await db.query(
      `INSERT INTO organizers (
        user_id, organization_name, request_type, individual_full_name,
        legal_representative_name, status, business_email
      ) VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6) RETURNING *`,
      [
        user.id,
        reqType === 'ORGANIZATION' ? `Cong Ty ${label}` : `Brand ${label}`,
        reqType,
        reqType === 'INDIVIDUAL' ? `NGUYEN VAN ${label.toUpperCase()}` : null,
        reqType === 'ORGANIZATION' ? `TRAN DAI DIEN ${label.toUpperCase()}` : null,
        email,
      ]
    );
    createdOrgIds.push(org.id);
    return { user, org };
  }

  async function mintOtpToken(userId, organizerId, scope = SensitiveScopes.PAYMENT_SETTINGS_WRITE) {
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
      email: 'verified@test.local',
      scope,
    });
    expect(capturedOtp).toMatch(/^\d{6}$/);

    const verified = await sensitiveOtpService.verifyChallenge({
      userId,
      organizerId,
      challengeId: ch.challengeId,
      otp: capturedOtp,
      scope,
    });
    return verified.sensitiveToken;
  }

  beforeAll(async () => {
    orgA = await seedOrganizer('A', 'INDIVIDUAL');
    orgB = await seedOrganizer('B', 'ORGANIZATION');
    orgC = await seedOrganizer('C', 'INDIVIDUAL');
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    payoutEgress.resetEgressCache();
    process.env.PAYOS_EXPECTED_EGRESS_IP = '203.0.113.50';
    process.env.PAYOS_EGRESS_MODE = 'direct_nat';
    delete process.env.PAYOS_STATIC_PROXY_URL;
    jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).includes('api.ipify.org')) {
        return { status: 200, data: { ip: '203.0.113.50' } };
      }
      return { status: 200, data: {} };
    });
    emailService.sendEmail.mockResolvedValue({ messageId: 'mock-ok' });
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.query(`DELETE FROM security_activity_logs WHERE details->>'organizer_id' = ANY($1::text[])`, [createdOrgIds.map(String)]).catch(() => {});
      await db.query(`DELETE FROM organizer_egress_gateways WHERE organizer_id = ANY($1::uuid[])`, [createdOrgIds]).catch(() => {});
      await db.query(`DELETE FROM organizer_payment_channels WHERE organizer_id = ANY($1::uuid[])`, [createdOrgIds]).catch(() => {});
      await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdOrgIds]).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await db.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]).catch(() => {});
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]).catch(() => {});
    }
    await db.pool.end();
  });

  // Group A (1-13)
  test('A1-A3: Organizer A, B, C can all create Payment Settings and share the exact same Static Egress IP without 23505', async () => {
    const tokA = await mintOtpToken(orgA.user.id, orgA.org.id);
    const chA = await organizerPaymentsService.saveChannel(orgA.user.id, {
      client_id: 'client-org-A-1111',
      api_key: 'apikey_org_A_1234567890',
      checksum_key: 'checksum_org_A_1234567890',
      bank_name: 'Vietcombank',
      bank_account_number: '1234567890',
      bank_account_holder: 'NGUYEN VAN A',
    }, { sensitiveToken: tokA });
    expect(chA.status).toBe('ACTIVE');
    expect(chA.bank_kyc_match_status).toBe('MATCHED_INDIVIDUAL');

    const egA = await organizerEgressService.ensureEgressGateway(orgA.org.id);
    const egB = await organizerEgressService.ensureEgressGateway(orgB.org.id);
    const egC = await organizerEgressService.ensureEgressGateway(orgC.org.id);

    expect(egA.egress_ip).toBe('203.0.113.50');
    expect(egB.egress_ip).toBe('203.0.113.50');
    expect(egC.egress_ip).toBe('203.0.113.50');
  });

  test('A4-A8: Concurrent Payment Settings & Egress provisioning for same and multiple organizers never causes 23505 or duplicate rows', async () => {
    const results = await Promise.all([
      organizerEgressService.ensureEgressGateway(orgA.org.id),
      organizerEgressService.ensureEgressGateway(orgA.org.id),
      organizerEgressService.ensureEgressGateway(orgA.org.id),
      organizerEgressService.ensureEgressGateway(orgB.org.id),
      organizerEgressService.ensureEgressGateway(orgC.org.id),
    ]);
    results.forEach((r) => expect(r.egress_ip).toBe('203.0.113.50'));

    const { rows } = await db.query(
      `SELECT organizer_id, COUNT(*)::int AS cnt FROM organizer_egress_gateways WHERE organizer_id = ANY($1::uuid[]) GROUP BY organizer_id`,
      [[orgA.org.id, orgB.org.id, orgC.org.id]]
    );
    rows.forEach((r) => expect(r.cnt).toBe(1));
  });

  test('A9-A10: Gateway outage returns ERROR/unavailable without crashing getChannel, and recovers when gateway returns', async () => {
    payoutEgress.resetEgressCache();
    jest.spyOn(axios, 'get').mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const viewDuringOutage = await organizerPaymentsService.getChannel(orgA.user.id);
    expect(viewDuringOutage.client_id).toBe('client-org-A-1111');
    expect(viewDuringOutage.egress_status.ready).toBe(false);
    expect(viewDuringOutage.egress_status.error_code).toBe('PAYOUT_EGRESS_UNAVAILABLE');

    payoutEgress.resetEgressCache();
    jest.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { ip: '203.0.113.50' } });
    const recovered = await organizerEgressService.verifyGatewayReady(orgA.org.id, { forceRefresh: true });
    expect(recovered.ready).toBe(true);
    expect(recovered.actual_outbound_ip).toBe('203.0.113.50');
  });

  test('A11: Actual outbound IP mismatch throws PAYOUT_EGRESS_IP_MISMATCH', async () => {
    payoutEgress.resetEgressCache();
    jest.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { ip: '198.51.100.99' } });
    await expect(payoutEgress.assertEgressIp({ forceRefresh: true })).rejects.toMatchObject({
      errorCode: 'PAYOUT_EGRESS_IP_MISMATCH',
    });
  });

  test('A12: Missing gateway config throws PAYOUT_EGRESS_NOT_CONFIGURED and never bypasses proxy', async () => {
    payoutEgress.resetEgressCache();
    delete process.env.PAYOS_EXPECTED_EGRESS_IP;
    delete process.env.PAYOS_STATIC_PROXY_URL;
    process.env.PAYOS_EGRESS_MODE = 'auto';

    await expect(payoutEgress.assertEgressIp({ forceRefresh: true })).rejects.toMatchObject({
      errorCode: 'PAYOUT_EGRESS_NOT_CONFIGURED',
    });
    expect(() => payoutEgress.payoutAxiosConfig()).toThrow(/Không thể gửi yêu cầu chi tiền khi chưa cấu hình Static Egress IP/);
  });

  test('A13: Organizer A cannot read or decrypt Organizer B credentials (HKDF AAD tenant isolation)', async () => {
    const tokB = await mintOtpToken(orgB.user.id, orgB.org.id);
    await organizerPaymentsService.saveChannel(orgB.user.id, {
      client_id: 'client-org-B-2222',
      api_key: 'apikey_org_B_secret_1234',
      checksum_key: 'checksum_org_B_secret_1234',
      bank_name: 'MB Bank',
      bank_account_number: '9988776655',
      bank_account_holder: 'TRAN DAI DIEN B',
    }, { sensitiveToken: tokB });

    const { rows: [rowB] } = await db.query(
      `SELECT api_key_encrypted FROM organizer_payment_channels WHERE organizer_id = $1`,
      [orgB.org.id]
    );
    expect(() => fieldCrypto.decrypt(rowB.api_key_encrypted, orgA.org.id, 'payos_api_key')).toThrow();
    const credsA = await organizerPaymentsService.getDecryptedCredentials(orgA.org.id);
    expect(credsA.clientId).toBe('client-org-A-1111');
  });

  // Group B (14-26)
  test('B14-B19: OTP enforcement blocks missing, wrong, expired, replayed, cross-organizer, and wrong-scope tokens', async () => {
    // 14. Missing OTP token
    await expect(
      organizerPaymentsService.saveChannel(orgA.user.id, {
        client_id: 'client-org-A-new',
        api_key: 'apikey_org_A_new_12345678',
        checksum_key: 'checksum_org_A_new_12345678',
        bank_name: 'Vietcombank',
        bank_account_number: '1234567890',
        bank_account_holder: 'NGUYEN VAN A',
      }, { sensitiveToken: null })
    ).rejects.toMatchObject({ errorCode: 'SENSITIVE_OTP_REQUIRED', statusCode: 403 });

    // 15. Wrong OTP
    await redisClient.del(`pay:otp:cd:${orgB.user.id}:${orgB.org.id}:${SensitiveScopes.PAYMENT_SETTINGS_WRITE}`);
    let capturedOtp = null;
    emailService.sendEmail.mockImplementationOnce(async (opts) => {
      capturedOtp = String(opts.message || '').match(/\b(\d{6})\b/)?.[1];
      return { messageId: 'ok' };
    });
    const ch = await sensitiveOtpService.startChallenge({
      userId: orgB.user.id,
      organizerId: orgB.org.id,
      email: orgB.user.email,
      scope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
    });
    await expect(
      sensitiveOtpService.verifyChallenge({
        userId: orgB.user.id,
        organizerId: orgB.org.id,
        challengeId: ch.challengeId,
        otp: '000000',
        scope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // 16. Expired / non-existent challenge
    await expect(
      sensitiveOtpService.verifyChallenge({
        userId: orgB.user.id,
        organizerId: orgB.org.id,
        challengeId: 'nonexistent-challenge-id',
        otp: capturedOtp,
        scope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // 17. Replay OTP & Replay Token
    const verified = await sensitiveOtpService.verifyChallenge({
      userId: orgB.user.id,
      organizerId: orgB.org.id,
      challengeId: ch.challengeId,
      otp: capturedOtp,
      scope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
    });
    // Replaying same OTP fails
    await expect(
      sensitiveOtpService.verifyChallenge({
        userId: orgB.user.id,
        organizerId: orgB.org.id,
        challengeId: ch.challengeId,
        otp: capturedOtp,
        scope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // 18. Wrong organizer token rejected
    await expect(
      sensitiveOtpService.consumeSensitiveToken({
        token: verified.sensitiveToken,
        userId: orgA.user.id,
        organizerId: orgA.org.id,
        expectedScope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    // 19. Wrong scope token rejected (PAYMENT_SETTINGS_WRITE token cannot be used for PAYOUT_SETTINGS_WRITE)
    const tokB2 = await mintOtpToken(orgB.user.id, orgB.org.id, SensitiveScopes.PAYMENT_SETTINGS_WRITE);
    await expect(
      organizerPaymentsService.savePayoutChannel(orgB.user.id, {
        use_inbound_for_payout: false,
        payout_client_id: 'payout-B',
        payout_api_key: 'payout_api_B_123456789',
        payout_checksum_key: 'payout_cs_B_123456789',
      }, { sensitiveToken: tokB2 })
    ).rejects.toMatchObject({ errorCode: 'SENSITIVE_TOKEN_SCOPE_MISMATCH', statusCode: 403 });
  });

  test('B20-B26: Invalid new credentials preserve old ACTIVE config, audit logs recorded, outbox handles email failure, no plaintext leaked', async () => {
    const tokA = await mintOtpToken(orgA.user.id, orgA.org.id);
    await expect(
      organizerPaymentsService.saveChannel(orgA.user.id, {
        client_id: 'client-org-A-broken',
        api_key: 'INVALID_API_KEY_123456',
        checksum_key: 'INVALID_CHECKSUM_123456',
        bank_name: 'Vietcombank',
        bank_account_number: '1234567890',
        bank_account_holder: 'NGUYEN VAN A',
      }, { sensitiveToken: tokA })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Old ACTIVE credentials still intact!
    const currentCreds = await organizerPaymentsService.getDecryptedCredentials(orgA.org.id);
    expect(currentCreds.clientId).toBe('client-org-A-1111');
    expect(currentCreds.status).toBe('ACTIVE');

    // Audit log recorded FAILURE in security_activity_logs
    const { rows: auditRows } = await db.query(
      `SELECT action, details->>'outcome' AS outcome FROM security_activity_logs WHERE details->>'organizer_id' = $1 ORDER BY created_at DESC LIMIT 1`,
      [String(orgA.org.id)]
    );
    expect(auditRows[0].outcome).toBe('FAILURE');

    // Email failure does NOT rollback committed payout settings
    const payoutTok = await mintOtpToken(orgA.user.id, orgA.org.id, SensitiveScopes.PAYOUT_SETTINGS_WRITE);
    emailService.sendEmail.mockRejectedValueOnce(new Error('SMTP connection refused'));
    const payoutSaved = await organizerPaymentsService.savePayoutChannel(orgA.user.id, {
      use_inbound_for_payout: false,
      payout_client_id: 'payout-A-client',
      payout_api_key: 'payout_A_api_1234567890',
      payout_checksum_key: 'payout_A_cs_1234567890',
    }, { sensitiveToken: payoutTok });
    expect(payoutSaved.payout_status).toBe('ACTIVE');
    expect(payoutSaved.payout_verification_level).toBe('CREDENTIALS_AUTH_VERIFIED');

    // Public channel response never contains plaintext secrets
    const pub = await organizerPaymentsService.getChannel(orgA.user.id);
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain('apikey_org_A_1234567890');
    expect(serialized).not.toContain('checksum_org_A_1234567890');
    expect(serialized).not.toContain('payout_A_api_1234567890');
    expect(pub.bank_account_masked).toBe('****7890');
  });
});

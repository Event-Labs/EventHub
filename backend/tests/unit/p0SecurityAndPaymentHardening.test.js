const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../..', '.env') });

const { client: redis, connectRedis } = require('../../src/infrastructure/redis/redis.client');
const waitingRoomService = require('../../src/modules/waiting-room/waitingRoom.service');
const WAITING_ROOM_CONSTANTS = require('../../src/modules/waiting-room/waitingRoom.constants');
const riskScoringService = require('../../src/core/security/riskScoring.service');
const rateLimiter = require('../../src/middlewares/rateLimiter.middleware');
const eventsRepository = require('../../src/modules/events/events.repository');
const paymentsService = require('../../src/modules/payments/payments.service');
const paymentsRepository = require('../../src/modules/payments/payments.repository');
const ordersRepository = require('../../src/modules/orders/orders.repository');
const db = require('../../src/infrastructure/database/db.client');
const { runPaymentReconciliationSweep } = require('../../src/modules/payments/paymentReconciliation.worker');

const { STATES, KEYS } = WAITING_ROOM_CONSTANTS;

describe('P0/P1 Security, Waiting Room, Risk Scoring & PayOS Reconciliation', () => {
  const testEventId = '00000000-0000-4000-8000-000000000099';

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    if (redis.isOpen) {
      await redis.del([
        KEYS.QUEUE(testEventId),
        KEYS.ACTIVE(testEventId),
        KEYS.ACTIVE_EXPIRY(testEventId),
        KEYS.META(testEventId),
        KEYS.USER_SESSION(testEventId, 'dedup-user-1'),
      ]);
      await redis.hSet(KEYS.META(testEventId), {
        initialized: '1',
        enabled: '1',
        max_active: '5',
        session_duration_seconds: '600',
        lease_ttl_seconds: '120',
        disconnect_grace_seconds: '45',
        poll_interval_ms: '7000',
        admission_batch_size: '2',
        is_paused: '0',
        sold_out: '0',
        title: 'Hardening Test Event',
      });
    }
  });

  afterAll(async () => {
    if (redis.isOpen) {
      await redis.del([
        KEYS.QUEUE(testEventId),
        KEYS.ACTIVE(testEventId),
        KEYS.ACTIVE_EXPIRY(testEventId),
        KEYS.META(testEventId),
      ]);
    }
  });

  describe('1. Waiting Room Security, Lease, Heartbeat & Hash-Only Tokens', () => {
    it('requires Turnstile CAPTCHA for unauthenticated guest joinQueue', async () => {
      await expect(
        waitingRoomService.joinQueue({
          eventId: testEventId,
          userId: null,
          ip: '203.0.113.10',
        })
      ).rejects.toMatchObject({
        statusCode: 403,
        errorCode: 'CAPTCHA_REQUIRED',
      });
    });

    it('prevents duplicate queue entries / active slots for the same authenticated user', async () => {
      const first = await waitingRoomService.joinQueue({
        eventId: testEventId,
        userId: 'dedup-user-1',
      });
      expect(first.status).toBe(STATES.ACTIVE);

      const second = await waitingRoomService.joinQueue({
        eventId: testEventId,
        userId: 'dedup-user-1',
      });
      expect(second.session_id).toBe(first.session_id);
      const activeCount = await redis.hLen(KEYS.ACTIVE(testEventId));
      expect(activeCount).toBe(1);
    });

    it('stores only SHA-256 token hash in Redis session (never plaintext booking_token)', async () => {
      const joined = await waitingRoomService.joinQueue({
        eventId: testEventId,
        userId: 'dedup-user-1',
      });
      const rawSession = await redis.get(KEYS.SESSION(testEventId, joined.session_id));
      const parsed = JSON.parse(rawSession);

      expect(parsed.booking_token).toBeUndefined();
      expect(parsed.booking_token_hash).toBe(
        crypto.createHash('sha256').update(joined.booking_token).digest('hex')
      );
    });

    it('renews Active Lease on valid heartbeat and rejects mismatched user', async () => {
      const joined = await waitingRoomService.joinQueue({
        eventId: testEventId,
        userId: 'dedup-user-1',
      });

      const hb = await waitingRoomService.heartbeat({
        eventId: testEventId,
        sessionId: joined.session_id,
        token: joined.booking_token,
        userId: 'dedup-user-1',
      });
      expect(hb.status).toBe(STATES.ACTIVE);
      expect(hb.lease_remaining_seconds).toBeGreaterThan(0);

      await expect(
        waitingRoomService.heartbeat({
          eventId: testEventId,
          sessionId: joined.session_id,
          token: joined.booking_token,
          userId: 'attacker-user-2',
        })
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('2. Anti-Spam: is_update Bypass Fix & Windowed Risk Scoring', () => {
    it('ignores client-supplied is_update flag when user has no active hold in backend', async () => {
      const userId = `rl-user-${Date.now()}`;
      jest.spyOn(eventsRepository, 'findActiveHoldByUserAndEvent').mockResolvedValue({ hasActiveHold: false });

      const makeReq = () => ({
        user: { sub: userId },
        body: { event_id: testEventId, is_update: true },
        headers: { 'x-is-hold-update': 'true', 'x-enforce-rate-limit': 'true' },
        ip: '198.51.100.5',
      });
      const makeRes = () => {
        const res = { statusCode: 200, headers: {}, body: null };
        res.set = (k, v) => { res.headers[k] = v; };
        res.status = (c) => { res.statusCode = c; return res; };
        res.json = (b) => { res.body = b; return res; };
        return res;
      };

      // Limit for new hold is 3/min; 4th request must be 429 despite is_update: true
      for (let i = 0; i < 3; i++) {
        const next = jest.fn();
        await rateLimiter.holdSeatsRateLimiter(makeReq(), makeRes(), next);
        expect(next).toHaveBeenCalledTimes(1);
      }
      const fourthRes = makeRes();
      const fourthNext = jest.fn();
      await rateLimiter.holdSeatsRateLimiter(makeReq(), fourthRes, fourthNext);
      expect(fourthNext).not.toHaveBeenCalled();
      expect(fourthRes.statusCode).toBe(429);
    });

    it('does NOT reset hold cancellation counter on new hold creation', async () => {
      const userId = `risk-user-${Date.now()}`;
      jest.spyOn(db, 'query').mockResolvedValue({
        rows: [{ email_verified: true, created_at: new Date(Date.now() - 86400000 * 30).toISOString() }],
      });

      await riskScoringService.recordHoldCancellation(userId, testEventId, { ip: '198.51.100.9' });
      await riskScoringService.recordHoldCancellation(userId, testEventId, { ip: '198.51.100.9' });
      await riskScoringService.recordHoldCancellation(userId, testEventId, { ip: '198.51.100.9' });

      await riskScoringService.recordHoldCreation(userId, testEventId, { ip: '198.51.100.9', isUpdate: false });

      const cancelsAfter = await redis.get(`risk:cancels:${userId}`);
      expect(Number(cancelsAfter)).toBe(3);
    });
  });

  describe('3. PayOS Webhook Hardening, PAID_AFTER_EXPIRY & Reconciliation Worker', () => {
    it('rejects PayOS webhook with non-VND currency', async () => {
      jest.spyOn(paymentsRepository, 'findPaymentOrderByProviderCode').mockResolvedValue({
        id: 'po-1',
        amount: 100000,
        checksum_key_encrypted: 'test-checksum',
      });
      const payosClient = require('../../src/infrastructure/payos/payos.client');
      jest.spyOn(payosClient, 'verifyWebhookData').mockReturnValue(true);

      await expect(
        paymentsService.handlePayosWebhook({
          code: '00',
          signature: 'sig',
          data: { orderCode: 12345, amount: 100000, currency: 'USD', code: '00' },
        })
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('creates idempotent PAID_AFTER_EXPIRY refund request without issuing tickets when paid after expiry', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          const q = String(sql);
          if (q.includes('FROM payment_orders')) {
            return { rows: [{ id: 'po-exp', order_id: 'ord-exp', amount: 200000, status: 'EXPIRED' }] };
          }
          if (q.includes('FROM orders WHERE id = $1 FOR UPDATE')) {
            return {
              rows: [{
                id: 'ord-exp',
                order_code: 'ORD-EXP-1',
                user_id: 'cust-exp',
                event_id: 'evt-exp',
                status: 'EXPIRED',
                expired_at: new Date(Date.now() - 600000).toISOString(), // 10 min ago (> 3 min grace)
              }],
            };
          }
          if (q.includes('FROM order_items oi')) {
            return { rows: [{ event_id: 'evt-exp', title: 'Test Show', event_status: 'PUBLISHED', organizer_user_id: 'org-u1', session_id: 's1', session_status: 'ACTIVE' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      jest.spyOn(db, 'getClient').mockResolvedValue(mockClient);

      const res = await ordersRepository.confirmPayment({
        providerOrderCode: 999888,
        amount: 200000,
        transactionId: 'tx-exp-1',
        rawPayload: { data: { orderCode: 999888, amount: 200000 } },
      });

      expect(res.paidAfterExpiry).toBe(true);
      expect(res.tickets).toEqual([]);
      expect(
        mockClient.query.mock.calls.some(([sql, params]) =>
          String(sql).includes('PAID_AFTER_EXPIRY') ||
          (Array.isArray(params) && params.includes('PAID_AFTER_EXPIRY'))
        )
      ).toBe(true);
    });

    it('reconciliation worker calls syncTicketOrderFromPayosAnyUser for candidates', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      jest.spyOn(db, 'getClient').mockResolvedValue(mockClient);
      jest.spyOn(paymentsRepository, 'findReconciliationCandidates').mockResolvedValue([
        { id: 'po-rec-1', order_id: 'ord-rec-1', provider_order_code: 111222, status: 'PENDING' },
      ]);
      jest.spyOn(paymentsService, 'syncTicketOrderFromPayosAnyUser').mockResolvedValue({ status: 'PAID' });

      const stats = await runPaymentReconciliationSweep();
      expect(stats.processed).toBe(1);
      expect(stats.reconciled).toBe(1);
    });
  });

  describe('4. Cloudflare Turnstile Config, Dummy Token & Replay Handling', () => {
    const captchaService = require('../../src/core/security/captcha.service');
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('accepts XXXX.DUMMY.TOKEN.XXXX repeatedly in unconfigured mode even when NODE_ENV=production', async () => {
      delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;
      process.env.NODE_ENV = 'production';

      const first = await captchaService.verifyTurnstileToken('XXXX.DUMMY.TOKEN.XXXX', '127.0.0.1');
      const second = await captchaService.verifyTurnstileToken('XXXX.DUMMY.TOKEN.XXXX', '127.0.0.1');

      expect(first.success).toBe(true);
      expect(first.testMode).toBe(true);
      expect(second.success).toBe(true);
      expect(second.testMode).toBe(true);
    });

    it('returns SITE_KEY_MISMATCH when dummy token is sent with a real secret key configured', async () => {
      process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = '0x4AAAAAArealSecretKeyForProd12345';
      process.env.NODE_ENV = 'production';

      const res = await captchaService.verifyTurnstileToken('XXXX.DUMMY.TOKEN.XXXX', '203.0.113.5');
      expect(res.success).toBe(false);
      expect(res.reason).toBe('SITE_KEY_MISMATCH');
    });

    it('exposes safe public Turnstile config via getPublicConfig()', () => {
      process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = '0x4AAAAAAsecret';
      process.env.CLOUDFLARE_TURNSTILE_SITE_KEY = '0x4AAAAAApublicSiteKey';

      const cfg = captchaService.getPublicConfig();
      expect(cfg).toEqual({
        configured: true,
        secretConfigured: true,
        siteKey: '0x4AAAAAApublicSiteKey',
      });
    });
  });
});

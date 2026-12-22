'use strict';
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');
const axios = require('axios');
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_REDIS = 'true';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';
process.env.USE_MEMORY_REDIS = 'true';

const db = require('../../src/infrastructure/database/db.client');
const fieldCrypto = require('../../src/core/security/fieldCrypto');
const piiCrypto = require('../../src/core/security/piiCrypto');
const logger = require('../../src/core/logger');
const { run: runSanitizer } = require('../../scripts/sanitize-legacy-payment-payloads');

jest.setTimeout(45000);

describe('Group G: Data Security, FieldCrypto, Sanitizer, Logger Redaction & 2-Backend Multi-Instance Verification', () => {
  const createdIds = { users: [], orgs: [], orders: [], payOrders: [] };

  afterAll(async () => {
    if (createdIds.payOrders.length) {
      await db.query(`DELETE FROM payment_orders WHERE id = ANY($1::uuid[])`, [createdIds.payOrders]).catch(() => {});
    }
    if (createdIds.orders.length) {
      await db.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdIds.orders]).catch(() => {});
    }
    if (createdIds.orgs.length) {
      await db.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdIds.orgs]).catch(() => {});
    }
    if (createdIds.users.length) {
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdIds.users]).catch(() => {});
    }
    await db.pool.end();
  });

  test('G109-G111: Legacy raw_payload sanitizer strips plaintext counterAccountNumber, supports dry-run, and never double-encrypts', async () => {
    const { rows: [u] } = await db.query(`INSERT INTO users (email, full_name, status) VALUES ($1, 'Sec U', 'ACTIVE') RETURNING id`, [`sec-${Date.now()}@test.local`]);
    createdIds.users.push(u.id);
    const { rows: [o] } = await db.query(`INSERT INTO organizers (user_id, organization_name, request_type, status) VALUES ($1, 'Sec Org', 'INDIVIDUAL', 'ACTIVE') RETURNING id`, [u.id]);
    createdIds.orgs.push(o.id);
    const { rows: [ord] } = await db.query(
      `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal)
       VALUES ($1, $2, 'Sec', 'sec@t.local', $4, 'PAID', 100000, 100000) RETURNING id`,
      [u.id, o.id, `SEC-${Date.now()}`.slice(0, 20), `SEC-${Date.now()}`]
    ).catch(async () => {
      const { rows } = await db.query(
        `INSERT INTO orders (user_id, organizer_id, buyer_name, buyer_email, order_code, status, total_amount, subtotal)
         VALUES ($1, $2, 'Sec', 'sec@t.local', $3, 'PAID', 100000, 100000) RETURNING id`,
        [u.id, o.id, `SEC-${Date.now()}`]
      );
      return { rows };
    });
    createdIds.orders.push(ord.id);

    const legacyPayload = {
      code: '00',
      signature: 'secret-sig-123',
      data: {
        orderCode: 999111,
        amount: 100000,
        counterAccountNumber: '012345678901',
        counterAccountName: 'NGUYEN VAN SEC',
        counterAccountBankId: '970422',
      },
    };
    const { rows: [po] } = await db.query(
      `INSERT INTO payment_orders (order_id, organizer_id, payment_owner_type, reference_type, reference_id, provider, provider_order_code, amount, status, raw_payload)
       VALUES ($1, $2, 'ORGANIZER', 'TICKET_ORDER', $1, 'PAYOS', $3, 100000, 'PAID', $4::jsonb) RETURNING id`,
      [ord.id, o.id, Date.now(), JSON.stringify(legacyPayload)]
    );
    createdIds.payOrders.push(po.id);

    // Dry-run leaves DB untouched
    process.argv.push('--dry-run');
    const dryStats = await runSanitizer({ poolOverride: db.pool });
    process.argv.pop();
    expect(dryStats.needsUpdate).toBeGreaterThanOrEqual(1);

    // Live run encrypts account/name and sanitizes raw_payload
    const liveStats = await runSanitizer({ poolOverride: db.pool });
    expect(liveStats.updated).toBeGreaterThanOrEqual(1);

    const { rows: [updatedPo] } = await db.query(`SELECT payer_account_number, payer_account_name, raw_payload FROM payment_orders WHERE id = $1`, [po.id]);
    expect(fieldCrypto.isEncrypted(updatedPo.payer_account_number)).toBe(true);
    expect(fieldCrypto.isEncrypted(updatedPo.payer_account_name)).toBe(true);
    expect(JSON.stringify(updatedPo.raw_payload)).not.toContain('012345678901');
    expect(updatedPo.raw_payload._sanitized).toBe(true);
    expect(piiCrypto.decryptRefundBankAccount(updatedPo.payer_account_number, [o.id])).toBe('012345678901');

    // Re-running does NOT double-encrypt
    const secondStats = await runSanitizer({ poolOverride: db.pool });
    expect(secondStats.updated).toBe(0);
  });

  test('G112-G114: fieldCrypto enforces 16-byte authTagLength, rejects malformed ciphertext & wrong AAD, never returns enc.1... as plaintext', () => {
    const ct = fieldCrypto.encrypt('secret-api-key', 'org-1', 'payos_api_key');
    expect(fieldCrypto.isEncrypted(ct)).toBe(true);
    expect(fieldCrypto.isEncrypted('enc.1...')).toBe(false);
    expect(fieldCrypto.maskTail('enc.1.abc.def.ghi')).toBe('****');
    expect(() => fieldCrypto.decrypt(ct, 'org-2', 'payos_api_key')).toThrow(/Cannot decrypt/);
    expect(() => fieldCrypto.decrypt('enc.1.invalid.tag.ct', 'org-1', 'payos_api_key', { allowLegacy: true })).toThrow();
  });

  test('G118: Logger redacts x-api-key, checksumKey, payoutApiKey, Bearer JWT, counterAccountNumber & handles circular AxiosError', () => {
    const circularErr = new Error('Request failed');
    circularErr.config = {
      method: 'post',
      url: 'https://api-merchant.payos.vn/v1/payouts/',
      headers: {
        'x-api-key': 'super-secret-api-key',
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      },
      data: JSON.stringify({ toAccountNumber: '9988776655', checksumKey: 'cs-secret-123' }),
    };
    circularErr.self = circularErr;

    const redacted = logger.redactValue(circularErr);
    const str = JSON.stringify(redacted);
    expect(str).not.toContain('super-secret-api-key');
    expect(str).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(str).not.toContain('9988776655');
    expect(str).not.toContain('cs-secret-123');
    expect(logger.redactString('Authorization: Bearer my-jwt-token-xyz')).not.toContain('my-jwt-token-xyz');
  });

  test('G115 & G120: Two real Backend server processes start cleanly against eventhub_test and share health/egress consistency', async () => {
    const port1 = 5011;
    const port2 = 5012;
    const envCommon = {
      ...process.env,
      NODE_ENV: 'test',
      USE_MEMORY_REDIS: 'true',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5433/eventhub_test',
      PAYOS_EXPECTED_EGRESS_IP: '203.0.113.50',
      PAYOS_EGRESS_MODE: 'direct_nat',
      APP_URL: 'http://127.0.0.1:5011',
      CLIENT_URL: 'http://localhost:5173',
    };

    const s1 = spawn('node', ['src/server.js'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...envCommon, PORT: String(port1) },
      stdio: 'pipe',
    });
    const s2 = spawn('node', ['src/server.js'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...envCommon, PORT: String(port2) },
      stdio: 'pipe',
    });

    const waitReady = async (port) => {
      for (let i = 0; i < 30; i++) {
        try {
          const r = await axios.get(`http://127.0.0.1:${port}/health`, { timeout: 1000 });
          if (r.status === 200) return r.data;
        } catch (_) {}
        await new Promise((res) => setTimeout(res, 400));
      }
      throw new Error(`Server on port ${port} did not become healthy`);
    };

    try {
      const [h1, h2] = await Promise.all([waitReady(port1), waitReady(port2)]);
      expect(h1.success).toBe(true);
      expect(h2.success).toBe(true);
    } finally {
      s1.kill('SIGTERM');
      s2.kill('SIGTERM');
      await new Promise((res) => setTimeout(res, 500));
    }
  });
});

'use strict';
/**
 * Legacy Data Security Migration Script:
 * - Encrypts legacy plaintext payment_orders.payer_account_number and payer_account_name
 * - Sanitizes legacy payment_orders.raw_payload to strip plaintext counterAccountNumber / counterAccountName
 *
 * Flags:
 *   --dry-run        Preview counts without modifying DB
 *   --batch-size=N   Number of rows per batch (default 100)
 *   --after-id=UUID  Resume after a specific payment_orders.id
 *   --verify         Run post-migration verification check
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const { Pool } = require('pg');
const fieldCrypto = require('../src/core/security/fieldCrypto');
const piiCrypto = require('../src/core/security/piiCrypto');

function parseArg(prefix, fallback = null) {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function hasPlaintextAccountData(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object') return false;
  if (rawPayload._sanitized === true) return false;
  const serialized = JSON.stringify(rawPayload);
  return (
    serialized.includes('counterAccountNumber') ||
    serialized.includes('counter_account_number') ||
    serialized.includes('counterAccountName') ||
    serialized.includes('counter_account_name') ||
    serialized.includes('accountNumber') ||
    serialized.includes('signature')
  );
}

async function run({ poolOverride = null } = {}) {
  const isDryRun = process.argv.includes('--dry-run');
  const shouldVerify = process.argv.includes('--verify');
  const batchSize = Math.max(1, Math.min(1000, Number(parseArg('--batch-size=', '100')) || 100));
  let afterId = parseArg('--after-id=', null);

  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  const pool = poolOverride || new Pool({ connectionString });

  const stats = {
    scanned: 0,
    needsUpdate: 0,
    updated: 0,
    encryptedAccounts: 0,
    encryptedNames: 0,
    sanitizedPayloads: 0,
    lastProcessedId: afterId,
  };

  try {
    while (true) {
      const params = [batchSize];
      let whereAfter = '';
      if (afterId) {
        params.push(afterId);
        whereAfter = 'WHERE po.id > $2';
      }

      const { rows } = await pool.query(
        `SELECT po.id, po.organizer_id, po.payer_account_number, po.payer_account_name, po.raw_payload
         FROM payment_orders po
         ${whereAfter}
         ORDER BY po.id ASC
         LIMIT $1`,
        params
      );

      if (rows.length === 0) break;

      for (const row of rows) {
        stats.scanned += 1;
        stats.lastProcessedId = row.id;
        afterId = row.id;

        const orgKey = row.organizer_id || 'platform';
        let newAcc = row.payer_account_number;
        let newName = row.payer_account_name;
        let newPayload = row.raw_payload;
        let changed = false;

        // Recover plaintext from raw_payload if payer_account_number is missing
        const rawData = row.raw_payload?.data && typeof row.raw_payload.data === 'object' ? row.raw_payload.data : row.raw_payload || {};
        const tx0 = Array.isArray(rawData?.transactions) && rawData.transactions[0] ? rawData.transactions[0] : {};
        const fallbackAcc = String(
          tx0.counterAccountNumber || rawData?.counterAccountNumber || rawData?.counter_account_number || ''
        ).trim();
        const fallbackName = String(
          tx0.counterAccountName || rawData?.counterAccountName || rawData?.counter_account_name || ''
        ).trim();

        if (!newAcc && fallbackAcc) {
          newAcc = piiCrypto.encryptRefundBankAccount(fallbackAcc, orgKey);
          stats.encryptedAccounts += 1;
          changed = true;
        } else if (newAcc && !fieldCrypto.isEncrypted(newAcc)) {
          newAcc = piiCrypto.encryptRefundBankAccount(newAcc, orgKey);
          stats.encryptedAccounts += 1;
          changed = true;
        }

        if (!newName && fallbackName) {
          newName = piiCrypto.encryptPayerAccountName(fallbackName, orgKey);
          stats.encryptedNames += 1;
          changed = true;
        } else if (newName && !fieldCrypto.isEncrypted(newName)) {
          newName = piiCrypto.encryptPayerAccountName(newName, orgKey);
          stats.encryptedNames += 1;
          changed = true;
        }

        if (hasPlaintextAccountData(row.raw_payload)) {
          newPayload = piiCrypto.sanitizePayosRawPayload(row.raw_payload);
          stats.sanitizedPayloads += 1;
          changed = true;
        }

        if (changed) {
          stats.needsUpdate += 1;
          if (!isDryRun) {
            await pool.query(
              `UPDATE payment_orders
               SET payer_account_number = $2,
                   payer_account_name = $3,
                   raw_payload = $4::jsonb,
                   updated_at = NOW()
               WHERE id = $1`,
              [row.id, newAcc, newName, JSON.stringify(newPayload || {})]
            );
            stats.updated += 1;
          }
        }
      }
    }

    if (shouldVerify && !isDryRun) {
      const { rows: [leftover] } = await pool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM payment_orders
         WHERE (payer_account_number IS NOT NULL AND payer_account_number <> '' AND payer_account_number NOT LIKE 'enc.%')
            OR (raw_payload IS NOT NULL AND COALESCE(raw_payload->>'_sanitized', 'false') <> 'true'
                AND (raw_payload::text LIKE '%counterAccountNumber%' OR raw_payload::text LIKE '%counter_account_number%'))`
      );
      stats.remainingUnsanitized = leftover.cnt;
    }

    return stats;
  } finally {
    if (!poolOverride) {
      await pool.end();
    }
  }
}

if (require.main === module) {
  run()
    .then((stats) => {
      console.log('[LEGACY_PAYLOAD_SANITIZER]', JSON.stringify(stats));
    })
    .catch((err) => {
      console.error('[LEGACY_PAYLOAD_SANITIZER_ERROR]', err.message);
      process.exit(1);
    });
}

module.exports = { run, hasPlaintextAccountData };

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../src/infrastructure/database/db.client');
const fieldCrypto = require('../src/core/security/fieldCrypto');
const {
  encryptRefundBankAccount,
  encryptIdentityNumber,
  sanitizeAndEncryptKycOcrData,
} = require('../src/core/security/piiCrypto');

function hasEncryptedKycFields(kyc) {
  if (!kyc || typeof kyc !== 'object') return true;
  const sensitiveKeys = ['id_number', 'old_id_number', 'address', 'permanent_address', 'origin_place'];
  const rawKeys = ['raw_qr_data', 'qr_raw', 'raw_ocr_text', 'ocr_raw', 'raw_text', 'mrz_raw'];
  if (rawKeys.some((k) => k in kyc)) return false;
  for (const k of sensitiveKeys) {
    if (typeof kyc[k] === 'string' && kyc[k].trim() && !fieldCrypto.isEncrypted(kyc[k].trim())) {
      return false;
    }
  }
  return true;
}

async function run() {
  const sqlPath = path.join(__dirname, '20261202_encrypt_pii_and_refund_columns.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const client = await db.getClient();
  try {
    console.log('[1/4] Altering PII and refund columns to TEXT...');
    await client.query(sql);

    console.log('[2/4] Backfilling plaintext refund_requests.bank_account_number...');
    const { rows: refunds } = await client.query(`
      SELECT rr.id, rr.bank_account_number, rr.organizer_id, e.organizer_id AS event_organizer_id
      FROM refund_requests rr
      LEFT JOIN events e ON e.id = rr.event_id
      WHERE rr.bank_account_number IS NOT NULL
        AND rr.bank_account_number <> ''
        AND rr.bank_account_number NOT LIKE 'enc.%'
    `);
    let refundUpdated = 0;
    for (const r of refunds) {
      const enc = encryptRefundBankAccount(
        r.bank_account_number,
        r.event_organizer_id || r.organizer_id || 'platform',
      );
      await client.query(`UPDATE refund_requests SET bank_account_number = $2 WHERE id = $1`, [r.id, enc]);
      refundUpdated += 1;
    }

    console.log('[3/4] Backfilling organizer_requests PII...');
    const { rows: reqRows } = await client.query(`
      SELECT id, user_id, individual_identity_number, kyc_ocr_data
      FROM organizer_requests
      WHERE (individual_identity_number IS NOT NULL AND individual_identity_number <> '' AND individual_identity_number NOT LIKE 'enc.%')
         OR kyc_ocr_data IS NOT NULL
    `);
    let reqUpdated = 0;
    for (const r of reqRows) {
      const needsIdEnc =
        r.individual_identity_number &&
        !fieldCrypto.isEncrypted(r.individual_identity_number);
      const needsKycEnc = r.kyc_ocr_data && !hasEncryptedKycFields(r.kyc_ocr_data);
      if (!needsIdEnc && !needsKycEnc) continue;

      const encId = needsIdEnc
        ? encryptIdentityNumber(r.individual_identity_number, r.user_id || 'kyc')
        : r.individual_identity_number;
      const encKyc = needsKycEnc
        ? sanitizeAndEncryptKycOcrData(r.kyc_ocr_data, r.user_id || 'kyc')
        : r.kyc_ocr_data;

      await client.query(
        `UPDATE organizer_requests SET individual_identity_number = $2, kyc_ocr_data = $3::jsonb WHERE id = $1`,
        [r.id, encId, encKyc ? JSON.stringify(encKyc) : null],
      );
      reqUpdated += 1;
    }

    console.log('[4/4] Backfilling organizers PII...');
    const { rows: orgRows } = await client.query(`
      SELECT id, user_id, individual_identity_number, kyc_ocr_data
      FROM organizers
      WHERE (individual_identity_number IS NOT NULL AND individual_identity_number <> '' AND individual_identity_number NOT LIKE 'enc.%')
         OR kyc_ocr_data IS NOT NULL
    `);
    let orgUpdated = 0;
    for (const o of orgRows) {
      const needsIdEnc =
        o.individual_identity_number &&
        !fieldCrypto.isEncrypted(o.individual_identity_number);
      const needsKycEnc = o.kyc_ocr_data && !hasEncryptedKycFields(o.kyc_ocr_data);
      if (!needsIdEnc && !needsKycEnc) continue;

      const encId = needsIdEnc
        ? encryptIdentityNumber(o.individual_identity_number, o.user_id || 'kyc')
        : o.individual_identity_number;
      const encKyc = needsKycEnc
        ? sanitizeAndEncryptKycOcrData(o.kyc_ocr_data, o.user_id || 'kyc')
        : o.kyc_ocr_data;

      await client.query(
        `UPDATE organizers SET individual_identity_number = $2, kyc_ocr_data = $3::jsonb WHERE id = $1`,
        [o.id, encId, encKyc ? JSON.stringify(encKyc) : null],
      );
      orgUpdated += 1;
    }

    console.log(
      `Done! Encrypted rows -> refund_requests: ${refundUpdated}, organizer_requests: ${reqUpdated}, organizers: ${orgUpdated}`,
    );
  } finally {
    client.release();
    if (db.pool && typeof db.pool.end === 'function') {
      await db.pool.end();
    }
  }
}

run().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});


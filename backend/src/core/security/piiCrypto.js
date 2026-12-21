const fieldCrypto = require('./fieldCrypto');
const logger = require('../logger');

const KYC_SENSITIVE_TEXT_FIELDS = [
  'id_number',
  'old_id_number',
  'address',
  'permanent_address',
  'origin_place',
];

const KYC_RAW_DUMP_FIELDS = [
  'raw_qr_data',
  'qr_raw',
  'raw_ocr_text',
  'ocr_raw',
  'raw_text',
  'mrz_raw',
  'front_image_base64',
  'back_image_base64',
  'selfie_base64',
];

function uniqueKeys(keys = [], fallbackKey) {
  const list = [...keys, fallbackKey]
    .filter((k) => k !== undefined && k !== null && String(k).trim() !== '')
    .map((k) => String(k));
  return [...new Set(list)];
}

function encryptRefundBankAccount(accountNumber, organizerKey = 'platform') {
  if (accountNumber === undefined || accountNumber === null) return null;
  const clean = String(accountNumber).trim();
  if (!clean) return null;
  if (fieldCrypto.isEncrypted(clean)) return clean;
  return fieldCrypto.encrypt(clean, organizerKey || 'platform', 'payer_account_number');
}

function decryptRefundBankAccount(value, candidateOrgKeys = []) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (!fieldCrypto.isEncrypted(raw)) {
    if (raw.startsWith('enc.')) {
      logger.warn('[piiCrypto] Malformed encrypted bank account ciphertext encountered');
      return null;
    }
    return raw;
  }

  const keys = uniqueKeys(candidateOrgKeys, 'platform');
  const fields = ['payer_account_number', 'bank_account_number'];

  for (const key of keys) {
    for (const field of fields) {
      try {
        return fieldCrypto.decrypt(raw, key, field, { allowLegacy: false });
      } catch (_) {
        // Try next candidate key/field
      }
    }
  }
  logger.warn('[piiCrypto] Failed to decrypt bank account with candidate keys');
  return null;
}

function encryptPayerAccountName(accountName, organizerKey = 'platform') {
  if (accountName === undefined || accountName === null) return null;
  const clean = String(accountName).trim();
  if (!clean) return null;
  if (fieldCrypto.isEncrypted(clean)) return clean;
  return fieldCrypto.encrypt(clean, organizerKey || 'platform', 'payer_account_name');
}

function decryptPayerAccountName(value, candidateOrgKeys = []) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (!fieldCrypto.isEncrypted(raw)) {
    if (raw.startsWith('enc.')) return null;
    return raw;
  }

  const keys = uniqueKeys(candidateOrgKeys, 'platform');
  for (const key of keys) {
    try {
      return fieldCrypto.decrypt(raw, key, 'payer_account_name', { allowLegacy: false });
    } catch (_) {
      // Try next candidate key
    }
  }
  logger.warn('[piiCrypto] Failed to decrypt payer account name with candidate keys');
  return null;
}

function encryptIdentityNumber(identityNumber, userKey = 'kyc') {
  if (identityNumber === undefined || identityNumber === null) return null;
  const clean = String(identityNumber).trim();
  if (!clean) return null;
  if (fieldCrypto.isEncrypted(clean)) return clean;
  return fieldCrypto.encrypt(clean, userKey || 'kyc', 'individual_identity_number');
}

function decryptIdentityNumber(value, candidateUserKeys = []) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (!fieldCrypto.isEncrypted(raw)) {
    if (raw.startsWith('enc.')) return null;
    return raw;
  }

  const keys = uniqueKeys(candidateUserKeys, 'kyc');
  for (const key of keys) {
    try {
      return fieldCrypto.decrypt(raw, key, 'individual_identity_number', { allowLegacy: false });
    } catch (_) {
      // Try next candidate key
    }
  }
  logger.warn('[piiCrypto] Failed to decrypt identity number with candidate keys');
  return null;
}

function sanitizeAndEncryptKycOcrData(kycData, userKey = 'kyc') {
  if (!kycData) return null;
  let parsed = kycData;
  if (typeof kycData === 'string') {
    try {
      parsed = JSON.parse(kycData);
    } catch (_) {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const safeCopy = { ...parsed };
  for (const rawKey of KYC_RAW_DUMP_FIELDS) {
    if (rawKey in safeCopy) {
      delete safeCopy[rawKey];
    }
  }

  for (const field of KYC_SENSITIVE_TEXT_FIELDS) {
    const val = safeCopy[field];
    if (typeof val === 'string' && val.trim()) {
      const clean = val.trim();
      safeCopy[field] = fieldCrypto.isEncrypted(clean)
        ? clean
        : fieldCrypto.encrypt(clean, userKey || 'kyc', 'kyc_ocr_pii');
    }
  }

  return safeCopy;
}

function decryptKycOcrData(kycData, candidateUserKeys = []) {
  if (!kycData) return null;
  let parsed = kycData;
  if (typeof kycData === 'string') {
    try {
      parsed = JSON.parse(kycData);
    } catch (_) {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return kycData;
  }

  const keys = uniqueKeys(candidateUserKeys, 'kyc');
  const clone = { ...parsed };

  for (const rawKey of KYC_RAW_DUMP_FIELDS) {
    if (rawKey in clone) {
      delete clone[rawKey];
    }
  }

  for (const field of KYC_SENSITIVE_TEXT_FIELDS) {
    const val = clone[field];
    if (typeof val === 'string' && fieldCrypto.isEncrypted(val)) {
      let decrypted = null;
      for (const key of keys) {
        try {
          decrypted = fieldCrypto.decrypt(val, key, 'kyc_ocr_pii', { allowLegacy: false });
          break;
        } catch (_) {
          // Try next key
        }
      }
      clone[field] = decrypted;
    }
  }

  return clone;
}

/**
 * Allowlist sanitizer for payment_orders.raw_payload.
 * Strips all raw plaintext bank account numbers/names/signatures while preserving
 * non-PII reconciliation fields and intermediary detection flags.
 */
function sanitizePayosRawPayload(rawPayload) {
  if (!rawPayload) return {};
  let parsed = rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      return { _sanitized: true };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { _sanitized: true };
  }

  // Staff direct booking / non-PayOS metadata
  if (parsed.bookingSource || parsed.paymentMethod) {
    return {
      bookingSource: parsed.bookingSource || null,
      paymentMethod: parsed.paymentMethod || null,
      staffId: parsed.staffId || null,
      _sanitized: true,
    };
  }

  const rootData = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const tx0 = Array.isArray(rootData.transactions) && rootData.transactions[0] ? rootData.transactions[0] : {};

  const counterAccNum = String(
    tx0.counterAccountNumber ||
      tx0.counter_account_number ||
      rootData.counterAccountNumber ||
      rootData.counter_account_number ||
      parsed.counterAccountNumber ||
      ''
  ).trim();
  const counterAccName = String(
    tx0.counterAccountName ||
      tx0.counter_account_name ||
      rootData.counterAccountName ||
      rootData.counter_account_name ||
      parsed.counterAccountName ||
      ''
  ).trim();
  const counterBankId = String(
    tx0.counterAccountBankId ||
      tx0.counter_account_bank_id ||
      rootData.counterAccountBankId ||
      rootData.counter_account_bank_id ||
      parsed.counterAccountBankId ||
      ''
  ).trim();
  const counterBankName = String(
    tx0.counterAccountBankName ||
      tx0.counter_account_bank_name ||
      rootData.counterAccountBankName ||
      rootData.counter_account_bank_name ||
      parsed.counterAccountBankName ||
      ''
  ).trim();

  const maskedAcc = counterAccNum ? fieldCrypto.maskTail(counterAccNum, 4) : (rootData.counterAccountNumberMasked || null);
  const hasCounterAccount = Boolean(counterAccNum || rootData.hasCounterAccount || parsed.hasCounterAccount);
  const hasCounterAccountName = Boolean(counterAccName || rootData.hasCounterAccountName || parsed.hasCounterAccountName);

  const sanitizedData = {
    orderCode: rootData.orderCode ?? parsed.orderCode ?? null,
    amount: rootData.amount ?? parsed.amount ?? null,
    amountPaid: rootData.amountPaid ?? null,
    currency: rootData.currency ?? 'VND',
    status: rootData.status ?? null,
    code: rootData.code ?? parsed.code ?? null,
    desc: rootData.desc ?? parsed.desc ?? null,
    reference: tx0.reference ?? rootData.reference ?? null,
    transactionDateTime: tx0.transactionDateTime ?? rootData.transactionDateTime ?? rootData.paidAt ?? null,
    counterAccountBankId: counterBankId || null,
    counterAccountBankName: counterBankName || null,
    counterAccountNumberMasked: maskedAcc,
    hasCounterAccount,
    hasCounterAccountName,
  };

  return {
    source: parsed.source || 'payos_webhook',
    code: parsed.code ?? rootData.code ?? null,
    desc: parsed.desc ?? rootData.desc ?? null,
    data: sanitizedData,
    _sanitized: true,
  };
}

module.exports = {
  encryptRefundBankAccount,
  decryptRefundBankAccount,
  encryptPayerAccountName,
  decryptPayerAccountName,
  encryptIdentityNumber,
  decryptIdentityNumber,
  sanitizeAndEncryptKycOcrData,
  decryptKycOcrData,
  sanitizePayosRawPayload,
};

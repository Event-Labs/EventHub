const fieldCrypto = require('./fieldCrypto');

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
  if (!fieldCrypto.isEncrypted(raw)) return raw;

  const keys = uniqueKeys(candidateOrgKeys, 'platform');
  const fields = ['payer_account_number', 'bank_account_number'];

  for (const key of keys) {
    for (const field of fields) {
      try {
        return fieldCrypto.decrypt(raw, key, field, { allowLegacy: true });
      } catch (_) {
        // Try next candidate key/field
      }
    }
  }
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
  if (!fieldCrypto.isEncrypted(raw)) return raw;

  const keys = uniqueKeys(candidateUserKeys, 'kyc');
  for (const key of keys) {
    try {
      return fieldCrypto.decrypt(raw, key, 'individual_identity_number', { allowLegacy: true });
    } catch (_) {
      // Try next candidate key
    }
  }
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
          decrypted = fieldCrypto.decrypt(val, key, 'kyc_ocr_pii', { allowLegacy: true });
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

module.exports = {
  encryptRefundBankAccount,
  decryptRefundBankAccount,
  encryptIdentityNumber,
  decryptIdentityNumber,
  sanitizeAndEncryptKycOcrData,
  decryptKycOcrData,
};


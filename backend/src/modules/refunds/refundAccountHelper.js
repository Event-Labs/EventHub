const fieldCrypto = require('../../core/security/fieldCrypto');
const { decryptRefundBankAccount } = require('../../core/security/piiCrypto');
const { resolveBankName } = require('../../common/utils/bankHelper');

const KNOWN_INTERMEDIARY_ACCOUNTS = new Set([
  '0721100912006', // ZaloPay corporate collection/settlement account at MB Bank
]);

const INTERMEDIARY_NAME_PATTERNS = [
  /ZALO\s*PAY/i,
  /\bZION\b/i,
  /\bMOMO\b/i,
  /M[_\s-]?SERVICE/i,
  /\bVNPAY\b/i,
  /SHOPEE\s*PAY/i,
  /\bAIRPAY\b/i,
  /\bPAYOO\b/i,
  /\bVIETTEL\s*(?:MONEY|PAY)\b/i,
  /\bVNPT\s*(?:MONEY|PAY)\b/i,
  /\bNGAN\s*LUONG\b/i,
  /\bONEPAY\b/i,
  /\bFOXPAY\b/i,
];

function isIntermediaryPayerAccount({ accountNumber, accountHolder, hasRawPayload = false } = {}) {
  const cleanAcc = accountNumber ? String(accountNumber).replace(/\s+/g, '') : '';
  const cleanHolder = accountHolder ? String(accountHolder).trim() : '';

  if (cleanAcc && KNOWN_INTERMEDIARY_ACCOUNTS.has(cleanAcc)) {
    return true;
  }

  if (cleanHolder && INTERMEDIARY_NAME_PATTERNS.some((pattern) => pattern.test(cleanHolder))) {
    return true;
  }

  // PayOS VietQR payments made via e-wallets (ZaloPay, MoMo, etc.) omit counterAccountName
  if (hasRawPayload && cleanAcc && !cleanHolder) {
    return true;
  }

  return false;
}

function decryptPaymentAccountNumber(rawAccNum, organizerKeys = []) {
  if (!rawAccNum) return null;
  if (!fieldCrypto.isEncrypted(rawAccNum)) return String(rawAccNum).trim();

  const keys = [...new Set([...organizerKeys.filter(Boolean), 'platform'])];
  for (const key of keys) {
    try {
      return decryptRefundBankAccount(rawAccNum, [key]) || fieldCrypto.decrypt(rawAccNum, key, 'payer_account_number', { allowLegacy: true });
    } catch (_) {
      // Try next candidate key
    }
  }
  return null;
}

function extractDirectPayerBankInfo(paymentOrder, organizerKeys = []) {
  if (!paymentOrder) {
    return {
      accountNumber: null,
      bankName: null,
      accountHolder: null,
      isIntermediary: false,
    };
  }

  let rawData = null;
  if (paymentOrder.raw_payload) {
    try {
      rawData = typeof paymentOrder.raw_payload === 'string'
        ? JSON.parse(paymentOrder.raw_payload)
        : paymentOrder.raw_payload;
    } catch (_) {
      rawData = null;
    }
  }

  const tx0 = rawData?.data?.transactions?.[0] || rawData?.transactions?.[0] || {};
  const keys = [paymentOrder.organizer_id, ...organizerKeys];

  let accountNumber = decryptPaymentAccountNumber(paymentOrder.payer_account_number, keys);
  if (!accountNumber && rawData) {
    accountNumber = rawData?.data?.counterAccountNumber || rawData?.counterAccountNumber || tx0.counterAccountNumber || null;
  }

  let accountHolder = paymentOrder.payer_account_name || null;
  if (!accountHolder && rawData) {
    accountHolder = rawData?.data?.counterAccountName || rawData?.counterAccountName || tx0.counterAccountName || null;
  }

  let bankName = resolveBankName(paymentOrder.payer_bank_id);
  if (!bankName && rawData) {
    const candidate =
      rawData?.data?.counterAccountBankName ||
      rawData?.counterAccountBankName ||
      tx0.counterAccountBankName ||
      rawData?.data?.counterAccountBankId ||
      tx0.counterAccountBankId;
    bankName = resolveBankName(candidate) || candidate || null;
  }

  const normalizedHolder = accountHolder ? String(accountHolder).trim().toUpperCase() : null;
  const normalizedAcc = accountNumber ? String(accountNumber).trim() : null;
  const isIntermediary = isIntermediaryPayerAccount({
    accountNumber: normalizedAcc,
    accountHolder: normalizedHolder,
    hasRawPayload: Boolean(rawData || paymentOrder.payer_bank_id),
  });

  if (isIntermediary) {
    return {
      accountNumber: null,
      bankName: null,
      accountHolder: null,
      isIntermediary: true,
    };
  }

  return {
    accountNumber: normalizedAcc,
    bankName: bankName || null,
    accountHolder: normalizedHolder,
    isIntermediary: false,
  };
}

module.exports = {
  isIntermediaryPayerAccount,
  decryptPaymentAccountNumber,
  extractDirectPayerBankInfo,
};

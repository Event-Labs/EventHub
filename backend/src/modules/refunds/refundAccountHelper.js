const fieldCrypto = require('../../core/security/fieldCrypto');
const {
  decryptRefundBankAccount,
  decryptPayerAccountName,
} = require('../../core/security/piiCrypto');
const { resolveBankName, resolveBankBin } = require('../../common/utils/bankHelper');

const KNOWN_INTERMEDIARY_ACCOUNTS = new Set([
  '0721100912006', // ZaloPay corporate collection/settlement account at MB Bank
]);

const INTERMEDIARY_BANK_BINS = new Set([
  '971005', // Viettel Money
  '971011', // VNPT Money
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

function isIntermediaryPayerAccount({
  accountNumber,
  accountHolder,
  bankId = null,
  bankName = null,
  hasRawPayload = false,
} = {}) {
  const cleanAcc = accountNumber ? String(accountNumber).replace(/\s+/g, '') : '';
  const cleanHolder = accountHolder ? String(accountHolder).trim() : '';
  const cleanBankId = bankId ? String(bankId).trim() : '';
  const cleanBankName = bankName ? String(bankName).trim() : '';
  const resolvedBin = resolveBankBin(cleanBankId || cleanBankName);

  if (cleanAcc && KNOWN_INTERMEDIARY_ACCOUNTS.has(cleanAcc)) {
    return true;
  }

  if (
    (cleanBankId && INTERMEDIARY_BANK_BINS.has(cleanBankId)) ||
    (resolvedBin && INTERMEDIARY_BANK_BINS.has(resolvedBin))
  ) {
    return true;
  }

  if (cleanBankName && INTERMEDIARY_NAME_PATTERNS.some((pattern) => pattern.test(cleanBankName))) {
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
  if (!fieldCrypto.isEncrypted(rawAccNum)) {
    return String(rawAccNum).startsWith('enc.') ? null : String(rawAccNum).trim();
  }
  return decryptRefundBankAccount(rawAccNum, organizerKeys);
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
    accountNumber =
      rawData?.data?.counterAccountNumber ||
      rawData?.data?.counter_account_number ||
      rawData?.counterAccountNumber ||
      rawData?.counter_account_number ||
      tx0.counterAccountNumber ||
      tx0.counter_account_number ||
      null;
  }

  let accountHolder = decryptPayerAccountName(paymentOrder.payer_account_name, keys);
  if (!accountHolder && rawData) {
    accountHolder =
      rawData?.data?.counterAccountName ||
      rawData?.data?.counter_account_name ||
      rawData?.counterAccountName ||
      rawData?.counter_account_name ||
      tx0.counterAccountName ||
      tx0.counter_account_name ||
      null;
  }

  let bankName = resolveBankName(paymentOrder.payer_bank_id);
  if (!bankName && rawData) {
    const candidate =
      rawData?.data?.counterAccountBankName ||
      rawData?.data?.counter_account_bank_name ||
      rawData?.counterAccountBankName ||
      rawData?.counter_account_bank_name ||
      tx0.counterAccountBankName ||
      tx0.counter_account_bank_name ||
      rawData?.data?.counterAccountBankId ||
      rawData?.data?.counter_account_bank_id ||
      tx0.counterAccountBankId ||
      tx0.counter_account_bank_id;
    bankName = resolveBankName(candidate) || candidate || null;
  }

  const normalizedHolder = accountHolder ? String(accountHolder).trim().toUpperCase() : null;
  const normalizedAcc = accountNumber ? String(accountNumber).trim() : null;
  const hasSanitizedAccountWithoutName =
    Boolean(rawData?.data?.hasCounterAccount) && rawData?.data?.hasCounterAccountName === false;

  const isIntermediary =
    hasSanitizedAccountWithoutName ||
    isIntermediaryPayerAccount({
      accountNumber: normalizedAcc,
      accountHolder: normalizedHolder,
      bankId: paymentOrder.payer_bank_id || rawData?.data?.counterAccountBankId || null,
      bankName,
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

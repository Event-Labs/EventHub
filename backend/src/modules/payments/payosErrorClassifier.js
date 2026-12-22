'use strict';

/**
 * Structured error classifier for PayOS Payment, Payout, and Egress Gateway errors.
 * Distinguishes infrastructure/egress errors, credentials/signature errors,
 * IP whitelist errors, balance/bank errors, rate-limit/duplicate errors,
 * and uncertain transport/server errors (which MUST trigger RECONCILING, not FAILED).
 */

const ErrorCategories = {
  PAYOUT_EGRESS_NOT_CONFIGURED: 'PAYOUT_EGRESS_NOT_CONFIGURED',
  PAYOUT_EGRESS_UNAVAILABLE: 'PAYOUT_EGRESS_UNAVAILABLE',
  PAYOUT_EGRESS_IP_MISMATCH: 'PAYOUT_EGRESS_IP_MISMATCH',
  PAYOUT_IP_NOT_WHITELISTED: 'PAYOUT_IP_NOT_WHITELISTED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  INVALID_BANK_ACCOUNT: 'INVALID_BANK_ACCOUNT',
  INSUFFICIENT_BALANCE: 'INSUFFICIENT_BALANCE',
  DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
  RATE_LIMITED: 'RATE_LIMITED',
  NETWORK_TIMEOUT: 'NETWORK_TIMEOUT',
  CONNECTION_RESET: 'CONNECTION_RESET',
  HTTP_5XX: 'HTTP_5XX',
  UNKNOWN_RESPONSE: 'UNKNOWN_RESPONSE',
  DEFINITE_PROVIDER_FAILURE: 'DEFINITE_PROVIDER_FAILURE',
};

const UNCERTAIN_CATEGORIES = new Set([
  ErrorCategories.DUPLICATE_REQUEST,
  ErrorCategories.RATE_LIMITED,
  ErrorCategories.NETWORK_TIMEOUT,
  ErrorCategories.CONNECTION_RESET,
  ErrorCategories.HTTP_5XX,
  ErrorCategories.UNKNOWN_RESPONSE,
]);

function isIpWhitelistError(httpStatus, payosCode, desc) {
  const code = String(payosCode || '').trim();
  const text = String(desc || '').toLowerCase();

  // Explicit Vietnamese & English IP whitelist messages from PayOS
  if (
    text.includes('địa chỉ ip') ||
    text.includes('ip không được phép') ||
    text.includes('ip chưa được') ||
    text.includes('ip is not allowed') ||
    text.includes('ip not whitelisted') ||
    text.includes('whitelist ip') ||
    /\bip\b.*(whitelist|forbidden|not allowed|không hợp lệ|chưa khai báo)/i.test(text)
  ) {
    return true;
  }

  // Only treat 403 as IP whitelist if description explicitly mentions IP/whitelist (not permission/key errors)
  if ((Number(httpStatus) === 403 || code === '403') && /\bip\b/i.test(text)) {
    return true;
  }

  return false;
}

function classifyPayosPayoutError({ err = null, httpStatus = null, body = null } = {}) {
  // 1. Egress pre-flight errors thrown by payoutEgress.js
  const errCode = err?.errorCode || err?.code;
  if (
    errCode === ErrorCategories.PAYOUT_EGRESS_NOT_CONFIGURED ||
    errCode === ErrorCategories.PAYOUT_EGRESS_UNAVAILABLE ||
    errCode === ErrorCategories.PAYOUT_EGRESS_IP_MISMATCH
  ) {
    return {
      category: errCode,
      uncertain: false,
      retryable: false,
      httpStatus: err.statusCode || 503,
      providerCode: errCode,
      message: err.message,
    };
  }

  // 2. Network / transport errors (NO response received or aborted)
  if (err && !httpStatus && !body) {
    const netCode = String(err.code || '').toUpperCase();
    const msg = String(err.message || '');
    if (netCode === 'ECONNABORTED' || netCode === 'ETIMEDOUT' || err.name === 'AbortError' || /timeout/i.test(msg)) {
      return {
        category: ErrorCategories.NETWORK_TIMEOUT,
        uncertain: true,
        retryable: true,
        httpStatus: null,
        providerCode: 'PAYOS_TIMEOUT',
        message: 'Kết nối tới payOS bị quá thời gian chờ. Giao dịch sẽ được đối soát tự động.',
      };
    }
    if (['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_SOCKET_CLOSED'].includes(netCode)) {
      return {
        category: ErrorCategories.CONNECTION_RESET,
        uncertain: true,
        retryable: true,
        httpStatus: null,
        providerCode: netCode || 'PAYOS_CONNECTION_RESET',
        message: 'Kết nối mạng tới payOS bị gián đoạn. Giao dịch sẽ được đối soát tự động.',
      };
    }
    return {
      category: ErrorCategories.UNKNOWN_RESPONSE,
      uncertain: true,
      retryable: true,
      httpStatus: null,
      providerCode: 'PAYOS_NETWORK_ERROR',
      message: 'Không xác định được phản hồi từ payOS. Giao dịch sẽ được đối soát tự động.',
    };
  }

  const status = Number(httpStatus || err?.response?.status || 0);
  const payosCode = body?.code !== undefined && body?.code !== null ? String(body.code).trim() : '';
  const desc = String(body?.desc || body?.message || err?.message || '').trim();
  const descLower = desc.toLowerCase();

  // 3. HTTP 5xx or Rate limit 429 -> UNCERTAIN / RECONCILING
  if (status >= 500) {
    return {
      category: ErrorCategories.HTTP_5XX,
      uncertain: true,
      retryable: true,
      httpStatus: status,
      providerCode: payosCode || `HTTP_${status}`,
      message: `payOS đang gặp sự cố máy chủ (${status}). Giao dịch sẽ được đối soát tự động.`,
    };
  }
  if (status === 429 || payosCode === '429') {
    return {
      category: ErrorCategories.RATE_LIMITED,
      uncertain: true,
      retryable: true,
      httpStatus: 429,
      providerCode: payosCode || '429',
      message: 'payOS đang giới hạn tần suất (Rate Limit). Giao dịch sẽ được đối soát tự động.',
    };
  }

  // 4. Duplicate request / idempotency collision (PayOS code 606) -> UNCERTAIN / RECONCILING
  if (payosCode === '606' || descLower.includes('idempotency') || descLower.includes('trùng lặp')) {
    return {
      category: ErrorCategories.DUPLICATE_REQUEST,
      uncertain: true,
      retryable: false,
      httpStatus: status || 400,
      providerCode: payosCode || '606',
      message: 'Yêu cầu chi tiền trùng mã tham chiếu/idempotency. Đang đối soát trạng thái thực tế.',
    };
  }

  // 5. IP Whitelist error
  if (isIpWhitelistError(status, payosCode, desc)) {
    return {
      category: ErrorCategories.PAYOUT_IP_NOT_WHITELISTED,
      uncertain: false,
      retryable: false,
      httpStatus: status || 403,
      providerCode: payosCode || 'PAYOUT_IP_NOT_WHITELISTED',
      message: 'IP đầu ra cố định của EventHub chưa được khai báo hoặc chưa có hiệu lực trong danh sách IP cho phép của kênh chi payOS.',
    };
  }

  // 6. Signature error
  if (
    descLower.includes('signature') ||
    descLower.includes('chữ ký') ||
    payosCode === '201'
  ) {
    return {
      category: ErrorCategories.INVALID_SIGNATURE,
      uncertain: false,
      retryable: false,
      httpStatus: status || 400,
      providerCode: payosCode || 'INVALID_SIGNATURE',
      message: 'Chữ ký Payout (Payout Checksum Key) không hợp lệ.',
    };
  }

  // 7. Invalid credentials / unauthorized
  if (
    status === 401 ||
    status === 403 ||
    payosCode === '401' ||
    payosCode === '403' ||
    descLower.includes('unauthorized') ||
    descLower.includes('client id') ||
    descLower.includes('api key') ||
    descLower.includes('x-api-key') ||
    descLower.includes('không có quyền')
  ) {
    return {
      category: ErrorCategories.INVALID_CREDENTIALS,
      uncertain: false,
      retryable: false,
      httpStatus: status || 401,
      providerCode: payosCode || 'INVALID_CREDENTIALS',
      message: 'Thông tin xác thực kênh chi payOS (Client ID / API Key) không hợp lệ hoặc chưa được bật quyền chi tiền.',
    };
  }

  // 8. Insufficient balance
  if (
    descLower.includes('số dư') ||
    descLower.includes('insufficient') ||
    descLower.includes('balance') ||
    descLower.includes('không đủ tiền')
  ) {
    return {
      category: ErrorCategories.INSUFFICIENT_BALANCE,
      uncertain: false,
      retryable: false,
      httpStatus: status || 400,
      providerCode: payosCode || 'INSUFFICIENT_BALANCE',
      message: 'Số dư tài khoản kênh chi payOS của Ban tổ chức không đủ để thực hiện hoàn tiền.',
    };
  }

  // 9. Invalid bank account
  if (
    descLower.includes('tài khoản nhận') ||
    descLower.includes('số tài khoản') ||
    descLower.includes('bank account') ||
    descLower.includes('beneficiary') ||
    descLower.includes('bin')
  ) {
    return {
      category: ErrorCategories.INVALID_BANK_ACCOUNT,
      uncertain: false,
      retryable: false,
      httpStatus: status || 400,
      providerCode: payosCode || 'INVALID_BANK_ACCOUNT',
      message: 'Thông tin tài khoản ngân hàng nhận tiền không hợp lệ hoặc không tồn tại.',
    };
  }

  // 10. Malformed/empty body on 2xx or unexpected format -> UNCERTAIN
  if (!body || (status >= 200 && status < 300 && !payosCode)) {
    return {
      category: ErrorCategories.UNKNOWN_RESPONSE,
      uncertain: true,
      retryable: true,
      httpStatus: status || null,
      providerCode: 'UNKNOWN_RESPONSE',
      message: 'Phản hồi từ payOS không rõ ràng. Giao dịch sẽ được đối soát tự động.',
    };
  }

  return {
    category: ErrorCategories.DEFINITE_PROVIDER_FAILURE,
    uncertain: false,
    retryable: false,
    httpStatus: status || 400,
    providerCode: payosCode || 'PAYOS_REJECTED',
    message: desc || 'payOS từ chối yêu cầu chi tiền.',
  };
}

module.exports = {
  ErrorCategories,
  UNCERTAIN_CATEGORIES,
  isIpWhitelistError,
  classifyPayosPayoutError,
};

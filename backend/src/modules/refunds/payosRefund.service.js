const dns = require('dns');
try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {
  // Ignore on Node versions that do not support it
}

const crypto = require('crypto');
const axios = require('axios');
const logger = require('../../core/logger');
const { decryptRefundBankAccount } = require('../../core/security/piiCrypto');
const organizerEgressService = require('../egress/organizerEgress.service');
const { assertEgressIp, payoutAxiosConfig } = require('../payments/payoutEgress');
const { resolveBankBin: resolveUniversalBankBin } = require('../../common/utils/bankHelper');
const { isIntermediaryPayerAccount, extractDirectPayerBankInfo } = require('./refundAccountHelper');

const PAYOS_BASE_URL = process.env.PAYOS_BASE_URL || 'https://api-merchant.payos.vn';

// VietQR Bank BIN mappings (NAPAS 24/7)
const VIETQR_BANK_BINS = {
  vietcombank: '970436',
  vcb: '970436',
  vietinbank: '970415',
  ctg: '970415',
  bidv: '970418',
  agribank: '970405',
  vba: '970405',
  mbbank: '970422',
  mb: '970422',
  'mb bank': '970422',
  techcombank: '970407',
  tcb: '970407',
  acb: '970416',
  vpbank: '970432',
  vpb: '970432',
  tpbank: '970423',
  tpb: '970423',
  vib: '970441',
  sacombank: '970403',
  stb: '970403',
  hdbank: '970437',
  hdb: '970437',
  shb: '970443',
  seabank: '970468',
  ocb: '970448',
  msb: '970426',
  lpbank: '970449',
  lienvietpostbank: '970449',
  pvcombank: '970412',
  bacabank: '970409',
  namabank: '970428',
  kienlongbank: '970452',
  bvbank: '970454',
  vietcapitalbank: '970454',
  baovietbank: '970438',
  saigonbank: '970400',
  vietbank: '970433',
  ncb: '970419',
  shinhanbank: '970424',
  shinhan: '970424',
  wooribank: '970457',
  cake: '546034',
  timo: '963388',
  viettelmoney: '971005',
  vnptmoney: '971011',
};

function resolveBankBin(bankInput) {
  if (!bankInput) return null;
  const universal = resolveUniversalBankBin(bankInput);
  if (universal) return universal;
  const cleaned = String(bankInput).trim().toLowerCase();
  if (/^\d{6}$/.test(cleaned)) {
    return cleaned;
  }
  if (VIETQR_BANK_BINS[cleaned]) {
    return VIETQR_BANK_BINS[cleaned];
  }
  for (const [name, bin] of Object.entries(VIETQR_BANK_BINS)) {
    if (cleaned.includes(name) || name.includes(cleaned)) {
      return bin;
    }
  }
  return null;
}

/**
 * Deep sort object with optional array sorting
 * Matches official @payos/node sort-obj-by-key implementation
 */
function deepSortObj(obj, sortArrays = false) {
  if (!obj || typeof obj !== 'object') return obj;
  return Object.keys(obj)
    .sort()
    .reduce((acc, key) => {
      const value = obj[key];
      if (Array.isArray(value)) {
        if (sortArrays) {
          acc[key] = value
            .map((item) => (typeof item === 'object' && item !== null ? deepSortObj(item, sortArrays) : item))
            .sort((a, b) => {
              if (typeof a !== 'object' && typeof b !== 'object') return String(a).localeCompare(String(b));
              return JSON.stringify(a).localeCompare(JSON.stringify(b));
            });
        } else {
          acc[key] = value.map((item) =>
            typeof item === 'object' && item !== null ? deepSortObj(item, sortArrays) : item
          );
        }
      } else if (typeof value === 'object' && value !== null) {
        acc[key] = deepSortObj(value, sortArrays);
      } else {
        acc[key] = value;
      }
      return acc;
    }, {});
}

/**
 * Creates HMAC-SHA256 signature for PayOS Payouts (x-signature header)
 * Matches official @payos/node NodeCryptoProvider specification
 */
function createPayoutSignature(data, checksumKey) {
  const sortedData = deepSortObj(data, false);
  const queryString = Object.keys(sortedData)
    .map((key) => {
      let value = sortedData[key];
      if (Array.isArray(value)) value = JSON.stringify(value);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) value = JSON.stringify(value);
      if (value === null || value === undefined) value = '';
      return `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`;
    })
    .join('&');
  return crypto.createHmac('sha256', checksumKey).update(queryString).digest('hex');
}

class PayOSRefundService {
  /**
   * Processes a refund via PayOS API with idempotency and robust error handling.
   * Note: PayOS payment links (/v2/payment-requests) are direct VietQR transfers into the merchant's account
   * and do not support direct reversal/refund. Automated outbound refunds use PayOS Payouts (/v1/payouts/).
   *
   * @param {Object} params
   * @param {Object} params.refundRequest - The refund_requests row
   * @param {Object} params.paymentOrder - The payment_orders row for the order
   * @param {Object} params.channel - The organizer_payment_channels row
   * @param {number} params.amount - Refund amount to disburse
   * @param {Object} [params.options] - Testing / execution options
   * @returns {Promise<{ success: boolean, transactionId?: string, providerOrderCode?: number, error?: string, errorCode?: string }>}
   */
  async processRefund({ refundRequest, paymentOrder, channel, amount, options = {} }) {
    const refundId = refundRequest.id;
    const providerOrderCode = paymentOrder?.provider_order_code;
    const refundAmount = Math.round(Number(amount || refundRequest.refund_amount || 0));

    const cryptoOrgId = channel?.organizer_id || paymentOrder?.organizer_id || refundRequest?.organizer_id;
    const organizerId = cryptoOrgId || refundRequest?.organizer_id;
    let activeClientId = null;
    let activeApiKey = null;
    let activeChecksumKey = null;
    let hasDedicatedPayout = false;

    if (organizerId) {
      try {
        const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
        const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
        if (creds) {
          if (creds.payout && !creds.payout.isSameAsInbound) {
            hasDedicatedPayout = true;
            activeClientId = creds.payout.clientId;
            activeApiKey = creds.payout.apiKey;
            activeChecksumKey = creds.payout.checksumKey;
          } else {
            hasDedicatedPayout = false;
            activeClientId = creds.clientId;
            activeApiKey = creds.apiKey;
            activeChecksumKey = creds.checksumKey;
          }
        }
      } catch (err) {
        logger.error(`[PAYOS_REFUND] Failed to load decrypted credentials for organizer ${organizerId}: ${err.message}`);
      }
    }

    if (!activeClientId) {
      hasDedicatedPayout = Boolean(channel?.payout_client_id && channel?.payout_api_key_encrypted);
      activeClientId = hasDedicatedPayout ? channel.payout_client_id : channel?.client_id;
      const rawApi = hasDedicatedPayout ? channel.payout_api_key_encrypted : channel?.api_key_encrypted;
      const rawChecksum = hasDedicatedPayout ? channel.payout_checksum_key_encrypted : channel?.checksum_key_encrypted;
      const fieldCrypto = require('../../core/security/fieldCrypto');

      const decryptWithFallback = (val, fieldName) => {
        if (!val || !fieldCrypto.isEncrypted(val)) return val;
        if (channel?.organizer_id) {
          try {
            return fieldCrypto.decrypt(val, channel.organizer_id, fieldName, { allowLegacy: true });
          } catch (_) {}
        }
        if (organizerId && organizerId !== channel?.organizer_id) {
          try {
            return fieldCrypto.decrypt(val, organizerId, fieldName, { allowLegacy: true });
          } catch (_) {}
        }
        if (refundRequest?.organizer_id && refundRequest.organizer_id !== organizerId) {
          try {
            return fieldCrypto.decrypt(val, refundRequest.organizer_id, fieldName, { allowLegacy: true });
          } catch (_) {}
        }
        return fieldCrypto.decrypt(val, organizerId, fieldName, { allowLegacy: true });
      };

      activeApiKey = decryptWithFallback(rawApi, hasDedicatedPayout ? 'payos_payout_api_key' : 'payos_api_key');
      activeChecksumKey = decryptWithFallback(rawChecksum, hasDedicatedPayout ? 'payos_payout_checksum_key' : 'payos_checksum_key');
    }

    logger.info(
      `[PAYOS_REFUND] Initiating refund refundId=${refundId} orderCode=${providerOrderCode} amount=${refundAmount} using ${hasDedicatedPayout ? 'DEDICATED Kênh chi' : 'INBOUND Kênh thu'} (clientId=${activeClientId?.slice(0, 8)}...)`,
    );

    // 1. Validation & Preconditions
    if (!paymentOrder) {
      return {
        success: false,
        error: 'Không tìm thấy thông tin đơn thanh toán PayOS ban đầu của đơn hàng.',
        errorCode: 'PAYMENT_ORDER_NOT_FOUND',
      };
    }

    if ((!channel && !activeClientId) || !activeClientId || !activeApiKey) {
      return {
        success: false,
        error: 'Ban tổ chức chưa cấu hình hoặc thiếu thông tin kết nối cổng thanh toán PayOS.',
        errorCode: 'PAYOS_CHANNEL_NOT_CONFIGURED',
      };
    }

    if (hasDedicatedPayout && !activeChecksumKey) {
      return {
        success: false,
        error: 'Ban tổ chức chưa cấu hình Checksum Key của Kênh chi. Vui lòng vào Cài đặt thanh toán để cập nhật.',
        errorCode: 'PAYOUT_CHECKSUM_KEY_MISSING',
      };
    }

    if (refundAmount <= 0) {
      return {
        success: false,
        error: 'Số tiền hoàn phải lớn hơn 0.',
        errorCode: 'INVALID_REFUND_AMOUNT',
      };
    }

    // 1b. Resolve Dedicated Egress Gateway for Organizer
    let egressGateway = null;
    if (organizerId) {
      try {
        egressGateway = await organizerEgressService.ensureEgressGateway(organizerId);
        const readyCheck = await organizerEgressService.verifyGatewayReady(organizerId);
        if (!readyCheck.ready) {
          logger.warn(
            `[PAYOS_REFUND] Egress gateway not ready for organizerId=${organizerId}: ${readyCheck.reason}`
          );
          return {
            success: false,
            error: `Cổng Chi hộ chưa sẵn sàng: ${readyCheck.message || 'Chưa cấu hình Gateway IP tĩnh chuyên dụng cho Ban tổ chức'}. Vui lòng chọn phương thức "Chuyển khoản thủ công".`,
            errorCode: readyCheck.reason || 'EGRESS_GATEWAY_NOT_READY',
          };
        }
      } catch (egressErr) {
        logger.error(
          `[PAYOS_REFUND] Error resolving egress for organizerId=${organizerId}: ${egressErr.message}`
        );
        return {
          success: false,
          error: `Không thể xác định Gateway mạng của Ban tổ chức (${egressErr.message}). Vui lòng chọn phương thức "Chuyển khoản thủ công".`,
          errorCode: 'EGRESS_RESOLUTION_FAILED',
        };
      }
    }

    if (options.mockFailure) {
      const failReason = options.mockFailureReason || 'PayOS Gateway balance insufficient';
      logger.warn(`[PAYOS_REFUND] Mock refund failure refundId=${refundId} reason=${failReason}`);
      return {
        success: false,
        error: failReason,
        errorCode: 'MOCK_GATEWAY_ERROR',
      };
    }

    // 2. Check for mock/simulation in test or configured environment (KHÔNG BAO GIỜ mock ở production)
    const isMockAllowed =
      !options.liveHttp &&
      (options.mockSuccess ||
        options.mockProcessing ||
        process.env.NODE_ENV === 'test' ||
        (process.env.NODE_ENV !== 'production' && process.env.PAYOS_MOCK_REFUND === 'true'));

    if (isMockAllowed && process.env.NODE_ENV !== 'production') {
      if (options.mockProcessing) {
        const mockPayoutId = `MOCK_PO_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const mockRefId = `RF_${String(refundId).replace(/-/g, '').slice(0, 12)}_${Date.now()}`;
        logger.info(`[PAYOS_REFUND] Mock refund processing refundId=${refundId} payoutId=${mockPayoutId}`);
        return {
          success: true,
          state: 'PROCESSING',
          pendingConfirmation: true,
          payoutId: mockPayoutId,
          referenceId: mockRefId,
          transactionId: mockPayoutId,
          providerOrderCode,
          rawData: { code: '00', desc: 'Mock payout processing', id: mockPayoutId, referenceId: mockRefId, approvalState: 'PROCESSING' },
        };
      }
      const mockTxId = `MOCK_PAYOS_RF_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      logger.info(`[PAYOS_REFUND] Mock refund success refundId=${refundId} txId=${mockTxId}`);
      return {
        success: true,
        state: 'COMPLETED',
        pendingConfirmation: false,
        payoutId: mockTxId,
        transactionId: mockTxId,
        providerOrderCode,
        rawData: { code: '00', desc: 'Mock refund successful', mock: true },
      };
    }

    // 3. Resolve destination bank account info (for PayOS Payouts /v1/payouts)
    const decryptedRefundAccount = refundRequest.bank_account_number
      ? decryptRefundBankAccount(refundRequest.bank_account_number, [
          refundRequest.organizer_id,
          refundRequest.event_organizer_id,
          refundRequest.order_organizer_id,
          paymentOrder?.organizer_id,
          'platform',
        ])
      : null;

    const targetAccountNumber =
      decryptedRefundAccount ||
      options.toAccountNumber ||
      (process.env.NODE_ENV === 'test' ? '9704229999' : null);

    const targetBankName =
      refundRequest.bank_name ||
      options.bankName ||
      (process.env.NODE_ENV === 'test' ? 'MB Bank' : null);

    const targetBin = resolveBankBin(targetBankName) || options.toBin || (process.env.NODE_ENV === 'test' ? '970422' : null);

    if (!targetAccountNumber) {
      return {
        success: false,
        error: 'Khách hàng chưa cung cấp số tài khoản ngân hàng để thực hiện hoàn tiền tự động qua PayOS. Vui lòng chuyển khoản thủ công cho khách hàng.',
        errorCode: 'BANK_ACCOUNT_REQUIRED',
      };
    }

    if (!targetBin) {
      return {
        success: false,
        error: `Không thể xác định mã ngân hàng (BIN) từ tên "${targetBankName || 'N/A'}". Vui lòng chọn phương thức Chuyển khoản thủ công.`,
        errorCode: 'INVALID_BANK_BIN',
      };
    }

    const directPayerInfo = extractDirectPayerBankInfo(paymentOrder, [organizerId]);
    const isUnverifiedFallback =
      refundRequest.refund_destination_source === 'PAYER_ACCOUNT' && !refundRequest.bank_account_name;
    const isIntermediaryTarget =
      isIntermediaryPayerAccount({
        accountNumber: targetAccountNumber,
        accountHolder: refundRequest.bank_account_name,
      }) ||
      isUnverifiedFallback ||
      (directPayerInfo.isIntermediary &&
        refundRequest.refund_destination_source !== 'CUSTOMER_INPUT' &&
        !refundRequest.bank_account_name);

    if (isIntermediaryTarget) {
      logger.warn(
        `[PAYOS_REFUND] Blocked PayOS payout to intermediary/ewallet account refundId=${refundId} bank="${targetBankName}"`,
      );
      return {
        success: false,
        error:
          'Đơn hàng được thanh toán qua ví điện tử / tài khoản trung gian (như ZaloPay), không thể hoàn tiền tự động vào tài khoản nguồn. Vui lòng yêu cầu khách hàng cung cấp số tài khoản ngân hàng cá nhân hoặc chọn "Chuyển khoản thủ công".',
        errorCode: 'EWALLET_INTERMEDIARY_BLOCKED',
      };
    }

    // 4. Prepare PayOS Payout Request (/v1/payouts/)
    const endpoint = process.env.PAYOS_REFUND_ENDPOINT || `${PAYOS_BASE_URL}/v1/payouts/`;

    const referenceId = `RF_${String(refundId).replace(/-/g, '').slice(0, 12)}_${Date.now()}`;
    const requestBody = {
      referenceId,
      amount: refundAmount,
      description: `Hoan tien don ${paymentOrder.order_id || providerOrderCode || refundId}`.slice(0, 25),
      toBin: targetBin,
      toAccountNumber: String(targetAccountNumber).trim(),
    };

    const retryIndex = Number(refundRequest?.retry_count || 0);
    const idempotencyHex = crypto
      .createHash('sha256')
      .update(`eventhub:payos-refund:${refundId}:${retryIndex}`)
      .digest('hex');
    const idempotencyKey = `${idempotencyHex.slice(0, 8)}-${idempotencyHex.slice(8, 12)}-4${idempotencyHex.slice(13, 16)}-a${idempotencyHex.slice(17, 20)}-${idempotencyHex.slice(20, 32)}`;
    const headers = {
      'Content-Type': 'application/json',
      'x-client-id': activeClientId,
      'x-api-key': activeApiKey,
      'x-idempotency-key': idempotencyKey,
    };

    if (activeChecksumKey) {
      headers['x-signature'] = createPayoutSignature(requestBody, activeChecksumKey);
    }

    try {
      if (process.env.PAYOS_STATIC_PROXY_URL) {
        await assertEgressIp();
      }

      const response = await axios.post(endpoint, requestBody, {
        headers,
        timeout: 15000,
        validateStatus: () => true,
        ...payoutAxiosConfig(),
      });

      const json = response.data || {};
      const status = response.status;
      const isHttpOk = status >= 200 && status < 300;

      const isCodeSuccess = json.code === '00' || json.code === '0' || json.code === 0;
      const approvalState = json.data?.approvalState;
      const firstTx = json.data?.transactions?.[0];
      const firstTxState = firstTx?.state;
      const isStateFailed =
        approvalState === 'FAILED' ||
        approvalState === 'REJECTED' ||
        approvalState === 'CANCELLED' ||
        firstTxState === 'FAILED' ||
        firstTxState === 'CANCELLED';

      if (!isHttpOk || !isCodeSuccess || isStateFailed) {
        let errorDesc = firstTx?.errorMessage || json.desc || json.message || '';

        // Map known PayOS responses to clear, actionable Vietnamese messages
        if (
          String(json.code) === '601' ||
          errorDesc.toLowerCase().includes('api key không tồn tại')
        ) {
          errorDesc =
            'Tài khoản PayOS chưa kích hoạt dịch vụ Chi hộ (Lỗi 601). Vui lòng chọn "Chuyển khoản thủ công".';
        } else if (
          String(json.code) === '606' ||
          errorDesc.toLowerCase().includes('idempotency key')
        ) {
          errorDesc =
            'Trùng mã giao dịch PayOS (Lỗi 606). Vui lòng thử lại hoặc chọn "Chuyển khoản thủ công".';
        } else if (
          errorDesc.toLowerCase().includes('địa chỉ ip') ||
          errorDesc.toLowerCase().includes('ip không được phép') ||
          errorDesc.toLowerCase().includes('ip') ||
          (status === 403 && (String(json.code) === '403' || String(json.code) === 'IP_BLOCKED'))
        ) {
          const realIp = await organizerEgressService.getRealPublicIp();
          errorDesc = `IP máy chủ (${realIp}) chưa có trong Whitelist PayOS. Vui lòng chọn "Chuyển khoản thủ công".`;
        } else if (
          status === 404 ||
          errorDesc.toLowerCase().includes('endpoint not found') ||
          errorDesc.toLowerCase().includes('not found')
        ) {
          errorDesc =
            'Tài khoản PayOS chưa mở Kênh chi tự động. Vui lòng chọn "Chuyển khoản thủ công".';
        } else if (
          status === 403 ||
          errorDesc.toLowerCase().includes('forbidden') ||
          errorDesc.toLowerCase().includes('permission')
        ) {
          errorDesc =
            'PayOS từ chối lệnh Chi hộ (Lỗi 403). Vui lòng chọn "Chuyển khoản thủ công".';
        } else if (
          errorDesc.toLowerCase().includes('balance') ||
          errorDesc.toLowerCase().includes('số dư') ||
          errorDesc.toLowerCase().includes('không đủ')
        ) {
          errorDesc = 'Số dư ví PayOS không đủ để hoàn tiền. Vui lòng chọn "Chuyển khoản thủ công".';
        } else if (!errorDesc) {
          errorDesc = `Cổng PayOS từ chối giao dịch (${status}). Vui lòng chọn "Chuyển khoản thủ công".`;
        }

        logger.error(
          `[PAYOS_REFUND] PayOS refund API returned error refundId=${refundId} status=${status} code=${json.code} desc=${errorDesc}`,
        );

        return {
          success: false,
          error: errorDesc,
          errorCode: firstTx?.errorCode || json.code || `HTTP_${status}`,
          rawData: json,
        };
      }

      const transactionId =
        firstTx?.id ||
        firstTx?.reference ||
        json.data?.id ||
        json.data?.transactionId ||
        json.data?.transactions?.[0]?.id ||
        json.data?.reference ||
        referenceId;

      const payoutId = json.data?.id || null;
      const approvalStateUpper = String(approvalState || '').toUpperCase();
      const firstTxStateUpper = String(firstTxState || '').toUpperCase();
      const pendingStates = new Set(['PENDING', 'PROCESSING', 'DRAFTING', 'WAITING']);
      const isPendingConfirmation =
        pendingStates.has(approvalStateUpper) || pendingStates.has(firstTxStateUpper);

      logger.info(
        `[PAYOS_REFUND] PayOS refund accepted refundId=${refundId} txId=${transactionId} payoutId=${payoutId || 'none'} pendingConfirmation=${isPendingConfirmation}`,
      );

      return {
        success: true,
        state: isPendingConfirmation ? 'PROCESSING' : 'COMPLETED',
        pendingConfirmation: isPendingConfirmation,
        payoutId,
        referenceId: json.data?.referenceId || referenceId,
        transactionId,
        providerOrderCode,
        rawData: json.data || json,
      };
    } catch (err) {
      const isTimeout = err.code === 'ECONNABORTED' || err.name === 'AbortError' || err.message?.includes('timeout');
      const errorMessage = isTimeout
        ? 'Kết nối tới cổng PayOS quá thời gian chờ (Timeout).'
        : `Lỗi kết nối PayOS: ${err.message}`;

      logger.error(
        `[PAYOS_REFUND] PayOS refund network exception refundId=${refundId} error=${err.message}`,
        err,
      );

      return {
        success: false,
        error: errorMessage,
        errorCode: isTimeout ? 'PAYOS_TIMEOUT' : 'PAYOS_NETWORK_ERROR',
      };
    }
  }

  /**
   * Verifies PayOS Payout webhook signature (HMAC-SHA256) using constant-time comparison.
   */
  verifyPayoutWebhookSignature(data, signature, checksumKey) {
    if (!data || !signature || !checksumKey) return false;
    const expectedPayoutSig = createPayoutSignature(data, checksumKey);
    const sigBuf = Buffer.from(String(signature).trim(), 'utf8');
    const expectedBuf = Buffer.from(String(expectedPayoutSig), 'utf8');
    if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return true;
    }

    const { verifyWebhookData } = require('../../infrastructure/payos/payos.client');
    return verifyWebhookData(data, signature, checksumKey);
  }

  /**
   * Queries PayOS Payout API (/v1/payouts/:id or ?referenceId=...) to confirm async payout state.
   */
  async getPayoutStatus({ payoutId, referenceId, organizerId, channel } = {}) {
    if (!payoutId && !referenceId) {
      return { success: false, error: 'Thiếu mã giao dịch chi hộ PayOS.', errorCode: 'MISSING_PAYOUT_REF' };
    }

    let activeClientId = null;
    let activeApiKey = null;

    if (organizerId) {
      try {
        const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
        const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
        if (creds) {
          if (creds.payout && !creds.payout.isSameAsInbound) {
            activeClientId = creds.payout.clientId;
            activeApiKey = creds.payout.apiKey;
          } else {
            activeClientId = creds.clientId;
            activeApiKey = creds.apiKey;
          }
        }
      } catch (err) {
        logger.error(`[PAYOS_PAYOUT_STATUS] Failed to load creds for organizer ${organizerId}: ${err.message}`);
      }
    }

    if (!activeClientId && channel) {
      const hasDedicated = Boolean(channel.payout_client_id && channel.payout_api_key_encrypted);
      activeClientId = hasDedicated ? channel.payout_client_id : channel.client_id;
      const fieldCrypto = require('../../core/security/fieldCrypto');
      const rawApi = hasDedicated ? channel.payout_api_key_encrypted : channel.api_key_encrypted;
      activeApiKey = rawApi && fieldCrypto.isEncrypted(rawApi)
        ? fieldCrypto.decrypt(rawApi, channel.organizer_id || organizerId, hasDedicated ? 'payos_payout_api_key' : 'payos_api_key', { allowLegacy: true })
        : rawApi;
    }

    if (!activeClientId || !activeApiKey) {
      return { success: false, error: 'Chưa cấu hình khóa kết nối PayOS để kiểm tra trạng thái chi hộ.', errorCode: 'PAYOS_CHANNEL_NOT_CONFIGURED' };
    }

    try {
      const endpoint = payoutId && !String(payoutId).startsWith('RF_')
        ? `${PAYOS_BASE_URL}/v1/payouts/${encodeURIComponent(payoutId)}`
        : `${PAYOS_BASE_URL}/v1/payouts?referenceId=${encodeURIComponent(referenceId || payoutId)}`;

      const response = await axios.get(endpoint, {
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': activeClientId,
          'x-api-key': activeApiKey,
        },
        timeout: 12000,
        validateStatus: () => true,
        ...payoutAxiosConfig(),
      });

      const json = response.data || {};
      const isHttpOk = response.status >= 200 && response.status < 300;
      const isCodeOk = json.code === '00' || json.code === '0' || json.code === 0;
      if (!isHttpOk || !isCodeOk) {
        return {
          success: false,
          state: 'UNKNOWN',
          error: json.desc || json.message || `HTTP ${response.status}`,
          errorCode: json.code || `HTTP_${response.status}`,
        };
      }

      const payoutData = Array.isArray(json.data?.payouts) ? json.data.payouts[0] : (json.data || {});
      const approvalState = String(payoutData?.approvalState || '').toUpperCase();
      const firstTx = payoutData?.transactions?.[0];
      const txState = String(firstTx?.state || '').toUpperCase();
      const transactionId = firstTx?.id || firstTx?.reference || payoutData?.id || payoutId || referenceId;

      if (['FAILED', 'REJECTED', 'CANCELLED'].includes(approvalState) || ['FAILED', 'CANCELLED'].includes(txState)) {
        return {
          success: true,
          state: 'FAILED',
          transactionId,
          payoutId: payoutData?.id || payoutId,
          error: firstTx?.errorMessage || 'Giao dịch chi hộ PayOS thất bại.',
          errorCode: firstTx?.errorCode || approvalState || txState,
          rawData: payoutData,
        };
      }

      if (['COMPLETED', 'SUCCEEDED'].includes(approvalState) && (!txState || ['SUCCEEDED', 'COMPLETED'].includes(txState))) {
        return {
          success: true,
          state: 'COMPLETED',
          transactionId,
          payoutId: payoutData?.id || payoutId,
          rawData: payoutData,
        };
      }

      return {
        success: true,
        state: 'PROCESSING',
        transactionId,
        payoutId: payoutData?.id || payoutId,
        rawData: payoutData,
      };
    } catch (err) {
      return {
        success: false,
        state: 'UNKNOWN',
        error: err.message,
        errorCode: 'PAYOS_STATUS_QUERY_ERROR',
      };
    }
  }
}

module.exports = new PayOSRefundService();
module.exports.createPayoutSignature = createPayoutSignature;
module.exports.resolveBankBin = resolveBankBin;

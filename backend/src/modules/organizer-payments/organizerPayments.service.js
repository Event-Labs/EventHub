const dns = require('dns');
try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {
  // Ignore on Node versions that do not support it
}

const axios = require('axios');
const db = require('../../infrastructure/database/db.client');
const organizerPaymentsRepository = require('./organizerPayments.repository');
const organizerEventsRepository = require('../organizer/organizerEvents.repository');
const organizerEgressService = require('../egress/organizerEgress.service');
const { assertEgressIp, payoutAxiosConfig } = require('../payments/payoutEgress');
const { classifyPayosPayoutError, ErrorCategories } = require('../payments/payosErrorClassifier');
const { createSignature } = require('../../infrastructure/payos/payos.client');
const fieldCrypto = require('../../core/security/fieldCrypto');
const bankHelper = require('../../common/utils/bankHelper');
const logger = require('../../core/logger');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const paymentAuditService = require('./paymentAudit.service');
const { AuditActions } = paymentAuditService;
const sensitiveOtpService = require('./sensitiveOtp.service');
const { SensitiveScopes } = sensitiveOtpService;
const {
  acquireOrganizerPaymentConfigLock,
  evaluatePaymentSettingsRestrictions,
} = require('./paymentSettingsLock.service');
const {
  saveInboundChannelSchema,
  savePayoutChannelSchema,
  startSensitiveOtpSchema,
  verifySensitiveOtpSchema,
  freezeChannelSchema,
} = require('./organizerPayments.validation');

const getPayosBaseUrl = () => (process.env.PAYOS_BASE_URL || 'https://api-merchant.payos.vn').replace(/\/+$/, '');

const FIELD = {
  API_KEY: 'payos_api_key',
  CHECKSUM_KEY: 'payos_checksum_key',
  PAYOUT_API_KEY: 'payos_payout_api_key',
  PAYOUT_CHECKSUM_KEY: 'payos_payout_checksum_key',
  BANK_ACCOUNT: 'bank_account_number',
};
const LEGACY = { allowLegacy: true };

function normalizePersonName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function evaluateBankKycMatch(organizer, bankAccountHolder) {
  const normalizedHolder = normalizePersonName(bankAccountHolder);
  if (!normalizedHolder) {
    return {
      bank_verification_level: 'DECLARED',
      bank_kyc_match_status: 'UNAVAILABLE',
      bank_kyc_match_note: 'Chưa có tên chủ tài khoản để đối chiếu nội bộ.',
    };
  }

  const reqType = String(organizer?.request_type || 'INDIVIDUAL').toUpperCase();
  if (reqType === 'ORGANIZATION') {
    const orgName = normalizePersonName(organizer?.organization_name);
    const repName = normalizePersonName(organizer?.legal_representative_name);

    if (orgName && normalizedHolder === orgName) {
      return {
        bank_verification_level: 'INTERNAL_KYC_MATCHED',
        bank_kyc_match_status: 'MATCHED_ORGANIZATION',
        bank_kyc_match_note: 'Tên chủ tài khoản khớp tên pháp nhân doanh nghiệp đã KYC (chỉ là đối chiếu nội bộ, chưa xác minh từ ngân hàng).',
      };
    }
    if (repName && normalizedHolder === repName) {
      return {
        bank_verification_level: 'INTERNAL_KYC_MATCHED',
        bank_kyc_match_status: 'MATCHED_LEGAL_REPRESENTATIVE',
        bank_kyc_match_note: 'Tên chủ tài khoản khớp người đại diện pháp luật đã KYC (chỉ là đối chiếu nội bộ, chưa xác minh từ ngân hàng).',
      };
    }
    if (!orgName && !repName) {
      return {
        bank_verification_level: 'DECLARED',
        bank_kyc_match_status: 'UNAVAILABLE',
        bank_kyc_match_note: 'Hồ sơ doanh nghiệp chưa có tên pháp nhân/đại diện để đối chiếu.',
      };
    }
    return {
      bank_verification_level: 'DECLARED',
      bank_kyc_match_status: 'MISMATCH',
      bank_kyc_match_note: 'Tên chủ tài khoản khác tên pháp nhân và người đại diện pháp luật trên hồ sơ KYC.',
    };
  }

  // INDIVIDUAL organizer
  const fullName = normalizePersonName(organizer?.individual_full_name);
  if (!fullName) {
    return {
      bank_verification_level: 'DECLARED',
      bank_kyc_match_status: 'UNAVAILABLE',
      bank_kyc_match_note: 'Hồ sơ cá nhân chưa có họ tên KYC để đối chiếu.',
    };
  }
  if (normalizedHolder === fullName) {
    return {
      bank_verification_level: 'INTERNAL_KYC_MATCHED',
      bank_kyc_match_status: 'MATCHED_INDIVIDUAL',
      bank_kyc_match_note: 'Tên chủ tài khoản khớp họ tên CCCD/KYC (chỉ là đối chiếu nội bộ, chưa xác minh quyền sở hữu từ ngân hàng).',
    };
  }
  return {
    bank_verification_level: 'DECLARED',
    bank_kyc_match_status: 'MISMATCH',
    bank_kyc_match_note: 'Tên chủ tài khoản không khớp họ tên trên hồ sơ KYC cá nhân.',
  };
}

class OrganizerPaymentsService {
  _dec(channel, column, field) {
    if (!channel || channel[column] === null || channel[column] === undefined) return null;
    try {
      return fieldCrypto.decrypt(channel[column], channel.organizer_id, field, LEGACY);
    } catch {
      logger.error(`[OrganizerPaymentsService] Credential decryption failed for org=${channel.organizer_id} col=${column}`);
      throw new AppError(
        'Không thể giải mã thông tin xác thực kênh thanh toán.',
        500,
        'CREDENTIALS_DECRYPTION_FAILED'
      );
    }
  }

  toPublicChannel(c) {
    if (!c) return null;
    let bankAccountMasked = null;
    if (c.bank_account_number) {
      try {
        const decryptedAcc = fieldCrypto.decrypt(c.bank_account_number, c.organizer_id, FIELD.BANK_ACCOUNT, LEGACY);
        bankAccountMasked = fieldCrypto.maskTail(decryptedAcc);
      } catch {
        bankAccountMasked = '****';
      }
    }

    return {
      id: c.id,
      organizer_id: c.organizer_id,
      provider: c.provider,
      client_id: c.client_id,
      has_api_key: Boolean(c.api_key_encrypted),
      has_checksum_key: Boolean(c.checksum_key_encrypted),
      bank_name: c.bank_name,
      bank_account_holder: c.bank_account_holder,
      bank_account_masked: bankAccountMasked,
      status: c.status,
      config_version: Number(c.config_version || 1),
      payout_client_id: c.payout_client_id,
      has_payout_api_key: Boolean(c.payout_api_key_encrypted),
      has_payout_checksum_key: Boolean(c.payout_checksum_key_encrypted),
      payout_status: c.payout_status,
      payout_config_version: Number(c.payout_config_version || 1),
      payout_verification_level: c.payout_verification_level || 'UNVERIFIED',
      bank_verification_level: c.bank_verification_level || 'DECLARED',
      bank_kyc_match_status: c.bank_kyc_match_status || 'UNAVAILABLE',
      bank_kyc_match_note: c.bank_kyc_match_note || null,
      disabled_at: c.disabled_at || null,
      is_default: c.is_default,
      created_at: c.created_at,
      updated_at: c.updated_at,
    };
  }

  async getDecryptedCredentials(organizerId) {
    const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
    if (!channel) return null;
    return this._decryptChannelObject(channel);
  }

  /**
   * Retrieve decrypted credentials for a specific historical key version (for webhook/reconciliation).
   */
  async getDecryptedCredentialsByVersion({ organizerId, channelId, channelType = 'INBOUND', version = null }) {
    const channel = channelId
      ? await organizerPaymentsRepository.findChannelById(channelId)
      : await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
    if (!channel) return null;

    if (version !== null && version !== undefined) {
      const keyVer = await organizerPaymentsRepository.findKeyVersion(channel.id, channelType, Number(version));
      if (keyVer) {
        const apiField = channelType === 'PAYOUT' ? FIELD.PAYOUT_API_KEY : FIELD.API_KEY;
        const csField = channelType === 'PAYOUT' ? FIELD.PAYOUT_CHECKSUM_KEY : FIELD.CHECKSUM_KEY;
        let apiKey;
        let checksumKey;
        try {
          apiKey = fieldCrypto.decrypt(keyVer.api_key_encrypted, channel.organizer_id, apiField, LEGACY);
          checksumKey = fieldCrypto.decrypt(keyVer.checksum_key_encrypted, channel.organizer_id, csField, LEGACY);
        } catch {
          // If SAME_AS_INBOUND was stored using inbound AAD fields
          apiKey = fieldCrypto.decrypt(keyVer.api_key_encrypted, channel.organizer_id, FIELD.API_KEY, LEGACY);
          checksumKey = fieldCrypto.decrypt(keyVer.checksum_key_encrypted, channel.organizer_id, FIELD.CHECKSUM_KEY, LEGACY);
        }
        return {
          channelId: channel.id,
          organizerId: channel.organizer_id,
          version: Number(keyVer.version),
          keyStatus: keyVer.status,
          clientId: keyVer.client_id,
          apiKey,
          checksumKey,
          status: channel.status,
          payoutStatus: channel.payout_status,
        };
      }
    }

    return this._decryptChannelObject(channel);
  }

  async getCandidateChecksumKeys({ channelId, channelType = 'PAYOUT', preferredVersion = null }) {
    if (!channelId) return [];
    const channel = await organizerPaymentsRepository.findChannelById(channelId);
    if (!channel) return [];

    const keys = [];
    const seen = new Set();
    const tryPush = (val, field) => {
      if (!val) return;
      try {
        const plain = fieldCrypto.decrypt(val, channel.organizer_id, field, LEGACY);
        if (plain && !seen.has(plain)) {
          seen.add(plain);
          keys.push(plain);
        }
      } catch (err) {
        logger.error(`[OrganizerPaymentsService] Failed to decrypt candidate ${field} for channel=${channelId}`);
        throw new AppError('Không thể giải mã khóa xác thực chữ ký.', 500, 'CREDENTIALS_DECRYPTION_FAILED');
      }
    };

    if (preferredVersion) {
      const ver = await organizerPaymentsRepository.findKeyVersion(channelId, channelType, Number(preferredVersion));
      if (ver) {
        tryPush(ver.checksum_key_encrypted, channelType === 'PAYOUT' ? FIELD.PAYOUT_CHECKSUM_KEY : FIELD.CHECKSUM_KEY);
      }
    }

    const versions = await organizerPaymentsRepository.findKeyVersionsByChannel(channelId, channelType);
    for (const v of versions) {
      if (v.status === 'REVOKED') continue;
      try {
        tryPush(v.checksum_key_encrypted, channelType === 'PAYOUT' ? FIELD.PAYOUT_CHECKSUM_KEY : FIELD.CHECKSUM_KEY);
      } catch {
        // Might have been encrypted with inbound AAD if SAME_AS_INBOUND
        tryPush(v.checksum_key_encrypted, FIELD.CHECKSUM_KEY);
      }
    }

    if (channelType === 'PAYOUT') {
      if (channel.payout_checksum_key_encrypted) {
        tryPush(channel.payout_checksum_key_encrypted, FIELD.PAYOUT_CHECKSUM_KEY);
      }
      if (channel.payout_status === 'SAME_AS_INBOUND' && channel.checksum_key_encrypted) {
        tryPush(channel.checksum_key_encrypted, FIELD.CHECKSUM_KEY);
      }
    } else if (channel.checksum_key_encrypted) {
      tryPush(channel.checksum_key_encrypted, FIELD.CHECKSUM_KEY);
    }

    return keys;
  }

  _decryptChannelObject(channel) {
    const apiKey = this._dec(channel, 'api_key_encrypted', FIELD.API_KEY);
    const checksumKey = this._dec(channel, 'checksum_key_encrypted', FIELD.CHECKSUM_KEY);
    const bankAccountNumber = this._dec(channel, 'bank_account_number', FIELD.BANK_ACCOUNT);

    let payout = null;
    const isSameAsInbound =
      channel.payout_status === 'SAME_AS_INBOUND' ||
      (!channel.payout_client_id && !channel.payout_api_key_encrypted);

    if (isSameAsInbound) {
      payout = {
        clientId: channel.client_id,
        apiKey,
        checksumKey,
        isSameAsInbound: true,
        version: Number(channel.payout_config_version || channel.config_version || 1),
      };
    } else if (channel.payout_client_id) {
      const payoutApiKey = this._dec(channel, 'payout_api_key_encrypted', FIELD.PAYOUT_API_KEY);
      const payoutChecksumKey = this._dec(channel, 'payout_checksum_key_encrypted', FIELD.PAYOUT_CHECKSUM_KEY);
      payout = {
        clientId: channel.payout_client_id,
        apiKey: payoutApiKey,
        checksumKey: payoutChecksumKey,
        isSameAsInbound: false,
        version: Number(channel.payout_config_version || 1),
      };
    }

    return {
      channelId: channel.id,
      organizerId: channel.organizer_id,
      clientId: channel.client_id,
      apiKey,
      checksumKey,
      configVersion: Number(channel.config_version || 1),
      payout,
      bankName: channel.bank_name,
      bankAccountHolder: channel.bank_account_holder,
      bankAccountNumber,
      status: channel.status,
      payoutStatus: channel.payout_status,
      payoutVerificationLevel: channel.payout_verification_level || 'UNVERIFIED',
    };
  }

  async _getOrganizerProfile(userId) {
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const { rows: [userRow] } = await db.query(
      `SELECT id, email, email_verified, full_name FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    return { organizer, user: userRow || null };
  }

  async getOrganizerId(userId) {
    const organizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!organizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return organizer.id;
  }

  async startSensitiveOtp(userId, payload = {}) {
    const parsed = startSensitiveOtpSchema.parse(payload || {});
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    if (!verifiedEmail) {
      throw new AppError('Tài khoản chưa có email xác minh để nhận OTP.', 400, ErrorCodes.INVALID_INPUT);
    }
    return sensitiveOtpService.startChallenge({
      userId,
      organizerId: organizer.id,
      email: verifiedEmail,
      scope: parsed.scope,
    });
  }

  async verifySensitiveOtp(userId, payload = {}) {
    const parsed = verifySensitiveOtpSchema.parse(payload || {});
    const organizerId = await this.getOrganizerId(userId);
    return sensitiveOtpService.verifyChallenge({
      userId,
      organizerId,
      challengeId: parsed.challengeId,
      otp: parsed.otp,
      scope: parsed.scope,
    });
  }

  async getChannel(userId, { skipLiveEgressProbe = false } = {}) {
    const organizerId = await this.getOrganizerId(userId);
    let channel = null;
    let egress = null;
    let egressStatus = null;

    if (skipLiveEgressProbe) {
      const [foundChannel, fastEgress, restrictions] = await Promise.all([
        organizerPaymentsRepository.findChannelByOrganizerId(organizerId),
        organizerEgressService.getFastEgressSnapshot(organizerId).catch((err) => {
          logger.warn(`[OrganizerPaymentsService] Fast egress snapshot failed during getChannel (non-fatal): ${err.message}`);
          return {
            egress: null,
            egressStatus: {
              ready: false,
              checking: false,
              expected_egress_ip: process.env.PAYOS_EXPECTED_EGRESS_IP || null,
              actual_outbound_ip: null,
              gateway_available: false,
              ip_verified: false,
              error_code: 'PAYOUT_EGRESS_UNAVAILABLE',
              message: 'Gateway IP đầu ra tạm thời không khả dụng.',
            },
          };
        }),
        evaluatePaymentSettingsRestrictions(organizerId),
      ]);
      channel = foundChannel;
      egress = fastEgress.egress;
      egressStatus = fastEgress.egressStatus;
      const server_ip = egressStatus?.expected_egress_ip || egress?.egress_ip || process.env.PAYOS_EXPECTED_EGRESS_IP || null;
      return {
        ...(this.toPublicChannel(channel) || {}),
        server_ip,
        egress,
        egress_status: egressStatus,
        restrictions,
      };
    }

    const [foundChannel, restrictions] = await Promise.all([
      organizerPaymentsRepository.findChannelByOrganizerId(organizerId),
      evaluatePaymentSettingsRestrictions(organizerId),
    ]);
    channel = foundChannel;
    try {
      egress = await organizerEgressService.ensureEgressGateway(organizerId);
      egressStatus = await organizerEgressService.verifyGatewayReady(organizerId);
    } catch (err) {
      logger.warn(`[OrganizerPaymentsService] Egress check failed during getChannel (non-fatal): ${err.message}`);
      egressStatus = {
        ready: false,
        expected_egress_ip: process.env.PAYOS_EXPECTED_EGRESS_IP || null,
        actual_outbound_ip: null,
        gateway_available: false,
        ip_verified: false,
        error_code: 'PAYOUT_EGRESS_UNAVAILABLE',
        message: 'Gateway IP đầu ra tạm thời không khả dụng.',
      };
    }
    const server_ip = egressStatus?.expected_egress_ip || egress?.egress_ip || process.env.PAYOS_EXPECTED_EGRESS_IP || null;
    return {
      ...(this.toPublicChannel(channel) || {}),
      server_ip,
      egress,
      egress_status: egressStatus,
      restrictions,
    };
  }

  _assertInboundLevel2Allowed(organizerId, existingChannel, data, restrictions) {
    if (!existingChannel || !restrictions?.inbound_identity_locked) return;

    if (data.client_id !== existingChannel.client_id) {
      throw new AppError(
        `Không thể thay đổi Client ID khi đang có sự kiện có phí chưa kết thúc hoặc giao dịch thanh toán/hoàn tiền tồn đọng. Bạn vẫn có thể xoay vòng API Key và Checksum Key cho cùng Client ID (${existingChannel.client_id}).`,
        409,
        'PAYMENT_SETTINGS_IDENTITY_LOCKED',
        { restrictions }
      );
    }

    const oldAcc = existingChannel.bank_account_number
      ? this._dec(existingChannel, 'bank_account_number', FIELD.BANK_ACCOUNT)
      : '';
    const newAcc = data.bank_account_number
      ? fieldCrypto.decrypt(data.bank_account_number, organizerId, FIELD.BANK_ACCOUNT, LEGACY)
      : '';

    const bankIdentityChanged =
      data.bank_name !== existingChannel.bank_name ||
      data.bank_account_holder !== existingChannel.bank_account_holder ||
      (newAcc && oldAcc && newAcc !== oldAcc);

    if (bankIdentityChanged) {
      throw new AppError(
        'Không thể thay đổi thông tin ngân hàng thụ hưởng khi đang có sự kiện có phí chưa kết thúc hoặc giao dịch thanh toán/hoàn tiền tồn đọng.',
        409,
        'PAYMENT_SETTINGS_BANK_LOCKED',
        { restrictions }
      );
    }
  }

  _prepareChannelData(organizer, existingChannel, rawPayload = {}) {
    const parsed = saveInboundChannelSchema.parse(rawPayload);
    const organizerId = organizer.id;

    const hasNewApiKey = Boolean(parsed.api_key && parsed.api_key.trim());
    const hasNewChecksumKey = Boolean(parsed.checksum_key && parsed.checksum_key.trim());
    const shouldUpdateCredentials = hasNewApiKey || hasNewChecksumKey;

    if (!existingChannel && (!hasNewApiKey || !hasNewChecksumKey)) {
      throw new AppError(
        'Vui lòng nhập đầy đủ API Key và Checksum Key khi thiết lập kênh thanh toán mới.',
        400,
        ErrorCodes.INVALID_INPUT
      );
    }

    if (shouldUpdateCredentials && (!hasNewApiKey || !hasNewChecksumKey)) {
      throw new AppError(
        'API Key và Checksum Key phải được nhập cùng nhau.',
        400,
        ErrorCodes.INVALID_INPUT
      );
    }

    const clientId = parsed.client_id.trim();
    const credentialsChanged =
      !existingChannel ||
      shouldUpdateCredentials ||
      existingChannel.client_id !== clientId;

    let encryptedBankAccount;
    const rawAccount = parsed.bank_account_number ? String(parsed.bank_account_number).trim() : '';
    const isMaskedOrEmpty = !rawAccount || rawAccount.includes('*') || rawAccount.includes('•');

    if (isMaskedOrEmpty && existingChannel?.bank_account_number) {
      if (fieldCrypto.isEncrypted(existingChannel.bank_account_number)) {
        encryptedBankAccount = existingChannel.bank_account_number;
      } else {
        const cleanExisting = String(existingChannel.bank_account_number).replace(/[\s.\-_]/g, '');
        encryptedBankAccount = fieldCrypto.encrypt(cleanExisting, organizerId, FIELD.BANK_ACCOUNT);
      }
    } else {
      const cleanAccount = rawAccount.replace(/[\s.\-_]/g, '');
      if (!/^[0-9A-Za-z]{4,30}$/.test(cleanAccount)) {
        throw new AppError('Số tài khoản ngân hàng không hợp lệ (4-30 ký tự chữ hoặc số).', 400, ErrorCodes.INVALID_INPUT);
      }
      encryptedBankAccount = fieldCrypto.encrypt(cleanAccount, organizerId, FIELD.BANK_ACCOUNT);
    }

    const plainApiKey = shouldUpdateCredentials
      ? parsed.api_key.trim()
      : this._dec(existingChannel, 'api_key_encrypted', FIELD.API_KEY);
    const plainChecksumKey = shouldUpdateCredentials
      ? parsed.checksum_key.trim()
      : this._dec(existingChannel, 'checksum_key_encrypted', FIELD.CHECKSUM_KEY);

    const resolvedBank = bankHelper.resolveBank(parsed.bank_name);
    const normalizedBankName = resolvedBank ? resolvedBank.shortName : parsed.bank_name.trim();
    const kycEval = evaluateBankKycMatch(organizer, parsed.bank_account_holder);
    const nextVersion = existingChannel
      ? (credentialsChanged ? Number(existingChannel.config_version || 1) + 1 : Number(existingChannel.config_version || 1))
      : 1;

    const data = {
      client_id: clientId,
      api_key_encrypted: shouldUpdateCredentials
        ? fieldCrypto.encrypt(plainApiKey, organizerId, FIELD.API_KEY)
        : existingChannel?.api_key_encrypted,
      checksum_key_encrypted: shouldUpdateCredentials
        ? fieldCrypto.encrypt(plainChecksumKey, organizerId, FIELD.CHECKSUM_KEY)
        : existingChannel?.checksum_key_encrypted,
      bank_name: normalizedBankName,
      bank_account_number: encryptedBankAccount,
      bank_account_holder: parsed.bank_account_holder.trim(),
      status: 'ACTIVE',
      config_version: nextVersion,
      ...kycEval,
    };

    return {
      data,
      credentialsChanged,
      bankChanged: Boolean(
        !existingChannel ||
        existingChannel.bank_name !== data.bank_name ||
        existingChannel.bank_account_holder !== data.bank_account_holder ||
        !isMaskedOrEmpty
      ),
      plainCredentials: {
        clientId,
        apiKey: plainApiKey,
        checksumKey: plainChecksumKey,
      },
    };
  }

  async _verifyPayosInboundCredentials({ clientId, apiKey, checksumKey }) {
    if (process.env.NODE_ENV === 'test' && process.env.PAYOS_VERIFY_LIVE_IN_TEST !== 'true') {
      if (!clientId || !apiKey || !checksumKey || String(apiKey).includes('INVALID')) {
        throw new AppError(
          'Client ID, API Key hoặc Checksum Key không chính xác.',
          400,
          ErrorCodes.PAYMENT_PROVIDER_ERROR
        );
      }
      return { verified: true, mock: true };
    }

    const baseUrl = getPayosBaseUrl();
    const headers = {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    };

    try {
      const checkRes = await axios.get(`${baseUrl}/v2/payment-requests/1`, {
        headers: { 'x-client-id': clientId, 'x-api-key': apiKey },
        timeout: 8000,
        validateStatus: () => true,
      });

      const checkJson = checkRes?.data || {};
      const checkDescLower = String(checkJson.desc || checkJson.message || '').toLowerCase();
      const checkCodeStr = String(checkJson.code ?? '');

      if (
        checkRes?.status === 401 ||
        checkRes?.status === 403 ||
        ['401', '403', '214', '215', '601'].includes(checkCodeStr) ||
        checkDescLower.includes('unauthorized') ||
        checkDescLower.includes('api key') ||
        checkDescLower.includes('client id') ||
        checkDescLower.includes('client_id')
      ) {
        throw new AppError(
          'Client ID hoặc API Key không chính xác. Vui lòng kiểm tra lại trên payOS.',
          400,
          ErrorCodes.PAYMENT_PROVIDER_ERROR
        );
      }

      const orderCode = Number(`9${Date.now().toString().slice(-8)}${Math.floor(10 + Math.random() * 89)}`);
      const baseReturnUrl = (process.env.CLIENT_URL || 'https://eventhub.vn').replace(/\/+$/, '');
      const body = {
        orderCode,
        amount: 2000,
        description: 'EventHub verify',
        returnUrl: `${baseReturnUrl}/organizer/settings/payment`,
        cancelUrl: `${baseReturnUrl}/organizer/settings/payment`,
        expiredAt: Math.floor(Date.now() / 1000) + 120,
      };
      body.signature = createSignature(
        {
          amount: body.amount,
          cancelUrl: body.cancelUrl,
          description: body.description,
          orderCode: body.orderCode,
          returnUrl: body.returnUrl,
        },
        checksumKey
      );

      const createRes = await axios.post(`${baseUrl}/v2/payment-requests`, body, {
        headers,
        timeout: 10000,
        validateStatus: () => true,
      });

      const createJson = createRes?.data || {};
      const createDesc = String(createJson.desc || createJson.message || '');
      const createDescLower = createDesc.toLowerCase();
      const createCodeStr = String(createJson.code ?? '');

      if (createRes?.status >= 200 && createRes?.status < 300 && createCodeStr === '00') {
        await axios.post(
          `${baseUrl}/v2/payment-requests/${orderCode}/cancel`,
          { cancellationReason: 'EventHub connection verification' },
          { headers, timeout: 5000, validateStatus: () => true }
        ).catch(() => {});
        return { verified: true };
      }

      if (
        ['20', '21'].includes(createCodeStr) ||
        createDescLower.includes('chữ ký') ||
        createDescLower.includes('signature') ||
        createDescLower.includes('thông tin truyền lên không đúng')
      ) {
        throw new AppError(
          'Checksum Key không chính xác (chữ ký PayOS không hợp lệ). Vui lòng kiểm tra lại Checksum Key.',
          400,
          ErrorCodes.PAYMENT_PROVIDER_ERROR
        );
      }

      if (
        createRes?.status === 401 ||
        createRes?.status === 403 ||
        ['401', '403', '214', '215', '601'].includes(createCodeStr) ||
        createDescLower.includes('unauthorized') ||
        createDescLower.includes('api key') ||
        createDescLower.includes('client id')
      ) {
        throw new AppError(
          'Client ID hoặc API Key không chính xác. Vui lòng kiểm tra lại trên payOS.',
          400,
          ErrorCodes.PAYMENT_PROVIDER_ERROR
        );
      }

      throw new AppError(
        `PayOS từ chối kết nối${createCodeStr ? ` (mã ${createCodeStr})` : ''}: ${createDesc || 'Vui lòng kiểm tra lại thông tin.'}`,
        400,
        ErrorCodes.PAYMENT_PROVIDER_ERROR
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        'Không thể kết nối tới máy chủ PayOS. Vui lòng kiểm tra kết nối mạng và thử lại.',
        400,
        ErrorCodes.PAYMENT_PROVIDER_ERROR
      );
    }
  }

  /**
   * Unified Validate -> OTP -> Verify -> Encrypt -> Version & Save -> Audit -> Security Alert
   * Never overwrites existing ACTIVE channel when verification fails.
   */
  async _saveAndVerifyInboundChannel(userId, payload, { sensitiveToken, reqMeta = {} }) {
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const organizerId = organizer.id;
    const existingChannel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);

    const { data, credentialsChanged, bankChanged, plainCredentials } = this._prepareChannelData(
      organizer,
      existingChannel,
      payload
    );

    // Pre-check Level 2 restrictions before consuming OTP or calling PayOS
    const preRestrictions = await evaluatePaymentSettingsRestrictions(organizerId);
    this._assertInboundLevel2Allowed(organizerId, existingChannel, data, preRestrictions);

    // Enforce Step-up OTP
    await sensitiveOtpService.consumeSensitiveToken({
      token: sensitiveToken,
      userId,
      organizerId,
      expectedScope: SensitiveScopes.PAYMENT_SETTINGS_WRITE,
    });

    // Verify BEFORE overwriting DB
    try {
      await this._verifyPayosInboundCredentials(plainCredentials);
    } catch (verifyErr) {
      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: existingChannel ? AuditActions.PAYMENT_CHANNEL_UPDATED : AuditActions.PAYMENT_CHANNEL_CREATED,
        paymentChannelId: existingChannel?.id || null,
        channelType: 'INBOUND',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'FAILURE',
        failureReason: verifyErr.message,
        beforeState: existingChannel ? this.toPublicChannel(existingChannel) : null,
        configVersion: existingChannel?.config_version || 1,
      });
      throw verifyErr;
    }

    const client = await db.getClient();
    let saved;
    try {
      await client.query('BEGIN');
      await acquireOrganizerPaymentConfigLock(client, organizerId);

      const lockedExisting = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId, client);
      const txRestrictions = await evaluatePaymentSettingsRestrictions(organizerId, client);
      this._assertInboundLevel2Allowed(organizerId, lockedExisting, data, txRestrictions);

      saved = await organizerPaymentsRepository.upsertChannel(organizerId, data, client);
      if (lockedExisting?.status === 'FROZEN' && lockedExisting?.payout_status === 'FROZEN') {
        const restorePayoutStatus = lockedExisting.payout_client_id ? 'ACTIVE' : 'SAME_AS_INBOUND';
        saved = await organizerPaymentsRepository.unfreezeChannel(organizerId, { restorePayoutStatus }, client);
      }

      await organizerPaymentsRepository.recordKeyVersion({
        paymentChannelId: saved.id,
        organizerId,
        channelType: 'INBOUND',
        version: Number(saved.config_version || 1),
        clientId: saved.client_id,
        apiKeyEncrypted: saved.api_key_encrypted,
        checksumKeyEncrypted: saved.checksum_key_encrypted,
      }, client);

      const action = !existingChannel
        ? AuditActions.PAYMENT_CHANNEL_CREATED
        : credentialsChanged
          ? AuditActions.PAYMENT_CREDENTIALS_ROTATED
          : AuditActions.PAYMENT_CHANNEL_UPDATED;

      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action,
        paymentChannelId: saved.id,
        channelType: 'INBOUND',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'SUCCESS',
        beforeState: existingChannel ? this.toPublicChannel(existingChannel) : null,
        afterState: this.toPublicChannel(saved),
        maskedChanges: {
          credentialsChanged,
          bankChanged,
          bank_name: saved.bank_name,
          bank_account_masked: fieldCrypto.maskTail(
            fieldCrypto.decrypt(saved.bank_account_number, organizerId, FIELD.BANK_ACCOUNT, LEGACY)
          ),
        },
        configVersion: Number(saved.config_version || 1),
        client,
      });

      if (bankChanged) {
        await paymentAuditService.record({
          actorId: userId,
          actorRole: reqMeta.actorRole || 'ORGANIZER',
          organizerId,
          action: AuditActions.BANK_ACCOUNT_UPDATED,
          paymentChannelId: saved.id,
          channelType: 'INBOUND',
          ipAddress: reqMeta.ipAddress,
          userAgent: reqMeta.userAgent,
          requestId: reqMeta.requestId,
          outcome: 'SUCCESS',
          afterState: {
            bank_name: saved.bank_name,
            bank_account_holder: saved.bank_account_holder,
            bank_kyc_match_status: saved.bank_kyc_match_status,
          },
          configVersion: Number(saved.config_version || 1),
          client,
        });
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const publicSaved = this.toPublicChannel(saved);
    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    await paymentAuditService.dispatchSecurityAlert({
      dedupeKey: `inbound-update:${saved.id}:v${saved.config_version}:${Date.now()}`,
      recipientUserId: userId,
      recipientEmail: verifiedEmail,
      changeTypeLabel: existingChannel ? 'Cài đặt Kênh thu payOS & Tài khoản ngân hàng' : 'Thiết lập Kênh thu payOS lần đầu',
      bankName: publicSaved.bank_name,
      bankAccountMasked: publicSaved.bank_account_masked,
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    return publicSaved;
  }

  async saveChannel(userId, payload, { sensitiveToken = null, reqMeta = {} } = {}) {
    return this._saveAndVerifyInboundChannel(userId, payload, { sensitiveToken, reqMeta });
  }

  async testConnection(userId, payload = null, { sensitiveToken = null, reqMeta = {} } = {}) {
    if (payload && Object.keys(payload).length > 0) {
      return this._saveAndVerifyInboundChannel(userId, payload, { sensitiveToken, reqMeta });
    }

    // Read-only test of existing stored channel (no mutation -> no OTP required)
    const organizerId = await this.getOrganizerId(userId);
    const existingChannel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
    if (!existingChannel) {
      throw new AppError('Kênh thanh toán chưa được cấu hình. Vui lòng lưu thông tin kết nối trước khi kiểm tra.', 400, ErrorCodes.INVALID_INPUT);
    }

    const apiKey = this._dec(existingChannel, 'api_key_encrypted', FIELD.API_KEY);
    const checksumKey = this._dec(existingChannel, 'checksum_key_encrypted', FIELD.CHECKSUM_KEY);
    await this._verifyPayosInboundCredentials({
      clientId: existingChannel.client_id,
      apiKey,
      checksumKey,
    });

    const updated = await organizerPaymentsRepository.updateChannelStatus(organizerId, 'ACTIVE');
    await paymentAuditService.record({
      actorId: userId,
      actorRole: reqMeta.actorRole || 'ORGANIZER',
      organizerId,
      action: AuditActions.PAYMENT_CHANNEL_VERIFIED,
      paymentChannelId: existingChannel.id,
      channelType: 'INBOUND',
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
      requestId: reqMeta.requestId,
      outcome: 'SUCCESS',
      configVersion: Number(existingChannel.config_version || 1),
    });
    return this.toPublicChannel(updated);
  }

  async _verifyPayosPayoutCredentials({ organizerId, clientId, apiKey, checksumKey }) {
    if (!clientId || !apiKey || !checksumKey) {
      throw new AppError('Thiếu Client ID, API Key hoặc Checksum Key cho Kênh chi.', 400, ErrorCodes.INVALID_INPUT);
    }

    const isMockAllowed =
      process.env.NODE_ENV === 'test' ||
      (process.env.NODE_ENV !== 'production' && process.env.PAYOS_MOCK_REFUND === 'true');

    if (isMockAllowed && process.env.PAYOS_VERIFY_LIVE_IN_TEST !== 'true') {
      if (String(apiKey).includes('INVALID') || String(checksumKey).includes('INVALID')) {
        throw new AppError('Thông tin xác thực kênh chi payOS không hợp lệ.', 400, ErrorCategories.INVALID_CREDENTIALS);
      }
      return {
        verified: true,
        mock: true,
        balance: null,
        verificationLevel: 'CREDENTIALS_AUTH_VERIFIED',
        message: 'Đã xác thực Client ID & API Key kênh chi (mô phỏng). Checksum Key sẽ được xác thực đầy đủ khi phát sinh chữ ký giao dịch.',
      };
    }

    await assertEgressIp();

    const baseUrl = getPayosBaseUrl();
    const axiosCfg = payoutAxiosConfig({ timeoutMs: 8000 });
    let balance = null;
    let verified = false;

    // Step 1: Try balance endpoint
    try {
      const balRes = await axios.get(`${baseUrl}/v1/payouts-account/balance`, {
        headers: { 'x-client-id': clientId, 'x-api-key': apiKey },
        validateStatus: () => true,
        ...axiosCfg,
        timeout: 5000,
      });
      const balJson = balRes.data || {};
      if (balRes.status === 200 && ['00', '0'].includes(String(balJson.code))) {
        verified = true;
        balance = balJson.data?.balance ?? null;
      } else if (String(balJson.code) === '601') {
        throw new AppError(
          'Tài khoản payOS của Ban tổ chức chưa kích hoạt dịch vụ Chi hộ (Payouts) (Lỗi 601).',
          400,
          ErrorCategories.INVALID_CREDENTIALS
        );
      } else {
        const classified = classifyPayosPayoutError({ httpStatus: balRes.status, body: balJson });
        if (classified.category === ErrorCategories.PAYOUT_IP_NOT_WHITELISTED) {
          await organizerEgressService.markPayosWhitelistStatus(organizerId, 'NOT_WHITELISTED', classified.providerCode);
          const expectedIp = await organizerEgressService.getRealPublicIp();
          throw new AppError(
            `${classified.message} IP tĩnh cố định của EventHub là "${expectedIp}". Vui lòng thêm vào IP Whitelist trên payOS.`,
            400,
            ErrorCategories.PAYOUT_IP_NOT_WHITELISTED
          );
        }
        if (classified.category === ErrorCategories.INVALID_CREDENTIALS) {
          throw new AppError(classified.message, 400, ErrorCategories.INVALID_CREDENTIALS);
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }

    // Step 2: Verify payout query endpoint (code 608 = payout id not found => auth & IP whitelist passed)
    if (!verified) {
      const verifyRes = await axios.get(`${baseUrl}/v1/payouts/EH_VERIFY`, {
        headers: { 'x-client-id': clientId, 'x-api-key': apiKey },
        validateStatus: () => true,
        ...axiosCfg,
      });
      const verifyJson = verifyRes.data || {};
      if (['608', '00', '0'].includes(String(verifyJson.code))) {
        verified = true;
      } else if (String(verifyJson.code) === '601') {
        throw new AppError(
          'Tài khoản payOS chưa bật quyền Chi hộ (Payouts) (Lỗi 601).',
          400,
          ErrorCategories.INVALID_CREDENTIALS
        );
      } else {
        const classified = classifyPayosPayoutError({ httpStatus: verifyRes.status, body: verifyJson });
        if (classified.category === ErrorCategories.PAYOUT_IP_NOT_WHITELISTED) {
          await organizerEgressService.markPayosWhitelistStatus(organizerId, 'NOT_WHITELISTED', classified.providerCode);
          const expectedIp = await organizerEgressService.getRealPublicIp();
          throw new AppError(
            `${classified.message} IP tĩnh cố định của EventHub là "${expectedIp}".`,
            400,
            ErrorCategories.PAYOUT_IP_NOT_WHITELISTED
          );
        }
        throw new AppError(classified.message, 400, classified.category);
      }
    }

    await organizerEgressService.markPayosWhitelistStatus(organizerId, 'WHITELISTED', null);
    await organizerEgressService.updateStatus(organizerId, 'ACTIVE');

    return {
      verified: true,
      balance,
      verificationLevel: 'CREDENTIALS_AUTH_VERIFIED',
      message: 'Đã xác thực Client ID, API Key và IP Whitelist kênh chi payOS. Lưu ý: Checksum Key chỉ được kiểm chứng đầy đủ khi có giao dịch chi thực tế (payOS không có API kiểm tra chữ ký không phát sinh lệnh chi).',
    };
  }

  /**
   * Validate -> OTP -> Verify Egress & PayOS -> Encrypt -> Version & Save -> Audit -> Alert
   * NEVER overwrites existing ACTIVE payout credentials before verifying!
   */
  async _saveAndVerifyPayoutChannel(userId, payload, { sensitiveToken, reqMeta = {} }) {
    const parsed = savePayoutChannelSchema.parse(payload || {});
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const organizerId = organizer.id;
    const existingChannel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);

    if (!existingChannel) {
      throw new AppError('Vui lòng hoàn tất cài đặt Kênh thu trước khi cấu hình Kênh chi.', 400, ErrorCodes.INVALID_INPUT);
    }

    const isFirstPayoutSetup =
      !existingChannel.payout_client_id &&
      existingChannel.payout_status !== 'ACTIVE' &&
      existingChannel.payout_status !== 'SAME_AS_INBOUND';

    const switchingMode =
      !isFirstPayoutSetup &&
      Boolean(parsed.use_inbound_for_payout) !== (existingChannel.payout_status === 'SAME_AS_INBOUND');
    const changingDedicatedClientId =
      !isFirstPayoutSetup &&
      !parsed.use_inbound_for_payout &&
      Boolean(existingChannel.payout_client_id) &&
      Boolean(parsed.payout_client_id) &&
      parsed.payout_client_id.trim() !== existingChannel.payout_client_id;

    const payoutIdentityChanged = switchingMode || changingDedicatedClientId;
    if (!isFirstPayoutSetup && payoutIdentityChanged) {
      const preRestrictions = await evaluatePaymentSettingsRestrictions(organizerId);
      if (preRestrictions.payout_identity_locked) {
        throw new AppError(
          'Không thể thay đổi danh tính Kênh chi hoặc chuyển đổi chế độ Kênh chi khi đang có nghĩa vụ hoàn tiền chưa hoàn tất. Bạn vẫn có thể cập nhật API Key và Checksum Key cho cùng Client ID Kênh chi.',
          409,
          'PAYOUT_SETTINGS_IDENTITY_LOCKED',
          { restrictions: preRestrictions }
        );
      }
    }

    await sensitiveOtpService.consumeSensitiveToken({
      token: sensitiveToken,
      userId,
      organizerId,
      expectedScope: SensitiveScopes.PAYOUT_SETTINGS_WRITE,
    });

    let candidateClientId;
    let candidateApiKey;
    let candidateChecksumKey;

    if (parsed.use_inbound_for_payout) {
      candidateClientId = existingChannel.client_id;
      candidateApiKey = this._dec(existingChannel, 'api_key_encrypted', FIELD.API_KEY);
      candidateChecksumKey = this._dec(existingChannel, 'checksum_key_encrypted', FIELD.CHECKSUM_KEY);
    } else {
      const hasNewApi = Boolean(parsed.payout_api_key && parsed.payout_api_key.trim());
      const hasNewCs = Boolean(parsed.payout_checksum_key && parsed.payout_checksum_key.trim());
      const hasExisting = Boolean(existingChannel.payout_client_id && existingChannel.payout_api_key_encrypted);

      if (!hasExisting && (!parsed.payout_client_id || !hasNewApi || !hasNewCs)) {
        throw new AppError('Vui lòng nhập đủ Client ID, API Key và Checksum Key cho Kênh chi.', 400, ErrorCodes.INVALID_INPUT);
      }
      if ((hasNewApi || hasNewCs) && (!hasNewApi || !hasNewCs)) {
        throw new AppError('API Key và Checksum Key của Kênh chi phải được nhập cùng nhau.', 400, ErrorCodes.INVALID_INPUT);
      }

      candidateClientId = parsed.payout_client_id ? parsed.payout_client_id.trim() : existingChannel.payout_client_id;
      candidateApiKey = hasNewApi
        ? parsed.payout_api_key.trim()
        : this._dec(existingChannel, 'payout_api_key_encrypted', FIELD.PAYOUT_API_KEY);
      candidateChecksumKey = hasNewCs
        ? parsed.payout_checksum_key.trim()
        : this._dec(existingChannel, 'payout_checksum_key_encrypted', FIELD.PAYOUT_CHECKSUM_KEY);
    }

    // Verify BEFORE saving/overwriting!
    let verifyResult;
    try {
      verifyResult = await this._verifyPayosPayoutCredentials({
        organizerId,
        clientId: candidateClientId,
        apiKey: candidateApiKey,
        checksumKey: candidateChecksumKey,
      });
    } catch (verifyErr) {
      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: existingChannel.payout_client_id ? AuditActions.PAYOUT_CHANNEL_UPDATED : AuditActions.PAYOUT_CHANNEL_CREATED,
        paymentChannelId: existingChannel.id,
        channelType: 'PAYOUT',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'FAILURE',
        failureReason: verifyErr.message,
        beforeState: this.toPublicChannel(existingChannel),
        configVersion: Number(existingChannel.payout_config_version || 1),
      });
      throw verifyErr;
    }

    const nextPayoutVersion = Number(existingChannel.payout_config_version || 1) + 1;
    const client = await db.getClient();
    let updated;
    try {
      await client.query('BEGIN');
      await acquireOrganizerPaymentConfigLock(client, organizerId);

      const lockedChannel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId, client);
      const lockedIsFirstSetup =
        !lockedChannel?.payout_client_id &&
        lockedChannel?.payout_status !== 'ACTIVE' &&
        lockedChannel?.payout_status !== 'SAME_AS_INBOUND';
      const lockedSwitchingMode =
        !lockedIsFirstSetup &&
        Boolean(parsed.use_inbound_for_payout) !== (lockedChannel?.payout_status === 'SAME_AS_INBOUND');
      const lockedChangingClientId =
        !lockedIsFirstSetup &&
        !parsed.use_inbound_for_payout &&
        Boolean(lockedChannel?.payout_client_id) &&
        Boolean(parsed.payout_client_id) &&
        parsed.payout_client_id.trim() !== lockedChannel.payout_client_id;

      if (!lockedIsFirstSetup && (lockedSwitchingMode || lockedChangingClientId)) {
        const txRestrictions = await evaluatePaymentSettingsRestrictions(organizerId, client);
        if (txRestrictions.payout_identity_locked) {
          throw new AppError(
            'Không thể thay đổi danh tính Kênh chi khi đang có nghĩa vụ hoàn tiền chưa hoàn tất.',
            409,
            'PAYOUT_SETTINGS_IDENTITY_LOCKED',
            { restrictions: txRestrictions }
          );
        }
      }

      if (parsed.use_inbound_for_payout) {
        updated = await organizerPaymentsRepository.clearPayoutCredentials(
          organizerId,
          nextPayoutVersion,
          verifyResult.verificationLevel,
          client
        );
      } else {
        updated = await organizerPaymentsRepository.updatePayoutChannel(
          organizerId,
          {
            payout_client_id: candidateClientId,
            payout_api_key_encrypted: fieldCrypto.encrypt(candidateApiKey, organizerId, FIELD.PAYOUT_API_KEY),
            payout_checksum_key_encrypted: fieldCrypto.encrypt(candidateChecksumKey, organizerId, FIELD.PAYOUT_CHECKSUM_KEY),
            payout_status: 'ACTIVE',
            payout_config_version: nextPayoutVersion,
            payout_verification_level: verifyResult.verificationLevel,
          },
          client
        );
      }

      await organizerPaymentsRepository.recordKeyVersion({
        paymentChannelId: updated.id,
        organizerId,
        channelType: 'PAYOUT',
        version: nextPayoutVersion,
        clientId: candidateClientId,
        apiKeyEncrypted: fieldCrypto.encrypt(candidateApiKey, organizerId, FIELD.PAYOUT_API_KEY),
        checksumKeyEncrypted: fieldCrypto.encrypt(candidateChecksumKey, organizerId, FIELD.PAYOUT_CHECKSUM_KEY),
      }, client);

      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: existingChannel.payout_client_id ? AuditActions.PAYOUT_CHANNEL_UPDATED : AuditActions.PAYOUT_CHANNEL_CREATED,
        paymentChannelId: updated.id,
        channelType: 'PAYOUT',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'SUCCESS',
        beforeState: this.toPublicChannel(existingChannel),
        afterState: this.toPublicChannel(updated),
        maskedChanges: {
          use_inbound_for_payout: Boolean(parsed.use_inbound_for_payout),
          payout_verification_level: verifyResult.verificationLevel,
        },
        configVersion: nextPayoutVersion,
        client,
      });

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const publicUpdated = this.toPublicChannel(updated);
    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    await paymentAuditService.dispatchSecurityAlert({
      dedupeKey: `payout-update:${updated.id}:v${nextPayoutVersion}:${Date.now()}`,
      recipientUserId: userId,
      recipientEmail: verifiedEmail,
      changeTypeLabel: 'Cài đặt Kênh chi (Payout) payOS',
      bankName: publicUpdated.bank_name,
      bankAccountMasked: publicUpdated.bank_account_masked,
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    return {
      ...publicUpdated,
      success: true,
      balance: verifyResult.balance ?? null,
      verificationLevel: verifyResult.verificationLevel,
      message: verifyResult.message,
    };
  }

  async savePayoutChannel(userId, payload, { sensitiveToken = null, reqMeta = {} } = {}) {
    return this._saveAndVerifyPayoutChannel(userId, payload, { sensitiveToken, reqMeta });
  }

  async testPayoutConnection(userId, payload = null, { sensitiveToken = null, reqMeta = {} } = {}) {
    if (payload && Object.keys(payload).length > 0) {
      return this._saveAndVerifyPayoutChannel(userId, payload, { sensitiveToken, reqMeta });
    }

    const organizerId = await this.getOrganizerId(userId);
    const channel = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
    if (!channel) {
      throw new AppError('Chưa cấu hình kênh thanh toán.', 400, ErrorCodes.INVALID_INPUT);
    }

    const isSameAsInbound =
      channel.payout_status === 'SAME_AS_INBOUND' ||
      (!channel.payout_client_id && !channel.payout_api_key_encrypted);

    const clientId = isSameAsInbound ? channel.client_id : channel.payout_client_id;
    const apiKey = this._dec(
      channel,
      isSameAsInbound ? 'api_key_encrypted' : 'payout_api_key_encrypted',
      isSameAsInbound ? FIELD.API_KEY : FIELD.PAYOUT_API_KEY
    );
    const checksumKey = this._dec(
      channel,
      isSameAsInbound ? 'checksum_key_encrypted' : 'payout_checksum_key_encrypted',
      isSameAsInbound ? FIELD.CHECKSUM_KEY : FIELD.PAYOUT_CHECKSUM_KEY
    );

    const verifyResult = await this._verifyPayosPayoutCredentials({
      organizerId,
      clientId,
      apiKey,
      checksumKey,
    });

    const nextStatus = isSameAsInbound ? 'SAME_AS_INBOUND' : 'ACTIVE';
    await organizerPaymentsRepository.updatePayoutStatus(organizerId, nextStatus, verifyResult.verificationLevel);
    await paymentAuditService.record({
      actorId: userId,
      actorRole: reqMeta.actorRole || 'ORGANIZER',
      organizerId,
      action: AuditActions.PAYOUT_CHANNEL_VERIFIED,
      paymentChannelId: channel.id,
      channelType: 'PAYOUT',
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
      requestId: reqMeta.requestId,
      outcome: 'SUCCESS',
      configVersion: Number(channel.payout_config_version || 1),
    });

    return {
      success: true,
      balance: verifyResult.balance ?? null,
      verificationLevel: verifyResult.verificationLevel,
      message: verifyResult.message,
    };
  }

  async disableChannel(userId, { sensitiveToken = null, reqMeta = {} } = {}) {
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const organizerId = organizer.id;
    const existing = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);
    if (!existing) {
      throw new AppError('Kênh thanh toán chưa được cấu hình.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const preRestrictions = await evaluatePaymentSettingsRestrictions(organizerId);
    if (!preRestrictions.disable_channel_allowed) {
      throw new AppError(
        'Không thể vô hiệu hóa kênh thanh toán khi đang có sự kiện có phí chưa kết thúc hoặc giao dịch thanh toán/hoàn tiền tồn đọng. Nếu nghi ngờ lộ khóa, vui lòng sử dụng "Tạm khóa khẩn cấp".',
        409,
        'PAYMENT_CHANNEL_DISABLE_BLOCKED',
        { restrictions: preRestrictions }
      );
    }

    await sensitiveOtpService.consumeSensitiveToken({
      token: sensitiveToken,
      userId,
      organizerId,
      expectedScope: SensitiveScopes.PAYMENT_CHANNEL_DISABLE,
    });

    const client = await db.getClient();
    let disabled;
    try {
      await client.query('BEGIN');
      await acquireOrganizerPaymentConfigLock(client, organizerId);

      const txRestrictions = await evaluatePaymentSettingsRestrictions(organizerId, client);
      if (!txRestrictions.disable_channel_allowed) {
        throw new AppError(
          'Không thể vô hiệu hóa kênh thanh toán khi đang có sự kiện có phí chưa kết thúc hoặc giao dịch thanh toán/hoàn tiền tồn đọng.',
          409,
          'PAYMENT_CHANNEL_DISABLE_BLOCKED',
          { restrictions: txRestrictions }
        );
      }

      disabled = await organizerPaymentsRepository.disableChannel(organizerId, client);
      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: AuditActions.PAYMENT_CHANNEL_DISABLED,
        paymentChannelId: disabled.id,
        channelType: 'INBOUND',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'SUCCESS',
        beforeState: this.toPublicChannel(existing),
        afterState: this.toPublicChannel(disabled),
        configVersion: Number(disabled.config_version || 1),
        client,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    await paymentAuditService.dispatchSecurityAlert({
      dedupeKey: `channel-disable:${disabled.id}:${Date.now()}`,
      recipientUserId: userId,
      recipientEmail: verifiedEmail,
      changeTypeLabel: 'Vô hiệu hóa Kênh thanh toán payOS',
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    return this.toPublicChannel(disabled);
  }

  /**
   * Emergency Freeze: halts NEW paid payment links & NEW auto payouts immediately when keys may be leaked,
   * while keeping existing key_version_history intact for webhook & reconciliation.
   */
  async freezeChannel(userId, payload = {}, { sensitiveToken = null, reqMeta = {} } = {}) {
    const parsed = freezeChannelSchema.parse(payload || {});
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const organizerId = organizer.id;
    const existing = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);

    if (!existing) {
      throw new AppError('Kênh thanh toán chưa được cấu hình.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (existing.status === 'DISABLED') {
      throw new AppError('Kênh thanh toán đã bị vô hiệu hóa.', 400, ErrorCodes.INVALID_INPUT);
    }
    if (existing.status === 'FROZEN') {
      return this.toPublicChannel(existing);
    }

    await sensitiveOtpService.consumeSensitiveToken({
      token: sensitiveToken,
      userId,
      organizerId,
      expectedScope: SensitiveScopes.PAYMENT_CHANNEL_FREEZE,
    });

    const client = await db.getClient();
    let frozen;
    try {
      await client.query('BEGIN');
      await acquireOrganizerPaymentConfigLock(client, organizerId);
      frozen = await organizerPaymentsRepository.freezeChannel(organizerId, client);
      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: AuditActions.PAYMENT_CHANNEL_FROZEN,
        paymentChannelId: frozen.id,
        channelType: 'INBOUND',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'SUCCESS',
        beforeState: this.toPublicChannel(existing),
        afterState: this.toPublicChannel(frozen),
        maskedChanges: { reason: parsed.reason || 'EMERGENCY_CREDENTIAL_FREEZE' },
        configVersion: Number(frozen.config_version || 1),
        client,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    await paymentAuditService.dispatchSecurityAlert({
      dedupeKey: `channel-freeze:${frozen.id}:${Date.now()}`,
      recipientUserId: userId,
      recipientEmail: verifiedEmail,
      changeTypeLabel: 'Tạm khóa khẩn cấp Kênh thanh toán payOS',
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    return this.toPublicChannel(frozen);
  }

  /**
   * Unfreeze channel after verifying stored inbound credentials against PayOS.
   */
  async unfreezeChannel(userId, { sensitiveToken = null, reqMeta = {} } = {}) {
    const { organizer, user } = await this._getOrganizerProfile(userId);
    const organizerId = organizer.id;
    const existing = await organizerPaymentsRepository.findChannelByOrganizerId(organizerId);

    if (!existing) {
      throw new AppError('Kênh thanh toán chưa được cấu hình.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (existing.status !== 'FROZEN') {
      throw new AppError('Kênh thanh toán hiện không ở trạng thái tạm khóa.', 400, ErrorCodes.INVALID_INPUT);
    }

    await sensitiveOtpService.consumeSensitiveToken({
      token: sensitiveToken,
      userId,
      organizerId,
      expectedScope: SensitiveScopes.PAYMENT_CHANNEL_FREEZE,
    });

    const plainCreds = {
      clientId: existing.client_id,
      apiKey: this._dec(existing, 'api_key_encrypted', FIELD.API_KEY),
      checksumKey: this._dec(existing, 'checksum_key_encrypted', FIELD.CHECKSUM_KEY),
    };
    await this._verifyPayosInboundCredentials(plainCreds);

    const restorePayoutStatus = existing.payout_client_id ? 'ACTIVE' : 'SAME_AS_INBOUND';
    const client = await db.getClient();
    let unfrozen;
    try {
      await client.query('BEGIN');
      await acquireOrganizerPaymentConfigLock(client, organizerId);
      unfrozen = await organizerPaymentsRepository.unfreezeChannel(organizerId, { restorePayoutStatus }, client);
      await paymentAuditService.record({
        actorId: userId,
        actorRole: reqMeta.actorRole || 'ORGANIZER',
        organizerId,
        action: AuditActions.PAYMENT_CHANNEL_UNFROZEN,
        paymentChannelId: unfrozen.id,
        channelType: 'INBOUND',
        ipAddress: reqMeta.ipAddress,
        userAgent: reqMeta.userAgent,
        requestId: reqMeta.requestId,
        outcome: 'SUCCESS',
        beforeState: this.toPublicChannel(existing),
        afterState: this.toPublicChannel(unfrozen),
        configVersion: Number(unfrozen.config_version || 1),
        client,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const verifiedEmail = user?.email_verified ? user.email : (organizer.business_email || user?.email);
    await paymentAuditService.dispatchSecurityAlert({
      dedupeKey: `channel-unfreeze:${unfrozen.id}:${Date.now()}`,
      recipientUserId: userId,
      recipientEmail: verifiedEmail,
      changeTypeLabel: 'Mở khóa Kênh thanh toán payOS',
      ipAddress: reqMeta.ipAddress,
      userAgent: reqMeta.userAgent,
    });

    return this.toPublicChannel(unfrozen);
  }
}

module.exports = new OrganizerPaymentsService();
module.exports.evaluateBankKycMatch = evaluateBankKycMatch;
module.exports.normalizePersonName = normalizePersonName;

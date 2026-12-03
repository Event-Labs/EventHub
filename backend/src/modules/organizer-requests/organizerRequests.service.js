const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const authRepository = require('../auth/auth.repository');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const { sendEmail } = require('../../infrastructure/email/email.service');
const { client: redisClient } = require('../../infrastructure/redis/redis.client');
const organizerEventsRepository = require('../organizer/organizerEvents.repository');
const organizerRequestsRepository = require('./organizerRequests.repository');
const notificationsService = require('../notifications/notifications.service');
const { escapeHtml } = require('../../core/security/htmlSanitizer');
const {
  decryptIdentityNumber,
  decryptKycOcrData,
} = require('../../core/security/piiCrypto');
const {
  unwrapPrivateDocumentUrl,
  signDocumentUrlForView,
} = require('../uploads/uploads.service');

const BUSINESS_EMAIL_VERIFY_PREFIX = 'organizer_business_email_verify:';
const ORGANIZER_PROFILE_ACCESS_KEY = 'organizer_profile_sensitive_access';
const SENSITIVE_REQUEST_FIELDS = [
  'tax_code',
  'legal_document_url',
  'business_license_url',
  'legal_representative_name',
  'legal_representative_position',
  'legal_representative_id_url',
  'authorization_letter_url',
  'individual_full_name',
  'individual_identity_number',
  'individual_id_front_url',
  'individual_id_back_url',
  'individual_selfie_url',
  'individual_tax_code',
  'kyc_ocr_data',
];

function redactSensitiveRequestFields(record) {
  if (!record) return record;
  const safe = { ...record };
  SENSITIVE_REQUEST_FIELDS.forEach((field) => {
    if (field in safe) safe[field] = null;
  });
  return safe;
}

function normalizePhone(phone) {
  if (!phone) return phone;
  if (phone.startsWith('+84')) {
    return `0${phone.slice(3)}`;
  }
  return phone;
}

function mapRequest(row) {
  if (!row) return null;

  return {
    id: row.id,
    user_id: row.user_id,
    request_type: row.request_type,
    organization_name: row.organization_name,
    organization_description: row.organization_description,
    business_email: row.business_email,
    business_email_verified: row.business_email_verified,
    business_email_verified_at: row.business_email_verified_at,
    business_phone: row.business_phone,
    organization_avatar_url: row.organization_avatar_url,
    tax_code: row.tax_code,
    legal_document_url: signDocumentUrlForView(row.legal_document_url),
    business_license_url: signDocumentUrlForView(row.business_license_url),
    legal_representative_name: row.legal_representative_name,
    legal_representative_position: row.legal_representative_position,
    legal_representative_id_url: signDocumentUrlForView(row.legal_representative_id_url),
    authorization_letter_url: signDocumentUrlForView(row.authorization_letter_url),
    individual_full_name: row.individual_full_name,
    individual_identity_number: row.individual_identity_number
      ? decryptIdentityNumber(row.individual_identity_number, [row.user_id, 'kyc'])
      : row.individual_identity_number,
    individual_id_front_url: signDocumentUrlForView(row.individual_id_front_url),
    individual_id_back_url: signDocumentUrlForView(row.individual_id_back_url),
    individual_selfie_url: signDocumentUrlForView(row.individual_selfie_url),
    individual_tax_code: row.individual_tax_code,
    kyc_ocr_data: row.kyc_ocr_data
      ? decryptKycOcrData(row.kyc_ocr_data, [row.user_id, 'kyc'])
      : row.kyc_ocr_data,
    terms_accepted: row.terms_accepted,
    terms_accepted_at: row.terms_accepted_at,
    request_action: row.request_action || 'APPLICATION',
    change_summary: row.change_summary,
    status: row.status,
    review_note: row.review_note,
    reviewed_by: row.reviewed_by,
    created_at: row.created_at,
    reviewed_at: row.reviewed_at,
    updated_at: row.updated_at,
    applicant: {
      full_name: row.applicant_full_name,
      email: row.applicant_email,
      phone: row.applicant_phone,
    },
    reviewer: row.reviewer_full_name
      ? { full_name: row.reviewer_full_name }
      : null,
  };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function generatePassword() {
  return crypto.randomBytes(9).toString('base64url');
}

function buildRequestInput(payload) {
  return {
    requestType: payload.request_type,
    organizationName: payload.organization_name,
    organizationDescription: payload.organization_description,
    businessEmail: payload.business_email?.trim() ? payload.business_email.trim().toLowerCase() : null,
    businessPhone: normalizePhone(payload.business_phone),
    organizationAvatarUrl: payload.organization_avatar_url?.trim() || null,
    taxCode: payload.tax_code?.trim() || null,
    legalDocumentUrl: unwrapPrivateDocumentUrl(payload.legal_document_url?.trim()) || null,
    businessLicenseUrl: unwrapPrivateDocumentUrl(payload.business_license_url?.trim()) || null,
    legalRepresentativeName: payload.legal_representative_name?.trim() || null,
    legalRepresentativePosition: payload.legal_representative_position?.trim() || null,
    legalRepresentativeIdUrl: unwrapPrivateDocumentUrl(payload.legal_representative_id_url?.trim()) || null,
    authorizationLetterUrl: unwrapPrivateDocumentUrl(payload.authorization_letter_url?.trim()) || null,
    individualFullName: payload.individual_full_name?.trim() || null,
    individualIdentityNumber: payload.individual_identity_number?.trim() || null,
    individualIdFrontUrl: unwrapPrivateDocumentUrl(payload.individual_id_front_url?.trim()) || null,
    individualIdBackUrl: unwrapPrivateDocumentUrl(payload.individual_id_back_url?.trim()) || null,
    individualSelfieUrl: unwrapPrivateDocumentUrl(payload.individual_selfie_url?.trim()) || null,
    individualTaxCode: payload.individual_tax_code?.trim() || null,
    kycOcrData: payload.kyc_ocr_data || null,
    termsAccepted: payload.terms_accepted,
  };
}

function firstNonEmpty(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null);
}

function cleanOptional(value, maxLength = 2000) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, maxLength) : null;
}

const PROFILE_UPDATE_FIELDS = {
  INDIVIDUAL: [
    ['individual_full_name', 'Họ tên pháp lý'],
    ['individual_identity_number', 'Số CCCD/Hộ chiếu'],
    ['individual_tax_code', 'Mã số thuế cá nhân'],
    ['individual_id_front_url', 'Ảnh CCCD mặt trước'],
    ['individual_id_back_url', 'Ảnh CCCD mặt sau'],
    ['individual_selfie_url', 'Ảnh chân dung/tự chụp'],
  ],
  ORGANIZATION: [
    ['legal_representative_name', 'Người đại diện pháp luật'],
    ['legal_representative_position', 'Chức vụ người đại diện'],
    ['tax_code', 'Mã số thuế'],
    ['legal_document_url', 'Giấy chứng nhận đăng ký doanh nghiệp'],
    ['business_license_url', 'Giấy phép kinh doanh đặc thù'],
    ['legal_representative_id_url', 'Giấy tờ tùy thân người đại diện'],
    ['authorization_letter_url', 'Giấy ủy quyền'],
  ],
};

class OrganizerRequestsService {
  async assertCanSubmit(userId) {
    const roles = await authRepository.findUserRoles(userId);
    if (roles.includes('ORGANIZER')) {
      throw new AppError(
        'You are already an organizer',
        400,
        ErrorCodes.ORGANIZER_REQUEST_ALREADY_ORGANIZER,
      );
    }

    const pendingIndividual = await organizerRequestsRepository.findPendingIndividualByUserId(userId);
    if (pendingIndividual) {
      throw new AppError(
        'You already have a pending individual organizer request',
        400,
        ErrorCodes.ORGANIZER_REQUEST_PENDING_EXISTS,
      );
    }
  }

  async submitRequest(userId, payload) {
    await this.assertCanSubmit(userId);

    if (payload.request_type === 'ORGANIZATION') {
      const conflict = await organizerRequestsRepository.findBusinessEmailConflict(
        payload.business_email,
      );
      if (conflict) {
        throw new AppError(
          'Organization email is already used by another account or pending request',
          400,
          ErrorCodes.RESOURCE_ALREADY_EXISTS,
        );
      }
    }

    const row = await organizerRequestsRepository.create({
      userId,
      ...buildRequestInput(payload),
    });

    const request = mapRequest(row);

    // Gửi thông báo cho toàn bộ Admin về yêu cầu đăng ký Organizer mới
    notificationsService.notifyAdmins({
      title: `Yêu cầu đăng ký Organizer mới: "${request.organization_name}"`,
      content: `Người dùng đã gửi hồ sơ đăng ký trở thành Nhà tổ chức (${request.request_type === 'ORGANIZATION' ? 'Doanh nghiệp' : 'Cá nhân'}). Vui lòng kiểm tra và xét duyệt.`,
      type: 'SYSTEM',
      metadata: {
        request_id: request.id,
        action_url: '/admin/organizer-requests',
      },
    }).catch((err) => logger.warn(`[NOTIFY_ADMIN_ORGANIZER_REQ_FAIL] ${err.message}`));

    // Gửi thông báo xác nhận cho người dùng
    notificationsService.notifyCustomer(userId, {
      title: 'Hồ sơ đăng ký Organizer đã được tiếp nhận',
      content: `Hồ sơ đăng ký cho "${request.organization_name}" đã được nộp thành công. Ban Quản trị EventHub sẽ xem xét và phản hồi sớm nhất.`,
      type: 'SYSTEM',
      metadata: {
        request_id: request.id,
        action_url: '/organizer-request',
      },
    }).catch((err) => logger.warn(`[NOTIFY_USER_ORGANIZER_REQ_FAIL] ${err.message}`));

    if (request.request_type === 'ORGANIZATION') {
      await this.sendBusinessEmailVerification(request);
    }

    return request;
  }

  async updateMyRequest(userId, requestId, payload) {
    const current = await this.getRequestById(requestId);
    if (current.user_id !== userId) {
      throw new AppError(
        'Organizer request not found',
        404,
        ErrorCodes.ORGANIZER_REQUEST_NOT_FOUND,
      );
    }

    if (current.status === 'APPROVED') {
      throw new AppError(
        'Approved organizer requests cannot be edited',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const input = buildRequestInput(payload);
    let businessEmailVerified = false;
    const nextBusinessEmail = input.businessEmail;

    if (payload.request_type === 'ORGANIZATION') {
      const conflict = await organizerRequestsRepository.findBusinessEmailConflict(
        nextBusinessEmail,
        requestId,
      );
      if (conflict) {
        throw new AppError(
          'Organization email is already used by another account or pending request',
          400,
          ErrorCodes.RESOURCE_ALREADY_EXISTS,
        );
      }

      businessEmailVerified =
        current.request_type === 'ORGANIZATION' &&
        current.business_email?.toLowerCase() === nextBusinessEmail &&
        current.business_email_verified;
    }

    const row = await organizerRequestsRepository.updateByIdForUser({
      requestId,
      userId,
      ...input,
      businessEmailVerified,
    });

    if (!row) {
      throw new AppError(
        'Organizer request not found or cannot be edited',
        404,
        ErrorCodes.ORGANIZER_REQUEST_NOT_FOUND,
      );
    }

    const request = mapRequest(row);

    if (request.request_type === 'ORGANIZATION' && !request.business_email_verified) {
      await this.sendBusinessEmailVerification(request);
    }

    return request;
  }

  async submitProfileUpdateRequest(userId, payload) {
    const rawOrganizer = await organizerEventsRepository.findOrganizerByUserId(userId);
    if (!rawOrganizer) {
      throw new AppError('Organizer profile not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const organizer = {
      ...rawOrganizer,
      individual_identity_number: rawOrganizer.individual_identity_number
        ? decryptIdentityNumber(rawOrganizer.individual_identity_number, [rawOrganizer.user_id, userId, 'kyc'])
        : rawOrganizer.individual_identity_number,
    };

    const pendingUpdate = await organizerRequestsRepository.findPendingProfileUpdateByUserId(userId);
    if (pendingUpdate) {
      throw new AppError(
        'You already have a pending organizer profile update request',
        400,
        ErrorCodes.ORGANIZER_REQUEST_PENDING_EXISTS,
      );
    }

    const rawHistory = await organizerEventsRepository.findProfileRequests(userId, organizer);
    const requestHistory = rawHistory.map((r) => ({
      ...r,
      individual_identity_number: r.individual_identity_number
        ? decryptIdentityNumber(r.individual_identity_number, [r.user_id, userId, 'kyc'])
        : r.individual_identity_number,
    }));
    const sourceRequest =
      [...requestHistory].reverse().find((request) => request.status === 'APPROVED') ||
      requestHistory[requestHistory.length - 1] ||
      {};
    const requestType = firstNonEmpty(payload.request_type, organizer.request_type, sourceRequest.request_type, 'INDIVIDUAL');
    const fields = PROFILE_UPDATE_FIELDS[requestType] || PROFILE_UPDATE_FIELDS.INDIVIDUAL;
    const nextValues = {};
    const changedLabels = [];

    fields.forEach(([field, label]) => {
      const rawCurrent = firstNonEmpty(organizer[field], sourceRequest[field], '');
      const current = field.endsWith('_url') ? unwrapPrivateDocumentUrl(rawCurrent) : rawCurrent;
      const rawIncoming = cleanOptional(payload[field], field.endsWith('_url') ? 2000 : 255);
      const incoming =
        rawIncoming !== undefined && field.endsWith('_url')
          ? unwrapPrivateDocumentUrl(rawIncoming)
          : rawIncoming;
      const next = incoming === undefined ? current || null : incoming;
      nextValues[field] = next;
      if (String(current || '').trim() !== String(next || '').trim()) {
        changedLabels.push(label);
      }
    });

    if (!changedLabels.length) {
      throw new AppError('No organizer verification fields changed', 400, ErrorCodes.INVALID_INPUT);
    }

    const row = await organizerRequestsRepository.create({
      userId,
      requestType,
      organizationName: firstNonEmpty(organizer.organization_name, sourceRequest.organization_name),
      organizationDescription: firstNonEmpty(organizer.description, sourceRequest.organization_description),
      businessEmail: firstNonEmpty(organizer.business_email, sourceRequest.business_email),
      businessEmailVerified: Boolean(firstDefined(sourceRequest.business_email_verified, true)),
      businessPhone: firstNonEmpty(organizer.business_phone, sourceRequest.business_phone),
      organizationAvatarUrl: firstNonEmpty(organizer.organization_avatar_url, sourceRequest.organization_avatar_url),
      taxCode: requestType === 'ORGANIZATION'
        ? nextValues.tax_code
        : firstNonEmpty(organizer.tax_code, sourceRequest.tax_code),
      legalDocumentUrl: nextValues.legal_document_url ?? firstNonEmpty(organizer.legal_document_url, sourceRequest.legal_document_url),
      businessLicenseUrl: nextValues.business_license_url ?? firstNonEmpty(organizer.business_license_url, sourceRequest.business_license_url),
      legalRepresentativeName: nextValues.legal_representative_name ?? firstNonEmpty(organizer.legal_representative_name, sourceRequest.legal_representative_name),
      legalRepresentativePosition: nextValues.legal_representative_position ?? firstNonEmpty(organizer.legal_representative_position, sourceRequest.legal_representative_position),
      legalRepresentativeIdUrl: nextValues.legal_representative_id_url ?? firstNonEmpty(organizer.legal_representative_id_url, sourceRequest.legal_representative_id_url),
      authorizationLetterUrl: nextValues.authorization_letter_url ?? firstNonEmpty(organizer.authorization_letter_url, sourceRequest.authorization_letter_url),
      individualFullName: nextValues.individual_full_name ?? firstNonEmpty(organizer.individual_full_name, sourceRequest.individual_full_name),
      individualIdentityNumber: nextValues.individual_identity_number ?? firstNonEmpty(organizer.individual_identity_number, sourceRequest.individual_identity_number),
      individualIdFrontUrl: nextValues.individual_id_front_url ?? firstNonEmpty(organizer.individual_id_front_url, sourceRequest.individual_id_front_url),
      individualIdBackUrl: nextValues.individual_id_back_url ?? firstNonEmpty(organizer.individual_id_back_url, sourceRequest.individual_id_back_url),
      individualSelfieUrl: nextValues.individual_selfie_url ?? firstNonEmpty(organizer.individual_selfie_url, sourceRequest.individual_selfie_url),
      individualTaxCode: nextValues.individual_tax_code ?? firstNonEmpty(organizer.individual_tax_code, sourceRequest.individual_tax_code),
      termsAccepted: Boolean(firstDefined(organizer.terms_accepted, sourceRequest.terms_accepted, true)),
      requestAction: 'PROFILE_UPDATE',
      changeSummary: changedLabels.join(', '),
    });

    // Gửi thông báo cho Admin về yêu cầu cập nhật hồ sơ KYC
    notificationsService.notifyAdmins({
      title: `Yêu cầu cập nhật hồ sơ Organizer: "${organizer.organization_name}"`,
      content: `Nhà tổ chức "${organizer.organization_name}" đã gửi yêu cầu cập nhật thông tin xác minh (${changedLabels.join(', ')}). Vui lòng kiểm tra và xét duyệt.`,
      type: 'SYSTEM',
      metadata: {
        request_id: row.id,
        action_url: '/admin/organizer-requests',
      },
    }).catch((err) => logger.warn(`[NOTIFY_ADMIN_ORGANIZER_UPDATE_REQ_FAIL] ${err.message}`));

    // Gửi thông báo xác nhận cho Organizer
    notificationsService.notifyOrganizer(userId, {
      title: 'Yêu cầu cập nhật hồ sơ đã được gửi',
      content: `Yêu cầu cập nhật thông tin cho "${organizer.organization_name}" đã được gửi tới Ban Quản Trị để xét duyệt.`,
      type: 'SYSTEM',
      metadata: {
        request_id: row.id,
        action_url: '/organizer/profile',
      },
    }).catch((err) => logger.warn(`[NOTIFY_ORGANIZER_UPDATE_REQ_FAIL] ${err.message}`));

    return mapRequest(row);
  }

  async sendBusinessEmailVerification(request) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const ttlSeconds = parseInt(process.env.EMAIL_VERIFY_EXPIRES_IN || '86400', 10);
    const verifyUrl = `${process.env.CLIENT_URL}/organizer-request/verify-email?token=${rawToken}`;

    await redisClient.setEx(
      `${BUSINESS_EMAIL_VERIFY_PREFIX}${tokenHash}`,
      ttlSeconds,
      JSON.stringify({ request_id: request.id }),
    );

    await sendEmail({
      email: request.business_email,
      subject: 'Xác nhận email tổ chức EventHub',
      message: `Vui lòng xác nhận email tổ chức bằng cách truy cập: ${verifyUrl}`,
      html: `
        <p>Xin chào ${escapeHtml(request.organization_name)},</p>
        <p>Vui lòng xác nhận email tổ chức để yêu cầu đăng ký Organizer có thể được admin xét duyệt.</p>
        <p><a href="${escapeHtml(verifyUrl)}">Xác nhận email tổ chức</a></p>
        <p>Liên kết này sẽ hết hạn sau ${Math.floor(ttlSeconds / 3600)} giờ.</p>
      `,
    });
  }

  async verifyBusinessEmail(token) {
    const tokenHash = hashToken(token);
    const key = `${BUSINESS_EMAIL_VERIFY_PREFIX}${tokenHash}`;
    const raw = await redisClient.get(key);

    if (!raw) {
      throw new AppError(
        'Invalid or expired verification token',
        400,
        ErrorCodes.AUTH_INVALID_TOKEN,
      );
    }

    const { request_id: requestId } = JSON.parse(raw);
    const updated = await organizerRequestsRepository.markBusinessEmailVerified(requestId);
    if (!updated) {
      throw new AppError(
        'Organizer request not found',
        404,
        ErrorCodes.ORGANIZER_REQUEST_NOT_FOUND,
      );
    }

    await redisClient.del(key);
  }

  async hasSensitiveProfileAccess(userId, accessToken) {
    if (!accessToken) return false;
    const access = await authRepository.getOtpChallenge(ORGANIZER_PROFILE_ACCESS_KEY, accessToken);
    if (!access || access.userId !== userId || new Date(access.expiresAt).getTime() <= Date.now()) {
      return false;
    }
    return true;
  }

  async getMyRequest(userId, sensitiveAccessToken = null) {
    const row = await organizerRequestsRepository.findLatestByUserId(userId);
    const mapped = mapRequest(row);
    if (!mapped) return null;

    const roles = await authRepository.findUserRoles(userId);
    const isOrganizer = roles.includes('ORGANIZER');
    if (mapped.status === 'APPROVED' || isOrganizer) {
      const unlocked = await this.hasSensitiveProfileAccess(userId, sensitiveAccessToken);
      if (!unlocked) {
        return redactSensitiveRequestFields(mapped);
      }
    }
    return mapped;
  }

  async getMyRequests(userId, sensitiveAccessToken = null) {
    const rows = await organizerRequestsRepository.findAllByUserId(userId);
    const mappedList = rows.map(mapRequest);
    if (!mappedList.length) return [];

    const roles = await authRepository.findUserRoles(userId);
    const isOrganizer = roles.includes('ORGANIZER');
    const unlocked = await this.hasSensitiveProfileAccess(userId, sensitiveAccessToken);

    return mappedList.map((item) => {
      if (!unlocked && (item.status === 'APPROVED' || isOrganizer)) {
        return redactSensitiveRequestFields(item);
      }
      return item;
    });
  }

  async listRequests(filters) {
    const rows = await organizerRequestsRepository.findAll(filters);
    return rows.map(mapRequest);
  }

  async getRequestById(id) {
    const row = await organizerRequestsRepository.findById(id);
    if (!row) {
      throw new AppError(
        'Organizer request not found',
        404,
        ErrorCodes.ORGANIZER_REQUEST_NOT_FOUND,
      );
    }
    return mapRequest(row);
  }

  async reviewRequest(requestId, adminId, payload) {
    let organizationPassword = null;
    let organizationPasswordHash = null;

    if (payload.status === 'APPROVED') {
      const request = await this.getRequestById(requestId);
      if (request.request_type === 'ORGANIZATION' && request.request_action !== 'PROFILE_UPDATE') {
        if (!request.business_email_verified) {
          throw new AppError(
            'Organization email must be verified before approval',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        organizationPassword = generatePassword();
        const salt = await bcrypt.genSalt(parseInt(process.env.BCRYPT_SALT_ROUNDS || '12', 10));
        organizationPasswordHash = await bcrypt.hash(organizationPassword, salt);
      }
    }

    const result = await organizerRequestsRepository.reviewRequest({
      requestId,
      status: payload.status,
      reviewNote: payload.review_note?.trim() || null,
      reviewedBy: adminId,
      organizationPasswordHash,
    });

    if (result.notFound) {
      throw new AppError(
        'Organizer request not found',
        404,
        ErrorCodes.ORGANIZER_REQUEST_NOT_FOUND,
      );
    }

    if (result.alreadyReviewed) {
      throw new AppError(
        'This organizer request has already been reviewed',
        400,
        ErrorCodes.ORGANIZER_REQUEST_ALREADY_REVIEWED,
      );
    }

    if (result.emailNotVerified) {
      throw new AppError(
        'Organization email must be verified before approval',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    if (result.businessEmailTaken) {
      throw new AppError(
        'Organization email is already used by another account',
        400,
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const reviewedRequest = await this.getRequestById(requestId);

    const applicantUserId = reviewedRequest.user_id;
    const applicantEmail = reviewedRequest.applicant?.email;
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';

    if (payload.status === 'APPROVED') {
      const safeOrgName = escapeHtml(reviewedRequest.organization_name);
      const safeApplicantName = escapeHtml(reviewedRequest.applicant?.full_name || reviewedRequest.organization_name);
      const safeLoginUrl = escapeHtml(`${clientUrl}/login`);

      if (
        reviewedRequest.request_type === 'ORGANIZATION' &&
        organizationPassword
      ) {
        if (applicantUserId) {
          await notificationsService.createAndDispatch({
            userId: applicantUserId,
            title: 'Hồ sơ Organizer đã được duyệt',
            content: `Hồ sơ đăng ký của tổ chức "${reviewedRequest.organization_name}" đã được phê duyệt. Thông tin tài khoản đã được gửi đến email ${reviewedRequest.business_email}.`,
            type: 'SYSTEM',
            targetRole: 'ORGANIZER',
            metadata: {
              action_url: '/organizer',
            },
          });
        }

        // Send account credentials email in background so approval & notification complete immediately.
        setImmediate(() => {
          sendEmail({
            email: reviewedRequest.business_email,
            subject: 'Tài khoản Organizer EventHub đã được cấp',
            message:
              `Yêu cầu Organizer của bạn đã được duyệt.\n` +
              `Email đăng nhập: ${reviewedRequest.business_email}\n` +
              `Mật khẩu tạm thời: ${organizationPassword}\n` +
              `Vui lòng đăng nhập và đổi mật khẩu sớm nhất có thể.`,
            html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1e293b; line-height: 1.6;">
              <h2 style="color: #0284c7;">🎉 Tài khoản Organizer của bạn đã sẵn sàng</h2>
              <p>Xin chào <strong>${safeOrgName}</strong>,</p>
              <p>Hồ sơ đăng ký tổ chức sự kiện của bạn đã được Ban quản trị EventHub phê duyệt thành công.</p>
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; padding: 16px; border-radius: 8px; margin: 16px 0;">
                <p style="margin: 0 0 8px 0;"><strong>Email đăng nhập:</strong> ${escapeHtml(reviewedRequest.business_email)}</p>
                <p style="margin: 0;"><strong>Mật khẩu tạm thời:</strong> <code style="background: #e2e8f0; padding: 2px 6px; border-radius: 4px; font-size: 14px;">${escapeHtml(organizationPassword)}</code></p>
              </div>
              <p>Vui lòng đăng nhập vào hệ thống và đổi mật khẩu sớm nhất có thể:</p>
              <p style="margin-top: 24px;">
                <a href="${safeLoginUrl}" style="background: linear-gradient(135deg, #C99A47, #E6C17A); color: #0D1B2A; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Đăng nhập Organizer</a>
              </p>
              <p style="margin-top: 30px; font-size: 13px; color: #64748b;">Trân trọng,<br />Đội ngũ EventHub</p>
            </div>
          `,
          }).catch((err) => logger.warn(`[ORGANIZER_ACCOUNT_EMAIL_FAIL] ${err.message}`));
        });
      } else {
        // Individual organizer approval
        if (applicantUserId) {
          await notificationsService.createAndDispatch(
            {
              userId: applicantUserId,
              title: 'Hồ sơ Organizer đã được duyệt',
              content: `Chúc mừng! Hồ sơ đăng ký Organizer của bạn cho "${reviewedRequest.organization_name}" đã được phê duyệt. Bạn có thể đăng xuất và đăng nhập lại để bắt đầu tạo sự kiện.`,
              type: 'SYSTEM',
              targetRole: 'ORGANIZER',
              metadata: {
                action_url: '/organizer',
              },
            },
            applicantEmail
              ? {
                  email: applicantEmail,
                  subject: '[EventHub] Chúc mừng! Hồ sơ Organizer của bạn đã được phê duyệt',
                  message: `Xin chào ${reviewedRequest.applicant?.full_name || reviewedRequest.organization_name},\n\nHồ sơ đăng ký Organizer của bạn cho "${reviewedRequest.organization_name}" đã được phê duyệt thành công.\n\nVui lòng đăng xuất và đăng nhập lại để truy cập vào bảng điều khiển Organizer.`,
                  html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1e293b; line-height: 1.6;">
                      <h2 style="color: #0284c7;">🎉 Chúc mừng bạn đã trở thành Organizer!</h2>
                      <p>Xin chào <strong>${safeApplicantName}</strong>,</p>
                      <p>Hồ sơ đăng ký trở thành Nhà tổ chức sự kiện cho <strong>"${safeOrgName}"</strong> đã được Ban quản trị EventHub phê duyệt thành công.</p>
                      <p>Tài khoản của bạn đã được cấp quyền Nhà tổ chức. Vui lòng đăng xuất và đăng nhập lại để truy cập vào hệ thống quản lý sự kiện.</p>
                      <p style="margin-top: 24px;">
                        <a href="${safeLoginUrl}" style="background: linear-gradient(135deg, #C99A47, #E6C17A); color: #0D1B2A; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Đăng nhập EventHub</a>
                      </p>
                      <p style="margin-top: 30px; font-size: 13px; color: #64748b;">Trân trọng,<br />Đội ngũ EventHub</p>
                    </div>
                  `,
                }
              : {},
          );
        }
      }
    } else if (payload.status === 'REJECTED') {
      const recipientEmail = applicantEmail || reviewedRequest.business_email;
      const note = reviewedRequest.review_note?.trim();
      const formattedNote = note ? (note.endsWith('.') ? note : `${note}.`) : '';
      const safeOrgName = escapeHtml(reviewedRequest.organization_name);
      const safeApplicantName = escapeHtml(reviewedRequest.applicant?.full_name || reviewedRequest.organization_name);
      const safeEditUrl = escapeHtml(`${clientUrl}/organizer-request?mode=edit`);

      if (applicantUserId) {
        await notificationsService.createAndDispatch(
          {
            userId: applicantUserId,
            title: 'Hồ sơ Organizer chưa được duyệt',
            content: `Rất tiếc, hồ sơ đăng ký Organizer của bạn cho "${reviewedRequest.organization_name}" chưa được phê duyệt.${formattedNote ? `\nLý do: ${formattedNote}` : ''}\nBạn có thể cập nhật thông tin và gửi lại yêu cầu.`,
            type: 'SYSTEM',
            targetRole: 'CUSTOMER',
            metadata: {
              action_url: '/organizer-request?mode=edit',
            },
          },
          recipientEmail
            ? {
                email: recipientEmail,
                subject: '[EventHub] Thông báo về yêu cầu đăng ký Organizer của bạn',
                message: `Xin chào ${reviewedRequest.applicant?.full_name || reviewedRequest.organization_name},\n\nHồ sơ đăng ký Organizer của bạn cho "${reviewedRequest.organization_name}" chưa được duyệt.${formattedNote ? `\nLý do: ${formattedNote}` : ''}\n\nBạn có thể kiểm tra và cập nhật lại hồ sơ tại ${clientUrl}/organizer-request?mode=edit.`,
                html: `
                  <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1e293b; line-height: 1.6;">
                    <h2 style="color: #e11d48;">Thông báo về hồ sơ đăng ký Organizer</h2>
                    <p>Xin chào <strong>${safeApplicantName}</strong>,</p>
                    <p>Ban quản trị EventHub đã xem xét hồ sơ đăng ký Organizer của bạn cho <strong>"${safeOrgName}"</strong>.</p>
                    <p>Rất tiếc, hồ sơ của bạn chưa đủ điều kiện phê duyệt tại thời điểm này.</p>
                    ${reviewedRequest.review_note ? `
                      <div style="background-color: #fef2f2; border-left: 4px solid #ef4444; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
                        <strong style="color: #991b1b;">Lý do xem xét lại:</strong>
                        <p style="margin: 4px 0 0 0; color: #7f1d1d;">${escapeHtml(reviewedRequest.review_note)}</p>
                      </div>
                    ` : ''}
                    <p>Bạn có thể kiểm tra lại thông tin, cập nhật và gửi lại yêu cầu xét duyệt bất cứ lúc nào:</p>
                    <p style="margin-top: 24px;">
                      <a href="${safeEditUrl}" style="background-color: #0284c7; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Cập nhật lại hồ sơ</a>
                    </p>
                    <p style="margin-top: 30px; font-size: 13px; color: #64748b;">Trân trọng,<br />Đội ngũ EventHub</p>
                  </div>
                `,
              }
            : {},
        );
      }
    }

    return reviewedRequest;
  }
}

module.exports = new OrganizerRequestsService();

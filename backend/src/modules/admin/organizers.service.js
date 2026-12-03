const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const fieldCrypto = require('../../core/security/fieldCrypto');
const {
  decryptIdentityNumber,
  decryptKycOcrData,
} = require('../../core/security/piiCrypto');
const { signDocumentUrlForView } = require('../uploads/uploads.service');
const authRepository = require('../auth/auth.repository');
const organizersRepository = require('./organizers.repository');

function mapMoney(value) {
  return Number(value || 0);
}

function signKycDocs(row) {
  if (!row) return row;
  return {
    ...row,
    legal_document_url: signDocumentUrlForView(row.legal_document_url),
    business_license_url: signDocumentUrlForView(row.business_license_url),
    legal_representative_id_url: signDocumentUrlForView(row.legal_representative_id_url),
    authorization_letter_url: signDocumentUrlForView(row.authorization_letter_url),
    individual_id_front_url: signDocumentUrlForView(row.individual_id_front_url),
    individual_id_back_url: signDocumentUrlForView(row.individual_id_back_url),
    individual_selfie_url: signDocumentUrlForView(row.individual_selfie_url),
  };
}

function mapOrganizer(row) {
  if (!row) return null;

  return signKycDocs({
    ...row,
    individual_identity_number: row.individual_identity_number
      ? decryptIdentityNumber(row.individual_identity_number, [row.user_id, 'kyc'])
      : row.individual_identity_number,
    kyc_ocr_data: row.kyc_ocr_data
      ? decryptKycOcrData(row.kyc_ocr_data, [row.user_id, 'kyc'])
      : row.kyc_ocr_data,
    gross_revenue: mapMoney(row.gross_revenue),
    total_discount: mapMoney(row.total_discount),
    plan_price: row.plan_price !== null && row.plan_price !== undefined ? mapMoney(row.plan_price) : null,
  });
}

class AdminOrganizersService {
  async listOrganizers(filters) {
    const result = await organizersRepository.findAll(filters);
    return {
      ...result,
      organizers: result.organizers.map(mapOrganizer),
    };
  }

  async getOrganizerDetails(id) {
    const organizer = await organizersRepository.findById(id);
    if (!organizer) {
      throw new AppError('Không tìm thấy organizer.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const [events, subscriptionHistory, requestHistory, paymentChannels] = await Promise.all([
      organizersRepository.findEvents(id),
      organizersRepository.findSubscriptionHistory(id),
      organizersRepository.findRequestHistory(organizer.user_id),
      organizersRepository.findPaymentChannels(id),
    ]);

    return {
      organizer: mapOrganizer(organizer),
      events: events.map((event) => ({
        ...event,
        gross_revenue: mapMoney(event.gross_revenue),
      })),
      recent_events: events.slice(0, 5),
      subscription_history: subscriptionHistory.map((item) => ({
        ...item,
        plan_price: item.plan_price !== null && item.plan_price !== undefined ? mapMoney(item.plan_price) : null,
      })),
      request_history: requestHistory.map((r) =>
        signKycDocs({
          ...r,
          individual_identity_number: r.individual_identity_number
            ? decryptIdentityNumber(r.individual_identity_number, [r.user_id, organizer.user_id, 'kyc'])
            : r.individual_identity_number,
          kyc_ocr_data: r.kyc_ocr_data
            ? decryptKycOcrData(r.kyc_ocr_data, [r.user_id, organizer.user_id, 'kyc'])
            : r.kyc_ocr_data,
        }),
      ),
      payment_channels: paymentChannels.map((channel) => {
        let masked = '****';
        if (channel.bank_account_number) {
          try {
            const dec = fieldCrypto.decrypt(channel.bank_account_number, id, 'bank_account_number', { allowLegacy: true });
            masked = fieldCrypto.maskTail(dec);
          } catch {
            masked = fieldCrypto.maskTail(channel.bank_account_number);
          }
        }
        return {
          ...channel,
          bank_account_number: masked,
        };
      }),
    };
  }

  async updateOrganizerStatus(id, status) {
    const organizer = await organizersRepository.findById(id);
    if (!organizer) {
      throw new AppError('Không tìm thấy organizer.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (organizer.status === status) {
      return this.getOrganizerDetails(id);
    }

    const updated = await organizersRepository.updateStatus(id, status);
    if (!updated) {
      throw new AppError('Không thể cập nhật trạng thái organizer.', 400, ErrorCodes.VALIDATION_ERROR);
    }

    if (status !== 'ACTIVE') {
      await authRepository.revokeAllUserSessions(updated.user_id);
    }

    return this.getOrganizerDetails(id);
  }
}

module.exports = new AdminOrganizersService();

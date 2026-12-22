'use strict';
const { z } = require('zod');
const bankHelper = require('../../common/utils/bankHelper');

const INTERMEDIARY_BANK_CODES = new Set(['VTLMONEY', 'VNPTMONEY']);
const secretRegex = /^[\w-]{16,200}$/;

const saveInboundChannelSchema = z.object({
  client_id: z.string({ required_error: 'Vui lòng nhập Client ID' }).trim().min(4, 'Client ID không hợp lệ').max(200),
  api_key: z.string().trim().optional().refine((v) => !v || secretRegex.test(v), {
    message: 'API Key phải gồm 16–200 ký tự chữ, số, dấu gạch ngang hoặc gạch dưới',
  }),
  checksum_key: z.string().trim().optional().refine((v) => !v || secretRegex.test(v), {
    message: 'Checksum Key phải gồm 16–200 ký tự chữ, số, dấu gạch ngang hoặc gạch dưới',
  }),
  bank_name: z.string({ required_error: 'Vui lòng chọn ngân hàng' }).trim().min(2).max(120).refine((v) => {
    const resolved = bankHelper.resolveBank(v);
    if (!resolved) return false;
    return !INTERMEDIARY_BANK_CODES.has(resolved.code);
  }, { message: 'Ngân hàng không được hỗ trợ hoặc là ví điện tử trung gian' }),
  bank_account_number: z.string().trim().max(40).optional(),
  bank_account_holder: z.string({ required_error: 'Vui lòng nhập tên chủ tài khoản' }).trim().min(2, 'Tên chủ tài khoản quá ngắn').max(200),
});

const savePayoutChannelSchema = z.object({
  use_inbound_for_payout: z.boolean().optional().default(false),
  payout_client_id: z.string().trim().optional(),
  payout_api_key: z.string().trim().optional().refine((v) => !v || secretRegex.test(v), {
    message: 'API Key Kênh chi phải gồm 16–200 ký tự chữ, số, dấu gạch ngang hoặc gạch dưới',
  }),
  payout_checksum_key: z.string().trim().optional().refine((v) => !v || secretRegex.test(v), {
    message: 'Checksum Key Kênh chi phải gồm 16–200 ký tự chữ, số, dấu gạch ngang hoặc gạch dưới',
  }),
});

const startSensitiveOtpSchema = z.object({
  scope: z.enum(['PAYMENT_SETTINGS_WRITE', 'PAYOUT_SETTINGS_WRITE', 'PAYMENT_CHANNEL_DISABLE', 'PAYMENT_CHANNEL_FREEZE']).default('PAYMENT_SETTINGS_WRITE'),
});

const verifySensitiveOtpSchema = z.object({
  challengeId: z.string().trim().min(10),
  otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP phải gồm đúng 6 chữ số'),
  scope: z.enum(['PAYMENT_SETTINGS_WRITE', 'PAYOUT_SETTINGS_WRITE', 'PAYMENT_CHANNEL_DISABLE', 'PAYMENT_CHANNEL_FREEZE']).default('PAYMENT_SETTINGS_WRITE'),
});

const freezeChannelSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

module.exports = {
  saveInboundChannelSchema,
  savePayoutChannelSchema,
  startSensitiveOtpSchema,
  verifySensitiveOtpSchema,
  freezeChannelSchema,
};

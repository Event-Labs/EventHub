jest.mock('axios', () => ({
  post: jest.fn(),
  get: jest.fn(),
}));

jest.mock('../egress/organizerEgress.service', () => ({
  ensureEgressGateway: jest.fn().mockResolvedValue({}),
  verifyGatewayReady: jest.fn().mockResolvedValue({ ready: true }),
}));

jest.mock('../organizer-payments/organizerPayments.service', () => ({
  getDecryptedCredentials: jest.fn().mockResolvedValue({
    clientId: 'client-1',
    apiKey: 'api-key-1',
    checksumKey: 'checksum-1',
    payout: { isSameAsInbound: true },
  }),
}));

const axios = require('axios');
const { extractDirectPayerBankInfo, isIntermediaryPayerAccount } = require('./refundAccountHelper');
const payosRefundService = require('./payosRefund.service');

describe('refundAccountHelper & payosRefund intermediary guard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects ZaloPay pooled corporate account 0721100912006 with null counterAccountName', () => {
    const zaloPayPaymentOrder = {
      organizer_id: 'org-1',
      payer_bank_id: '970422',
      payer_account_name: null,
      raw_payload: {
        data: {
          transactions: [
            {
              counterAccountBankId: '970422',
              counterAccountNumber: '0721100912006',
              counterAccountName: null,
              description: 'Qaoctg6332 CASSO8778 4 ZCU19K3Xz2lNARSakPwy1wUB O5CH7L92PLLE-EH ORD17963111875489B72',
            },
          ],
        },
      },
    };

    const info = extractDirectPayerBankInfo(zaloPayPaymentOrder);
    expect(info.isIntermediary).toBe(true);
    expect(info.accountNumber).toBeNull();
    expect(info.bankName).toBeNull();
  });

  it('detects e-wallet company names as intermediary', () => {
    expect(
      isIntermediaryPayerAccount({
        accountNumber: '123456789',
        accountHolder: 'CONG TY CP ZION ZALOPAY',
      }),
    ).toBe(true);
    expect(
      isIntermediaryPayerAccount({
        accountNumber: '987654321',
        accountHolder: 'VI DIEN TU MOMO',
      }),
    ).toBe(true);
  });

  it('allows verified personal bank transfers with account holder name', () => {
    const bankPaymentOrder = {
      organizer_id: 'org-1',
      payer_bank_id: '970422',
      payer_account_name: 'NGUYEN THI ANH THU',
      raw_payload: {
        data: {
          transactions: [
            {
              counterAccountBankId: '970422',
              counterAccountNumber: '2911000123579',
              counterAccountName: 'NGUYEN THI ANH THU',
            },
          ],
        },
      },
    };

    const info = extractDirectPayerBankInfo(bankPaymentOrder);
    expect(info.isIntermediary).toBe(false);
    expect(info.accountNumber).toBe('2911000123579');
    expect(info.bankName).toBe('MB Bank');
    expect(info.accountHolder).toBe('NGUYEN THI ANH THU');
  });

  it('blocks payosRefundService.processRefund from sending payout to ZaloPay intermediary account', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const result = await payosRefundService.processRefund({
        refundRequest: {
          id: 'refund-1',
          organizer_id: 'org-1',
          bank_name: 'MB Bank',
          bank_account_number: '0721100912006',
          bank_account_name: null,
          refund_destination_source: 'PAYER_ACCOUNT',
          refund_amount: 100000,
        },
        paymentOrder: {
          order_id: 'ord-1',
          provider_order_code: 1796311187797771,
          organizer_id: 'org-1',
          payer_bank_id: '970422',
          payer_account_name: null,
        },
        channel: { organizer_id: 'org-1' },
        amount: 100000,
      });

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('EWALLET_INTERMEDIARY_BLOCKED');
      expect(axios.post).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});

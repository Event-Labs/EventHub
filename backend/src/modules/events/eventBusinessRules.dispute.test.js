jest.mock('../../infrastructure/database/db.client', () => ({
  query: jest.fn(),
}));

jest.mock('../notifications/notifications.service', () => ({
  createAndDispatch: jest.fn().mockResolvedValue({}),
}));

jest.mock('../orders/orders.repository', () => ({}));

const db = require('../../infrastructure/database/db.client');
const eventBusinessRulesService = require('./eventBusinessRules.service');

describe('eventBusinessRulesService.disputeRefund & confirmReceivedRefund', () => {
  const userId = 'cust-1';
  const refundId = 'refund-1';

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(eventBusinessRulesService, 'resolveOrganizerUserId').mockResolvedValue('org-user-1');
  });

  it('allows customer to submit dispute on a REFUNDED request', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [
          {
            id: refundId,
            customer_id: userId,
            organizer_id: 'org-1',
            event_id: 'evt-1',
            order_code: 'ORD-001',
            status: 'REFUNDED',
            disputed: false,
            auto_closed_at: null,
            audit_trail: [],
            bank_account_number: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: refundId,
            status: 'PROCESSING',
            disputed: true,
            dispute_reason: 'Sai tài khoản chuyển khoản',
            bank_account_number: null,
          },
        ],
      });

    const result = await eventBusinessRulesService.disputeRefund(userId, refundId, {
      reason: 'Sai tài khoản chuyển khoản',
    });

    expect(result.status).toBe('PROCESSING');
    expect(result.disputed).toBe(true);
    expect(result.dispute_reason).toBe('Sai tài khoản chuyển khoản');
  });

  it('rejects dispute if refund was already auto-closed or customer confirmed receipt', async () => {
    db.query.mockResolvedValueOnce({
      rows: [
        {
          id: refundId,
          customer_id: userId,
          status: 'REFUNDED',
          auto_closed_at: new Date().toISOString(),
          audit_trail: [],
        },
      ],
    });

    await expect(
      eventBusinessRulesService.disputeRefund(userId, refundId, { reason: 'Chưa nhận được' }),
    ).rejects.toMatchObject({ statusCode: 400 });

    db.query.mockResolvedValueOnce({
      rows: [
        {
          id: refundId,
          customer_id: userId,
          status: 'REFUNDED',
          auto_closed_at: null,
          audit_trail: [{ action: 'CONFIRM_REFUND_RECEIVED' }],
        },
      ],
    });

    await expect(
      eventBusinessRulesService.disputeRefund(userId, refundId, { reason: 'Chưa nhận được' }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('allows customer to confirm receipt on a REFUNDED request', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [
          {
            id: refundId,
            customer_id: userId,
            organizer_id: 'org-1',
            event_id: 'evt-1',
            order_id: 'ord-1',
            ticket_id: 'tkt-1',
            order_code: 'ORD-001',
            refund_amount: 100000,
            status: 'REFUNDED',
            audit_trail: [],
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ id: refundId, status: 'REFUNDED', disputed: false, bank_account_number: null }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await eventBusinessRulesService.confirmReceivedRefund(userId, refundId);
    expect(result.status).toBe('REFUNDED');
    expect(result.disputed).toBe(false);
  });

  it('returns idempotently when customer already confirmed receipt', async () => {
    const existing = {
      id: refundId,
      customer_id: userId,
      status: 'REFUNDED',
      auto_closed_at: null,
      audit_trail: [{ action: 'CONFIRM_REFUND_RECEIVED' }],
    };
    db.query.mockResolvedValueOnce({ rows: [existing] });

    const result = await eventBusinessRulesService.confirmReceivedRefund(userId, refundId);
    expect(result).toEqual(existing);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});

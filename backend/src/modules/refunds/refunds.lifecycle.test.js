jest.mock('../../infrastructure/database/db.client', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
}));

jest.mock('../notifications/notifications.service', () => ({
  createAndDispatch: jest.fn().mockResolvedValue({}),
  notifyOrganizer: jest.fn().mockResolvedValue({}),
  notifyAdmins: jest.fn().mockResolvedValue({}),
  notifyCustomer: jest.fn().mockResolvedValue({}),
}));

jest.mock('../organizer-payments/organizerPayments.service', () => ({
  getDecryptedCredentials: jest.fn(),
}));

const db = require('../../infrastructure/database/db.client');
const payoutAttempts = require('./refundPayoutAttempts.repository');
const refundsService = require('./refunds.service');
const refundsRepository = require('./refunds.repository');
const ordersRepository = require('../orders/orders.repository');
const payosRefundService = require('./payosRefund.service');
const refundRuleEngine = require('./refundRuleEngine');
const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
const ticketsRepository = require('../tickets/tickets.repository');

function createMockClient(queryHandler) {
  const client = {
    query: jest.fn(async (sql, params) => {
      const normalized = String(sql).trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(normalized)) {
        return { rows: [], rowCount: 0 };
      }
      if (queryHandler) {
        return queryHandler(normalized, params, client);
      }
      return { rows: [], rowCount: 0 };
    }),
    release: jest.fn(),
  };
  return client;
}

describe('Refund Lifecycle - Ticket, Seat Inventory, Voucher & Idempotency Rules', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Customer cancellation', () => {
    it.each([[15, 100], [7, 50], [2, 0]])('recalculates a new request %i days before entry', (days, rate) => {
      const start = new Date('2027-02-01T00:00:00Z');
      const result = refundRuleEngine.evaluateEligibility({
        currentTime: new Date(start.getTime() - days * 86400000),
        customerId: 'buyer',
        order: { id: 'order', user_id: 'buyer', status: 'PAID', subtotal: 20000, total_amount: 20000 },
        ticket: { id: 'ticket', customer_id: 'buyer', status: 'VALID', unit_price: 20000, session_start_time: start },
        event: { id: 'event', start_time: start, refund_policy: {
          allow_refund: true,
          refund_rules: [{ days_before: 10, refund_rate: 100 }, { days_before: 3, refund_rate: 50 }],
        } },
        activeRefund: { status: 'CANCELLED', refund_rate: 100 },
        validateReason: false,
      });
      expect(result.eligible).toBe(rate > 0);
      expect(result.refundRate).toBe(rate);
      expect(result.refundableAmount).toBe(200 * rate);
    });

    const refund = {
      id: 'ref', order_id: 'order', ticket_id: 'ticket', customer_id: 'buyer',
      organizer_id: 'org', event_id: 'event', order_total_amount: 20000, status: 'PENDING',
    };

    function setup(row, count = 1) {
      const client = createMockClient(() => ({ rows: [], rowCount: count }));
      db.getClient.mockResolvedValue(client);
      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue(row);
      return client;
    }

    it('cancels only pending requests and restores the ticket without financial or seat writes', async () => {
      const client = setup(refund);
      await expect(refundsService.cancelRefundRequest('buyer', 'ref')).resolves.toEqual({
        id: 'ref', status: 'CANCELLED',
      });
      const queries = client.query.mock.calls.map(([sql]) => sql).join(' ');
      expect(queries).toMatch(/BEGIN.*FOR UPDATE/s);
      expect(queries).toContain("customer_id = $2 AND status = 'PENDING'");
      expect(queries).toContain('CUSTOMER_CANCEL_REFUND');
      expect(queries).toContain("UPDATE tickets t SET status = 'VALID'");
      expect(queries).toContain("t.status = 'REFUND_PENDING'");
      expect(queries).not.toMatch(/session_seats|promo_codes|payment_orders|refunded_amount/);
      expect(client.query).toHaveBeenLastCalledWith('COMMIT');
      expect(require('../notifications/notifications.service').notifyOrganizer).toHaveBeenCalledTimes(1);
    });

    it.each(['APPROVED','PROCESSING','SUBMITTED','RECONCILING','AWAITING_BANK_INFO',
      'COMPLETED','REFUNDED','FAILED','REJECTED','CANCELLED'])('rejects %s', async (status) => {
      const client = setup({ ...refund, status });
      await expect(refundsService.cancelRefundRequest('buyer', 'ref')).rejects.toThrow();
      expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
      expect(client.query).toHaveBeenCalledTimes(2);
    });

    it('does not allow another buyer to cancel', async () => {
      const client = setup(refund);
      await expect(refundsService.cancelRefundRequest('other', 'ref')).rejects.toThrow();
      expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
    });

    it('rolls back before unlocking tickets when the conditional update loses', async () => {
      const client = setup(refund, 0);
      await expect(refundsService.cancelRefundRequest('buyer', 'ref')).rejects.toThrow();
      expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
      expect(client.query.mock.calls.flat().join(' ')).not.toContain('UPDATE tickets');
    });

    it('blocks organizer approval after cancellation wins the lock', async () => {
      const client = setup({ ...refund, status: 'CANCELLED' });
      await expect(refundsService.processRefundByOrganizer('org', 'ref', { action: 'APPROVE' }, 'org'))
        .rejects.toThrow(/đã hủy/);
      expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
    });
  });

  describe('1. Customer submits refund request (PENDING)', () => {
    it('locks ticket to REFUND_PENDING and keeps seat/GA inventory and voucher intact', async () => {
      const client = createMockClient(async () => ({ rows: [], rowCount: 1 }));
      db.getClient.mockResolvedValue(client);

      const futureSession = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      jest.spyOn(refundsRepository, 'getRefundContext').mockResolvedValue({
        order_id: 'ord-1',
        ticket_id: 'tkt-1',
        customer_id: 'cust-1',
        organizer_id: 'org-1',
        event_organizer_id: 'org-1',
        event_id: 'evt-1',
        event_title: 'Event Hub Concert',
        ticket_code: 'EH-1001',
        ticket_status: 'VALID',
        checked_in_at: null,
        session_seat_id: 'seat-1',
        session_start_time: futureSession,
        session_end_time: futureSession,
        ticket_final_price: 200000,
        ticket_unit_price: 200000,
        ticket_payable_price: 150000,
        ticket_refund_policy_snapshot: null,
        order_status: 'PAID',
        order_total_amount: 150000,
        order_subtotal: 200000,
        order_discount_amount: 50000,
        order_refunded_amount: 0,
        order_platform_fee: 0,
        event_start_time: futureSession,
        event_end_time: futureSession,
        event_refund_policy: {
          allow_refund: true,
          refund_rules: [{ days_before: 1, refund_rate: 100 }],
        },
      });
      jest.spyOn(refundsRepository, 'findExistingActiveRefund').mockResolvedValue(null);
      const lockSpy = jest
        .spyOn(refundsRepository, 'lockTicketForRefund')
        .mockResolvedValue({ id: 'tkt-1', status: 'REFUND_PENDING' });
      const createSpy = jest.spyOn(refundsRepository, 'create').mockResolvedValue({
        id: 'ref-1',
        order_id: 'ord-1',
        ticket_id: 'tkt-1',
        status: 'PENDING',
        refund_amount: 150000,
      });

      const invalidateSpy = jest.spyOn(refundsRepository, 'invalidateTicketForRefund');
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      const res = await refundsService.submitRefundRequest('cust-1', {
        order_id: 'ord-1',
        ticket_id: 'tkt-1',
        reason: 'Mua nhầm vé',
        customer_note: 'Bận lịch đột xuất không thể tham gia',
        bank_name: 'Techcombank',
        bank_account_number: '1903344556677',
        bank_account_name: 'NGUYEN VAN A',
      });

      expect(res.status).toBe('PENDING');
      expect(lockSpy).toHaveBeenCalledWith('tkt-1', client);
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(
        client.query.mock.calls.some(([sql]) =>
          String(sql).includes("UPDATE orders SET status = 'REFUND_REQUESTED'"),
        ),
      ).toBe(true);
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(releaseSeatSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });
  });

  describe('2. Organizer approves refund with async PayOS confirmation (PROCESSING / FAILED)', () => {
    const baseRefundRow = {
      id: 'ref-2',
      order_id: 'ord-2',
      ticket_id: 'tkt-2',
      session_seat_id: 'seat-2',
      event_id: 'evt-2',
      customer_id: 'cust-2',
      organizer_id: 'org-2',
      event_organizer_id: 'org-2',
      bank_name: 'MB Bank',
      bank_account_number: '0123456789',
      bank_account_name: 'TEST CUSTOMER',
      refund_amount: 100000,
      status: 'PENDING',
      execution_mode: null,
      retry_count: 0,
      order_total_amount: 100000,
      audit_trail: [],
    };

    beforeEach(() => {
      jest.spyOn(payoutAttempts, 'getNextAttemptNumber').mockResolvedValue(1);
      jest.spyOn(payoutAttempts, 'createPreparedAttempt').mockImplementation(async (data) => ({ ...data, id: 'attempt-2' }));
    });

    it('keeps ticket locked and inventory/voucher untouched when PayOS returns PROCESSING pending webhook', async () => {
      const client = createMockClient();
      db.getClient.mockResolvedValue(client);

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue(baseRefundRow);
      jest.spyOn(refundsRepository, 'findPaymentOrderWithChannel').mockResolvedValue(null);
      jest.spyOn(refundsService, '_resolvePayosChannelForRefund').mockResolvedValue(null);
      const updateSpy = jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (_id, fields) => ({ ...baseRefundRow, ...fields }));

      jest.spyOn(payosRefundService, 'processRefund').mockResolvedValue({
        success: true,
        pendingConfirmation: true,
        state: 'PROCESSING',
        payoutId: 'po_123',
        referenceId: 'ref_123',
        transactionId: 'tx_123',
      });

      const invalidateSpy = jest.spyOn(refundsRepository, 'invalidateTicketForRefund');
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      const result = await refundsService.processRefundByOrganizer(
        'org-2',
        'ref-2',
        { action: 'APPROVE', refund_method: 'PAYOS' },
        'org-2',
        'ORGANIZER',
      );

      expect(result.status).toBe('PROCESSING');
      expect(result.gateway_refund_ref).toBe('po_123');
      expect(updateSpy).toHaveBeenCalledTimes(2);
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(releaseSeatSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });

    it('blocks duplicate PayOS payout execution while refund is already PROCESSING', async () => {
      const client = createMockClient();
      db.getClient.mockResolvedValue(client);

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue({
        ...baseRefundRow,
        status: 'PROCESSING',
        execution_mode: 'PAYOS_AUTO',
        gateway_refund_ref: 'po_123',
      });
      const payosSpy = jest.spyOn(payosRefundService, 'processRefund');

      await expect(
        refundsService.processRefundByOrganizer(
          'org-2',
          'ref-2',
          { action: 'APPROVE', refund_method: 'PAYOS' },
          'org-2',
          'ORGANIZER',
        ),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect(payosSpy).not.toHaveBeenCalled();
    });

    it('marks refund FAILED and preserves ticket lock & inventory when PayOS payout fails', async () => {
      const client = createMockClient();
      db.getClient.mockResolvedValue(client);

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue({
        ...baseRefundRow,
        status: 'FAILED',
        retry_count: 1,
      });
      jest.spyOn(refundsRepository, 'findPaymentOrderWithChannel').mockResolvedValue(null);
      jest.spyOn(refundsService, '_resolvePayosChannelForRefund').mockResolvedValue(null);
      const updateSpy = jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (_id, fields) => ({ ...baseRefundRow, ...fields }));

      jest.spyOn(payosRefundService, 'processRefund').mockResolvedValue({
        success: false,
        error: 'Số dư PayOS không đủ',
        errorCode: 'INSUFFICIENT_BALANCE',
      });

      const invalidateSpy = jest.spyOn(refundsRepository, 'invalidateTicketForRefund');
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      await expect(
        refundsService.processRefundByOrganizer(
          'org-2',
          'ref-2',
          { action: 'APPROVE', refund_method: 'PAYOS' },
          'org-2',
          'ORGANIZER',
        ),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(updateSpy).toHaveBeenNthCalledWith(
        1,
        'ref-2',
        expect.objectContaining({ status: 'PROCESSING', retry_count: 2 }),
        client,
      );
      expect(updateSpy).toHaveBeenNthCalledWith(
        2,
        'ref-2',
        expect.objectContaining({ status: 'FAILED', failure_code: 'INSUFFICIENT_BALANCE' }),
        client,
      );
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(releaseSeatSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });
  });

  describe('3. Organizer rejects refund request (REJECTED)', () => {
    it('restores ticket to VALID and order to PAID without releasing seat or restoring voucher', async () => {
      const client = createMockClient(async (sql) => {
        if (sql.includes('FROM refund_requests')) {
          return { rows: [] };
        }
        return { rows: [], rowCount: 1 };
      });
      db.getClient.mockResolvedValue(client);

      const refundRow = {
        id: 'ref-3',
        order_id: 'ord-3',
        ticket_id: 'tkt-3',
        event_id: 'evt-3',
        customer_id: 'cust-3',
        organizer_id: 'org-3',
        status: 'PENDING',
        order_total_amount: 150000,
        audit_trail: [],
      };

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue(refundRow);
      jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (_id, fields) => ({ ...refundRow, ...fields }));
      const unlockSpy = jest
        .spyOn(refundsRepository, 'unlockTicketFromRefund')
        .mockResolvedValue({ id: 'tkt-3', status: 'VALID' });
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      const result = await refundsService.processRefundByOrganizer(
        'org-3',
        'ref-3',
        { action: 'REJECT', reject_reason: 'Sự kiện sắp diễn ra trong vòng 2 giờ' },
        'org-3',
        'ORGANIZER',
      );

      expect(result.status).toBe('REJECTED');
      expect(unlockSpy).toHaveBeenCalledWith('tkt-3', client);
      expect(
        client.query.mock.calls.some(([sql]) =>
          String(sql).includes("UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 AND status = 'REFUND_REQUESTED'"),
        ),
      ).toBe(true);
      expect(releaseSeatSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });
  });

  describe('4. PayOS Payout Webhook (HMAC verification, Full Refund Voucher Restore & Idempotency)', () => {
    const checksumKey = 'test-payos-payout-checksum-key';
    const webhookData = {
      id: 'po_webhook_1',
      referenceId: 'ref_webhook_1',
      approvalState: 'COMPLETED',
      amount: 150000,
      transactions: [{ id: 'tx_webhook_1', state: 'SUCCEEDED', amount: 150000 }],
    };

    const processingRefund = {
      id: 'ref-4',
      order_id: 'ord-4',
      ticket_id: 'tkt-4',
      session_seat_id: 'seat-4',
      event_id: 'evt-4',
      customer_id: 'cust-4',
      organizer_id: 'org-4',
      status: 'PROCESSING',
      refund_amount: 150000,
      gateway_refund_ref: 'po_webhook_1',
      audit_trail: [],
    };

    beforeEach(() => {
      jest.spyOn(payoutAttempts, 'findByReferenceOrProviderId').mockResolvedValue(null);
      jest.spyOn(refundsRepository, 'findByGatewayOrTransactionRef').mockResolvedValue(processingRefund);
      jest.spyOn(refundsRepository, 'findPaymentOrderWithChannel').mockResolvedValue({ organizer_id: 'org-4' });
      jest.spyOn(refundsService, '_resolvePayosChannelForRefund').mockResolvedValue({ organizer_id: 'org-4' });
      organizerPaymentsService.getDecryptedCredentials.mockResolvedValue({
        payout: { checksumKey },
      });
    });

    it('rejects webhook with invalid HMAC signature', async () => {
      const finalizeSpy = jest.spyOn(refundsService, 'finalizeRefundSuccessInTx');

      await expect(
        refundsService.handlePayosPayoutWebhook(
          { code: '00', data: webhookData },
          { 'x-signature': 'invalid-hmac-signature' },
        ),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(finalizeSpy).not.toHaveBeenCalled();
    });

    it('completes refund, releases seat and restores voucher on full-order COMPLETED webhook', async () => {
      const client = createMockClient(async (sql) => {
        if (sql.includes('FROM orders')) {
          return {
            rows: [
              {
                id: 'ord-4',
                status: 'REFUND_REQUESTED',
                total_amount: 150000,
                refunded_amount: 0,
                promo_code_id: 'promo-1',
                status_reason: null,
              },
            ],
          };
        }
        if (sql.includes('FROM session_seats ss')) return { rows: [{ id: 'seat-4' }] };
        if (sql.includes('FROM tickets')) {
          return {
            rows: [{ id: 'tkt-4', status: 'REFUND_PENDING', session_seat_id: 'seat-4', order_item_id: 'oi-4' }],
          };
        }
        return { rows: [], rowCount: 1 };
      });
      db.getClient.mockResolvedValue(client);

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue(processingRefund);
      const invalidateSpy = jest.spyOn(refundsRepository, 'invalidateTicketForRefund').mockResolvedValue({ id: 'tkt-4', status: 'REFUNDED' });
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat').mockResolvedValue({ id: 'seat-4', status: 'AVAILABLE' });
      jest.spyOn(refundsRepository, 'countActiveOrderTickets').mockResolvedValue(0);
      const revertPromoSpy = jest
        .spyOn(ordersRepository, 'revertPromoCodeUsageForOrder')
        .mockResolvedValue({ reverted: true, promoCode: 'SALE50K' });
      jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (_id, fields) => ({ ...processingRefund, ...fields }));

      const validSignature = payosRefundService.createPayoutSignature(webhookData, checksumKey);

      const res = await refundsService.handlePayosPayoutWebhook(
        { code: '00', data: webhookData },
        { 'x-signature': validSignature },
      );

      expect(res).toEqual({
        ok: true,
        idempotent: false,
        status: 'REFUNDED',
        refund_id: 'ref-4',
      });
      expect(invalidateSpy).toHaveBeenCalledWith('tkt-4', client);
      expect(releaseSeatSpy).toHaveBeenCalledWith('seat-4', 'ord-4', client);
      expect(
        client.query.mock.calls.some(([sql]) => String(sql).includes("UPDATE orders SET status = 'REFUNDED'")),
      ).toBe(true);
      expect(revertPromoSpy).toHaveBeenCalledWith('ord-4', client);
    });

    it('handles duplicate COMPLETED webhook idempotently without double-releasing seat or promo', async () => {
      const client = createMockClient();
      db.getClient.mockResolvedValue(client);

      jest.spyOn(refundsRepository, 'findByIdForUpdate').mockResolvedValue({
        ...processingRefund,
        status: 'REFUNDED',
        audit_trail: [{ action: 'FINALIZE_REFUND_EFFECTS', timestamp: '2026-12-04T00:00:00Z' }],
      });
      const finalizeSpy = jest.spyOn(refundsService, 'finalizeRefundSuccessInTx');
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      const validSignature = payosRefundService.createPayoutSignature(webhookData, checksumKey);

      const res = await refundsService.handlePayosPayoutWebhook(
        { code: '00', data: webhookData },
        { 'x-signature': validSignature },
      );

      expect(res).toEqual({
        ok: true,
        idempotent: true,
        status: 'REFUNDED',
        refund_id: 'ref-4',
      });
      expect(finalizeSpy).not.toHaveBeenCalled();
      expect(releaseSeatSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });
  });

  describe('5. Partial Refund Handling', () => {
    it('invalidates only the refunded ticket/seat, restores order to PAID, and does NOT restore promo code', async () => {
      const client = createMockClient(async (sql) => {
        if (sql.includes('FROM orders')) {
          return {
            rows: [
              {
                id: 'ord-5',
                status: 'REFUND_REQUESTED',
                total_amount: 300000,
                refunded_amount: 0,
                promo_code_id: 'promo-partial',
                status_reason: null,
              },
            ],
          };
        }
        if (sql.includes('FROM session_seats ss')) return { rows: [{ id: 'seat-5a' }] };
        if (sql.includes('FROM tickets')) {
          return {
            rows: [{ id: 'tkt-5a', status: 'REFUND_PENDING', session_seat_id: 'seat-5a', order_item_id: 'oi-5' }],
          };
        }
        if (sql.includes('FROM refund_requests')) {
          return { rows: [] };
        }
        return { rows: [], rowCount: 1 };
      });

      const lockedPartialRefund = {
        id: 'ref-5',
        order_id: 'ord-5',
        ticket_id: 'tkt-5a',
        session_seat_id: 'seat-5a',
        refund_amount: 150000,
        status: 'PROCESSING',
        audit_trail: [],
      };

      const invalidateSpy = jest.spyOn(refundsRepository, 'invalidateTicketForRefund').mockResolvedValue({ id: 'tkt-5a', status: 'REFUNDED' });
      const releaseSeatSpy = jest.spyOn(refundsRepository, 'releaseSessionSeat').mockResolvedValue({ id: 'seat-5a', status: 'AVAILABLE' });
      // Sibling ticket tkt-5b still active!
      jest.spyOn(refundsRepository, 'countActiveOrderTickets').mockResolvedValue(1);
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');
      jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (_id, fields) => ({ ...lockedPartialRefund, ...fields }));

      const res = await refundsService.finalizeRefundSuccessInTx(client, lockedPartialRefund, {
        finalRefundAmount: 150000,
        source: 'PAYOS_WEBHOOK',
      });

      expect(res.alreadyFinalized).toBe(false);
      expect(res.refund.status).toBe('REFUNDED');
      expect(invalidateSpy).toHaveBeenCalledWith('tkt-5a', client);
      expect(releaseSeatSpy).toHaveBeenCalledWith('seat-5a', 'ord-5', client);
      expect(revertPromoSpy).not.toHaveBeenCalled();

      const orderRestoreCall = client.query.mock.calls.find(([sql]) =>
        String(sql).includes("WHERE id = $1 AND status = 'REFUND_REQUESTED'"),
      );
      expect(orderRestoreCall).toBeTruthy();
      expect(orderRestoreCall[1]).toEqual(['ord-5', 'PAID']);
    });
  });

  describe('6. Voucher Idempotency & Check-in Enforcement', () => {
    it('revertPromoCodeUsageForOrder decrements used_count once and skips on replay', async () => {
      const client = createMockClient(async (sql) => {
        if (sql.includes('FROM orders WHERE id = $1 FOR UPDATE')) {
          return {
            rows: [{ id: 'ord-6', promo_code_id: 'promo-6', audit_trail: [] }],
          };
        }
        if (sql.includes('FROM promo_codes WHERE id = $1 FOR UPDATE')) {
          return {
            rows: [{ id: 'promo-6', code: 'VIP20', used_count: 5 }],
          };
        }
        return { rows: [], rowCount: 1 };
      });

      const first = await ordersRepository.revertPromoCodeUsageForOrder('ord-6', client);
      expect(first).toEqual({ reverted: true, promoCode: 'VIP20' });
      expect(
        client.query.mock.calls.some(([sql]) =>
          String(sql).includes('UPDATE promo_codes SET used_count = GREATEST(0, used_count - 1)'),
        ),
      ).toBe(true);

      const replayClient = createMockClient(async (sql) => {
        if (sql.includes('FROM orders WHERE id = $1 FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'ord-6',
                promo_code_id: 'promo-6',
                audit_trail: [{ action: 'REVERT_PROMO_CODE' }],
              },
            ],
          };
        }
        return { rows: [], rowCount: 0 };
      });

      const second = await ordersRepository.revertPromoCodeUsageForOrder('ord-6', replayClient);
      expect(second).toEqual({ reverted: false, reason: 'ALREADY_REVERTED' });
    });

    it('blocks check-in for REFUND_PENDING, REFUNDED, and allows VALID sibling ticket on partial refund order', () => {
      expect(
        ticketsRepository.validateTicketCheckInState({
          status: 'REFUND_PENDING',
          order_status: 'REFUND_REQUESTED',
          event_status: 'PUBLISHED',
          has_open_refund: true,
        }),
      ).toBe('TICKET_REFUND_IN_PROGRESS');

      expect(
        ticketsRepository.validateTicketCheckInState({
          status: 'VALID',
          order_status: 'REFUND_REQUESTED',
          event_status: 'PUBLISHED',
          has_open_refund: true,
        }),
      ).toBe('TICKET_REFUND_IN_PROGRESS');

      expect(
        ticketsRepository.validateTicketCheckInState({
          status: 'REFUNDED',
          order_status: 'REFUNDED',
          event_status: 'PUBLISHED',
          has_open_refund: false,
        }),
      ).toBe('TICKET_NOT_VALID');

      expect(
        ticketsRepository.validateTicketCheckInState({
          status: 'VALID',
          order_status: 'REFUND_REQUESTED',
          event_status: 'PUBLISHED',
          has_open_refund: false,
          checked_in_at: null,
        }),
      ).toBeNull();
    });
  });

  describe('7. Sequential Partial Refunds & Confirmed Voucher Rule', () => {
    it('keeps voucher consumed after first partial refund and restores it only when the final ticket in the order is REFUNDED', async () => {
      let currentRemainingActive = 1;
      const client = createMockClient(async (sql) => {
        if (sql.includes('FROM orders')) {
          return {
            rows: [
              {
                id: 'ord-seq',
                status: 'REFUND_REQUESTED',
                total_amount: 300000,
                refunded_amount: currentRemainingActive === 1 ? 0 : 150000,
                promo_code_id: 'promo-seq',
                status_reason: null,
              },
            ],
          };
        }
        if (sql.includes('FROM tickets')) {
          return {
            rows: [
              {
                id: currentRemainingActive === 1 ? 'tkt-seq-1' : 'tkt-seq-2',
                status: 'REFUND_PENDING',
                session_seat_id: currentRemainingActive === 1 ? 'seat-seq-1' : 'seat-seq-2',
                order_item_id: 'oi-seq',
              },
            ],
          };
        }
        if (sql.includes('FROM refund_requests')) {
          return { rows: [] };
        }
        return { rows: [], rowCount: 1 };
      });

      jest.spyOn(refundsRepository, 'invalidateTicketForRefund').mockImplementation(async (id) => ({
        id,
        status: 'REFUNDED',
      }));
      jest.spyOn(refundsRepository, 'releaseSessionSeat').mockImplementation(async (seatId) => ({
        id: seatId,
        status: 'AVAILABLE',
      }));
      jest
        .spyOn(refundsRepository, 'countActiveOrderTickets')
        .mockImplementation(async () => currentRemainingActive);
      const revertPromoSpy = jest
        .spyOn(ordersRepository, 'revertPromoCodeUsageForOrder')
        .mockResolvedValue({ reverted: true, promoCode: 'SEQPROMO' });
      jest
        .spyOn(refundsRepository, 'updateStatus')
        .mockImplementation(async (id, fields) => ({ id, ...fields }));

      // Step 1: First ticket refunded -> remainingActive = 1 -> NO voucher restore
      await refundsService.finalizeRefundSuccessInTx(
        client,
        {
          id: 'ref-seq-1',
          order_id: 'ord-seq',
          ticket_id: 'tkt-seq-1',
          session_seat_id: 'seat-seq-1',
          refund_amount: 150000,
          status: 'PROCESSING',
          audit_trail: [],
        },
        { finalRefundAmount: 150000, source: 'PAYOS_WEBHOOK' },
      );

      expect(revertPromoSpy).not.toHaveBeenCalled();

      // Step 2: Second & last ticket refunded -> remainingActive = 0 -> order becomes REFUNDED & voucher restored
      currentRemainingActive = 0;
      await refundsService.finalizeRefundSuccessInTx(
        client,
        {
          id: 'ref-seq-2',
          order_id: 'ord-seq',
          ticket_id: 'tkt-seq-2',
          session_seat_id: 'seat-seq-2',
          refund_amount: 150000,
          status: 'PROCESSING',
          audit_trail: [],
        },
        { finalRefundAmount: 150000, source: 'PAYOS_WEBHOOK' },
      );

      expect(revertPromoSpy).toHaveBeenCalledTimes(1);
      expect(revertPromoSpy).toHaveBeenCalledWith('ord-seq', client);
      expect(
        client.query.mock.calls.some(([sql]) =>
          String(sql).includes("UPDATE orders SET status = 'REFUNDED'"),
        ),
      ).toBe(true);
    });
  });

  describe('8. Free Tickets & 100% Discount Orders (total_amount === 0)', () => {
    it('rejects refund eligibility for CONFIRMED free orders and 100%-discounted zero-amount orders', () => {
      const futureSession = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const baseEvent = {
        id: 'evt-free',
        start_time: futureSession,
        end_time: futureSession,
        refund_policy: { allow_refund: true, refund_rules: [{ days_before: 1, refund_rate: 100 }] },
      };

      const freeConfirmedResult = refundRuleEngine.evaluateEligibility({
        customerId: 'cust-free',
        order: { id: 'ord-free', user_id: 'cust-free', status: 'CONFIRMED', total_amount: 0, subtotal: 0, discount_amount: 0 },
        ticket: {
          id: 'tkt-free',
          customer_id: 'cust-free',
          status: 'VALID',
          payable_price: 0,
          unit_price: 0,
          session_start_time: futureSession,
          session_end_time: futureSession,
        },
        event: baseEvent,
        validateReason: false,
      });

      expect(freeConfirmedResult.eligible).toBe(false);
      expect(freeConfirmedResult.errorCode).toBe('REFUND_NOT_APPLICABLE_FOR_FREE_ORDER');

      const fullDiscountResult = refundRuleEngine.evaluateEligibility({
        customerId: 'cust-100',
        order: {
          id: 'ord-100',
          user_id: 'cust-100',
          status: 'PAID',
          total_amount: 0,
          subtotal: 200000,
          discount_amount: 200000,
        },
        ticket: {
          id: 'tkt-100',
          customer_id: 'cust-100',
          status: 'VALID',
          payable_price: 0,
          unit_price: 200000,
          final_price: 0,
          session_start_time: futureSession,
          session_end_time: futureSession,
        },
        event: baseEvent,
        validateReason: false,
      });

      expect(fullDiscountResult.eligible).toBe(false);
      expect(fullDiscountResult.errorCode).toBe('REFUND_NOT_APPLICABLE_FOR_FREE_ORDER');
    });

    it('blocks submitRefundRequest for total_amount === 0 orders without locking tickets or touching voucher/inventory', async () => {
      const client = createMockClient(async () => ({ rows: [], rowCount: 0 }));
      db.getClient.mockResolvedValue(client);

      const futureSession = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      jest.spyOn(refundsRepository, 'getRefundContext').mockResolvedValue({
        order_id: 'ord-zero',
        ticket_id: 'tkt-zero',
        customer_id: 'cust-zero',
        organizer_id: 'org-zero',
        event_id: 'evt-zero',
        ticket_status: 'VALID',
        session_start_time: futureSession,
        session_end_time: futureSession,
        ticket_unit_price: 200000,
        ticket_final_price: 0,
        ticket_payable_price: 0,
        order_status: 'CONFIRMED',
        order_total_amount: 0,
        order_subtotal: 200000,
        order_discount_amount: 200000,
        order_refunded_amount: 0,
        event_start_time: futureSession,
        event_end_time: futureSession,
        event_refund_policy: { allow_refund: true, refund_rules: [{ days_before: 1, refund_rate: 100 }] },
      });
      jest.spyOn(refundsRepository, 'findExistingActiveRefund').mockResolvedValue(null);
      const lockSpy = jest.spyOn(refundsRepository, 'lockTicketForRefund');
      const createSpy = jest.spyOn(refundsRepository, 'create');
      const revertPromoSpy = jest.spyOn(ordersRepository, 'revertPromoCodeUsageForOrder');

      await expect(
        refundsService.submitRefundRequest('cust-zero', {
          order_id: 'ord-zero',
          ticket_id: 'tkt-zero',
          reason: 'Mua nhầm vé',
          bank_name: 'Techcombank',
          bank_account_number: '1903344556677',
          bank_account_name: 'NGUYEN VAN A',
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: 'REFUND_NOT_APPLICABLE_FOR_FREE_ORDER',
      });

      expect(lockSpy).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(revertPromoSpy).not.toHaveBeenCalled();
    });

    it('correctly computes paid_amount=100k (NOT free) for a 2x150k=300k order with 100k voucher even when ticket.payable_price is null in DB', async () => {
      const futureSession = new Date(Date.now() + 9 * 24 * 60 * 60 * 1000).toISOString();
      const baseEvent = {
        id: 'evt-vg',
        start_time: futureSession,
        end_time: futureSession,
        refund_policy: { allow_refund: true, refund_rules: [{ days_before: 1, refund_rate: 100 }] },
      };

      // Ticket created by confirmPayment without payable_price (null in legacy DB rows)
      const evalWithNullPayable = refundRuleEngine.evaluateEligibility({
        customerId: 'cust-vg',
        order: {
          id: 'ord-vg',
          user_id: 'cust-vg',
          status: 'PAID',
          subtotal: 300000,
          discount_amount: 100000,
          total_amount: 200000,
          refunded_amount: 0,
        },
        ticket: {
          id: 'tkt-vg-1',
          customer_id: 'cust-vg',
          status: 'VALID',
          ticket_source: null,
          payable_price: null,
          unit_price: 150000,
          final_price: 300000,
          session_start_time: futureSession,
          session_end_time: futureSession,
        },
        event: baseEvent,
        validateReason: false,
      });

      expect(evalWithNullPayable.eligible).toBe(true);
      expect(evalWithNullPayable.originalPrice).toBe(150000);
      expect(evalWithNullPayable.actualPaid).toBe(100000);
      expect(evalWithNullPayable.refundableAmount).toBe(100000);

      // Ticket with explicit payable_price = 100000 also yields 100000
      const evalWithExplicitPayable = refundRuleEngine.evaluateEligibility({
        customerId: 'cust-vg',
        order: {
          id: 'ord-vg',
          user_id: 'cust-vg',
          status: 'PAID',
          subtotal: 300000,
          discount_amount: 100000,
          total_amount: 200000,
          refunded_amount: 0,
        },
        ticket: {
          id: 'tkt-vg-2',
          customer_id: 'cust-vg',
          status: 'VALID',
          ticket_source: 'STANDARD',
          payable_price: 100000,
          unit_price: 150000,
          final_price: 300000,
          session_start_time: futureSession,
          session_end_time: futureSession,
        },
        event: baseEvent,
        validateReason: false,
      });

      expect(evalWithExplicitPayable.eligible).toBe(true);
      expect(evalWithExplicitPayable.actualPaid).toBe(100000);
      expect(evalWithExplicitPayable.refundableAmount).toBe(100000);
    });
  });
});

const mockOrdersRepository = {
  findPaidOrderEmailDetails: jest.fn(),
  confirmPayment: jest.fn(),
};
jest.mock('../orders/orders.repository', () => mockOrdersRepository);

const mockPayosClient = {};
jest.mock('../../infrastructure/payos/payos.client', () => mockPayosClient);

const mockPaymentsRepository = {};
jest.mock('./payments.repository', () => mockPaymentsRepository);

const mockTicketConfirmationEmail = {
  sendOrderConfirmation: jest.fn(),
};
jest.mock('../tickets/ticketConfirmationEmail.service', () => mockTicketConfirmationEmail);

const mockOrganizerPaymentsService = {};
jest.mock('../organizer-payments/organizerPayments.service', () => mockOrganizerPaymentsService);

const mockNotificationsService = {
  notifyCustomer: jest.fn().mockResolvedValue({ id: 'notif-cust' }),
  notifyOrganizer: jest.fn().mockResolvedValue({ id: 'notif-org' }),
};
jest.mock('../notifications/notifications.service', () => mockNotificationsService);

const mockNotificationsRepository = {
  getOrganizerUserIdByEventId: jest.fn().mockResolvedValue('org-1'),
};
jest.mock('../notifications/notifications.repository', () => mockNotificationsRepository);

const paymentsService = require('./payments.service');

describe('paymentsService instant notifications', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('confirmAndNotify dispatches customer and organizer notifications before SMTP email finishes', async () => {
    let resolveEmail;
    mockTicketConfirmationEmail.sendOrderConfirmation.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEmail = resolve;
      }),
    );

    mockOrdersRepository.confirmPayment.mockResolvedValueOnce({
      alreadyPaid: false,
      lateCancelledEvent: false,
      order: { id: 'order-1' },
    });

    mockOrdersRepository.findPaidOrderEmailDetails.mockResolvedValueOnce({
      order: {
        id: 'order-1',
        order_code: 'ORD-100',
        user_id: 'cust-1',
        event_id: 'evt-1',
        event_title: 'Van Gogh Exhibition',
        total_amount: 500000,
        buyer_email: 'buyer@example.com',
      },
      tickets: [{ id: 't-1' }, { id: 't-2' }],
    });

    const result = await paymentsService.confirmAndNotify({
      providerOrderCode: 123456,
      amount: 500000,
      transactionId: 'tx-1',
      rawPayload: {},
    });

    expect(result.order.id).toBe('order-1');
    expect(mockNotificationsService.notifyCustomer).toHaveBeenCalledWith(
      'cust-1',
      expect.objectContaining({
        title: 'Đặt vé thành công - Đơn hàng #ORD-100',
        type: 'PAYMENT',
      }),
    );
    expect(mockNotificationsService.notifyOrganizer).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        title: 'Đơn hàng mới: Sự kiện "Van Gogh Exhibition"',
        type: 'PAYMENT',
      }),
    );

    await new Promise((resolve) => setImmediate(resolve));
    expect(mockTicketConfirmationEmail.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    resolveEmail(true);
  });

  it('sendTicketConfirmation dispatches customer and organizer notifications before awaiting SMTP result', async () => {
    const callOrder = [];
    mockNotificationsService.notifyCustomer.mockImplementationOnce(async () => {
      callOrder.push('notifyCustomer');
      return { id: 'notif-cust' };
    });
    mockNotificationsService.notifyOrganizer.mockImplementationOnce(async () => {
      callOrder.push('notifyOrganizer');
      return { id: 'notif-org' };
    });
    mockTicketConfirmationEmail.sendOrderConfirmation.mockImplementationOnce(async () => {
      callOrder.push('sendOrderConfirmation');
      return true;
    });

    mockOrdersRepository.findPaidOrderEmailDetails.mockResolvedValueOnce({
      order: {
        id: 'order-2',
        order_code: 'ORD-200',
        user_id: 'cust-2',
        event_id: 'evt-2',
        event_title: 'Jazz Night',
        total_amount: 250000,
        buyer_email: 'buyer2@example.com',
      },
      tickets: [{ id: 't-3' }],
    });

    const sent = await paymentsService.sendTicketConfirmation('order-2');

    expect(sent).toBe(true);
    expect(callOrder.slice(0, 2)).toEqual(['notifyCustomer', 'notifyOrganizer']);
    expect(callOrder[2]).toBe('sendOrderConfirmation');
  });
});

const mockQuery = jest.fn();

jest.mock('../../infrastructure/database/db.client', () => ({
  query: (...args) => mockQuery(...args),
}));

const mockNotificationStream = {
  sendToUser: jest.fn(),
  addClient: jest.fn(),
};

jest.mock('./notifications.stream', () => mockNotificationStream);

const mockNotificationsRepository = {
  createNotification: jest.fn(),
  unreadCount: jest.fn(),
  getAdminUserIds: jest.fn(),
  listByUser: jest.fn(),
};

jest.mock('./notifications.repository', () => mockNotificationsRepository);

const mockSendEmail = jest.fn();
jest.mock('../../infrastructure/email/email.service', () => ({
  sendEmail: (...args) => mockSendEmail(...args),
}));

const notificationsService = require('./notifications.service');

describe('notificationsService instant dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('dispatches SSE notification immediately without blocking on slow SMTP email', async () => {
    let resolveEmail;
    const pendingEmailPromise = new Promise((resolve) => {
      resolveEmail = resolve;
    });
    mockSendEmail.mockReturnValueOnce(pendingEmailPromise);

    mockNotificationsRepository.createNotification.mockResolvedValueOnce({
      id: 'notif-1',
      user_id: 'user-1',
      title: 'Đặt vé thành công',
      content: 'Vé đã sẵn sàng',
      type: 'PAYMENT',
      target_role: 'CUSTOMER',
      is_read: false,
      metadata: {},
      created_at: '2026-11-30T13:00:00.000Z',
    });
    mockNotificationsRepository.unreadCount.mockResolvedValueOnce(1);

    const dispatched = await notificationsService.createAndDispatch(
      {
        userId: 'user-1',
        title: 'Đặt vé thành công',
        content: 'Vé đã sẵn sàng',
        type: 'PAYMENT',
        targetRole: 'CUSTOMER',
      },
      {
        email: 'customer@example.com',
        subject: 'Order paid',
      },
    );

    expect(dispatched.id).toBe('notif-1');
    expect(mockNotificationStream.sendToUser).toHaveBeenCalledWith(
      'user-1',
      'notification',
      expect.objectContaining({ id: 'notif-1', title: 'Đặt vé thành công' }),
    );
    expect(mockNotificationStream.sendToUser).toHaveBeenCalledWith(
      'user-1',
      'unread_count',
      { unread_count: 1, target_role: 'CUSTOMER' },
    );

    // Flush setImmediate background email trigger and resolve SMTP mock cleanly
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    resolveEmail(true);
    await pendingEmailPromise;
  });

  it('dispatches notifyAdmins to all admins in parallel', async () => {
    mockNotificationsRepository.getAdminUserIds.mockResolvedValueOnce(['admin-1', 'admin-2']);
    mockNotificationsRepository.createNotification
      .mockResolvedValueOnce({
        id: 'n-1',
        user_id: 'admin-1',
        title: 'Admin alert',
        content: 'New request',
        type: 'SYSTEM',
        target_role: 'ADMIN',
        is_read: false,
        metadata: {},
        created_at: '2026-11-30T13:00:00.000Z',
      })
      .mockResolvedValueOnce({
        id: 'n-2',
        user_id: 'admin-2',
        title: 'Admin alert',
        content: 'New request',
        type: 'SYSTEM',
        target_role: 'ADMIN',
        is_read: false,
        metadata: {},
        created_at: '2026-11-30T13:00:00.000Z',
      });
    mockNotificationsRepository.unreadCount.mockResolvedValue(2);

    const results = await notificationsService.notifyAdmins({
      title: 'Admin alert',
      content: 'New request',
      type: 'SYSTEM',
    });

    expect(results).toHaveLength(2);
    expect(mockNotificationStream.sendToUser).toHaveBeenCalledWith(
      'admin-1',
      'notification',
      expect.objectContaining({ id: 'n-1', target_role: 'ADMIN' }),
    );
    expect(mockNotificationStream.sendToUser).toHaveBeenCalledWith(
      'admin-2',
      'notification',
      expect.objectContaining({ id: 'n-2', target_role: 'ADMIN' }),
    );
  });
});

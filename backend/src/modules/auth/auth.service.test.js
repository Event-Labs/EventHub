const mockAuthRepository = {
  saveOtpChallenge: jest.fn(),
  deleteOtpChallenge: jest.fn(),
  getPendingUser: jest.fn(),
  createUser: jest.fn(),
  updateUserIfColumnsExist: jest.fn(),
  assignRole: jest.fn(),
  deletePendingUser: jest.fn(),
};
const mockOperationsRepository = {
  claimPendingInvitationsForUser: jest.fn(),
};
const mockSendEmail = jest.fn();

jest.mock('./auth.repository', () => mockAuthRepository);
jest.mock('../operations/operations.repository', () => mockOperationsRepository);
jest.mock('../../infrastructure/email/email.service', () => ({ sendEmail: mockSendEmail }));
jest.mock('../../core/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
}));

const authService = require('./auth.service');

describe('auth OTP email delivery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('removes an unusable challenge when email delivery fails', async () => {
    mockAuthRepository.saveOtpChallenge.mockResolvedValue();
    mockAuthRepository.deleteOtpChallenge.mockResolvedValue();
    mockSendEmail.mockRejectedValue(new Error('SMTP unavailable'));

    await expect(authService.createOtpChallenge('user_2fa', {
      userId: 'user-1',
      email: 'user@example.com',
    })).rejects.toThrow('SMTP unavailable');

    expect(mockAuthRepository.saveOtpChallenge).toHaveBeenCalledTimes(1);
    const challengeId = mockAuthRepository.saveOtpChallenge.mock.calls[0][1];
    expect(mockAuthRepository.deleteOtpChallenge).toHaveBeenCalledWith('user_2fa', challengeId);
  });

  it('claims waiting staff invitations when a new user verifies their email without assigning STAFF role', async () => {
    mockAuthRepository.getPendingUser.mockResolvedValue({
      email: 'invited@example.com',
      full_name: 'Invited User',
      password_hash: 'hashed-pw',
    });
    mockAuthRepository.createUser.mockResolvedValue({
      id: 'new-user-1',
      email: 'invited@example.com',
      full_name: 'Invited User',
    });
    mockAuthRepository.updateUserIfColumnsExist.mockResolvedValue({});
    mockAuthRepository.assignRole.mockResolvedValue();
    mockAuthRepository.deletePendingUser.mockResolvedValue();
    mockOperationsRepository.claimPendingInvitationsForUser.mockResolvedValue([{ id: 'inv-1' }]);

    await authService.verifyEmail('raw-verify-token');

    expect(mockAuthRepository.assignRole).toHaveBeenCalledWith('new-user-1', 'CUSTOMER');
    expect(mockAuthRepository.assignRole).not.toHaveBeenCalledWith('new-user-1', 'STAFF');
    expect(mockOperationsRepository.claimPendingInvitationsForUser).toHaveBeenCalledWith(
      'new-user-1',
      'invited@example.com',
    );
  });
});

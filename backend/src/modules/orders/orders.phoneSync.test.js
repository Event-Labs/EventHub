const mockDb = {
  getClient: jest.fn(),
  query: jest.fn(),
};
jest.mock('../../infrastructure/database/db.client', () => mockDb);

jest.mock('../../core/security/fieldCrypto', () => ({
  encryptText: jest.fn((v) => v),
  hashText: jest.fn((v) => v),
}));

jest.mock('../promotions/promotions.repository', () => ({}));

const ordersRepository = require('./orders.repository');

describe('ordersRepository.syncUserPhoneIfMissing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('normalizes +84 phone and updates users table only when existing phone is empty', async () => {
    const client = {
      query: jest.fn().mockResolvedValueOnce({ rowCount: 1 }),
    };

    const updated = await ordersRepository.syncUserPhoneIfMissing(client, 'user-1', '  +84947080052  ');

    expect(updated).toBe(true);
    expect(client.query).toHaveBeenCalledTimes(1);
    const [sql, params] = client.query.mock.calls[0];
    expect(sql).toMatch(/UPDATE users/i);
    expect(sql).toMatch(/NULLIF\(BTRIM\(COALESCE\(phone, ''\)\), ''\) IS NULL/i);
    expect(params).toEqual(['user-1', '0947080052']);
  });

  it('skips DB query when userId or phone is blank', async () => {
    const client = { query: jest.fn() };

    await expect(ordersRepository.syncUserPhoneIfMissing(client, null, '0947080052')).resolves.toBe(false);
    await expect(ordersRepository.syncUserPhoneIfMissing(client, 'user-1', '   ')).resolves.toBe(false);
    expect(client.query).not.toHaveBeenCalled();
  });
});

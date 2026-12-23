jest.mock('../../src/infrastructure/database/db.client', () => ({ query: jest.fn() }));
jest.mock('../../src/middlewares/cache.middleware', () => ({}));
jest.mock('../../src/core/security/riskScoring.service', () => ({}));
jest.mock('../../src/core/security/securityLogger', () => ({}));

const db = require('../../src/infrastructure/database/db.client');
const { listEventsSchema } = require('../../src/modules/events/events.validation');
const { listEventsAdminSchema } = require('../../src/modules/admin/events.list.validation');
const events = require('../../src/modules/events/events.service');
const admin = require('../../src/modules/admin/events.list.repository');

beforeEach(() => {
  db.query.mockReset().mockResolvedValue({ rows: [] });
});

test('discovery accepts strict upcoming filtering even with a keyword', async () => {
  const filters = listEventsSchema.parse({ keyword: 'concert', strict_upcoming: 'true' });
  expect(filters.strict_upcoming).toBe(true);
  expect(listEventsSchema.parse({ strict_upcoming: 'false' }).strict_upcoming).toBe(false);
  await events.getPublicEvents(filters);
  expect(db.query).toHaveBeenCalledTimes(2);
  for (const [sql, params] of db.query.mock.calls) {
    expect(sql).toContain("e.status != 'COMPLETED'");
    expect(sql).toContain("!= 'ENDED'");
    expect(params).toContainEqual(expect.any(Date));
  }
});

test('admin summary skips ticket sales and keeps full list filters and ordering', async () => {
  const input = { status: 'PENDING_REVIEW', page: 2, limit: 20 };
  await admin.findEvents(listEventsAdminSchema.parse({ ...input, view: 'summary' }));
  await admin.findEvents(listEventsAdminSchema.parse(input));
  const [[summary, args], count, [full, fullArgs], fullCount] = db.query.mock.calls;
  expect(summary).not.toMatch(/order_items|ticket_types|e\.description|event_sessions/);
  expect(full).toContain('order_items');
  expect(args).toEqual([20, 20]);
  expect(args).toEqual(fullArgs);
  expect(count).toEqual(fullCount);
  const filter = 'WHERE e.deleted_at IS NULL';
  expect(summary).toContain(filter);
  expect(summary.slice(summary.indexOf(filter))).toEqual(full.slice(full.indexOf(filter)));
});

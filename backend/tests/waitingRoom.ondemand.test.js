process.env.REDIS_FALLBACK_MEMORY = 'true';

const EventEmitter = require('events');
const db = require('../src/infrastructure/database/db.client');
const redisClientModule = require('../src/infrastructure/redis/redis.client');
const waitingRoomService = require('../src/modules/waiting-room/waitingRoom.service');
const admissionWorker = require('../src/modules/waiting-room/waitingRoom.worker');
const { requireBookingToken } = require('../src/modules/waiting-room/waitingRoom.middleware');
const { KEYS } = require('../src/modules/waiting-room/waitingRoom.constants');

const { client: redis } = redisClientModule;
const redisProto = Object.getPrototypeOf(redis);

describe('Virtual Waiting Room On-Demand & Quota-Safe Behavior', () => {
  const testEventId = '00000000-0000-4000-8000-000000000099';

  beforeEach(async () => {
    jest.restoreAllMocks();
    admissionWorker.stop();
    admissionWorker.activeEvents.clear();
    admissionWorker.emptyTicks = 0;
    waitingRoomService.invalidateConfigCache();
    waitingRoomService.trafficBuckets.clear();
    waitingRoomService.lastAutoEvalAt.clear();
    waitingRoomService.autoTriggerTimestamps.clear();
    await waitingRoomService.closePubSub();

    if (redis.isOpen) {
      await redis.del([
        KEYS.QUEUE(testEventId),
        KEYS.ACTIVE(testEventId),
        KEYS.ACTIVE_EXPIRY(testEventId),
        KEYS.META(testEventId),
      ]);
      await redis.sRem(KEYS.ACTIVE_EVENTS_SET, testEventId);
    }
  });

  afterAll(async () => {
    admissionWorker.stop();
    await waitingRoomService.closePubSub();
  });

  test('1. bootstrapFromDatabase() stays idle and sends 0 Redis commands when no events are enabled', async () => {
    const querySpy = jest.spyOn(db.pool, 'query').mockResolvedValueOnce({ rows: [] });
    const sAddSpy = jest.spyOn(redisProto, 'sAdd');
    const sMembersSpy = jest.spyOn(redisProto, 'sMembers');

    const res = await admissionWorker.bootstrapFromDatabase();

    expect(res).toEqual({ started: false, activeCount: 0 });
    expect(admissionWorker.isRunning).toBe(false);
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(sAddSpy).not.toHaveBeenCalled();
    expect(sMembersSpy).not.toHaveBeenCalled();
  });

  test('2. bootstrapFromDatabase() wakes worker when DB has enabled event, and worker auto-sleeps after 2 empty ticks', async () => {
    jest.spyOn(db.pool, 'query').mockResolvedValueOnce({
      rows: [{ id: testEventId }],
    });

    const res = await admissionWorker.bootstrapFromDatabase();

    expect(res).toEqual({ started: true, activeCount: 1 });
    expect(admissionWorker.isRunning).toBe(true);
    expect(admissionWorker.hasActiveEvent(testEventId)).toBe(true);

    // Simulate disabling the event & clearing Redis active set
    admissionWorker.notifyEventDisabled(testEventId);
    await redis.sRem(KEYS.ACTIVE_EVENTS_SET, testEventId);

    // Tick 1 empty -> still running
    await admissionWorker.processActiveQueues();
    expect(admissionWorker.isRunning).toBe(true);
    expect(admissionWorker.emptyTicks).toBe(1);

    // Tick 2 empty -> auto-stops to idle
    await admissionWorker.processActiveQueues();
    expect(admissionWorker.isRunning).toBe(false);
  });

  test('3. recordEventTraffic() + getRecentEventRps() counts traffic in RAM with 0 Redis commands', async () => {
    const incrSpy = jest.spyOn(redisProto, 'incr');
    const expireSpy = jest.spyOn(redisProto, 'expire');
    const getSpy = jest.spyOn(redisProto, 'get');

    for (let i = 0; i < 10; i++) {
      await waitingRoomService.recordEventTraffic(testEventId);
    }

    const rps = waitingRoomService.getRecentEventRps(testEventId);
    expect(rps).toBe(2); // 10 requests / 5-second window = 2 RPS
    expect(incrSpy).not.toHaveBeenCalled();
    expect(expireSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
  });

  test('4. requireBookingToken bypasses with 0 Redis commands when disabled & below threshold, and auto-triggers on high RPS', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origCacheTtl = waitingRoomService.configCacheTtlMs;
    process.env.NODE_ENV = 'development';
    waitingRoomService.configCacheTtlMs = 10000;

    try {
      const dbConfigDisabledAuto = {
        id: testEventId,
        title: 'High Load Concert',
        banner_url: '',
        thumbnail_url: '',
        status: 'PUBLISHED',
        sales_status: 'ON_SALE',
        waiting_room_config: {
          enabled: false,
          max_active: 50,
          auto_trigger: {
            auto_enabled: true,
            rps_threshold: 2, // 10 requests in 5s = 2 RPS
            utilization_threshold: 0.85,
            db_pool_pressure_threshold: 0.95,
            latency_ms_threshold: 5000,
          },
        },
        start_time: null,
        end_time: null,
      };

      jest.spyOn(db, 'query').mockImplementation(async (sql) => {
        if (sql.includes('SELECT id, title, slug')) {
          return { rows: [dbConfigDisabledAuto] };
        }
        if (sql.includes('SELECT waiting_room_config FROM events')) {
          return { rows: [{ waiting_room_config: dbConfigDisabledAuto.waiting_room_config }] };
        }
        if (sql.includes('UPDATE events SET waiting_room_config')) {
          dbConfigDisabledAuto.waiting_room_config.enabled = true;
          return { rows: [] };
        }
        return { rows: [] };
      });

      const hGetAllSpy = jest.spyOn(redisProto, 'hGetAll');
      const hLenSpy = jest.spyOn(redisProto, 'hLen');

      // First 9 requests (RPS = 1.8 < 2) -> bypasses without Redis calls
      for (let i = 0; i < 9; i++) {
        const next = jest.fn();
        await requireBookingToken(
          { body: { event_id: testEventId }, params: {}, query: {}, headers: {} },
          {},
          next
        );
        expect(next).toHaveBeenCalledWith();
      }

      expect(hGetAllSpy).not.toHaveBeenCalled();
      expect(hLenSpy).not.toHaveBeenCalled();
      expect(admissionWorker.isRunning).toBe(false);

      // 10th request hits RPS = 2.0 >= 2 -> auto-triggers, wakes AdmissionWorker, and rejects missing booking token (403)
      const next10 = jest.fn();
      await requireBookingToken(
        { body: { event_id: testEventId }, params: {}, query: {}, headers: {} },
        {},
        next10
      );

      expect(admissionWorker.isRunning).toBe(true);
      expect(admissionWorker.hasActiveEvent(testEventId)).toBe(true);
      const err = next10.mock.calls[0][0];
      expect(err).toBeDefined();
      expect(err.statusCode).toBe(403);
      expect(err.errorCode).toBe('WAITING_ROOM_TOKEN_REQUIRED');
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      waitingRoomService.configCacheTtlMs = origCacheTtl;
    }
  });

  test('5. initPubSub() skips duplicate() in fallback mode and disconnects immediately on quota error', async () => {
    const duplicateMock = jest.fn();
    redisProto.duplicate = duplicateMock;

    try {
      // In fallback mode, initPubSub should not call duplicate()
      await waitingRoomService.initPubSub();
      expect(duplicateMock).not.toHaveBeenCalled();

      // Simulate non-fallback Redis where subscriber emits ERR max requests limit exceeded
      const fakeSub = new EventEmitter();
      fakeSub.connect = jest.fn().mockResolvedValue(undefined);
      fakeSub.subscribe = jest.fn().mockImplementation(async () => {
        fakeSub.emit('error', new Error('ERR max requests limit exceeded. Limit: 500000, Usage: 500000.'));
      });
      fakeSub.disconnect = jest.fn().mockResolvedValue(undefined);

      const statusSpy = jest.spyOn(redisClientModule, 'getRedisStatus').mockReturnValue({
        mode: 'redis',
        connected: true,
        quotaExceeded: false,
      });
      duplicateMock.mockReturnValue(fakeSub);

      await waitingRoomService.initPubSub();

      expect(fakeSub.disconnect).toHaveBeenCalled();
      expect(waitingRoomService.pubsubSubscriber).toBeNull();
      statusSpy.mockRestore();
    } finally {
      delete redisProto.duplicate;
    }
  });

  test('6. processActiveQueues() cleans up 404/deleted event IDs from ACTIVE_EVENTS_SET', async () => {
    const missingEventId = '00000000-0000-4000-8000-000000000404';
    await redis.sAdd(KEYS.ACTIVE_EVENTS_SET, missingEventId);
    admissionWorker.activeEvents.add(missingEventId);

    jest.spyOn(db, 'query').mockResolvedValueOnce({ rows: [] });

    await admissionWorker.processActiveQueues();

    const members = await redis.sMembers(KEYS.ACTIVE_EVENTS_SET);
    expect(members).not.toContain(missingEventId);
    expect(admissionWorker.hasActiveEvent(missingEventId)).toBe(false);
  });
});

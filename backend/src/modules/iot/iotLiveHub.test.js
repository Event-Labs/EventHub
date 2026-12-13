const http = require('http');
const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');

jest.mock('../auth/auth.repository', () => ({
  findUserById: jest.fn(),
}));

jest.mock('../admin/devices.service', () => ({
  getDeviceDetail: jest.fn(),
}));

const authRepository = require('../auth/auth.repository');
const adminDevicesService = require('../admin/devices.service');
const app = require('../../app');
const env = require('../../config/env');
const iotLiveHub = require('./iotLiveHub');

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function closeHttpServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

function createMockSseClient() {
  const req = new EventEmitter();
  const chunks = [];
  const headers = {};
  const res = {
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    flushHeaders() {},
    write(chunk) {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    },
    end() {
      this.writableEnded = true;
    },
  };
  return { req, res, chunks, headers };
}

function parseLastSseCommand(chunks) {
  const joined = chunks.join('');
  const blocks = joined.split('\n\n').filter((b) => b.includes('event: command'));
  if (blocks.length === 0) return null;
  const last = blocks[blocks.length - 1];
  const dataLine = last.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return null;
  return JSON.parse(dataLine.slice(5).trim());
}

describe('IoT Live Command Stream & MJPEG Relay Hub', () => {
  const originalEnv = {
    INTERNAL_METRICS_KEY: process.env.INTERNAL_METRICS_KEY,
    SERVER_NODES: process.env.SERVER_NODES,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (originalEnv.INTERNAL_METRICS_KEY === undefined) {
      delete process.env.INTERNAL_METRICS_KEY;
    } else {
      process.env.INTERNAL_METRICS_KEY = originalEnv.INTERNAL_METRICS_KEY;
    }
    if (originalEnv.SERVER_NODES === undefined) {
      delete process.env.SERVER_NODES;
    } else {
      process.env.SERVER_NODES = originalEnv.SERVER_NODES;
    }
  });

  it('delivers PIN_ROI command via local SSE client and resolves hardware ACK synchronously', async () => {
    const deviceId = '11111111-1111-4111-8111-111111111111';
    const client = createMockSseClient();

    iotLiveHub.registerCommandStream(deviceId, client.req, client.res);
    expect(client.headers['content-type']).toContain('text/event-stream');
    expect(iotLiveHub.getLocalDeviceLiveStatus(deviceId).command_connected).toBe(true);

    const dispatchPromise = iotLiveHub.dispatchDeviceCommand(
      deviceId,
      'PIN_ROI',
      { enabled: true, cx: 420, cy: 610 },
      3000,
    );

    await new Promise((r) => setTimeout(r, 20));
    const cmdObj = parseLastSseCommand(client.chunks);
    expect(cmdObj).toMatchObject({
      command: 'PIN_ROI',
      enabled: true,
      cx: 420,
      cy: 610,
    });
    expect(typeof cmdObj.cmd_id).toBe('string');

    const resolved = iotLiveHub.resolveCommandAck(deviceId, cmdObj.cmd_id, {
      success: true,
      command: 'PIN_ROI',
      message: 'QR Pin (420, 610)',
      data: { enabled: true, cx: 420, cy: 610 },
    });
    expect(resolved).toBe(true);

    const result = await dispatchPromise;
    expect(result.delivered).toBe(true);
    expect(result.ack.success).toBe(true);
    expect(result.state.pin_roi).toEqual({ enabled: true, cx: 420, cy: 610 });

    client.req.emit('close');
    expect(iotLiveHub.getLocalDeviceLiveStatus(deviceId).command_connected).toBe(false);
  });

  it('fans out command over SERVER_NODES via x-internal-key when SSE is held by peer node', async () => {
    const deviceId = '22222222-2222-4222-8222-222222222222';
    const seen = [];
    const peer = await startHttpServer((req, res) => {
      if (req.url === `/internal/iot/devices/${deviceId}/command` && req.method === 'POST') {
        seen.push({ key: req.headers['x-internal-key'] });
        let body = '';
        req.on('data', (d) => {
          body += d;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              delivered: true,
              ack: {
                success: true,
                command: parsed.commandObj.command,
                message: 'IR clear',
                data: { detected: false, state: 0 },
              },
              state: {
                device_id: deviceId,
                command_connected: true,
                stream_has_frame: false,
                stream_active: false,
                viewer_count: 0,
                pin_roi: { enabled: false, cx: 500, cy: 500 },
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      process.env.INTERNAL_METRICS_KEY = 'iot-test-internal-secret';
      process.env.SERVER_NODES = `peer-1|${peer.url}`;

      const result = await iotLiveHub.dispatchDeviceCommand(deviceId, 'TEST_IR', {}, 2000);
      expect(seen).toEqual([{ key: 'iot-test-internal-secret' }]);
      expect(result.delivered).toBe(true);
      expect(result.ack).toMatchObject({
        success: true,
        command: 'TEST_IR',
        data: { detected: false, state: 0 },
      });
    } finally {
      await closeHttpServer(peer.server);
    }
  });

  it('ingests binary JPEG frame and fans it out to subscribed MJPEG admin viewer', () => {
    const deviceId = '33333333-3333-4333-8333-333333333333';
    const subscriberReq = new EventEmitter();
    const rawWrites = [];
    const headers = {};
    const subscriberRes = {
      writableEnded: false,
      destroyed: false,
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      flushHeaders() {},
      write(buf) {
        rawWrites.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
        return true;
      },
      end() {
        this.writableEnded = true;
      },
    };

    iotLiveHub.subscribeLocalMjpegStream(deviceId, subscriberReq, subscriberRes);
    expect(headers['content-type']).toContain('multipart/x-mixed-replace');

    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const stats = iotLiveHub.ingestStreamFrame(deviceId, fakeJpeg);
    expect(stats.viewerCount).toBe(1);
    expect(stats.active).toBe(true);
    expect(iotLiveHub.getLocalDeviceLiveStatus(deviceId).stream_has_frame).toBe(true);

    const payload = Buffer.concat(rawWrites);
    expect(payload.toString('latin1')).toContain('--frame\r\nContent-Type: image/jpeg');
    expect(payload.includes(fakeJpeg)).toBe(true);

    subscriberReq.emit('close');
  });

  it('enforces Admin RBAC on live-status and executes hardware test command via HTTP API', async () => {
    const deviceId = '44444444-4444-4444-8444-444444444444';
    adminDevicesService.getDeviceDetail.mockResolvedValue({ id: deviceId, status: 'ACTIVE' });

    const server = await startHttpServer(app);
    try {
      // Unauthenticated request blocked
      const noAuth = await fetch(`${server.url}/api/admin/devices/${deviceId}/live-status`);
      expect(noAuth.status).toBe(401);

      // Non-admin user blocked
      authRepository.findUserById.mockResolvedValue({
        id: 'user-1',
        status: 'ACTIVE',
      });
      const userToken = jwt.sign({ sub: 'user-1', roles: ['ORGANIZER'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
      const nonAdminRes = await fetch(`${server.url}/api/admin/devices/${deviceId}/live-status`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(nonAdminRes.status).toBe(403);

      // Admin user succeeds and dispatches command to SSE client
      authRepository.findUserById.mockResolvedValue({
        id: 'admin-1',
        status: 'ACTIVE',
      });
      const adminToken = jwt.sign({ sub: 'admin-1', roles: ['ADMIN'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });

      const sseClient = createMockSseClient();
      iotLiveHub.registerCommandStream(deviceId, sseClient.req, sseClient.res);

      // Respond with ACK automatically when command hits SSE stream
      const originalWrite = sseClient.res.write.bind(sseClient.res);
      sseClient.res.write = (chunk) => {
        const ok = originalWrite(chunk);
        const cmdObj = parseLastSseCommand([typeof chunk === 'string' ? chunk : chunk.toString('utf8')]);
        if (cmdObj?.cmd_id) {
          iotLiveHub.resolveCommandAck(deviceId, cmdObj.cmd_id, {
            success: true,
            command: cmdObj.command,
            message: 'Buzzer 150ms',
            data: { duration: 150 },
          });
        }
        return ok;
      };

      const cmdRes = await fetch(`${server.url}/api/admin/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          command: 'TEST_BUZZER',
          payload: { duration: 150 },
        }),
      });
      expect(cmdRes.status).toBe(200);
      const body = await cmdRes.json();
      expect(body.success).toBe(true);
      expect(body.data.delivered).toBe(true);
      expect(body.data.ack).toMatchObject({
        success: true,
        command: 'TEST_BUZZER',
        message: 'Buzzer 150ms',
      });

      sseClient.req.emit('close');

      // Internal route rejects wrong key
      process.env.INTERNAL_METRICS_KEY = 'secret-1';
      const internalDenied = await fetch(`${server.url}/internal/iot/devices/${deviceId}/status`, {
        headers: { 'x-internal-key': 'wrong' },
      });
      expect(internalDenied.status).toBe(403);
    } finally {
      await closeHttpServer(server.server);
    }
  });
});


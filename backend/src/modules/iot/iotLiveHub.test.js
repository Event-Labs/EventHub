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

  it('broadcasts live QR box coordinates and scanned ticket info to Admin SSE live-events', async () => {
    const deviceId = '55555555-5555-4555-8555-555555555555';
    const evClient = createMockSseClient();

    iotLiveHub.subscribeLocalLiveEvents(deviceId, evClient.req, evClient.res);
    expect(evClient.headers['content-type']).toContain('text/event-stream');

    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    iotLiveHub.ingestStreamFrame(deviceId, fakeJpeg, {
      ok: true,
      pts: [200, 200, 420, 200, 420, 420, 200, 420],
    });

    await iotLiveHub.recordScanEvent(deviceId, {
      ticket_code: 'TK-998877',
      buyer_name: 'Nguyen Van A',
      ticket_type_name: 'VIP',
      seat_label: 'A12',
      result: 'OK',
      success: true,
      message: 'Check-in thanh cong',
    });

    const sseOutput = evClient.chunks.join('');
    expect(sseOutput).toContain('event: snapshot');
    expect(sseOutput).toContain('event: qr_box');
    expect(sseOutput).toContain('"pts":[200,200,420,200,420,420,200,420]');
    expect(sseOutput).toContain('event: scan');
    expect(sseOutput).toContain('"ticket_code":"TK-998877"');
    expect(sseOutput).toContain('"buyer_name":"Nguyen Van A"');

    const status = iotLiveHub.getLocalDeviceLiveStatus(deviceId);
    expect(status.qr_box).toMatchObject({ ok: true, pts: [200, 200, 420, 200, 420, 420, 200, 420] });
    expect(status.last_scan).toMatchObject({ ticket_code: 'TK-998877', seat_label: 'A12' });

    evClient.req.emit('close');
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

      // Internal frame relay endpoint delivers JPEG frame & X-Qr-Box to local MJPEG subscriber
      const mjpegSub = createMockSseClient();
      const mjpegChunks = [];
      mjpegSub.res.write = (buf) => {
        mjpegChunks.push(Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf));
        return true;
      };
      iotLiveHub.subscribeLocalMjpegStream(deviceId, mjpegSub.req, mjpegSub.res);

      const jpegStub = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
      const frameRelayRes = await fetch(`${server.url}/internal/iot/devices/${deviceId}/frame`, {
        method: 'POST',
        headers: {
          'x-internal-key': 'secret-1',
          'Content-Type': 'application/octet-stream',
          'x-qr-box': '1,100,100,300,100,300,300,100,300',
        },
        body: jpegStub,
      });
      expect(frameRelayRes.status).toBe(200);
      const relayJson = await frameRelayRes.json();
      expect(relayJson.success).toBe(true);
      expect(relayJson.viewerCount).toBeGreaterThanOrEqual(1);
      expect(mjpegChunks.join('')).toContain('--frame\r\nContent-Type: image/jpeg');
      expect(iotLiveHub.getLocalDeviceLiveStatus(deviceId).qr_box).toMatchObject({
        ok: true,
        pts: [100, 100, 300, 100, 300, 300, 100, 300],
      });
      mjpegSub.req.emit('close');

      // SET_WIFI requires non-empty ssid and succeeds when provided
      const badWifiRes = await fetch(`${server.url}/api/admin/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          command: 'SET_WIFI',
          payload: { ssid: '', password: '123' },
        }),
      });
      expect(badWifiRes.status).toBe(400);

      const sseWifiClient = createMockSseClient();
      iotLiveHub.registerCommandStream(deviceId, sseWifiClient.req, sseWifiClient.res);
      const origWifiWrite = sseWifiClient.res.write.bind(sseWifiClient.res);
      sseWifiClient.res.write = (chunk) => {
        const ok = origWifiWrite(chunk);
        const cmdObj = parseLastSseCommand([typeof chunk === 'string' ? chunk : chunk.toString('utf8')]);
        if (cmdObj?.cmd_id && cmdObj.command === 'SET_WIFI') {
          iotLiveHub.resolveCommandAck(deviceId, cmdObj.cmd_id, {
            success: true,
            command: 'SET_WIFI',
            message: 'Da luu Wi-Fi',
            data: { ssid: cmdObj.ssid, reconnecting: true },
          });
        }
        return ok;
      };
      const goodWifiRes = await fetch(`${server.url}/api/admin/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          command: 'SET_WIFI',
          payload: { ssid: 'EventHub-VIP', password: 'secret-password' },
        }),
      });
      expect(goodWifiRes.status).toBe(200);
      const wifiBody = await goodWifiRes.json();
      expect(wifiBody.data.delivered).toBe(true);
      expect(wifiBody.data.ack.data).toMatchObject({ ssid: 'EventHub-VIP', reconnecting: true });
      sseWifiClient.req.emit('close');
    } finally {
      await closeHttpServer(server.server);
    }
  });

  it('tracks LED and gate hardware_state from command ACKs and telemetry and broadcasts hardware_state SSE', async () => {
    const deviceId = '66666666-6666-4666-8666-666666666666';
    const cmdClient = createMockSseClient();
    const liveSub = createMockSseClient();

    iotLiveHub.registerCommandStream(deviceId, cmdClient.req, cmdClient.res);
    iotLiveHub.subscribeLocalLiveEvents(deviceId, liveSub.req, liveSub.res);

    expect(iotLiveHub.getLocalDeviceLiveStatus(deviceId).hardware_state).toEqual({
      led_green: null,
      led_red: null,
      gate_state: null,
      ir_testing: false,
    });

    const ledOnPromise = iotLiveHub.dispatchDeviceCommand(deviceId, 'TEST_LED_GREEN', { state: 1 }, 2000);
    await new Promise((r) => setTimeout(r, 20));
    const ledOnCmd = parseLastSseCommand(cmdClient.chunks);
    iotLiveHub.resolveCommandAck(deviceId, ledOnCmd.cmd_id, {
      success: true,
      command: 'TEST_LED_GREEN',
      message: 'LED Xanh da bat',
    });
    const ledOnRes = await ledOnPromise;
    expect(ledOnRes.state.hardware_state.led_green).toBe(true);

    const servoOpenPromise = iotLiveHub.dispatchDeviceCommand(
      deviceId,
      'TEST_SERVO',
      { action: 'open_15s', angle: 85 },
      2000,
    );
    await new Promise((r) => setTimeout(r, 20));
    const servoOpenCmd = parseLastSseCommand(cmdClient.chunks);
    iotLiveHub.resolveCommandAck(deviceId, servoOpenCmd.cmd_id, {
      success: true,
      command: 'TEST_SERVO',
      message: 'Dang mo cong (IR)',
    });
    const servoOpenRes = await servoOpenPromise;
    expect(servoOpenRes.state.hardware_state.gate_state).toBe('OPEN');
    expect(servoOpenRes.state.hardware_state.ir_testing).toBe(true);

    // ESP telemetry / heartbeat reports gate closed and green LED off
    iotLiveHub.updateDeviceTelemetry(deviceId, {
      gate_state: 'CLOSED',
      led_green: 0,
    });
    const finalStatus = iotLiveHub.getLocalDeviceLiveStatus(deviceId);
    expect(finalStatus.hardware_state).toEqual({
      led_green: false,
      led_red: null,
      gate_state: 'CLOSED',
      ir_testing: false,
    });

    const sseOutput = liveSub.chunks.join('');
    expect(sseOutput).toContain('event: hardware_state');

    cmdClient.req.emit('close');
    liveSub.req.emit('close');
  });
});


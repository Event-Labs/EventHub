const http = require('http');
const jwt = require('jsonwebtoken');

jest.mock('../auth/auth.repository', () => ({
  findUserById: jest.fn(),
}));

jest.mock('./staffDevices.repository', () => ({
  listAuthorizedDevices: jest.fn(),
  getAuthorizedStats: jest.fn(),
  findAuthorizedDeviceById: jest.fn(),
  deviceExists: jest.fn(),
}));

jest.mock('../admin/devices.repository', () => ({
  findById: jest.fn(),
  getRecentCheckIns: jest.fn(),
  getDeviceHistory: jest.fn(),
  getDeviceHistoryStats: jest.fn(),
  updateDeviceConfig: jest.fn(),
  setDeviceStatus: jest.fn(),
}));

jest.mock('../iot/iot.service', () => ({
  scanTicket: jest.fn(),
}));

jest.mock('../iot/iotLiveHub', () => ({
  getClusterDeviceLiveStatus: jest.fn(),
  dispatchDeviceCommand: jest.fn(),
  pipeStreamToAdmin: jest.fn((id, req, res) => res.status(200).end()),
  pipeLiveEventsToAdmin: jest.fn((id, req, res) => res.status(200).end()),
  getDefaultCommandWaitAckMs: jest.fn(() => 4500),
}));

const authRepository = require('../auth/auth.repository');
const staffDevicesRepository = require('./staffDevices.repository');
const adminDevicesRepository = require('../admin/devices.repository');
const staffDevicesService = require('./staffDevices.service');
const iotService = require('../iot/iot.service');
const iotLiveHub = require('../iot/iotLiveHub');
const app = require('../../app');
const env = require('../../config/env');

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`,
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

describe('Staff IoT Devices Module (Shared Gate RBAC & MAC Redaction)', () => {
  const staffId = '11111111-1111-4111-8111-111111111111';
  const deviceId = '22222222-2222-4222-8222-222222222222';
  const eventId = '33333333-3333-4333-8333-333333333333';
  const gateId = '44444444-4444-4444-8444-444444444444';

  const sampleDeviceWithSecretFields = {
    id: deviceId,
    name: 'ESP32 Cổng A1',
    mac_address: 'AA:BB:CC:DD:EE:FF',
    pairing_code: '998877',
    pending_secret_plain: 'secret-plain',
    secret_hash: 'hash-val',
    status: 'ACTIVE',
    assigned_event_id: eventId,
    assigned_gate_id: gateId,
    assigned_gate: 'Cổng A1',
    auto_confirm: true,
    is_online: true,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('strips mac_address and sensitive pairing/secret fields across list, detail, history, and update', async () => {
    staffDevicesRepository.listAuthorizedDevices.mockResolvedValue([sampleDeviceWithSecretFields]);
    staffDevicesRepository.getAuthorizedStats.mockResolvedValue({
      total: 1,
      online: 1,
      auto_confirm_count: 1,
      disabled: 0,
    });

    const listed = await staffDevicesService.listDevices(staffId);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].mac_address).toBeUndefined();
    expect(listed.items[0].pairing_code).toBeUndefined();
    expect(listed.items[0].secret_hash).toBeUndefined();
    expect(listed.items[0].pending_secret_plain).toBeUndefined();
    expect(listed.items[0].name).toBe('ESP32 Cổng A1');

    staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(sampleDeviceWithSecretFields);
    adminDevicesRepository.getRecentCheckIns.mockResolvedValue([]);
    adminDevicesRepository.getDeviceHistoryStats.mockResolvedValue({ total_scans: 0 });
    adminDevicesRepository.getDeviceHistory.mockResolvedValue({ page: 1, limit: 20, total: 0, total_pages: 1, items: [] });
    adminDevicesRepository.updateDeviceConfig.mockResolvedValue({
      ...sampleDeviceWithSecretFields,
      name: 'Cổng A1 Mới',
      auto_confirm: false,
    });

    const detail = await staffDevicesService.getDeviceDetail(staffId, deviceId);
    expect(detail.device.mac_address).toBeUndefined();
    expect(adminDevicesRepository.getRecentCheckIns).toHaveBeenCalledWith(
      deviceId,
      20,
      expect.objectContaining({ includeSharedGate: true, hideMac: true }),
    );

    const history = await staffDevicesService.getDeviceHistory(staffId, deviceId, { page: 1, limit: 20 });
    expect(history.device.mac_address).toBeUndefined();
    expect(adminDevicesRepository.getDeviceHistory).toHaveBeenCalledWith(
      deviceId,
      { page: 1, limit: 20 },
      expect.objectContaining({ includeSharedGate: true, hideMac: true }),
    );

    const updated = await staffDevicesService.updateDevice(staffId, deviceId, {
      name: 'Cổng A1 Mới',
      auto_confirm: false,
    });
    expect(updated.mac_address).toBeUndefined();
    expect(updated.name).toBe('Cổng A1 Mới');
    expect(adminDevicesRepository.updateDeviceConfig).toHaveBeenCalledWith(deviceId, {
      name: 'Cổng A1 Mới',
      autoConfirm: false,
    });
  });

  it('rejects with 403 Forbidden if device exists but staff is NOT assigned to the same gate', async () => {
    staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(null);
    staffDevicesRepository.deviceExists.mockResolvedValue({ id: deviceId, status: 'ACTIVE' });

    await expect(staffDevicesService.assertStaffDeviceAccess(staffId, deviceId)).rejects.toMatchObject({
      statusCode: 403,
      message: expect.stringContaining('cùng cổng'),
    });
  });

  it('rejects with 404 Not Found if device does not exist', async () => {
    staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(null);
    staffDevicesRepository.deviceExists.mockResolvedValue(null);

    await expect(staffDevicesService.assertStaffDeviceAccess(staffId, deviceId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('blocks live command dispatch on DISABLED devices with 400 Invalid Input', async () => {
    staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue({
      ...sampleDeviceWithSecretFields,
      status: 'DISABLED',
    });

    await expect(
      staffDevicesService.assertStaffDeviceAccess(staffId, deviceId, { requireActive: true }),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('passes internal rawDevice to iotService.scanTicket on confirmTicket without returning MAC', async () => {
    staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(sampleDeviceWithSecretFields);
    adminDevicesRepository.findById.mockResolvedValue(sampleDeviceWithSecretFields);
    iotService.scanTicket.mockResolvedValue({
      httpStatus: 200,
      body: { success: true, result: 'OK', ticket_code: 'EH-123' },
    });

    const res = await staffDevicesService.confirmTicket(staffId, deviceId, 'EH-123');
    expect(res.httpStatus).toBe(200);
    expect(iotService.scanTicket).toHaveBeenCalledWith(sampleDeviceWithSecretFields, {
      qr_code: 'EH-123',
      action: 'checkin',
    });
  });

  it('enforces STAFF RBAC, gate access, and MAC omission over HTTP routes', async () => {
    const server = await startHttpServer(app);
    try {
      const noAuth = await fetch(`${server.url}/api/staff/devices`);
      expect(noAuth.status).toBe(401);

      authRepository.findUserById.mockResolvedValue({ id: 'org-1', status: 'ACTIVE' });
      const orgToken = jwt.sign({ sub: 'org-1', roles: ['ORGANIZER'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });
      const orgRes = await fetch(`${server.url}/api/staff/devices`, {
        headers: { Authorization: `Bearer ${orgToken}` },
      });
      expect(orgRes.status).toBe(403);

      authRepository.findUserById.mockResolvedValue({ id: staffId, status: 'ACTIVE' });
      const staffToken = jwt.sign({ sub: staffId, roles: ['STAFF'] }, env.JWT_ACCESS_SECRET, { expiresIn: '10m' });

      // Gate mismatch blocks stream and command
      staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(null);
      staffDevicesRepository.deviceExists.mockResolvedValue({ id: deviceId, status: 'ACTIVE' });
      const deniedCmd = await fetch(`${server.url}/api/staff/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${staffToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ command: 'TEST_BUZZER', payload: { duration: 150 } }),
      });
      expect(deniedCmd.status).toBe(403);

      // Shared gate staff succeeds and receives sanitized payload (no mac_address)
      staffDevicesRepository.findAuthorizedDeviceById.mockResolvedValue(sampleDeviceWithSecretFields);
      iotLiveHub.dispatchDeviceCommand.mockResolvedValue({
        delivered: true,
        ack: { success: true, command: 'TEST_BUZZER', message: 'Buzzer 150ms' },
      });
      const okCmd = await fetch(`${server.url}/api/staff/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${staffToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ command: 'TEST_BUZZER', payload: { duration: 150 } }),
      });
      expect(okCmd.status).toBe(200);
      const okJson = await okCmd.json();
      expect(okJson.data.delivered).toBe(true);

      staffDevicesRepository.listAuthorizedDevices.mockResolvedValue([sampleDeviceWithSecretFields]);
      staffDevicesRepository.getAuthorizedStats.mockResolvedValue({ total: 1, online: 1, auto_confirm_count: 1, disabled: 0 });
      const listRes = await fetch(`${server.url}/api/staff/devices`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      expect(listRes.status).toBe(200);
      const listJson = await listRes.json();
      expect(listJson.data.items[0].mac_address).toBeUndefined();
      expect(JSON.stringify(listJson.data)).not.toContain('AA:BB:CC:DD:EE:FF');
    } finally {
      await closeHttpServer(server.server);
    }
  });
});


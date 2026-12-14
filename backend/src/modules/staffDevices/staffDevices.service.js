const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const adminDevicesRepository = require('../admin/devices.repository');
const adminDevicesService = require('../admin/devices.service');
const iotService = require('../iot/iot.service');
const staffDevicesRepository = require('./staffDevices.repository');

function sanitizeDeviceForStaff(device) {
  if (!device) return null;
  const safe = { ...device };
  delete safe.mac_address;
  delete safe.pairing_code;
  delete safe.pairing_expires_at;
  delete safe.pending_secret_plain;
  delete safe.secret_hash;
  delete safe.has_pending_claim;
  delete safe.has_secret;
  delete safe.approved_by;
  delete safe.approved_by_name;
  if (!safe.name || String(safe.name).trim() === '') {
    safe.name = 'Thiết bị ESP32';
  }
  return safe;
}

class StaffDevicesService {
  async assertStaffDeviceAccess(staffId, deviceId, { requireActive = false } = {}) {
    const authorized = await staffDevicesRepository.findAuthorizedDeviceById(staffId, deviceId);
    if (!authorized) {
      const existing = await staffDevicesRepository.deviceExists(deviceId);
      if (!existing) {
        throw new AppError('Không tìm thấy thiết bị check-in.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      throw new AppError(
        'Bạn chỉ có quyền quản lý thiết bị được phân công cùng cổng với bạn.',
        403,
        ErrorCodes.AUTH_FORBIDDEN,
      );
    }

    if (requireActive && authorized.status !== 'ACTIVE') {
      throw new AppError(
        'Thiết bị đang bị tạm khóa hoặc chưa ở trạng thái hoạt động.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    return sanitizeDeviceForStaff(authorized);
  }

  async listDevices(staffId, filters = {}) {
    const [items, stats] = await Promise.all([
      staffDevicesRepository.listAuthorizedDevices(staffId, filters),
      staffDevicesRepository.getAuthorizedStats(staffId),
    ]);

    return {
      items: items.map(sanitizeDeviceForStaff),
      stats,
    };
  }

  buildSharedGateContext(device) {
    const ctx = adminDevicesService.buildSharedGateContext(device);
    if (!ctx) return { hideMac: true };
    return { ...ctx, hideMac: true };
  }

  async getDeviceDetail(staffId, deviceId) {
    const device = await this.assertStaffDeviceAccess(staffId, deviceId);
    const sharedGateCtx = this.buildSharedGateContext(device);

    const [recentCheckIns, scanStats] = await Promise.all([
      adminDevicesRepository.getRecentCheckIns(deviceId, 20, sharedGateCtx),
      adminDevicesRepository.getDeviceHistoryStats(deviceId, sharedGateCtx),
    ]);

    return {
      device,
      recent_checkins: recentCheckIns,
      scan_stats: scanStats,
    };
  }

  async getDeviceHistory(staffId, deviceId, filters = {}) {
    const device = await this.assertStaffDeviceAccess(staffId, deviceId);
    const sharedGateCtx = this.buildSharedGateContext(device);

    const [history, stats] = await Promise.all([
      adminDevicesRepository.getDeviceHistory(deviceId, filters, sharedGateCtx),
      adminDevicesRepository.getDeviceHistoryStats(deviceId, sharedGateCtx),
    ]);

    return {
      device,
      stats,
      pagination: {
        page: history.page,
        limit: history.limit,
        total: history.total,
        total_pages: history.total_pages,
      },
      items: history.items,
    };
  }

  async updateDevice(staffId, deviceId, payload) {
    await this.assertStaffDeviceAccess(staffId, deviceId);

    const updated = await adminDevicesRepository.updateDeviceConfig(deviceId, {
      name: payload.name,
      autoConfirm: payload.auto_confirm,
    });

    return sanitizeDeviceForStaff(updated);
  }

  async disableDevice(staffId, deviceId) {
    await this.assertStaffDeviceAccess(staffId, deviceId);
    const updated = await adminDevicesRepository.setDeviceStatus(deviceId, 'DISABLED');
    return sanitizeDeviceForStaff(updated);
  }

  async enableDevice(staffId, deviceId) {
    const current = await this.assertStaffDeviceAccess(staffId, deviceId);
    if (current.status === 'ACTIVE') {
      return current;
    }
    const updated = await adminDevicesRepository.setDeviceStatus(deviceId, 'ACTIVE');
    return sanitizeDeviceForStaff(updated);
  }

  async confirmTicket(staffId, deviceId, ticketCode) {
    await this.assertStaffDeviceAccess(staffId, deviceId, { requireActive: true });
    const rawDevice = await adminDevicesRepository.findById(deviceId);
    if (!rawDevice) {
      throw new AppError('Không tìm thấy thiết bị check-in.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    return iotService.scanTicket(rawDevice, {
      qr_code: ticketCode,
      action: 'checkin',
    });
  }
}

module.exports = new StaffDevicesService();
module.exports.sanitizeDeviceForStaff = sanitizeDeviceForStaff;


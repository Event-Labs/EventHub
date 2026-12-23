const iotRepository = require('./iot.repository');
const ticketsService = require('../tickets/tickets.service');
const iotLiveHub = require('./iotLiveHub');
const notificationsService = require('../notifications/notifications.service');
const logger = require('../../core/logger');
const {
  PAIRING_TTL_MINUTES,
  POLL_INTERVAL_SEC,
  normalizeMacAddress,
  sha256Hex,
  timingSafeEqualHex,
  generatePairingCode,
  generateRandomToken,
} = require('./iot.utils');

async function generateUniquePairingCode() {
  for (let i = 0; i < 8; i += 1) {
    const code = generatePairingCode();
    // eslint-disable-next-line no-await-in-loop
    const exists = await iotRepository.pairingCodeExists(code);
    if (!exists) return code;
  }
  return generatePairingCode();
}

function buildDeviceConfigPayload(device) {
  const payload = {
    assigned_event_id: device?.assigned_event_id || null,
    event_code: device?.event_code || null,
    event_name: device?.event_name || null,
    auto_confirm: Boolean(device?.auto_confirm),
    config_version: Number(device?.config_version || 1),
  };

  if (device && ('assigned_gate_id' in device || 'assigned_gate' in device)) {
    payload.assigned_gate_id = device.assigned_gate_id || null;
    payload.gate_name = device.assigned_gate || null;
  }

  return payload;
}

class IotService {
  async registerDevice(payload, clientIp) {
    const macAddress = normalizeMacAddress(payload.mac_address);
    if (!macAddress) {
      return {
        httpStatus: 400,
        body: {
          success: false,
          result: 'INVALID_MAC',
          message: 'Dia chi MAC khong hop le',
        },
      };
    }

    const existing = await iotRepository.findByMac(macAddress);
    if (existing && existing.status === 'ACTIVE') {
      return {
        httpStatus: 409,
        body: {
          success: false,
          status: 'ACTIVE',
          result: 'REPAIR_REQUIRED',
          device_id: existing.id,
          message: 'Thiet bi da duoc kich hoat. Vui long nho Admin reset/re-pair de ghep noi lai',
        },
      };
    }

    if (existing && existing.status === 'DISABLED') {
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: 'DISABLED',
          result: 'DEVICE_DISABLED',
          device_id: existing.id,
          message: 'Thiet bi da bi khoa boi Admin',
        },
      };
    }

    if (existing && existing.status === 'REVOKED') {
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: 'REVOKED',
          result: 'DEVICE_REVOKED',
          device_id: existing.id,
          message: 'Thiet bi da bi thu hoi quyen truy cap. Vui long lien he Admin de cap lai',
        },
      };
    }

    if (
      existing &&
      existing.status === 'PENDING' &&
      existing.pairing_expires_at &&
      new Date(existing.pairing_expires_at).getTime() > Date.now() &&
      existing.last_ip &&
      clientIp &&
      existing.last_ip !== clientIp
    ) {
      return {
        httpStatus: 409,
        body: {
          success: false,
          status: 'PENDING',
          result: 'PAIRING_IN_PROGRESS',
          device_id: existing.id,
          message: 'Thiet bi dang trong phien ghep noi tu dia chi IP khac',
        },
      };
    }

    const pairingCode = await generateUniquePairingCode();
    const claimToken = generateRandomToken(32);
    const claimTokenHash = sha256Hex(claimToken);
    const pairingExpiresAt = new Date(Date.now() + PAIRING_TTL_MINUTES * 60 * 1000);

    const device = await iotRepository.upsertPendingDevice({
      macAddress,
      hardware: payload.hardware || null,
      firmwareVersion: payload.firmware_version || null,
      pairingCode,
      claimTokenHash,
      pairingExpiresAt,
      lastIp: clientIp,
    });

    notificationsService.notifyAdmins({
      title: 'Thiết bị ESP32 mới chờ ghép nối',
      content: `Thiết bị ESP32 (MAC: ${macAddress}, Mã ghép nối: ${pairingCode}) đang chờ Admin phê duyệt và ghép nối.`,
      type: 'SYSTEM',
      metadata: {
        device_id: device.id,
        mac_address: macAddress,
        pairing_code: pairingCode,
        action_url: '/admin/devices',
      },
    }).catch((err) => logger.warn(`[NOTIFY_ADMIN_ESP32_FAIL] ${err.message}`));

    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'PENDING',
        device_id: device.id,
        pairing_code: pairingCode,
        claim_token: claimToken,
        poll_interval_sec: POLL_INTERVAL_SEC,
      },
    };
  }

  async getPairingStatus({ macAddress: rawMac, claimToken, clientIp }) {
    const macAddress = normalizeMacAddress(rawMac);
    if (!macAddress) {
      return {
        httpStatus: 400,
        body: {
          success: false,
          result: 'INVALID_MAC',
          message: 'Dia chi MAC khong hop le',
        },
      };
    }

    if (!claimToken) {
      return {
        httpStatus: 401,
        body: {
          success: false,
          result: 'UNAUTHORIZED',
          message: 'Thieu X-Claim-Token',
        },
      };
    }

    const device = await iotRepository.findByMac(macAddress);
    if (!device || !device.claim_token_hash) {
      return {
        httpStatus: 401,
        body: {
          success: false,
          result: 'UNAUTHORIZED',
          message: 'Phien ghep noi khong hop le hoac da hoan tat',
        },
      };
    }

    if (!timingSafeEqualHex(sha256Hex(claimToken), device.claim_token_hash)) {
      return {
        httpStatus: 401,
        body: {
          success: false,
          result: 'UNAUTHORIZED',
          message: 'X-Claim-Token khong khop',
        },
      };
    }

    if (device.pairing_expires_at && new Date(device.pairing_expires_at).getTime() <= Date.now()) {
      return {
        httpStatus: 410,
        body: {
          success: false,
          result: 'PAIRING_EXPIRED',
          message: 'Ma ghep noi da het han, vui long dang ky lai',
        },
      };
    }

    if (device.status === 'DISABLED' || device.status === 'REVOKED') {
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: device.status,
          result: 'DEVICE_DISABLED',
          message: 'Thiet bi da bi khoa boi Admin',
        },
      };
    }

    if (device.status === 'PENDING') {
      return {
        httpStatus: 200,
        body: {
          success: true,
          status: 'PENDING',
        },
      };
    }

    if (device.status === 'ACTIVE') {
      const claimResult = await iotRepository.claimPendingSecretAtomic(device.id, clientIp);
      if (claimResult.state !== 'CLAIMED') {
        return {
          httpStatus: 410,
          body: {
            success: false,
            result: 'CLAIM_EXPIRED',
            message: 'Secret da duoc nhan hoac het han, vui long nho Admin re-pair',
          },
        };
      }

      const claimedDevice = claimResult.device;
      const claimBody = {
        success: true,
        status: 'ACTIVE',
        device_id: claimedDevice.id,
        device_secret: claimResult.deviceSecret,
        assigned_event_id: claimedDevice.assigned_event_id || null,
        event_code: claimedDevice.event_code || null,
        event_name: claimedDevice.event_name || null,
        auto_confirm: Boolean(claimedDevice.auto_confirm),
        config_version: Number(claimedDevice.config_version || 1),
      };
      if ('assigned_gate_id' in claimedDevice || 'assigned_gate' in claimedDevice) {
        claimBody.assigned_gate_id = claimedDevice.assigned_gate_id || null;
        claimBody.gate_name = claimedDevice.assigned_gate || null;
      }
      return {
        httpStatus: 200,
        body: claimBody,
      };
    }

    return {
      httpStatus: 400,
      body: {
        success: false,
        result: 'INVALID_STATE',
        message: 'Trang thai thiet bi khong hop le',
      },
    };
  }

  async recordHeartbeat(device, payload, clientIp) {
    const telemetry = {
      rssi: payload.rssi,
      ip: payload.ip || clientIp,
      freeHeap: payload.free_heap,
      uptimeSec: payload.uptime_sec,
      firmwareVersion: payload.firmware_version,
    };
    iotLiveHub.updateDeviceTelemetry?.(device.id, {
      wifi_ssid: payload.wifi_ssid,
      ip: telemetry.ip,
      rssi: telemetry.rssi,
      led_green: payload.led_green,
      led_red: payload.led_red,
      gate_state: payload.gate_state,
      gate_open: payload.gate_open,
      ir_testing: payload.ir_testing,
    });

    const hasOverride = typeof payload.auto_confirm_override === 'boolean';
    if (!hasOverride) {
      const updated = await iotRepository.updateHeartbeat(device.id, telemetry);
      const current = updated || device;

      return {
        httpStatus: 200,
        body: {
          success: true,
          status: current.status,
          device_name: current.name || null,
          ...buildDeviceConfigPayload(current),
        },
      };
    }

    const baseVersion = payload.base_config_version;
    const currentVersion = Number(device.config_version || 1);
    const currentAutoConfirm = Boolean(device.auto_confirm);
    const requestedAutoConfirm = payload.auto_confirm_override;

    const versionMatches = typeof baseVersion === 'number' && baseVersion === currentVersion;
    const valueAlreadyMatches = requestedAutoConfirm === currentAutoConfirm;

    if (device.status === 'ACTIVE' && (versionMatches || valueAlreadyMatches)) {
      const result = await iotRepository.updateHeartbeatWithAutoConfirm(device.id, {
        ...telemetry,
        autoConfirm: requestedAutoConfirm,
        expectedConfigVersion: currentVersion,
      });

      const current = result?.device || device;
      const applied = Boolean(result?.applied);

      return {
        httpStatus: 200,
        body: {
          success: true,
          status: current.status,
          device_name: current.name || null,
          config_applied: applied,
          ...buildDeviceConfigPayload(current),
        },
      };
    }

    const updated = await iotRepository.updateHeartbeat(device.id, telemetry);
    const current = updated || device;
    const resolvedMatchesAfterRefresh =
      current.status === 'ACTIVE' && Boolean(current.auto_confirm) === requestedAutoConfirm;

    return {
      httpStatus: 200,
      body: {
        success: true,
        status: current.status,
        device_name: current.name || null,
        config_applied: resolvedMatchesAfterRefresh,
        ...buildDeviceConfigPayload(current),
      },
    };
  }

  async scanTicket(device, payload) {
    const result = await ticketsService.scanTicketForDevice(device, {
      qrCode: payload.qr_code,
      action: payload.action,
    });

    const { httpStatus, _logMeta, ...body } = result;

    if (device?.id && typeof iotRepository.recordScanLog === 'function') {
      try {
        const logPayload = {
          deviceId: device.id,
          eventId: _logMeta?.eventId ?? device.assigned_event_id ?? null,
          ticketId: _logMeta?.ticketId ?? null,
          ticketCode: body.ticket_code || null,
          qrCodeRaw: typeof payload.qr_code === 'string' ? payload.qr_code.slice(0, 255) : null,
          action: payload.action || 'auto',
          result: body.result || 'UNKNOWN',
          success: Boolean(body.success),
          message: body.message || null,
          attendeeName: _logMeta?.attendeeName ?? null,
        };
        if (device.assigned_gate_id || device.assigned_gate) {
          logPayload.gateId = device.assigned_gate_id || null;
          logPayload.gateName = device.assigned_gate || null;
        }
        await iotRepository.recordScanLog(logPayload);
      } catch (_err) {
        // Không làm hỏng phản hồi quét vé nếu ghi lịch sử gặp lỗi tạm thời
      }
    }

    if (device?.id && typeof iotLiveHub.recordScanEvent === 'function') {
      iotLiveHub
        .recordScanEvent(device.id, {
          ticket_code: body.ticket_code || null,
          ticket_status: body.ticket_status || null,
          buyer_name: body.buyer_name || _logMeta?.attendeeName || null,
          buyer_email: body.buyer_email || null,
          buyer_phone: body.buyer_phone || null,
          ticket_type_name: body.ticket_type_name || null,
          ticket_price: body.ticket_price ?? null,
          seat_label: body.seat_label || null,
          order_code: body.order_code || null,
          order_status: body.order_status || null,
          event_name: body.event_name || device.event_name || null,
          event_code: body.event_code || device.event_code || null,
          session_name: body.session_name || null,
          session_start_time: body.session_start_time || null,
          session_end_time: body.session_end_time || null,
          gate_name: body.gate_name || device.assigned_gate || null,
          action: payload.action || 'auto',
          result: body.result || 'UNKNOWN',
          success: Boolean(body.success),
          message: body.message || null,
          checked_in_at: body.checked_in_at || null,
          checked_in_by: body.checked_in_by || null,
          scanned_at: new Date().toISOString(),
        })
        .catch(() => {});
    }

    return {
      httpStatus,
      body: {
        ...body,
        device_config: buildDeviceConfigPayload(device),
      },
    };
  }

  async getDeviceHistory(device, query = {}) {
    const eventFilter = query.event_only && device.assigned_event_id ? device.assigned_event_id : '';
    const hasSharedGate = Boolean(
      device?.assigned_event_id && (device?.assigned_gate_id || device?.assigned_gate),
    );
    const sharedGateOptions = hasSharedGate
      ? {
          includeSharedGate: true,
          assignedEventId: device.assigned_event_id,
          assignedGateId: device.assigned_gate_id || null,
          assignedGate: device.assigned_gate || null,
        }
      : {};

    const sourceFilter = query.source && query.source !== 'ALL' ? query.source : undefined;
    const queryOptions = {
      page: query.page || 1,
      limit: query.limit || 10,
      result: query.result || 'ALL',
      eventId: eventFilter,
      ...sharedGateOptions,
    };
    if (sourceFilter) {
      queryOptions.source = sourceFilter;
    }

    const [history, stats] = await Promise.all([
      iotRepository.queryDeviceHistory(device.id, queryOptions),
      hasSharedGate
        ? iotRepository.getDeviceHistoryStats(device.id, sharedGateOptions)
        : iotRepository.getDeviceHistoryStats(device.id),
    ]);

    const responseBody = {
      success: true,
      device_id: device.id,
      device_name: device.name || null,
      pagination: {
        page: history.page,
        limit: history.limit,
        total: history.total,
        has_more: history.page * history.limit < history.total,
      },
      stats,
      items: history.items.map((item) => {
        const mapped = {
          id: item.id,
          ticket_code: item.ticket_code || null,
          attendee_name: item.attendee_name || null,
          event_id: item.event_id || null,
          event_code: item.event_code || null,
          event_name: item.event_title || null,
          action: item.action,
          result: item.result,
          success: Boolean(item.success),
          message: item.message || null,
          scanned_at: item.scanned_at,
        };
        if (item.source !== undefined) mapped.source = item.source;
        if (item.actor_name !== undefined) mapped.actor_name = item.actor_name;
        if (item.gate_name !== undefined) mapped.gate_name = item.gate_name;
        if (item.ticket_type_name !== undefined) mapped.ticket_type_name = item.ticket_type_name;
        if (item.seat_label !== undefined) mapped.seat = item.seat_label;
        return mapped;
      }),
    };

    if (hasSharedGate) {
      responseBody.assigned_gate_id = device.assigned_gate_id || null;
      responseBody.gate_name = device.assigned_gate || null;
      responseBody.shared_gate_history = true;
    }

    return {
      httpStatus: 200,
      body: responseBody,
    };
  }
}

module.exports = new IotService();


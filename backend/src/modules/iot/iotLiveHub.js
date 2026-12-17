const crypto = require('crypto');
const env = require('../../config/env');
const { parseServerNodes } = require('../admin/serverHealth.service');

const INTERNAL_IOT_TIMEOUT_MS = 2500;
const STREAM_LEASE_MS = 20_000;
const FRAME_STALE_MS = 10_000;

const commandClients = new Map(); // deviceId -> Set<res>
const pendingAcks = new Map(); // cmdId -> { resolve, timer }
const streamFrames = new Map(); // deviceId -> { buffer, updatedAt }
const streamSubscribers = new Map(); // deviceId -> Set<res>
const liveEventSubscribers = new Map(); // deviceId -> Set<res>
const deviceLiveStates = new Map(); // deviceId -> { pin_roi, qr_box, last_scan, recent_scans, stream_active, stream_until, last_ack, updatedAt }

function getOrCreateState(deviceId) {
  let st = deviceLiveStates.get(deviceId);
  if (!st) {
    st = {
      pin_roi: { enabled: false, cx: 500, cy: 500 },
      qr_box: null,
      qr_box_updated_at: 0,
      last_scan: null,
      recent_scans: [],
      stream_active: false,
      stream_until: 0,
      last_ack: null,
      wifi_ssid: null,
      last_ip: null,
      last_rssi: null,
      updatedAt: null,
    };
    deviceLiveStates.set(deviceId, st);
  }
  return st;
}

function updateDeviceTelemetry(deviceId, telemetry = {}) {
  if (!deviceId) return;
  const st = getOrCreateState(deviceId);
  if (telemetry.wifi_ssid !== undefined && telemetry.wifi_ssid !== null && String(telemetry.wifi_ssid).trim()) {
    st.wifi_ssid = String(telemetry.wifi_ssid).trim();
  }
  if (telemetry.ip !== undefined && telemetry.ip !== null && String(telemetry.ip).trim()) {
    st.last_ip = String(telemetry.ip).trim();
  }
  if (telemetry.rssi !== undefined && telemetry.rssi !== null && Number.isFinite(Number(telemetry.rssi))) {
    st.last_rssi = Number(telemetry.rssi);
  }
}

function getInternalKey() {
  return (process.env.INTERNAL_METRICS_KEY ?? env.INTERNAL_METRICS_KEY ?? '').trim();
}

function getPeerNodes() {
  const rawNodes = process.env.SERVER_NODES ?? env.SERVER_NODES ?? '';
  return parseServerNodes(rawNodes).filter((n) => !n.configError && n.url);
}

function hasLocalCommandClient(deviceId) {
  const set = commandClients.get(deviceId);
  return Boolean(set && set.size > 0);
}

function hasRecentLocalStreamFrame(deviceId) {
  const entry = streamFrames.get(deviceId);
  if (!entry || !entry.buffer) return false;
  return Date.now() - entry.updatedAt <= FRAME_STALE_MS;
}

function getLocalDeviceLiveStatus(deviceId) {
  const st = getOrCreateState(deviceId);
  const now = Date.now();
  const viewerCount = streamSubscribers.get(deviceId)?.size || 0;
  const streamActive = viewerCount > 0 || (st.stream_active && st.stream_until > now);
  const freshQrBox = st.qr_box && now - st.qr_box_updated_at <= 1500 ? st.qr_box : null;

  return {
    device_id: deviceId,
    command_connected: hasLocalCommandClient(deviceId),
    stream_has_frame: hasRecentLocalStreamFrame(deviceId),
    stream_active: streamActive,
    viewer_count: viewerCount,
    pin_roi: st.pin_roi,
    qr_box: freshQrBox,
    last_scan: st.last_scan,
    recent_scans: st.recent_scans,
    last_ack: st.last_ack,
    wifi_ssid: st.wifi_ssid || null,
    last_ip: st.last_ip || null,
    last_rssi: st.last_rssi,
    updated_at: st.updatedAt,
  };
}

function writeSseEvent(res, eventName, data) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function registerCommandStream(deviceId, req, res) {
  req.socket?.setNoDelay?.(true);
  res.socket?.setNoDelay?.(true);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  let clients = commandClients.get(deviceId);
  if (!clients) {
    clients = new Set();
    commandClients.set(deviceId, clients);
  }
  clients.add(res);

  const st = getOrCreateState(deviceId);
  res.write(': connected\n\n');
  writeSseEvent(res, 'hello', {
    device_id: deviceId,
    pin_roi: st.pin_roi,
    stream_active: st.stream_active && st.stream_until > Date.now(),
  });

  const keepAliveTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(keepAliveTimer);
      return;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAliveTimer);
    }
  }, 15_000);
  if (typeof keepAliveTimer.unref === 'function') {
    keepAliveTimer.unref();
  }

  const cleanup = () => {
    clearInterval(keepAliveTimer);
    const set = commandClients.get(deviceId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        commandClients.delete(deviceId);
      }
    }
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
}

function pushCommandLocal(deviceId, commandObj) {
  const clients = commandClients.get(deviceId);
  if (!clients || clients.size === 0) return 0;

  let delivered = 0;
  for (const res of Array.from(clients)) {
    if (writeSseEvent(res, 'command', commandObj)) {
      delivered += 1;
    } else {
      clients.delete(res);
    }
  }
  if (clients.size === 0) {
    commandClients.delete(deviceId);
  }

  if (delivered > 0) {
    const st = getOrCreateState(deviceId);
    if (commandObj.command === 'STREAM_START' || commandObj.command === 'STREAM_KEEPALIVE') {
      st.stream_active = true;
      st.stream_until = Date.now() + STREAM_LEASE_MS;
    } else if (commandObj.command === 'STREAM_STOP') {
      st.stream_active = false;
      st.stream_until = 0;
    }
  }

  return delivered;
}

function waitForCommandAck(cmdId, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingAcks.delete(cmdId);
      resolve(null);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    pendingAcks.set(cmdId, { resolve, timer });
  });
}

function resolveCommandAck(deviceId, cmdId, ackPayload) {
  const st = getOrCreateState(deviceId);
  const nowIso = new Date().toISOString();
  st.updatedAt = nowIso;
  st.last_ack = {
    cmd_id: cmdId,
    ...ackPayload,
    at: nowIso,
  };

  if (ackPayload?.command === 'PIN_ROI' && ackPayload?.success && ackPayload?.data) {
    const { enabled, cx, cy } = ackPayload.data;
    st.pin_roi = {
      enabled: Boolean(enabled),
      cx: Number.isFinite(Number(cx)) ? Number(cx) : st.pin_roi.cx,
      cy: Number.isFinite(Number(cy)) ? Number(cy) : st.pin_roi.cy,
    };
  } else if (ackPayload?.command === 'STREAM_START' && ackPayload?.success) {
    st.stream_active = true;
    st.stream_until = Date.now() + STREAM_LEASE_MS;
  } else if (ackPayload?.command === 'STREAM_STOP' && ackPayload?.success) {
    st.stream_active = false;
    st.stream_until = 0;
  }

  const entry = pendingAcks.get(cmdId);
  if (entry) {
    clearTimeout(entry.timer);
    pendingAcks.delete(cmdId);
    entry.resolve(ackPayload);
    return true;
  }
  return false;
}

async function dispatchCommandLocalWithAck(deviceId, commandObj, waitAckMs = 4000) {
  const waitPromise = waitAckMs > 0 ? waitForCommandAck(commandObj.cmd_id, waitAckMs) : null;
  const deliveredCount = pushCommandLocal(deviceId, commandObj);
  if (deliveredCount === 0) {
    const pending = pendingAcks.get(commandObj.cmd_id);
    if (pending) {
      clearTimeout(pending.timer);
      pendingAcks.delete(commandObj.cmd_id);
    }
    return {
      delivered: false,
      ack: null,
      state: getLocalDeviceLiveStatus(deviceId),
    };
  }

  const ack = waitPromise ? await waitPromise : null;
  return {
    delivered: true,
    ack,
    state: getLocalDeviceLiveStatus(deviceId),
  };
}

async function raceFirstMatch(items, worker, predicate) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return new Promise((resolve) => {
    let remaining = items.length;
    let settled = false;

    for (const item of items) {
      Promise.resolve()
        .then(() => worker(item))
        .then((val) => {
          if (!settled && val && predicate(val)) {
            settled = true;
            resolve(val);
            return;
          }
          remaining -= 1;
          if (!settled && remaining === 0) {
            resolve(null);
          }
        })
        .catch(() => {
          remaining -= 1;
          if (!settled && remaining === 0) {
            resolve(null);
          }
        });
    }
  });
}

async function dispatchDeviceCommand(deviceId, command, payload = {}, waitAckMs = 4000) {
  const cmdObj = {
    cmd_id: crypto.randomUUID(),
    command,
    ...payload,
    issued_at: Date.now(),
  };

  if (hasLocalCommandClient(deviceId)) {
    return dispatchCommandLocalWithAck(deviceId, cmdObj, waitAckMs);
  }

  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (!internalKey || peers.length === 0) {
    return {
      delivered: false,
      ack: null,
      state: getLocalDeviceLiveStatus(deviceId),
    };
  }

  const timeoutMs = Math.max(INTERNAL_IOT_TIMEOUT_MS, waitAckMs + 1500);
  const matched = await raceFirstMatch(
    peers,
    async (node) => {
      const response = await fetch(`${node.url}/internal/iot/devices/${deviceId}/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-key': internalKey,
        },
        body: JSON.stringify({ commandObj: cmdObj, waitAckMs }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return null;
      return response.json();
    },
    (val) => Boolean(val?.delivered),
  );

  if (matched) {
    if (matched.state?.pin_roi) {
      getOrCreateState(deviceId).pin_roi = matched.state.pin_roi;
    }
    return matched;
  }

  return {
    delivered: false,
    ack: null,
    state: getLocalDeviceLiveStatus(deviceId),
  };
}

async function getClusterDeviceLiveStatus(deviceId) {
  const local = getLocalDeviceLiveStatus(deviceId);
  if (local.command_connected || local.stream_has_frame) {
    return local;
  }

  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (!internalKey || peers.length === 0) {
    return local;
  }

  const matched = await raceFirstMatch(
    peers,
    async (node) => {
      const response = await fetch(`${node.url}/internal/iot/devices/${deviceId}/status`, {
        method: 'GET',
        headers: {
          'x-internal-key': internalKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(INTERNAL_IOT_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      return response.json();
    },
    (val) => Boolean(val && (val.command_connected || val.stream_has_frame)),
  );

  if (matched) {
    return {
      ...matched,
      wifi_ssid: matched.wifi_ssid || local.wifi_ssid || null,
      last_ip: matched.last_ip || local.last_ip || null,
      last_rssi: matched.last_rssi ?? local.last_rssi ?? null,
    };
  }
  return local;
}

async function findPeerHoldingDevice(deviceId) {
  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (!internalKey || peers.length === 0) return null;

  return raceFirstMatch(
    peers,
    async (node) => {
      const response = await fetch(`${node.url}/internal/iot/devices/${deviceId}/status`, {
        method: 'GET',
        headers: {
          'x-internal-key': internalKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(INTERNAL_IOT_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const status = await response.json();
      if (status?.command_connected || status?.stream_has_frame) {
        return node;
      }
      return null;
    },
    Boolean,
  );
}

function writeMjpegFrame(res, jpegBuffer) {
  if (!res || res.writableEnded || res.destroyed || !Buffer.isBuffer(jpegBuffer)) {
    return false;
  }
  try {
    const headerBuf = Buffer.from(
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpegBuffer.length}\r\n\r\n`,
      'ascii',
    );
    const tailBuf = Buffer.from('\r\n', 'ascii');
    res.write(Buffer.concat([headerBuf, jpegBuffer, tailBuf]));
    return true;
  } catch {
    return false;
  }
}

function broadcastLiveEvent(deviceId, eventName, data) {
  const subs = liveEventSubscribers.get(deviceId);
  if (!subs || subs.size === 0) return 0;

  let sent = 0;
  for (const res of Array.from(subs)) {
    if (writeSseEvent(res, eventName, data)) {
      sent += 1;
    } else {
      subs.delete(res);
    }
  }
  if (subs.size === 0) {
    liveEventSubscribers.delete(deviceId);
  }
  return sent;
}

function applyScanEventLocal(deviceId, scanSnapshot) {
  if (!deviceId || !scanSnapshot) return null;
  const st = getOrCreateState(deviceId);
  const entry = {
    ...scanSnapshot,
    scanned_at: scanSnapshot.scanned_at || new Date().toISOString(),
  };
  st.last_scan = entry;
  st.recent_scans = [entry, ...(st.recent_scans || []).slice(0, 9)];
  st.updatedAt = entry.scanned_at;

  broadcastLiveEvent(deviceId, 'scan', entry);
  return entry;
}

async function recordScanEvent(deviceId, scanSnapshot) {
  const entry = applyScanEventLocal(deviceId, scanSnapshot);
  if (!entry) return null;

  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (internalKey && peers.length > 0) {
    Promise.allSettled(
      peers.map((node) =>
        fetch(`${node.url}/internal/iot/devices/${deviceId}/scan-event`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-key': internalKey,
          },
          body: JSON.stringify(entry),
          signal: AbortSignal.timeout(1500),
        }).catch(() => null),
      ),
    ).catch(() => {});
  }
  return entry;
}

function applyQrBoxLocal(deviceId, qrBox) {
  if (!deviceId) return null;
  const st = getOrCreateState(deviceId);
  const hadBox = Boolean(st.qr_box);

  if (qrBox && Array.isArray(qrBox.pts) && qrBox.pts.length === 8) {
    const normalized = {
      ok: Boolean(qrBox.ok),
      pts: qrBox.pts.map((v) => Math.max(0, Math.min(1000, Math.round(Number(v) || 0)))),
    };
    st.qr_box = normalized;
    st.qr_box_updated_at = Date.now();
    broadcastLiveEvent(deviceId, 'qr_box', normalized);
    return normalized;
  }

  if (hadBox) {
    st.qr_box = null;
    st.qr_box_updated_at = Date.now();
    broadcastLiveEvent(deviceId, 'qr_box', { pts: null });
  }
  return null;
}

function forwardQrBoxToPeers(deviceId, qrBox) {
  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (!internalKey || peers.length === 0) return;

  const st = getOrCreateState(deviceId);
  const now = Date.now();
  if (qrBox && st._lastPeerQrForwardAt && now - st._lastPeerQrForwardAt < 70) {
    return;
  }
  st._lastPeerQrForwardAt = now;

  Promise.allSettled(
    peers.map((node) =>
      fetch(`${node.url}/internal/iot/devices/${deviceId}/qr-box`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-key': internalKey,
        },
        body: JSON.stringify(qrBox || { pts: null }),
        signal: AbortSignal.timeout(1200),
      }).catch(() => null),
    ),
  ).catch(() => {});
}

function parseQrBoxHeader(rawValue) {
  if (rawValue === undefined || rawValue === null) return undefined;
  const trimmed = String(rawValue).trim();
  if (!trimmed || trimmed === 'none') {
    return null;
  }
  const parts = trimmed.split(',').map((n) => Number(n.trim()));
  if (parts.length === 9 && parts.every(Number.isFinite)) {
    return {
      ok: parts[0] === 1,
      pts: parts.slice(1).map((v) => Math.max(0, Math.min(1000, Math.round(v)))),
    };
  }
  return undefined;
}

function serializeQrBoxHeader(qrBox) {
  if (qrBox === null) return 'none';
  if (!qrBox || !Array.isArray(qrBox.pts) || qrBox.pts.length !== 8) return null;
  return `${qrBox.ok ? 1 : 0},${qrBox.pts.join(',')}`;
}

function forwardStreamFrameToPeers(deviceId, jpegBuffer, qrBox) {
  const internalKey = getInternalKey();
  const peers = getPeerNodes();
  if (!internalKey || peers.length === 0) return;

  const st = getOrCreateState(deviceId);
  if (st._forwardingFrame) return;
  st._forwardingFrame = true;

  const headers = {
    'Content-Type': 'application/octet-stream',
    'x-internal-key': internalKey,
  };
  const qrHeader = serializeQrBoxHeader(qrBox);
  if (qrHeader) {
    headers['x-qr-box'] = qrHeader;
  }

  Promise.allSettled(
    peers.map((node) =>
      fetch(`${node.url}/internal/iot/devices/${deviceId}/frame`, {
        method: 'POST',
        headers,
        body: jpegBuffer,
        signal: AbortSignal.timeout(1500),
      }).catch(() => null),
    ),
  )
    .catch(() => {})
    .finally(() => {
      st._forwardingFrame = false;
    });
}

function ingestStreamFrame(deviceId, jpegBuffer, qrBox = undefined, fromPeer = false) {
  if (!Buffer.isBuffer(jpegBuffer) || jpegBuffer.length < 4) {
    return { viewerCount: 0, active: false };
  }

  streamFrames.set(deviceId, {
    buffer: jpegBuffer,
    updatedAt: Date.now(),
  });

  const subs = streamSubscribers.get(deviceId);
  let viewerCount = 0;
  if (subs && subs.size > 0) {
    for (const res of Array.from(subs)) {
      if (writeMjpegFrame(res, jpegBuffer)) {
        viewerCount += 1;
      } else {
        subs.delete(res);
      }
    }
    if (subs.size === 0) {
      streamSubscribers.delete(deviceId);
    }
  }

  const st = getOrCreateState(deviceId);
  let hadBox = Boolean(st.qr_box);
  let updatedBox = st.qr_box || null;
  if (qrBox !== undefined) {
    updatedBox = applyQrBoxLocal(deviceId, qrBox);
  }

  if (!fromPeer) {
    const peers = getPeerNodes();
    if (peers.length > 0 && viewerCount === 0) {
      forwardStreamFrameToPeers(deviceId, jpegBuffer, updatedBox ?? (hadBox ? null : undefined));
    } else if (qrBox !== undefined) {
      const hasLocalEvSubs = (liveEventSubscribers.get(deviceId)?.size || 0) > 0;
      if (!hasLocalEvSubs && (updatedBox || hadBox)) {
        forwardQrBoxToPeers(deviceId, updatedBox);
      }
    }
  }

  const active = viewerCount > 0 || (st.stream_active && st.stream_until > Date.now());
  return { viewerCount, active };
}

function subscribeLocalMjpegStream(deviceId, req, res) {
  req.socket?.setNoDelay?.(true);
  res.socket?.setNoDelay?.(true);
  res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=frame');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  let subs = streamSubscribers.get(deviceId);
  if (!subs) {
    subs = new Set();
    streamSubscribers.set(deviceId, subs);
  }
  subs.add(res);

  const st = getOrCreateState(deviceId);
  const wasActive = st.stream_active && st.stream_until > Date.now();
  st.stream_active = true;
  st.stream_until = Date.now() + STREAM_LEASE_MS;

  if (!wasActive) {
    if (hasLocalCommandClient(deviceId)) {
      pushCommandLocal(deviceId, {
        cmd_id: crypto.randomUUID(),
        command: 'STREAM_START',
        issued_at: Date.now(),
      });
    } else {
      dispatchDeviceCommand(deviceId, 'STREAM_START', {}, 0).catch(() => {});
    }
  }

  const latest = streamFrames.get(deviceId);
  if (latest?.buffer && Date.now() - latest.updatedAt <= FRAME_STALE_MS) {
    writeMjpegFrame(res, latest.buffer);
  }

  const cleanup = () => {
    const set = streamSubscribers.get(deviceId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        streamSubscribers.delete(deviceId);
        st.stream_active = false;
        st.stream_until = 0;
        if (hasLocalCommandClient(deviceId)) {
          pushCommandLocal(deviceId, {
            cmd_id: crypto.randomUUID(),
            command: 'STREAM_STOP',
            issued_at: Date.now(),
          });
        }
      }
    }
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
}

async function pipeStreamToAdmin(deviceId, req, res) {
  if (hasLocalCommandClient(deviceId) || hasRecentLocalStreamFrame(deviceId)) {
    subscribeLocalMjpegStream(deviceId, req, res);
    return;
  }

  const peer = await findPeerHoldingDevice(deviceId);
  if (!peer) {
    subscribeLocalMjpegStream(deviceId, req, res);
    return;
  }

  const internalKey = getInternalKey();
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const upstream = await fetch(`${peer.url}/internal/iot/devices/${deviceId}/stream`, {
      method: 'GET',
      headers: {
        'x-internal-key': internalKey,
      },
      signal: controller.signal,
    });

    if (!upstream.ok || !upstream.body) {
      if (!res.headersSent) {
        res.status(502).end();
      }
      return;
    }

    res.socket?.setNoDelay?.(true);
    res.setHeader(
      'Content-Type',
      upstream.headers.get('content-type') || 'multipart/x-mixed-replace; boundary=frame'
    );
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const reader = upstream.body.getReader();
    while (true) {
      // eslint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read();
      if (done || res.writableEnded || res.destroyed) break;
      res.write(Buffer.from(value));
    }
  } catch {
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

function subscribeLocalLiveEvents(deviceId, req, res) {
  req.socket?.setNoDelay?.(true);
  res.socket?.setNoDelay?.(true);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  let subs = liveEventSubscribers.get(deviceId);
  if (!subs) {
    subs = new Set();
    liveEventSubscribers.set(deviceId, subs);
  }
  subs.add(res);

  const status = getLocalDeviceLiveStatus(deviceId);
  res.write(`: connected ${' '.repeat(2048)}\n\n`);
  writeSseEvent(res, 'snapshot', status);

  const keepAliveTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(keepAliveTimer);
      return;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAliveTimer);
    }
  }, 15_000);
  if (typeof keepAliveTimer.unref === 'function') {
    keepAliveTimer.unref();
  }

  const cleanup = () => {
    clearInterval(keepAliveTimer);
    const set = liveEventSubscribers.get(deviceId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        liveEventSubscribers.delete(deviceId);
      }
    }
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
}

async function pipeLiveEventsToAdmin(deviceId, req, res) {
  if (hasLocalCommandClient(deviceId) || hasRecentLocalStreamFrame(deviceId)) {
    subscribeLocalLiveEvents(deviceId, req, res);
    return;
  }

  const peer = await findPeerHoldingDevice(deviceId);
  if (!peer) {
    subscribeLocalLiveEvents(deviceId, req, res);
    return;
  }

  const internalKey = getInternalKey();
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const upstream = await fetch(`${peer.url}/internal/iot/devices/${deviceId}/live-events`, {
      method: 'GET',
      headers: {
        'x-internal-key': internalKey,
        Accept: 'text/event-stream',
      },
      signal: controller.signal,
    });

    if (!upstream.ok || !upstream.body) {
      subscribeLocalLiveEvents(deviceId, req, res);
      return;
    }

    res.socket?.setNoDelay?.(true);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const reader = upstream.body.getReader();
    while (true) {
      // eslint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read();
      if (done || res.writableEnded || res.destroyed) break;
      res.write(Buffer.from(value));
    }
  } catch {
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

function getDefaultCommandWaitAckMs(command) {
  if (['STREAM_START', 'STREAM_KEEPALIVE', 'STREAM_STOP', 'SYNC_CONFIG', 'TEST_ALL'].includes(command)) {
    return 0;
  }
  if (command === 'WIFI_SCAN') {
    return 7000;
  }
  return 4500;
}

module.exports = {
  registerCommandStream,
  pushCommandLocal,
  resolveCommandAck,
  dispatchCommandLocalWithAck,
  dispatchDeviceCommand,
  getDefaultCommandWaitAckMs,
  updateDeviceTelemetry,
  getLocalDeviceLiveStatus,
  getClusterDeviceLiveStatus,
  parseQrBoxHeader,
  ingestStreamFrame,
  subscribeLocalMjpegStream,
  pipeStreamToAdmin,
  applyScanEventLocal,
  applyQrBoxLocal,
  recordScanEvent,
  subscribeLocalLiveEvents,
  pipeLiveEventsToAdmin,
};


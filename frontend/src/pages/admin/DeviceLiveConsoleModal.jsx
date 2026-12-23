import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Armchair,
  Bell,
  Calendar,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  DoorOpen,
  Eye,
  EyeOff,
  History,
  Lightbulb,
  Loader2,
  Lock,
  Mail,
  Monitor,
  Phone,
  Play,
  QrCode,
  Radio,
  Receipt,
  RotateCcw,
  ScanLine,
  Settings2,
  Ticket,
  UserCheck,
  Video,
  VideoOff,
  Wifi,
  WifiOff,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react'
import { Modal } from '@/components/Modal.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'
import { Badge } from '@/components/StatusBadge.jsx'
import { OledMirrorScreen } from '@/components/OledMirrorScreen.jsx'
import { getPaginationItems } from '@/utils/pagination.js'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import {
  confirmAdminDeviceTicket,
  fetchAdminDeviceHistory,
  fetchAdminDeviceLiveStatus,
  getAdminDeviceLiveEventsUrl,
  getAdminDeviceStreamUrl,
  sendAdminDeviceCommand,
  updateAdminDevice,
} from '@/services/adminDevices.js'
import { getApiMessage } from '@/lib/messages.js'

const ADMIN_DEVICE_API_ADAPTER = {
  fetchLiveStatus: fetchAdminDeviceLiveStatus,
  sendCommand: sendAdminDeviceCommand,
  fetchHistory: fetchAdminDeviceHistory,
  updateDevice: updateAdminDevice,
  confirmTicket: confirmAdminDeviceTicket,
  getStreamUrl: getAdminDeviceStreamUrl,
  getLiveEventsUrl: getAdminDeviceLiveEventsUrl,
}

function formatTime(date) {
  if (!date) return '—'
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d)
}

function formatPriceVnd(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—'
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(value))
}

function pickNewerScan(prev, next) {
  if (!next) return prev
  if (!prev) return next
  const prevTs = new Date(prev.scanned_at || 0).getTime()
  const nextTs = new Date(next.scanned_at || 0).getTime()
  return nextTs >= prevTs ? next : prev
}

function getScanVisualState(scan, isEnglish) {
  if (!scan) {
    return {
      tone: 'slate',
      borderCls: 'border-white/10 bg-[#0d172e]/90 [html.light_&]:border-slate-200 [html.light_&]:bg-white',
      title: isEnglish ? 'Waiting for QR Scan...' : 'Đang chờ quét mã QR...',
      isOk: false,
    }
  }
  if (scan.result === 'VERIFIED') {
    return {
      tone: 'cyan',
      borderCls: 'border-sky-400/45 bg-sky-500/10 [html.light_&]:border-sky-300 [html.light_&]:bg-sky-50/70',
      title: isEnglish ? 'Ticket Verified' : 'Vé hợp lệ',
      isOk: true,
    }
  }
  if (scan.result === 'OK' || (scan.success && scan.action !== 'verify')) {
    return {
      tone: 'green',
      borderCls: 'border-emerald-400/45 bg-emerald-500/10 [html.light_&]:border-emerald-300 [html.light_&]:bg-emerald-50/70',
      title: isEnglish ? 'Check-in Successful' : 'Check-in thành công',
      isOk: true,
    }
  }
  if (scan.result === 'USED') {
    return {
      tone: 'amber',
      borderCls: 'border-amber-400/45 bg-amber-500/10 [html.light_&]:border-amber-300 [html.light_&]:bg-amber-50/70',
      title: isEnglish ? 'Ticket Already Used' : 'Vé đã được sử dụng',
      isOk: false,
    }
  }
  return {
    tone: 'red',
    borderCls: 'border-rose-400/45 bg-rose-500/10 [html.light_&]:border-rose-300 [html.light_&]:bg-rose-50/70',
    title: isEnglish ? 'Invalid / Rejected' : 'Không hợp lệ / Từ chối',
    isOk: false,
  }
}

const RECENT_SCANS_PAGE_SIZE = 3

function mapHistoryItemToScan(it) {
  return {
    ticket_code: it.ticket_code,
    ticket_status: it.ticket_status || null,
    buyer_name: it.attendee_name || null,
    buyer_email: it.attendee_email || null,
    buyer_phone: it.buyer_phone || null,
    ticket_type_name: it.ticket_type_name || null,
    ticket_price: it.ticket_price ?? null,
    seat_label: it.seat_label || it.seat || null,
    order_code: it.order_code || null,
    event_name: it.event_name || it.event_title || null,
    event_code: it.event_code || null,
    session_name: it.session_name || null,
    session_start_time: it.session_start_time || null,
    gate_name: it.gate_name || null,
    action: it.action,
    result: it.result,
    success: Boolean(it.success),
    message: it.message || null,
    checked_in_at: it.checked_in_at || null,
    scanned_at: it.scanned_at,
  }
}

function isValidQrBoxPts(pts) {
  if (!Array.isArray(pts) || pts.length !== 8) return false
  let minX = 1000
  let maxX = 0
  let minY = 1000
  let maxY = 0
  for (let i = 0; i < 4; i += 1) {
    const x = Number(pts[i * 2])
    const y = Number(pts[i * 2 + 1])
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 1000) {
      return false
    }
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const w = maxX - minX
  const h = maxY - minY
  return w >= 25 && h >= 25 && w <= 960 && h <= 960
}

function DeviceLiveConsoleContent({
  device,
  initialTab = 'scan',
  onDeviceUpdated,
  apiAdapter = ADMIN_DEVICE_API_ADAPTER,
  hideMac = false,
}) {
  const { isEnglish } = useLanguage()

  const deviceId = device.id
  const deviceLastIp = device.last_ip || ''
  const deviceName = device.name || (hideMac ? 'ESP32 Station' : device.mac_address) || 'ESP32 Station'
  const deviceMac = hideMac ? null : (device.mac_address || '—')
  const deviceFw = device.firmware_version || '—'
  const deviceRssi = device.last_rssi ?? null
  const deviceEventName = device.event_title || device.event_name || device.event_code || ''
  const deviceGateName = device.assigned_gate || device.gate_name || ''

  const [activeTab, setActiveTab] = useState(initialTab) // 'scan' | 'config'
  const [liveStatus, setLiveStatus] = useState(null)
  const [statusLoading, setStatusLoading] = useState(true)

  // Stream controls
  const [streamMode, setStreamMode] = useState('relay')
  const [streamNonce, setStreamNonce] = useState(() => Date.now())
  const [streamConnected, setStreamConnected] = useState(false)
  const [streamError, setStreamError] = useState(false)
  const [streamRetryCount, setStreamRetryCount] = useState(0)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)

  // Live auto QR box indicator state (polygon rendering itself runs smoothly at 60fps in RAF via refs)
  const [qrDetectedState, setQrDetectedState] = useState(null) // null | { ok: boolean }

  // Live scanned ticket state
  const openedAtMsRef = useRef(Date.now())
  const [lastScan, setLastScan] = useState(null)
  const [recentScans, setRecentScans] = useState([])
  const [recentScansPage, setRecentScansPage] = useState(1)
  const [recentScansTotal, setRecentScansTotal] = useState(0)
  const [recentScansTotalPages, setRecentScansTotalPages] = useState(1)
  const [recentScansLoading, setRecentScansLoading] = useState(false)
  const recentScansPageRef = useRef(1)
  const [confirmingTicket, setConfirmingTicket] = useState(false)

  useEffect(() => {
    recentScansPageRef.current = recentScansPage
  }, [recentScansPage])

  useEffect(() => {
    setRecentScansPage(1)
  }, [deviceId])

  // Config tab controls
  const [autoConfirm, setAutoConfirm] = useState(Boolean(device.auto_confirm))
  const [savingAutoConfirm, setSavingAutoConfirm] = useState(false)

  // Wi-Fi settings controls
  const [wifiSsid, setWifiSsid] = useState('')
  const [wifiPassword, setWifiPassword] = useState('')
  const [showWifiPass, setShowWifiPass] = useState(false)
  const [wifiNetworks, setWifiNetworks] = useState([])
  const [wifiCurrentSsid, setWifiCurrentSsid] = useState('')
  const [wifiScanning, setWifiScanning] = useState(false)
  const [wifiSaving, setWifiSaving] = useState(false)
  const [wifiFeedback, setWifiFeedback] = useState(null)

  // Hardware test controls
  const [buzzerMs, setBuzzerMs] = useState('150')
  const [irResult, setIrResult] = useState(null)
  const [oledTestFlash, setOledTestFlash] = useState(null)
  const [testingGateIr, setTestingGateIr] = useState(false)
  const [busyCmd, setBusyCmd] = useState('')
  const [cmdLogs, setCmdLogs] = useState([])

  const polyRef = useRef(null)
  const streamActiveRef = useRef(false)
  const retryTimerRef = useRef(null)
  const flipRef = useRef({ h: false, v: false })
  const qrBoxTargetRef = useRef(null) // { ok, pts, ts } | null
  const qrBoxCurRef = useRef([0, 0, 0, 0, 0, 0, 0, 0])
  const qrBoxVisRef = useRef(false)

  useEffect(() => {
    flipRef.current = { h: flipH, v: flipV }
  }, [flipH, flipV])

  const appendLog = (label, ok, detail) => {
    setCmdLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time: formatTime(new Date()),
        label,
        ok,
        detail,
      },
      ...prev.slice(0, 14),
    ])
  }

  // Smooth 60fps SVG polygon animation matching ESP32 standalone canvas behavior
  useEffect(() => {
    let rafId = 0
    const step = () => {
      const poly = polyRef.current
      const target = qrBoxTargetRef.current
      const now = Date.now()
      const fresh = target && isValidQrBoxPts(target.pts) && now - target.ts <= 600

      if (poly && fresh) {
        if (!qrBoxVisRef.current) {
          qrBoxCurRef.current = target.pts.slice()
          qrBoxVisRef.current = true
        }
        const cur = qrBoxCurRef.current
        const { h, v } = flipRef.current
        const ptsAttr = []
        for (let i = 0; i < 4; i += 1) {
          const tx = target.pts[i * 2]
          const ty = target.pts[i * 2 + 1]
          const gx = tx - cur[i * 2]
          const gy = ty - cur[i * 2 + 1]
          cur[i * 2] = Math.abs(gx) < 0.8 ? tx : cur[i * 2] + gx * 0.54
          cur[i * 2 + 1] = Math.abs(gy) < 0.8 ? ty : cur[i * 2 + 1] + gy * 0.54
          const dx = h ? 1000 - cur[i * 2] : cur[i * 2]
          const dy = v ? 1000 - cur[i * 2 + 1] : cur[i * 2 + 1]
          ptsAttr.push(`${dx.toFixed(1)},${dy.toFixed(1)}`)
        }
        poly.setAttribute('points', ptsAttr.join(' '))
        poly.setAttribute('stroke', target.ok ? '#10b981' : '#f59e0b')
        poly.setAttribute('fill', target.ok ? 'rgba(16, 185, 129, 0.16)' : 'rgba(245, 158, 11, 0.14)')
      } else if (poly && qrBoxVisRef.current) {
        qrBoxVisRef.current = false
        poly.setAttribute('points', '')
        poly.setAttribute('stroke', 'none')
        poly.setAttribute('fill', 'none')
      }

      rafId = requestAnimationFrame(step)
    }

    rafId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafId)
  }, [])

  // Initial load + Stream lease keepalive + Real-time SSE for QR Box & Scanned Tickets
  useEffect(() => {
    let cancelled = false
    streamActiveRef.current = true

    const syncLiveStatus = () => {
      apiAdapter.fetchLiveStatus(deviceId)
        .then((data) => {
          if (cancelled || !data) return
          setLiveStatus(data)
          if (data.pin_roi?.enabled) {
            apiAdapter.sendCommand(deviceId, {
              command: 'PIN_ROI',
              payload: { enabled: false, cx: 500, cy: 500 },
              wait_ack_ms: 0,
            }).catch(() => {})
          }
          if (isValidQrBoxPts(data.qr_box?.pts)) {
            qrBoxTargetRef.current = { ok: Boolean(data.qr_box.ok), pts: data.qr_box.pts, ts: Date.now() }
            setQrDetectedState((prev) => (prev?.ok === Boolean(data.qr_box.ok) ? prev : { ok: Boolean(data.qr_box.ok) }))
          } else if (data.qr_box === null) {
            qrBoxTargetRef.current = null
            setQrDetectedState((prev) => (prev === null ? prev : null))
          }
          if (data.last_scan) {
            const scanMs = data.last_scan.scanned_at ? new Date(data.last_scan.scanned_at).getTime() : 0
            if (scanMs >= openedAtMsRef.current) {
              setLastScan((prev) => pickNewerScan(prev, data.last_scan))
            }
          }
          if (recentScansPageRef.current === 1 && Array.isArray(data.recent_scans) && data.recent_scans.length > 0) {
            setRecentScans((prev) => (prev.length > 0 ? prev : data.recent_scans.slice(0, RECENT_SCANS_PAGE_SIZE)))
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setStatusLoading(false)
        })
    }

    syncLiveStatus()

    if (streamMode === 'relay') {
      apiAdapter.sendCommand(deviceId, { command: 'STREAM_START', wait_ack_ms: 0 }).catch(() => {})
    }

    let sseHealthy = false
    const evtSource = new EventSource(apiAdapter.getLiveEventsUrl(deviceId))
    evtSource.addEventListener('snapshot', (ev) => {
      if (cancelled) return
      sseHealthy = true
      try {
        const data = JSON.parse(ev.data)
        setLiveStatus(data)
        if (isValidQrBoxPts(data?.qr_box?.pts)) {
          qrBoxTargetRef.current = { ok: Boolean(data.qr_box.ok), pts: data.qr_box.pts, ts: Date.now() }
          setQrDetectedState({ ok: Boolean(data.qr_box.ok) })
        } else if (data?.qr_box === null) {
          qrBoxTargetRef.current = null
          setQrDetectedState((prev) => (prev === null ? prev : null))
        }
        if (data?.last_scan) {
          const scanMs = data.last_scan.scanned_at ? new Date(data.last_scan.scanned_at).getTime() : 0
          if (scanMs >= openedAtMsRef.current) {
            setLastScan((prev) => pickNewerScan(prev, data.last_scan))
          }
        }
        if (recentScansPageRef.current === 1 && Array.isArray(data?.recent_scans) && data.recent_scans.length > 0) {
          setRecentScans((prev) => (prev.length > 0 ? prev : data.recent_scans.slice(0, RECENT_SCANS_PAGE_SIZE)))
        }
      } catch {
        // Ignore malformed snapshot
      }
    })

    evtSource.addEventListener('qr_box', (ev) => {
      if (cancelled) return
      sseHealthy = true
      try {
        const data = JSON.parse(ev.data)
        if (data && isValidQrBoxPts(data.pts)) {
          qrBoxTargetRef.current = { ok: Boolean(data.ok), pts: data.pts, ts: Date.now() }
          setQrDetectedState((prev) => (prev?.ok === Boolean(data.ok) ? prev : { ok: Boolean(data.ok) }))
        } else {
          qrBoxTargetRef.current = null
          setQrDetectedState((prev) => (prev === null ? prev : null))
        }
      } catch {
        // Ignore malformed frame box
      }
    })

    evtSource.addEventListener('scan', (ev) => {
      if (cancelled) return
      sseHealthy = true
      try {
        const scan = JSON.parse(ev.data)
        setLastScan(scan)
        setRecentScansTotal((prev) => {
          const next = prev + 1
          setRecentScansTotalPages((tp) => Math.max(tp, Math.ceil(next / RECENT_SCANS_PAGE_SIZE)))
          return next
        })
        if (recentScansPageRef.current === 1) {
          setRecentScans((prev) => [scan, ...prev].slice(0, RECENT_SCANS_PAGE_SIZE))
        }
      } catch {
        // Ignore malformed scan
      }
    })

    evtSource.addEventListener('hardware_state', (ev) => {
      if (cancelled) return
      sseHealthy = true
      try {
        const hwState = JSON.parse(ev.data)
        setLiveStatus((prev) => (prev ? { ...prev, hardware_state: hwState } : { hardware_state: hwState }))
        if (hwState?.gate_state === 'CLOSED' || hwState?.ir_testing === false) {
          setTestingGateIr(false)
        }
      } catch {
        // Ignore malformed hardware_state
      }
    })

    evtSource.onerror = () => {
      sseHealthy = false
    }

    const fallbackPollTimer = setInterval(() => {
      if (cancelled || sseHealthy || streamMode === 'lan') return
      syncLiveStatus()
    }, 600)

    const keepAliveTimer = setInterval(() => {
      if (streamMode === 'relay' && streamActiveRef.current) {
        apiAdapter.sendCommand(deviceId, { command: 'STREAM_KEEPALIVE', wait_ack_ms: 0 }).catch(() => {})
      }
      syncLiveStatus()
    }, 10_000)

    // In Direct LAN mode over HTTP, also poll ESP32 /api/qr-box directly at ~100ms
    let lanBoxTimer = null
    if (
      streamMode === 'lan' &&
      deviceLastIp &&
      typeof window !== 'undefined' &&
      window.location.protocol === 'http:'
    ) {
      let lanBusy = false
      lanBoxTimer = setInterval(async () => {
        if (cancelled || lanBusy) return
        lanBusy = true
        try {
          const resp = await fetch(`http://${deviceLastIp}/api/qr-box`, {
            signal: AbortSignal.timeout(400),
          })
          if (!resp.ok) return
          const d = await resp.json()
          if (cancelled) return
          if (d && isValidQrBoxPts(d.pts)) {
            qrBoxTargetRef.current = { ok: Boolean(d.ok), pts: d.pts, ts: Date.now() }
            setQrDetectedState((prev) => (prev?.ok === Boolean(d.ok) ? prev : { ok: Boolean(d.ok) }))
          } else if (qrBoxTargetRef.current && Date.now() - qrBoxTargetRef.current.ts > 350) {
            qrBoxTargetRef.current = null
            setQrDetectedState(null)
          }
        } catch {
          // Ignore transient LAN poll timeout
        } finally {
          lanBusy = false
        }
      }, 100)
    }

    return () => {
      cancelled = true
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      clearInterval(keepAliveTimer)
      clearInterval(fallbackPollTimer)
      if (lanBoxTimer) clearInterval(lanBoxTimer)
      evtSource.close()
      if (streamActiveRef.current) {
        streamActiveRef.current = false
        apiAdapter.sendCommand(deviceId, { command: 'STREAM_STOP', wait_ack_ms: 0 }).catch(() => {})
      }
    }
  }, [deviceId, streamMode, deviceLastIp, apiAdapter])

  useEffect(() => {
    let cancelled = false
    setRecentScansLoading(true)
    apiAdapter.fetchHistory(deviceId, { page: recentScansPage, limit: RECENT_SCANS_PAGE_SIZE })
      .then((hist) => {
        if (cancelled) return
        const mapped = Array.isArray(hist?.items) ? hist.items.map(mapHistoryItemToScan) : []
        const total = Number(hist?.pagination?.total ?? mapped.length)
        const totalPages = Math.max(
          1,
          Number(hist?.pagination?.total_pages ?? (Math.ceil(total / RECENT_SCANS_PAGE_SIZE) || 1)),
        )
        setRecentScans(mapped)
        setRecentScansTotal(total)
        setRecentScansTotalPages(totalPages)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRecentScansLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [deviceId, recentScansPage, apiAdapter])

  const executeCommand = async (command, payload = {}, label = command) => {
    setBusyCmd(command)
    try {
      const res = await apiAdapter.sendCommand(deviceId, { command, payload })
      if (res?.state) {
        setLiveStatus(res.state)
      }

      if (!res?.delivered) {
        const msg = isEnglish
          ? 'Device is not connected to live command stream yet.'
          : 'Thiết bị chưa kết nối kênh nhận lệnh trực tiếp (cần bật mạng và firmware mới).'
        appendLog(label, false, msg)
        return null
      }

      const ack = res?.ack
      if (ack && ack.success === false) {
        const errMsg = ack.message || (isEnglish ? 'Command rejected by device' : 'Thiết bị từ chối lệnh')
        appendLog(label, false, errMsg)
        return res
      }

      const okMsg =
        ack?.message ||
        (ack
          ? (isEnglish ? 'Executed & confirmed by hardware' : 'Thiết bị đã thực thi ngay')
          : (isEnglish ? 'Dispatched to device' : 'Đã gửi lệnh xuống thiết bị'))

      appendLog(label, true, okMsg)
      if (command === 'TEST_OLED' || command === 'TEST_ALL') {
        const passed = Number(payload?.passed ?? 5)
        const total = Number(payload?.total ?? 5)
        setOledTestFlash({
          ok: passed >= total,
          code: 'TEST PASS',
          subMsg: passed >= total ? 'PHAN CUNG OK' : `${passed}/${total} DAT`,
          at: Date.now(),
        })
      }
      return res
    } catch (err) {
      const errMsg = getApiMessage(err, isEnglish ? 'Command failed' : 'Gửi lệnh thất bại')
      appendLog(label, false, errMsg)
      return null
    } finally {
      setBusyCmd('')
    }
  }

  const handleScanWifi = async () => {
    if (wifiScanning || wifiSaving) return
    setWifiScanning(true)
    setWifiFeedback(null)
    try {
      const res = await apiAdapter.sendCommand(deviceId, { command: 'WIFI_SCAN', wait_ack_ms: 7500 })
      const data = res?.ack?.data
      if (!res?.delivered) {
        setWifiFeedback({
          ok: false,
          message: isEnglish
            ? 'Device is not connected to live command stream yet.'
            : 'Thiết bị chưa kết nối kênh điều khiển trực tiếp.',
        })
        return
      }
      if (res?.ack?.success && data) {
        if (data.current_ssid) setWifiCurrentSsid(data.current_ssid)
        const list = Array.isArray(data.networks) ? data.networks : []
        setWifiNetworks(list)
        setWifiFeedback({
          ok: true,
          message: isEnglish
            ? `Found ${list.length} Wi-Fi networks.`
            : `Đã quét thấy ${list.length} mạng Wi-Fi xung quanh.`,
        })
        appendLog(isEnglish ? 'Scan Wi-Fi' : 'Quét mạng Wi-Fi', true, `${list.length} SSID`)
      } else {
        const msg = res?.ack?.message || (isEnglish ? 'Failed to scan Wi-Fi' : 'Không thể quét Wi-Fi từ thiết bị')
        setWifiFeedback({ ok: false, message: msg })
        appendLog(isEnglish ? 'Scan Wi-Fi' : 'Quét mạng Wi-Fi', false, msg)
      }
    } catch (err) {
      const msg = getApiMessage(err, isEnglish ? 'Wi-Fi scan failed' : 'Quét Wi-Fi thất bại')
      setWifiFeedback({ ok: false, message: msg })
      appendLog(isEnglish ? 'Scan Wi-Fi' : 'Quét mạng Wi-Fi', false, msg)
    } finally {
      setWifiScanning(false)
    }
  }

  const handleSaveWifi = async (e) => {
    e?.preventDefault()
    const trimmedSsid = wifiSsid.trim()
    if (!trimmedSsid || wifiSaving) {
      setWifiFeedback({
        ok: false,
        message: isEnglish ? 'Please enter or select a Wi-Fi SSID.' : 'Vui lòng nhập hoặc chọn tên mạng Wi-Fi (SSID).',
      })
      return
    }
    setWifiSaving(true)
    setWifiFeedback(null)
    try {
      const res = await apiAdapter.sendCommand(deviceId, {
        command: 'SET_WIFI',
        payload: { ssid: trimmedSsid, password: wifiPassword },
        wait_ack_ms: 5000,
      })
      if (res?.delivered && res?.ack?.success !== false) {
        setWifiCurrentSsid(trimmedSsid)
        setWifiFeedback({
          ok: true,
          message: isEnglish
            ? `Saved "${trimmedSsid}". ESP32 is connecting to the new Wi-Fi network.`
            : `Đã lưu "${trimmedSsid}". ESP32 đang kết nối sang mạng Wi-Fi mới.`,
        })
        appendLog(isEnglish ? 'Wi-Fi Config' : 'Cấu hình Wi-Fi', true, trimmedSsid)
      } else {
        const msg =
          res?.ack?.message ||
          (isEnglish ? 'Device did not confirm Wi-Fi change.' : 'Thiết bị chưa xác nhận cập nhật Wi-Fi.')
        setWifiFeedback({ ok: false, message: msg })
        appendLog(isEnglish ? 'Wi-Fi Config' : 'Cấu hình Wi-Fi', false, msg)
      }
    } catch (err) {
      const msg = getApiMessage(err, isEnglish ? 'Failed to update Wi-Fi' : 'Cập nhật Wi-Fi thất bại')
      setWifiFeedback({ ok: false, message: msg })
      appendLog(isEnglish ? 'Wi-Fi Config' : 'Cấu hình Wi-Fi', false, msg)
    } finally {
      setWifiSaving(false)
    }
  }

  const handleManualReloadStream = () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    setStreamConnected(false)
    setStreamError(false)
    setStreamRetryCount(0)
    setStreamNonce(Date.now())
    if (streamMode === 'relay') {
      apiAdapter.sendCommand(deviceId, { command: 'STREAM_START', wait_ack_ms: 0 }).catch(() => {})
    }
  }

  const handleManualConfirmTicket = async () => {
    if (!lastScan?.ticket_code || confirmingTicket) return
    setConfirmingTicket(true)
    try {
      const result = await apiAdapter.confirmTicket(deviceId, lastScan.ticket_code)
      if (result) {
        setLastScan((prev) => ({
          ...prev,
          ...result,
          scanned_at: new Date().toISOString(),
        }))
        if (result.success) {
          apiAdapter.sendCommand(deviceId, { command: 'TEST_SERVO', payload: { action: 'open_15s', angle: 85 }, wait_ack_ms: 0 }).catch(() => {})
        }
      }
    } catch (err) {
      appendLog(
        isEnglish ? 'Confirm Check-in' : 'Xác nhận Check-in',
        false,
        getApiMessage(err, isEnglish ? 'Failed to confirm check-in' : 'Xác nhận check-in thất bại'),
      )
    } finally {
      setConfirmingTicket(false)
    }
  }

  const handleToggleAutoConfirm = async () => {
    const nextVal = !autoConfirm
    setSavingAutoConfirm(true)
    try {
      const updated = await apiAdapter.updateDevice(deviceId, { auto_confirm: nextVal })
      setAutoConfirm(nextVal)
      onDeviceUpdated?.(updated)
      apiAdapter.sendCommand(deviceId, { command: 'SYNC_CONFIG', wait_ack_ms: 0 }).catch(() => {})
    } catch {
      // Non-blocking error
    } finally {
      setSavingAutoConfirm(false)
    }
  }

  const hardwareState = liveStatus?.hardware_state || {}
  const greenLedState = typeof hardwareState.led_green === 'boolean' ? hardwareState.led_green : null
  const redLedState = typeof hardwareState.led_red === 'boolean' ? hardwareState.led_red : null
  const gateState = hardwareState.gate_state === 'OPEN' || hardwareState.gate_state === 'CLOSED'
    ? hardwareState.gate_state
    : null
  const isGateIrTesting = testingGateIr || Boolean(hardwareState.ir_testing)

  useEffect(() => {
    if (gateState === 'CLOSED') {
      setTestingGateIr(false)
    }
  }, [gateState])

  const handleServoCommand = async (action, angle, label) => {
    if (action === 'open_15s') {
      setTestingGateIr(true)
    } else {
      setTestingGateIr(false)
    }
    const res = await executeCommand('TEST_SERVO', { action, angle }, label)
    if (action === 'open_15s' && (!res?.delivered || res?.ack?.success === false)) {
      setTestingGateIr(false)
    }
  }

  const handleTestIr = async () => {
    const res = await executeCommand('TEST_IR', {}, 'Kiểm tra cảm biến IR')
    if (res?.ack?.data) {
      setIrResult({
        detected: Boolean(res.ack.data.detected || res.ack.data.state === 1),
        at: formatTime(new Date()),
      })
    }
  }

  const streamSrc = useMemo(() => {
    if (streamMode === 'lan' && deviceLastIp) {
      return `http://${deviceLastIp}:81/stream?t=${streamNonce}`
    }
    return apiAdapter.getStreamUrl(deviceId, streamNonce)
  }, [deviceId, streamMode, deviceLastIp, streamNonce, apiAdapter])

  const streamModeOptions = useMemo(() => {
    const opts = [
      {
        value: 'relay',
        label: isEnglish ? 'Server Relay (Any Network)' : 'Relay qua máy chủ (Mọi mạng)',
      },
    ]
    if (deviceLastIp) {
      opts.push({
        value: 'lan',
        label: isEnglish
          ? `Direct LAN (${deviceLastIp}:81)`
          : `LAN trực tiếp (${deviceLastIp}:81)`,
      })
    }
    return opts
  }, [deviceLastIp, isEnglish])

  const buzzerOptions = useMemo(
    () => [
      { value: '80', label: isEnglish ? 'Short (80ms)' : 'Ngắn (80ms)' },
      { value: '150', label: isEnglish ? 'Standard (150ms)' : 'Chuẩn (150ms)' },
      { value: '400', label: isEnglish ? 'Long (400ms)' : 'Dài (400ms)' },
    ],
    [isEnglish],
  )

  const isCommandOnline = Boolean(liveStatus?.command_connected)
  const heroVisual = getScanVisualState(lastScan, isEnglish)

  return (
    <div className="space-y-4">
      {/* ══ TOP NAVIGATION TABS (QR Scan vs Device Config & Hardware) ══ */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-soft/60 [html.light_&]:border-slate-200">
        <div className="flex gap-2 sm:gap-5">
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className={`flex items-center gap-2 border-b-2 px-1.5 pb-3 text-sm font-bold transition-all cursor-pointer sm:px-3 ${
              activeTab === 'scan'
                ? 'border-[#C99A47] text-[#E6C17A] [html.light_&]:border-amber-600 [html.light_&]:text-amber-700'
                : 'border-transparent text-slate-400 hover:text-white [html.light_&]:text-slate-500 [html.light_&]:hover:text-[#0D1B2A]'
            }`}
          >
            <QrCode className="size-4" />
            <span>{isEnglish ? 'QR Scan & Ticket View' : 'Quét QR & Thông tin vé'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('config')}
            className={`flex items-center gap-2 border-b-2 px-1.5 pb-3 text-sm font-bold transition-all cursor-pointer sm:px-3 ${
              activeTab === 'config'
                ? 'border-[#C99A47] text-[#E6C17A] [html.light_&]:border-amber-600 [html.light_&]:text-amber-700'
                : 'border-transparent text-slate-400 hover:text-white [html.light_&]:text-slate-500 [html.light_&]:hover:text-[#0D1B2A]'
            }`}
          >
            <Settings2 className="size-4" />
            <span>{isEnglish ? 'Device Config & Hardware' : 'Cấu hình & Phần cứng'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          {isCommandOnline ? (
            <Badge tone="green" dot>
              <Wifi className="size-3" />
              {isEnglish ? 'Live Link Ready' : 'Kết nối tức thời'}
            </Badge>
          ) : (
            <Badge tone="amber" dot>
              <WifiOff className="size-3" />
              {statusLoading
                ? (isEnglish ? 'Checking...' : 'Đang kiểm tra...')
                : (isEnglish ? 'Awaiting Link' : 'Chờ kết nối')}
            </Badge>
          )}
          {autoConfirm ? (
            <Badge tone="cyan" dot>
              <Zap className="size-3" />
              {isEnglish ? 'Auto Check-in' : 'Tự động Check-in'}
            </Badge>
          ) : (
            <Badge tone="slate">{isEnglish ? 'Verify Only' : 'Chỉ xác thực'}</Badge>
          )}
        </div>
      </div>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* TAB 1: QUÉT QR & HIỂN THỊ THÔNG TIN VÉ BÊN CẠNH STREAM              */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'scan' && (
        <div className="grid gap-5 lg:grid-cols-[1.22fr_1fr]">
          {/* LEFT: STREAM VIEWPORT WITH AUTO QR TRACKING BOX */}
          <div className="min-w-0 space-y-3">
            {/* Stream Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#121c38] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex flex-wrap items-center gap-1.5">
                {qrDetectedState ? (
                  <Badge tone={qrDetectedState.ok ? 'green' : 'amber'} dot>
                    <ScanLine className="size-3" />
                    {qrDetectedState.ok
                      ? (isEnglish ? 'QR Recognized' : 'Đã nhận diện QR')
                      : (isEnglish ? 'QR Detected' : 'Đang thấy vị trí QR')}
                  </Badge>
                ) : (
                  <Badge tone="slate">
                    <ScanLine className="size-3" />
                    {isEnglish ? 'Auto QR Tracking' : 'Tự động ghim QR'}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <CosmicSelect
                  size="sm"
                  value={streamMode}
                  onChange={(val) => {
                    if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
                    setStreamMode(val)
                    setStreamConnected(false)
                    setStreamError(false)
                    setStreamRetryCount(0)
                    setStreamNonce(Date.now())
                  }}
                  options={streamModeOptions}
                  minWidth="min-w-[185px]"
                  align="right"
                />
                <button
                  type="button"
                  onClick={handleManualReloadStream}
                  className="admin-secondary h-9 px-3 text-xs flex items-center gap-1.5"
                >
                  <RotateCcw className="size-3.5" />
                  <span>{isEnglish ? 'Reload' : 'Tải lại'}</span>
                </button>
              </div>
            </div>

            {/* Camera Frame + Live Auto QR Polygon */}
            <div className="overflow-hidden rounded-2xl border border-white/15 bg-[#060b18] [html.light_&]:border-slate-300">
              <div className="relative aspect-[4/3] w-full select-none overflow-hidden">
                {streamSrc && !streamError && (
                  <img
                    src={streamSrc}
                    alt="ESP32 Live Stream"
                    onLoad={() => {
                      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
                      setStreamConnected(true)
                      setStreamError(false)
                      setStreamRetryCount(0)
                    }}
                    onError={() => {
                      setStreamConnected(false)
                      if (streamMode === 'relay' && streamRetryCount < 8) {
                        if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
                        retryTimerRef.current = setTimeout(() => {
                          setStreamRetryCount((c) => c + 1)
                          setStreamError(false)
                          setStreamNonce(Date.now())
                          apiAdapter.sendCommand(deviceId, { command: 'STREAM_START', wait_ack_ms: 0 }).catch(() => {})
                        }, 1500)
                        return
                      }
                      setStreamError(true)
                    }}
                    style={
                      flipH || flipV
                        ? { transform: `scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})` }
                        : undefined
                    }
                    className="h-full w-full object-fill transition-transform duration-150"
                  />
                )}

                {!streamConnected && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#060b18]/90 px-6 text-center">
                    {streamError ? (
                      <>
                        <VideoOff className="size-8 text-rose-400" />
                        <p className="text-sm font-bold text-white">
                          {isEnglish ? 'Unable to load camera stream' : 'Chưa nhận được tín hiệu video từ thiết bị'}
                        </p>
                        <p className="max-w-sm text-xs text-slate-400">
                          {streamMode === 'lan'
                            ? (isEnglish
                                ? `Ensure this browser is on the same Wi-Fi LAN as ${deviceLastIp}:81.`
                                : `Đảm bảo trình duyệt cùng mạng Wi-Fi nội bộ với ${deviceLastIp}:81 hoặc dùng chế độ Relay.`)
                            : (isEnglish
                                ? 'Ensure the ESP32 is online with the latest firmware.'
                                : 'Đảm bảo ESP32 đang online với firmware mới và đã kích hoạt.')}
                        </p>
                        <button
                          type="button"
                          onClick={handleManualReloadStream}
                          className="admin-secondary mt-1 h-8 px-3 text-xs flex items-center gap-1.5"
                        >
                          <RotateCcw className="size-3.5" />
                          <span>{isEnglish ? 'Retry Stream' : 'Thử kết nối lại'}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <Loader2 className="size-8 animate-spin text-primary" />
                        <p className="text-sm font-bold text-white">
                          {isEnglish ? 'Connecting to camera stream...' : 'Đang kết nối luồng video từ ESP32...'}
                        </p>
                        {streamRetryCount > 0 && (
                          <p className="text-[11px] text-slate-400">
                            {isEnglish ? `Retrying (${streamRetryCount}/8)...` : `Đang thử đồng bộ luồng (${streamRetryCount}/8)...`}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* SVG Overlay: Auto QR Box Polygon (Amber locating -> Green decoded) */}
                <svg
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 z-20 h-full w-full"
                >
                  <polygon
                    ref={polyRef}
                    fill="none"
                    stroke="none"
                    strokeWidth={7}
                    strokeLinejoin="round"
                  />
                </svg>

                <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2">
                  <span className="rounded-lg bg-black/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-sm">
                    {isEnglish
                      ? 'Auto QR tracking • Amber: detected • Green: recognized'
                      : 'Tự động bắt khung QR • Cam: thấy vị trí • Xanh: đã giải mã'}
                  </span>
                </div>
              </div>
            </div>

            {/* Pixel-exact SSD1306 128x64 OLED Hardware Mirror */}
            <OledMirrorScreen
              wifiConnected={Boolean(isCommandOnline || device.is_online)}
              wifiSsid={wifiCurrentSsid || liveStatus?.wifi_ssid || ''}
              ip={liveStatus?.last_ip || deviceLastIp}
              rssi={liveStatus?.last_rssi ?? deviceRssi}
              autoConfirm={autoConfirm}
              deviceStatus={device.status || 'ACTIVE'}
              hasEvent={Boolean(device.assigned_event_id || deviceEventName)}
              eventCode={device.event_slug || device.event_code || ''}
              lastScan={lastScan}
              recentScans={recentScans}
              oledTestFlash={oledTestFlash}
              isEnglish={isEnglish}
            />
          </div>

          {/* RIGHT: LIVE SCANNED TICKET INFORMATION PANEL (BESIDE STREAM) */}
          <div className="min-w-0 flex flex-col gap-3.5">
            {/* Assigned Event / Gate Context Bar */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] px-3.5 py-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="shrink-0 font-bold uppercase tracking-wider text-slate-400">
                  {isEnglish ? 'Station Assignment' : 'Sự kiện & Cổng phụ trách'}
                </span>
                <span className="truncate font-mono text-[11px] text-slate-400">{deviceName}</span>
              </div>
              <p className="mt-1 truncate text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                {deviceEventName || (isEnglish ? 'No event assigned yet' : 'Chưa gán sự kiện trên Admin')}
              </p>
              {deviceGateName && (
                <p className="mt-0.5 text-xs text-[#E6C17A] [html.light_&]:text-amber-700">
                  {isEnglish ? `Gate: ${deviceGateName}` : `Cổng: ${deviceGateName}`}
                </p>
              )}
            </div>

            {/* Hero Live Scanned Ticket Card */}
            <div className={`rounded-2xl border p-4 transition-colors ${heroVisual.borderCls}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                  {isEnglish ? 'Latest Scanned Ticket' : 'Thông tin vé vừa quét'}
                </span>
                <Badge tone={heroVisual.tone} dot>
                  {heroVisual.title}
                </Badge>
              </div>

              {lastScan ? (
                <div className="mt-3 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs text-slate-400">{isEnglish ? 'Ticket Code' : 'Mã vé'}</p>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-lg font-black text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.ticket_code || '—'}
                      </p>
                      {lastScan.order_code && (
                        <p className="mt-0.5 flex items-center gap-1 truncate font-mono text-[11px] text-slate-400">
                          <Receipt className="size-3 shrink-0" />
                          <span className="truncate">{isEnglish ? `Order: ${lastScan.order_code}` : `Đơn hàng: ${lastScan.order_code}`}</span>
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-lg border border-white/10 bg-black/25 px-2 py-1 font-mono text-[11px] text-slate-300 [html.light_&]:border-slate-200 [html.light_&]:bg-white [html.light_&]:text-slate-700">
                      {formatTime(lastScan.scanned_at)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-[#0d172e]/85 p-3 text-xs [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <UserCheck className="size-3" />
                        {isEnglish ? 'Attendee' : 'Khách tham dự'}
                      </span>
                      <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.buyer_name || '—'}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Phone className="size-3" />
                        {isEnglish ? 'Phone' : 'Số điện thoại'}
                      </span>
                      <p className="mt-0.5 truncate font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.buyer_phone || '—'}
                      </p>
                    </div>

                    <div className="col-span-2 min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Mail className="size-3" />
                        Email
                      </span>
                      <p className="mt-0.5 truncate font-medium text-slate-200 [html.light_&]:text-slate-700">
                        {lastScan.buyer_email || '—'}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Ticket className="size-3" />
                        {isEnglish ? 'Ticket Tier' : 'Hạng vé'}
                      </span>
                      <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.ticket_type_name || '—'}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Receipt className="size-3" />
                        {isEnglish ? 'Price' : 'Giá vé'}
                      </span>
                      <p className="mt-0.5 truncate font-mono font-bold text-[#E6C17A] [html.light_&]:text-amber-700">
                        {formatPriceVnd(lastScan.ticket_price)}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Armchair className="size-3" />
                        {isEnglish ? 'Seat' : 'Vị trí / Ghế'}
                      </span>
                      <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.seat_label || (isEnglish ? 'General Admission' : 'Vé tự do')}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <DoorOpen className="size-3" />
                        {isEnglish ? 'Gate' : 'Cổng'}
                      </span>
                      <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.gate_name || deviceGateName || '—'}
                      </p>
                    </div>

                    <div className="col-span-2 min-w-0">
                      <span className="flex items-center gap-1 text-[11px] text-slate-400">
                        <Calendar className="size-3" />
                        {isEnglish ? 'Event & Session' : 'Sự kiện & Suất diễn'}
                      </span>
                      <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                        {lastScan.event_name || deviceEventName || '—'}
                        {lastScan.session_name ? ` • ${lastScan.session_name}` : ''}
                      </p>
                    </div>

                    {(lastScan.checked_in_at || lastScan.checked_in_by) && (
                      <div className="col-span-2 min-w-0 border-t border-white/10 pt-2 text-[11px] text-slate-400 [html.light_&]:border-slate-200">
                        {isEnglish ? 'Checked in:' : 'Đã check-in:'}{' '}
                        <span className="font-semibold text-slate-200 [html.light_&]:text-slate-700">
                          {lastScan.checked_in_at ? formatTime(lastScan.checked_in_at) : '—'}
                        </span>
                        {lastScan.checked_in_by ? ` (${lastScan.checked_in_by})` : ''}
                      </div>
                    )}
                  </div>

                  {lastScan.message && (
                    <div className="flex items-center gap-2 rounded-lg bg-black/25 px-3 py-2 text-xs text-slate-200 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-700">
                      {heroVisual.isOk ? (
                        <CheckCircle2 className="size-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="size-4 shrink-0 text-rose-400" />
                      )}
                      <span className="font-medium">{lastScan.message}</span>
                    </div>
                  )}

                  {lastScan.result === 'VERIFIED' && lastScan.ticket_code && (
                    <button
                      type="button"
                      disabled={confirmingTicket}
                      onClick={handleManualConfirmTicket}
                      className="admin-primary h-9 w-full px-3 text-xs"
                    >
                      {confirmingTicket ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )}
                      <span>
                        {confirmingTicket
                          ? (isEnglish ? 'Checking in...' : 'Đang xác nhận...')
                          : (isEnglish ? 'Confirm Check-in & Open Gate' : 'Xác nhận Check-in & Mở cổng')}
                      </span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="mt-4 flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 px-4 py-6 text-center [html.light_&]:border-slate-300">
                  <ScanLine className="size-7 text-slate-400" />
                  <p className="mt-2 text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {isEnglish ? 'No ticket scanned yet' : 'Chưa có vé nào được quét'}
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-slate-400">
                    {isEnglish
                      ? 'Scan a QR ticket in front of the ESP32 camera to view its details here.'
                      : 'Quét mã QR vé trước camera ESP32 để hiển thị thông tin vé tại đây.'}
                  </p>
                </div>
              )}
            </div>

            {/* Recent Scan Stream Feed */}
            <div className="flex flex-1 min-h-0 flex-col rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="mb-2.5 flex shrink-0 items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  <History className="size-3.5 text-primary" />
                  <span>{isEnglish ? 'Recent Scans' : 'Lượt quét gần nhất'}</span>
                </div>
                <span className="text-[11px] text-slate-400">
                  {recentScansTotal || recentScans.length} {isEnglish ? 'items' : 'lượt'}
                </span>
              </div>

              {recentScansLoading && recentScans.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-4 text-xs text-slate-400">
                  <Loader2 className="mr-2 size-3.5 animate-spin text-primary" />
                  <span>{isEnglish ? 'Loading scans...' : 'Đang tải lượt quét...'}</span>
                </div>
              ) : recentScans.length === 0 ? (
                <p className="py-3 text-center text-xs text-slate-400">
                  {isEnglish ? 'No scan events yet.' : 'Chưa có lượt quét nào được ghi nhận.'}
                </p>
              ) : (
                <ul className={`min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 transition-opacity ${recentScansLoading ? 'opacity-60' : ''}`}>
                  {recentScans.slice(0, RECENT_SCANS_PAGE_SIZE).map((item, idx) => {
                    const st = getScanVisualState(item, isEnglish)
                    return (
                      <li
                        key={`${item.ticket_code || 'scan'}-${item.scanned_at || idx}-${idx}`}
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-white/5 bg-[#0d172e] px-2.5 py-2 text-xs [html.light_&]:border-slate-200 [html.light_&]:bg-white"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Badge tone={st.tone}>{item.result || 'SCAN'}</Badge>
                            <span className="truncate font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              {item.ticket_code || '—'}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-slate-400">
                            {item.buyer_name ? `${item.buyer_name} • ` : ''}
                            {item.message || '—'}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {formatTime(item.scanned_at)}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}

              {recentScansTotalPages > 1 && (
                <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-[11px] text-slate-400 [html.light_&]:border-slate-200">
                  <span>
                    {isEnglish ? 'Page' : 'Trang'} {recentScansPage} / {recentScansTotalPages}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={recentScansPage <= 1 || recentScansLoading}
                      onClick={() => setRecentScansPage((p) => Math.max(1, p - 1))}
                      className="grid size-7 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title={isEnglish ? 'Previous page' : 'Trang trước'}
                      aria-label={isEnglish ? 'Previous page' : 'Trang trước'}
                    >
                      <ChevronLeft className="size-3.5" />
                    </button>
                    {getPaginationItems(recentScansPage, recentScansTotalPages).map((item) => {
                      if (typeof item === 'string') {
                        return (
                          <span
                            key={item}
                            className="grid size-7 place-items-center text-xs font-bold text-slate-500 select-none"
                            aria-hidden="true"
                          >
                            ...
                          </span>
                        )
                      }
                      const pNum = item
                      return (
                        <button
                          key={pNum}
                          type="button"
                          disabled={recentScansLoading}
                          onClick={() => setRecentScansPage(pNum)}
                          className={`size-7 rounded-xl text-xs font-bold transition cursor-pointer disabled:cursor-not-allowed ${
                            recentScansPage === pNum
                              ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] font-black shadow-md shadow-[#C99A47]/30'
                              : 'border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary'
                          }`}
                        >
                          {pNum}
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      disabled={recentScansPage >= recentScansTotalPages || recentScansLoading}
                      onClick={() => setRecentScansPage((p) => Math.min(recentScansTotalPages, p + 1))}
                      className="grid size-7 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title={isEnglish ? 'Next page' : 'Trang kế tiếp'}
                      aria-label={isEnglish ? 'Next page' : 'Trang kế tiếp'}
                    >
                      <ChevronRight className="size-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* TAB 2: CẤU HÌNH THIẾT BỊ & KIỂM TRA PHẦN CỨNG                        */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'config' && (
        <div className="grid gap-5 lg:grid-cols-[1fr_1.15fr]">
          {/* LEFT: DEVICE SETTINGS & QR PIN COORDINATES */}
          <div className="min-w-0 space-y-4">
            {/* Auto Check-in Mode Card */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                    <Zap className="size-3.5 text-cyan-400" />
                    <span>{isEnglish ? 'Scan Confirmation Mode' : 'Chế độ xác nhận vé'}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {autoConfirm
                      ? (isEnglish
                          ? 'Automatically checks in valid tickets and opens the barrier servo immediately.'
                          : 'Tự động check-in vé hợp lệ và kích hoạt Servo mở cổng ngay khi quét.')
                      : (isEnglish
                          ? 'Verifies ticket details first without checking in automatically.'
                          : 'Chỉ kiểm tra thông tin vé trước, không tự động xác nhận check-in.')}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={savingAutoConfirm}
                  onClick={handleToggleAutoConfirm}
                  className={autoConfirm ? 'admin-primary h-9 shrink-0 px-3.5 text-xs' : 'admin-secondary h-9 shrink-0 px-3.5 text-xs'}
                >
                  {savingAutoConfirm
                    ? (isEnglish ? 'Saving...' : 'Đang lưu...')
                    : autoConfirm
                      ? (isEnglish ? 'Auto ON' : 'Đang BẬT Auto')
                      : (isEnglish ? 'Auto OFF' : 'Đang TẮT Auto')}
                </button>
              </div>
            </div>

            {/* Wi-Fi Settings Card */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  <Wifi className="size-3.5 text-primary" />
                  <span>{isEnglish ? 'Wi-Fi Configuration' : 'Cấu hình mạng Wi-Fi'}</span>
                </div>
                <button
                  type="button"
                  disabled={wifiScanning || wifiSaving}
                  onClick={handleScanWifi}
                  className="admin-secondary h-8 px-3 text-xs flex items-center gap-1.5"
                >
                  {wifiScanning ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="size-3.5" />
                  )}
                  <span>{wifiScanning ? (isEnglish ? 'Scanning...' : 'Đang quét...') : (isEnglish ? 'Scan Wi-Fi' : 'Quét Wi-Fi')}</span>
                </button>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {wifiCurrentSsid
                  ? (isEnglish ? `Current Wi-Fi: ${wifiCurrentSsid}` : `Đang kết nối: ${wifiCurrentSsid}`)
                  : (isEnglish
                      ? 'Scan nearby Wi-Fi networks or enter SSID credentials to switch the ESP32 Wi-Fi.'
                      : 'Quét Wi-Fi xung quanh hoặc nhập SSID/mật khẩu để chuyển mạng cho thiết bị ESP32.')}
              </p>

              {wifiNetworks.length > 0 && (
                <div className="mt-3 max-h-36 space-y-1 overflow-y-auto rounded-lg border border-white/10 bg-[#0d172e] p-1.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  {wifiNetworks.map((net) => {
                    const selected = wifiSsid.trim() === net.ssid
                    return (
                      <button
                        key={net.ssid}
                        type="button"
                        onClick={() => setWifiSsid(net.ssid)}
                        className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-primary/20 text-[#E6C17A] [html.light_&]:bg-amber-50 [html.light_&]:text-amber-800'
                            : 'text-slate-200 hover:bg-white/5 [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5 font-medium">
                          <Wifi className="size-3.5 shrink-0 text-primary" />
                          <span className="truncate">{net.ssid}</span>
                          {net.auth === 1 && <Lock className="size-3 shrink-0 text-slate-400" />}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">{net.rssi} dBm</span>
                      </button>
                    )
                  })}
                </div>
              )}

              <form onSubmit={handleSaveWifi} className="mt-3 space-y-2.5">
                <label className="block text-xs text-slate-300 [html.light_&]:text-slate-700">
                  <span className="mb-1 block font-bold text-slate-400">{isEnglish ? 'Wi-Fi Name (SSID)' : 'Tên Wi-Fi (SSID)'}</span>
                  <input
                    type="text"
                    maxLength={32}
                    value={wifiSsid}
                    onChange={(e) => setWifiSsid(e.target.value)}
                    placeholder={isEnglish ? 'Enter or choose SSID above' : 'Nhập hoặc chọn tên mạng Wi-Fi'}
                    className="cosmic-input h-9 text-xs"
                  />
                </label>

                <label className="block text-xs text-slate-300 [html.light_&]:text-slate-700">
                  <span className="mb-1 block font-bold text-slate-400">{isEnglish ? 'Wi-Fi Password' : 'Mật khẩu Wi-Fi'}</span>
                  <div className="relative">
                    <input
                      type={showWifiPass ? 'text' : 'password'}
                      maxLength={64}
                      value={wifiPassword}
                      onChange={(e) => setWifiPassword(e.target.value)}
                      placeholder={isEnglish ? 'Leave blank for open Wi-Fi' : 'Để trống nếu Wi-Fi không đặt mật khẩu'}
                      className="cosmic-input h-9 pr-9 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowWifiPass((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white [html.light_&]:hover:text-slate-700"
                      aria-label={showWifiPass ? 'Hide password' : 'Show password'}
                    >
                      {showWifiPass ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </button>
                  </div>
                </label>

                <div className="flex items-center justify-end pt-1">
                  <button
                    type="submit"
                    disabled={wifiSaving || wifiScanning || !wifiSsid.trim()}
                    className="admin-primary h-9 px-4 text-xs"
                  >
                    {wifiSaving ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Wifi className="size-3.5" />
                    )}
                    <span>
                      {wifiSaving
                        ? (isEnglish ? 'Applying...' : 'Đang áp dụng...')
                        : (isEnglish ? 'Save & Connect Wi-Fi' : 'Lưu & Kết nối Wi-Fi')}
                    </span>
                  </button>
                </div>
              </form>

              {wifiFeedback && (
                <div
                  className={`mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${
                    wifiFeedback.ok
                      ? 'bg-emerald-500/15 text-emerald-300 [html.light_&]:bg-emerald-50 [html.light_&]:text-emerald-700'
                      : 'bg-rose-500/15 text-rose-300 [html.light_&]:bg-rose-50 [html.light_&]:text-rose-700'
                  }`}
                >
                  {wifiFeedback.ok ? (
                    <CheckCircle2 className="size-4 shrink-0" />
                  ) : (
                    <XCircle className="size-4 shrink-0" />
                  )}
                  <span>{wifiFeedback.message}</span>
                </div>
              )}
            </div>

            {/* Hardware Identity Summary */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                <Cpu className="size-3.5 text-[#E6C17A]" />
                <span>{isEnglish ? 'Hardware Identity' : 'Thông tin phần cứng thiết bị'}</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                {!hideMac && deviceMac ? (
                  <div className="rounded-lg border border-white/5 bg-[#0d172e] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                    <p className="text-[11px] text-slate-400">MAC Address</p>
                    <p className="mt-0.5 font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">{deviceMac}</p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-white/5 bg-[#0d172e] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                    <p className="text-[11px] text-slate-400">{isEnglish ? 'Assigned Gate' : 'Cổng phụ trách'}</p>
                    <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                      {deviceGateName || '—'}
                    </p>
                  </div>
                )}
                <div className="rounded-lg border border-white/5 bg-[#0d172e] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <p className="text-[11px] text-slate-400">LAN IP / RSSI</p>
                  <p className="mt-0.5 font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {deviceLastIp || '—'} {deviceRssi !== null ? `(${deviceRssi} dBm)` : ''}
                  </p>
                </div>
                <div className="rounded-lg border border-white/5 bg-[#0d172e] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <p className="text-[11px] text-slate-400">Firmware</p>
                  <p className="mt-0.5 font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">{deviceFw}</p>
                </div>
                <div className="rounded-lg border border-white/5 bg-[#0d172e] p-2.5 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <p className="text-[11px] text-slate-400">{isEnglish ? 'Assigned Event' : 'Sự kiện'}</p>
                  <p className="mt-0.5 truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {deviceEventName || '—'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: HARDWARE SELF-TEST & EXECUTION LOG */}
          <div className="min-w-0 space-y-4">
            {/* Quick Full Self-Test */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                    <Wrench className="size-3.5 text-primary" />
                    <span>{isEnglish ? 'Hardware Self-Test' : 'Kiểm tra phần cứng tổng thể'}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {isEnglish
                      ? 'Tests Green/Red LEDs, Buzzer, Servo Gate, IR Sensor & OLED screen.'
                      : 'Chạy tuần tự LED Xanh/Đỏ, Còi Buzzer, Servo, Cảm biến IR và màn hình OLED.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(busyCmd)}
                  onClick={() => executeCommand('TEST_ALL', {}, 'Self-Test toàn bộ phần cứng')}
                  className="admin-primary h-9 px-4 text-xs"
                >
                  {busyCmd === 'TEST_ALL' ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Play className="size-3.5" />
                  )}
                  <span>{isEnglish ? 'Run Self-Test' : 'Chạy Self-Test'}</span>
                </button>
              </div>
            </div>

            {/* Individual GPIO Tests */}
            <div className="space-y-3 rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Individual Hardware Controls' : 'Kiểm tra từng linh kiện'}
              </p>

              {/* Status LEDs */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <div className="flex items-center justify-between gap-1.5 text-xs font-bold text-emerald-300 [html.light_&]:text-emerald-700">
                    <span className="flex items-center gap-1.5">
                      <Lightbulb className="size-3.5" />
                      <span>{isEnglish ? 'Green LED (GPIO 41)' : 'LED Xanh (GPIO 41)'}</span>
                    </span>
                    {greenLedState !== null && (
                      <span className="text-[10px] font-semibold text-slate-400">
                        {greenLedState ? (isEnglish ? 'ON' : 'Đang bật') : (isEnglish ? 'OFF' : 'Đang tắt')}
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyCmd)}
                      onClick={() => executeCommand('TEST_LED_GREEN', { state: 1 }, 'Bật LED Xanh')}
                      className={`${greenLedState === true ? 'admin-primary' : 'admin-secondary'} h-8 flex-1 px-2 text-xs`}
                    >
                      {isEnglish ? 'On' : 'Bật'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyCmd)}
                      onClick={() => executeCommand('TEST_LED_GREEN', { state: 0 }, 'Tắt LED Xanh')}
                      className={`${greenLedState === false ? 'admin-primary' : 'admin-secondary'} h-8 flex-1 px-2 text-xs`}
                    >
                      {isEnglish ? 'Off' : 'Tắt'}
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <div className="flex items-center justify-between gap-1.5 text-xs font-bold text-rose-300 [html.light_&]:text-rose-700">
                    <span className="flex items-center gap-1.5">
                      <Lightbulb className="size-3.5" />
                      <span>{isEnglish ? 'Red LED (GPIO 42)' : 'LED Đỏ (GPIO 42)'}</span>
                    </span>
                    {redLedState !== null && (
                      <span className="text-[10px] font-semibold text-slate-400">
                        {redLedState ? (isEnglish ? 'ON' : 'Đang bật') : (isEnglish ? 'OFF' : 'Đang tắt')}
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyCmd)}
                      onClick={() => executeCommand('TEST_LED_RED', { state: 1 }, 'Bật LED Đỏ')}
                      className={`${redLedState === true ? 'admin-primary' : 'admin-secondary'} h-8 flex-1 px-2 text-xs`}
                    >
                      {isEnglish ? 'On' : 'Bật'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyCmd)}
                      onClick={() => executeCommand('TEST_LED_RED', { state: 0 }, 'Tắt LED Đỏ')}
                      className={`${redLedState === false ? 'admin-primary' : 'admin-secondary'} h-8 flex-1 px-2 text-xs`}
                    >
                      {isEnglish ? 'Off' : 'Tắt'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Buzzer */}
              <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-cyan-300 [html.light_&]:text-cyan-700">
                  <Bell className="size-3.5" />
                  <span>{isEnglish ? 'Buzzer (GPIO 1)' : 'Còi Buzzer (GPIO 1)'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <CosmicSelect
                    size="sm"
                    value={buzzerMs}
                    onChange={setBuzzerMs}
                    options={buzzerOptions}
                    className="flex-1"
                    buttonClassName="w-full"
                  />
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() =>
                      executeCommand('TEST_BUZZER', { duration: Number(buzzerMs) }, `Test Còi (${buzzerMs}ms)`)
                    }
                    className="admin-primary h-9 shrink-0 px-3.5 text-xs"
                  >
                    {isEnglish ? 'Beep' : 'Kêu thử'}
                  </button>
                </div>
              </div>

              {/* Servo Gate 360° (0° ↔ 85°) */}
              <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-purple-300 [html.light_&]:text-purple-700">
                    <DoorOpen className="size-3.5" />
                    <span>{isEnglish ? 'Barrier Servo 360° (GPIO 39)' : 'Servo 360° cổng (GPIO 39)'}</span>
                  </div>
                  <span className="font-mono text-[10px] text-slate-400">
                    {gateState === 'OPEN'
                      ? (isEnglish ? 'OPEN • ' : 'Đang mở • ')
                      : gateState === 'CLOSED'
                        ? (isEnglish ? 'CLOSED • ' : 'Đang đóng • ')
                        : ''}
                    0° ↔ 85° (360°)
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() =>
                      handleServoCommand('open', 85, isEnglish ? 'Open Gate (85°)' : 'Mở cổng (85°)')
                    }
                    className={`${gateState === 'OPEN' && !isGateIrTesting ? 'admin-primary' : 'admin-secondary'} h-9 px-2 text-xs`}
                  >
                    {isEnglish ? 'Open Gate' : 'Mở cổng'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() =>
                      handleServoCommand(
                        'open_15s',
                        85,
                        isEnglish ? 'Test Gate Open (Auto IR)' : 'Test mở cổng (Theo IR)',
                      )
                    }
                    className={`${isGateIrTesting ? 'admin-primary' : 'admin-secondary'} h-9 px-2 text-xs`}
                  >
                    {isEnglish ? 'Test (IR)' : 'Test mở (IR)'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() =>
                      handleServoCommand('close', 0, isEnglish ? 'Close Gate (0°)' : 'Đóng cổng (0°)')
                    }
                    className={`${gateState === 'CLOSED' ? 'admin-primary' : 'admin-secondary'} h-9 px-2 text-xs`}
                  >
                    {isEnglish ? 'Close' : 'Đóng'}
                  </button>
                </div>
              </div>

              {/* IR Sensor & OLED */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-sky-300 [html.light_&]:text-sky-700">
                    <Radio className="size-3.5" />
                    <span>{isEnglish ? 'IR Sensor' : 'Cảm biến IR'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={handleTestIr}
                    className={`${busyCmd === 'TEST_IR' ? 'admin-primary' : 'admin-secondary'} mt-2.5 h-8 w-full px-2 text-xs`}
                  >
                    {busyCmd === 'TEST_IR'
                      ? (isEnglish ? 'Reading...' : 'Đang đọc...')
                      : (isEnglish ? 'Read Sensor' : 'Đọc cảm biến')}
                  </button>
                  {irResult && (
                    <div className="mt-2">
                      <Badge tone={irResult.detected ? 'amber' : 'green'}>
                        {irResult.detected
                          ? (isEnglish ? 'Obstacle Detected' : 'Có vật cản')
                          : (isEnglish ? 'Clear Path' : 'Thông thoáng')}
                      </Badge>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200 [html.light_&]:text-[#0D1B2A]">
                    <Monitor className="size-3.5" />
                    <span>{isEnglish ? 'OLED Screen' : 'Màn hình OLED'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_OLED', { passed: 5, total: 5 }, 'Hiển thị Test OLED')}
                    className="admin-secondary mt-2.5 h-8 w-full px-2 text-xs"
                  >
                    {isEnglish ? 'Test Display' : 'Hiển thị thử'}
                  </button>
                  <p className="mt-2 text-[10px] text-slate-400">
                    {isEnglish ? 'Displays PASS check on I2C OLED' : 'Hiển thị màn hình xác nhận trên OLED'}
                  </p>
                </div>
              </div>
            </div>

            {/* Live Command Execution Log */}
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  <Activity className="size-3.5 text-primary" />
                  <span>{isEnglish ? 'Execution Log' : 'Nhật ký thực thi lệnh'}</span>
                </div>
                {cmdLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCmdLogs([])}
                    className="text-[11px] font-bold text-slate-400 hover:text-white [html.light_&]:hover:text-slate-800"
                  >
                    {isEnglish ? 'Clear' : 'Xóa'}
                  </button>
                )}
              </div>

              {cmdLogs.length === 0 ? (
                <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
                  <ScanLine className="size-3.5" />
                  <span>
                    {isEnglish
                      ? 'Send a hardware test command to view live feedback.'
                      : 'Gửi lệnh kiểm tra phần cứng để xem phản hồi tức thì.'}
                  </span>
                </div>
              ) : (
                <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                  {cmdLogs.map((log) => (
                    <li
                      key={log.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-white/5 bg-[#0d172e] px-2.5 py-1.5 text-xs [html.light_&]:border-slate-200 [html.light_&]:bg-white"
                    >
                      <div className="flex min-w-0 items-start gap-2">
                        {log.ok ? (
                          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <XCircle className="mt-0.5 size-3.5 shrink-0 text-rose-400" />
                        )}
                        <div className="min-w-0">
                          <p className="font-bold text-white [html.light_&]:text-[#0D1B2A]">{log.label}</p>
                          <p className="truncate text-[11px] text-slate-400 [html.light_&]:text-slate-600">
                            {log.detail}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">{log.time}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function DeviceLiveConsoleModal({
  open,
  device,
  initialTab = 'scan',
  onClose,
  onDeviceUpdated,
  apiAdapter = ADMIN_DEVICE_API_ADAPTER,
  hideMac = false,
}) {
  const { isEnglish } = useLanguage()

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="max-w-6xl"
      title={
        <div className="flex items-center gap-2.5">
          <span className="truncate">
            {isEnglish ? 'Live Camera & Hardware Console' : 'Trạm Camera QR & Điều khiển thiết bị'}
            {device?.name ? ` — ${device.name}` : ''}
          </span>
        </div>
      }
      footer={
        <button type="button" className="admin-secondary" onClick={onClose}>
          {isEnglish ? 'Close' : 'Đóng'}
        </button>
      }
    >
      {open && device?.id ? (
        <DeviceLiveConsoleContent
          key={device.id}
          device={device}
          initialTab={initialTab}
          onDeviceUpdated={onDeviceUpdated}
          apiAdapter={apiAdapter}
          hideMac={hideMac}
        />
      ) : null}
    </Modal>
  )
}

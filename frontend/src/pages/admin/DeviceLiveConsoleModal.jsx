import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bell,
  Camera,
  CheckCircle2,
  Crosshair,
  DoorOpen,
  Lightbulb,
  Loader2,
  Monitor,
  Play,
  Radio,
  RotateCcw,
  ScanLine,
  Sun,
  Video,
  VideoOff,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react'
import { Modal } from '@/components/Modal.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'
import { Badge } from '@/components/StatusBadge.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { useToast } from '@/providers/ToastProvider.jsx'
import {
  fetchAdminDeviceLiveStatus,
  getAdminDeviceStreamUrl,
  sendAdminDeviceCommand,
} from '@/services/adminDevices.js'
import { getApiMessage } from '@/lib/messages.js'

function clampCoord(val) {
  const num = Number(val)
  if (!Number.isFinite(num)) return 500
  return Math.max(0, Math.min(1000, Math.round(num)))
}

function formatTime(date) {
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date)
}

function DeviceLiveConsoleContent({ device }) {
  const { isEnglish } = useLanguage()
  const toast = useToast()

  const deviceId = device.id
  const deviceLastIp = device.last_ip || ''
  const [liveStatus, setLiveStatus] = useState(null)
  const [statusLoading, setStatusLoading] = useState(true)

  // Stream controls
  const [streamMode, setStreamMode] = useState('relay') // 'relay' | 'lan'
  const [streamNonce, setStreamNonce] = useState(() => Date.now())
  const [streamConnected, setStreamConnected] = useState(false)
  const [streamError, setStreamError] = useState(false)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)

  // QR Pin ROI state (0..1000 normalized)
  const [pinEnabled, setPinEnabled] = useState(false)
  const [pinCx, setPinCx] = useState(500)
  const [pinCy, setPinCy] = useState(500)

  // Hardware test controls
  const [flashDuty, setFlashDuty] = useState('128')
  const [buzzerMs, setBuzzerMs] = useState('150')
  const [servoAngle, setServoAngle] = useState('90')
  const [irResult, setIrResult] = useState(null)
  const [busyCmd, setBusyCmd] = useState('')
  const [cmdLogs, setCmdLogs] = useState([])

  const viewportRef = useRef(null)
  const streamActiveRef = useRef(false)

  const appendLog = useCallback((label, ok, detail) => {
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
  }, [])

  // Initial load + Stream lease keepalive while console is open
  useEffect(() => {
    let cancelled = false
    streamActiveRef.current = true

    const syncLiveStatus = () => {
      fetchAdminDeviceLiveStatus(deviceId)
        .then((data) => {
          if (cancelled) return
          setLiveStatus(data)
          if (data?.pin_roi) {
            setPinEnabled(Boolean(data.pin_roi.enabled))
            setPinCx(clampCoord(data.pin_roi.cx ?? 500))
            setPinCy(clampCoord(data.pin_roi.cy ?? 500))
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setStatusLoading(false)
        })
    }

    syncLiveStatus()

    if (streamMode === 'relay') {
      sendAdminDeviceCommand(deviceId, { command: 'STREAM_START', wait_ack_ms: 0 }).catch(() => {})
    }

    const keepAliveTimer = setInterval(() => {
      if (streamMode === 'relay' && streamActiveRef.current) {
        sendAdminDeviceCommand(deviceId, { command: 'STREAM_KEEPALIVE', wait_ack_ms: 0 }).catch(() => {})
      }
      syncLiveStatus()
    }, 10_000)

    return () => {
      cancelled = true
      clearInterval(keepAliveTimer)
      if (streamActiveRef.current) {
        streamActiveRef.current = false
        sendAdminDeviceCommand(deviceId, { command: 'STREAM_STOP', wait_ack_ms: 0 }).catch(() => {})
      }
    }
  }, [deviceId, streamMode])

  const executeCommand = async (command, payload = {}, label = command) => {
    if (!deviceId) return null
    setBusyCmd(command)
    try {
      const res = await sendAdminDeviceCommand(deviceId, { command, payload })
      if (res?.state) {
        setLiveStatus(res.state)
      }

      if (!res?.delivered) {
        const msg = isEnglish
          ? 'Device is not connected to live command stream yet.'
          : 'Thiết bị chưa kết nối kênh nhận lệnh trực tiếp (cần bật mạng và firmware mới).'
        appendLog(label, false, msg)
        toast.error(msg)
        return null
      }

      const ack = res?.ack
      if (ack && ack.success === false) {
        const errMsg = ack.message || (isEnglish ? 'Command rejected by device' : 'Thiết bị từ chối lệnh')
        appendLog(label, false, errMsg)
        toast.error(errMsg)
        return res
      }

      const okMsg =
        ack?.message ||
        (ack
          ? (isEnglish ? 'Executed & confirmed by hardware' : 'Thiết bị đã thực thi ngay')
          : (isEnglish ? 'Dispatched to device' : 'Đã gửi lệnh xuống thiết bị'))

      appendLog(label, true, okMsg)
      toast.success(okMsg)
      return res
    } catch (err) {
      const errMsg = getApiMessage(err, isEnglish ? 'Command failed' : 'Gửi lệnh thất bại')
      appendLog(label, false, errMsg)
      toast.error(errMsg)
      return null
    } finally {
      setBusyCmd('')
    }
  }

  const handleViewportClick = (e) => {
    const el = viewportRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    let nx = ((e.clientX - rect.left) / rect.width) * 1000
    let ny = ((e.clientY - rect.top) / rect.height) * 1000
    if (flipH) nx = 1000 - nx
    if (flipV) ny = 1000 - ny

    setPinCx(clampCoord(nx))
    setPinCy(clampCoord(ny))
    if (!pinEnabled) {
      setPinEnabled(true)
    }
  }

  const handleApplyPinRoi = async (nextEnabled = pinEnabled, nextCx = pinCx, nextCy = pinCy) => {
    const cx = clampCoord(nextCx)
    const cy = clampCoord(nextCy)
    setPinEnabled(Boolean(nextEnabled))
    setPinCx(cx)
    setPinCy(cy)

    await executeCommand(
      'PIN_ROI',
      { enabled: Boolean(nextEnabled), cx, cy },
      nextEnabled ? `Ghim QR (${cx}, ${cy})` : 'Tắt ghim QR',
    )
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
    return getAdminDeviceStreamUrl(deviceId, streamNonce)
  }, [deviceId, streamMode, deviceLastIp, streamNonce])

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

  const flashOptions = useMemo(
    () => [
      { value: '0', label: isEnglish ? 'Off (0%)' : 'Tắt (0%)' },
      { value: '64', label: isEnglish ? 'Low (25%)' : 'Nhẹ (25%)' },
      { value: '128', label: isEnglish ? 'Medium (50%)' : 'Vừa (50%)' },
      { value: '200', label: isEnglish ? 'High (80%)' : 'Sáng (80%)' },
      { value: '255', label: isEnglish ? 'Max (100%)' : 'Tối đa (100%)' },
    ],
    [isEnglish],
  )

  const buzzerOptions = useMemo(
    () => [
      { value: '80', label: isEnglish ? 'Short (80ms)' : 'Ngắn (80ms)' },
      { value: '150', label: isEnglish ? 'Standard (150ms)' : 'Chuẩn (150ms)' },
      { value: '400', label: isEnglish ? 'Long (400ms)' : 'Dài (400ms)' },
    ],
    [isEnglish],
  )

  const servoAngleOptions = useMemo(
    () => [
      { value: '0', label: isEnglish ? '0° (Closed)' : '0° (Đóng cổng)' },
      { value: '45', label: '45°' },
      { value: '90', label: isEnglish ? '90° (Open)' : '90° (Mở cổng)' },
      { value: '135', label: '135°' },
      { value: '180', label: '180°' },
    ],
    [isEnglish],
  )

  // Visual overlay coordinates accounting for video flip
  const displayCxPct = (flipH ? 1000 - pinCx : pinCx) / 10
  const displayCyPct = (flipV ? 1000 - pinCy : pinCy) / 10
  // ROI box is 320x240 inside 640x480 => 50% width, 50% height, clamped inside frame
  const roiLeftPct = Math.max(0, Math.min(50, displayCxPct - 25))
  const roiTopPct = Math.max(0, Math.min(50, displayCyPct - 25))

  const isCommandOnline = Boolean(liveStatus?.command_connected)

  return (
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        {/* ══ LEFT COLUMN: LIVE VIDEO STREAM & QR PIN ══ */}
        <div className="space-y-4">
          {/* Stream Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/10 bg-[#121c38] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
            <div className="flex flex-wrap items-center gap-2">
              {isCommandOnline ? (
                <Badge tone="green" dot>
                  <Wifi className="size-3" />
                  {isEnglish ? 'Live Link Ready' : 'Kết nối tức thời sẵn sàng'}
                </Badge>
              ) : (
                <Badge tone="amber" dot>
                  <WifiOff className="size-3" />
                  {statusLoading
                    ? (isEnglish ? 'Checking...' : 'Đang kiểm tra...')
                    : (isEnglish ? 'Awaiting Command Link' : 'Chờ thiết bị kết nối kênh lệnh')}
                </Badge>
              )}
              {pinEnabled && (
                <Badge tone="cyan">
                  <Crosshair className="size-3" />
                  {isEnglish ? `QR Pin (${pinCx}, ${pinCy})` : `Đang ghim QR (${pinCx}, ${pinCy})`}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2">
              <CosmicSelect
                size="sm"
                value={streamMode}
                onChange={(val) => {
                  setStreamMode(val)
                  setStreamConnected(false)
                  setStreamError(false)
                  setStreamNonce(Date.now())
                }}
                options={streamModeOptions}
                minWidth="min-w-[205px]"
                align="right"
              />
              <button
                type="button"
                onClick={() => {
                  setStreamConnected(false)
                  setStreamError(false)
                  setStreamNonce(Date.now())
                  if (streamMode === 'relay' && deviceId) {
                    sendAdminDeviceCommand(deviceId, { command: 'STREAM_START', wait_ack_ms: 0 }).catch(() => {})
                  }
                }}
                className="admin-secondary h-9 px-3 text-xs flex items-center gap-1.5"
                title={isEnglish ? 'Reconnect stream' : 'Kết nối lại luồng video'}
              >
                <RotateCcw className="size-3.5" />
                <span>{isEnglish ? 'Reload' : 'Tải lại'}</span>
              </button>
            </div>
          </div>

          {/* Interactive Camera Viewport */}
          <div className="overflow-hidden rounded-2xl border border-white/15 bg-[#060b18] [html.light_&]:border-slate-300">
            <div
              ref={viewportRef}
              onClick={handleViewportClick}
              className="relative aspect-[4/3] w-full cursor-crosshair select-none overflow-hidden"
            >
              {streamSrc && !streamError && (
                <img
                  src={streamSrc}
                  alt="ESP32 Live Stream"
                  onLoad={() => {
                    setStreamConnected(true)
                    setStreamError(false)
                  }}
                  onError={() => {
                    setStreamConnected(false)
                    setStreamError(true)
                  }}
                  style={{
                    transform: `scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
                  }}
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
                              ? `Ensure this browser is on the same Wi-Fi LAN as ${device?.last_ip}:81.`
                              : `Đảm bảo trình duyệt đang cùng mạng Wi-Fi nội bộ với ${device?.last_ip}:81 hoặc chuyển sang chế độ Relay.`)
                          : (isEnglish
                              ? 'Ensure the ESP32 is online with the updated firmware and not in USB-only mode.'
                              : 'Đảm bảo ESP32 đang online với firmware mới và không ở chế độ chỉ dùng cáp USB.')}
                      </p>
                    </>
                  ) : (
                    <>
                      <Loader2 className="size-8 animate-spin text-primary" />
                      <p className="text-sm font-bold text-white">
                        {isEnglish ? 'Connecting to camera stream...' : 'Đang kết nối luồng video từ ESP32...'}
                      </p>
                    </>
                  )}
                </div>
              )}

              {/* QR Pin ROI Interactive Overlay */}
              <svg
                className="pointer-events-none absolute inset-0 h-full w-full"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                {/* Pinned 1:1 ROI box (320x240 inside 640x480) */}
                <rect
                  x={roiLeftPct}
                  y={roiTopPct}
                  width="50"
                  height="50"
                  rx="1"
                  fill={pinEnabled ? 'rgba(6, 182, 212, 0.10)' : 'rgba(148, 163, 184, 0.05)'}
                  stroke={pinEnabled ? '#22d3ee' : 'rgba(255, 255, 255, 0.35)'}
                  strokeWidth="0.6"
                  strokeDasharray={pinEnabled ? 'none' : '2 1.5'}
                />
                {/* Crosshair lines */}
                <line
                  x1={Math.max(0, displayCxPct - 4)}
                  y1={displayCyPct}
                  x2={Math.min(100, displayCxPct + 4)}
                  y2={displayCyPct}
                  stroke={pinEnabled ? '#22d3ee' : '#f59e0b'}
                  strokeWidth="0.7"
                />
                <line
                  x1={displayCxPct}
                  y1={Math.max(0, displayCyPct - 4)}
                  x2={displayCxPct}
                  y2={Math.min(100, displayCyPct + 4)}
                  stroke={pinEnabled ? '#22d3ee' : '#f59e0b'}
                  strokeWidth="0.7"
                />
                <circle
                  cx={displayCxPct}
                  cy={displayCyPct}
                  r="1.3"
                  fill={pinEnabled ? '#22d3ee' : '#f59e0b'}
                />
              </svg>

              <div className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg border border-white/15 bg-black/65 px-2.5 py-1 text-[11px] font-semibold text-slate-200 backdrop-blur-sm">
                <Camera className="size-3.5 text-primary" />
                <span>
                  {isEnglish ? 'Click anywhere on frame to position QR Pin' : 'Nhấp lên khung hình để đặt tâm ghim QR'}
                </span>
              </div>
            </div>

            {/* Video Flip Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#0d172e] px-4 py-2.5 text-xs [html.light_&]:border-slate-200 [html.light_&]:bg-slate-100">
              <div className="flex items-center gap-4">
                <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-200 [html.light_&]:text-[#0D1B2A]">
                  <input
                    type="checkbox"
                    checked={flipH}
                    onChange={(e) => setFlipH(e.target.checked)}
                    className="size-4 accent-primary cursor-pointer"
                  />
                  <span>{isEnglish ? 'Flip Horizontal' : 'Lật ngang'}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-200 [html.light_&]:text-[#0D1B2A]">
                  <input
                    type="checkbox"
                    checked={flipV}
                    onChange={(e) => setFlipV(e.target.checked)}
                    className="size-4 accent-primary cursor-pointer"
                  />
                  <span>{isEnglish ? 'Flip Vertical' : 'Lật dọc'}</span>
                </label>
              </div>
              <span className="font-mono text-[11px] text-slate-400 [html.light_&]:text-slate-600">
                ROI 320×240 (1:1) • ({pinCx}, {pinCy})
              </span>
            </div>
          </div>

          {/* QR Pin Coordinates & Apply Card */}
          <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Crosshair className="size-4 text-primary" />
                <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'QR Region Pinning (ROI)' : 'Cấu hình Ghim vùng quét QR (ROI)'}
                </p>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-200 [html.light_&]:text-[#0D1B2A]">
                <input
                  type="checkbox"
                  checked={pinEnabled}
                  onChange={(e) => setPinEnabled(e.target.checked)}
                  className="size-4 accent-primary cursor-pointer"
                />
                <span>{isEnglish ? 'Enable QR Pin' : 'Bật ghim vùng QR'}</span>
              </label>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="block">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300 [html.light_&]:text-slate-600">
                  {isEnglish ? 'Center X (0–1000)' : 'Tâm X (0–1000)'}
                </span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  value={pinCx}
                  onChange={(e) => setPinCx(clampCoord(e.target.value))}
                  className="cosmic-input mt-1.5 h-9 w-full px-3 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300 [html.light_&]:text-slate-600">
                  {isEnglish ? 'Center Y (0–1000)' : 'Tâm Y (0–1000)'}
                </span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  value={pinCy}
                  onChange={(e) => setPinCy(clampCoord(e.target.value))}
                  className="cosmic-input mt-1.5 h-9 w-full px-3 text-sm"
                />
              </label>
              <div className="col-span-2 flex items-end gap-2">
                <button
                  type="button"
                  onClick={() => handleApplyPinRoi(pinEnabled, 500, 500)}
                  disabled={busyCmd === 'PIN_ROI'}
                  className="admin-secondary h-9 flex-1 px-3 text-xs"
                >
                  {isEnglish ? 'Center (500, 500)' : 'Đặt giữa'}
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyPinRoi(pinEnabled, pinCx, pinCy)}
                  disabled={busyCmd === 'PIN_ROI'}
                  className="admin-primary h-9 flex-1 px-3 text-xs"
                >
                  {busyCmd === 'PIN_ROI'
                    ? (isEnglish ? 'Applying...' : 'Đang lưu...')
                    : (isEnglish ? 'Apply Pin' : 'Áp dụng Ghim QR')}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ══ RIGHT COLUMN: HARDWARE SELF-TEST & CONTROLS ══ */}
        <div className="space-y-4">
          {/* Self-Test All */}
          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-4 [html.light_&]:border-amber-300 [html.light_&]:bg-amber-50">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-amber-300 [html.light_&]:text-amber-800">
                  {isEnglish ? 'Full Hardware Self-Test' : 'Tự kiểm tra toàn bộ phần cứng'}
                </p>
                <p className="mt-0.5 text-xs text-slate-300 [html.light_&]:text-slate-700">
                  {isEnglish
                    ? 'Runs LED Green → LED Red → Buzzer → Servo Gate → OLED sequence.'
                    : 'Chạy lần lượt LED Xanh → LED Đỏ → Còi → Servo cổng → OLED.'}
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busyCmd)}
                onClick={() => executeCommand('TEST_ALL', {}, 'Self-Test toàn bộ')}
                className="admin-primary flex items-center gap-2 px-4 py-2 text-xs"
              >
                <Play className="size-3.5" />
                <span>{isEnglish ? 'Run Self-Test' : 'Chạy Self-Test'}</span>
              </button>
            </div>
          </div>

          {/* Individual Hardware Tests */}
          <div className="space-y-3 rounded-xl border border-white/10 bg-[#121c38] p-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
            <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
              {isEnglish ? 'Individual Hardware Controls' : 'Kiểm tra từng linh kiện'}
            </p>

            {/* Status LEDs */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300 [html.light_&]:text-emerald-700">
                  <Lightbulb className="size-3.5" />
                  <span>{isEnglish ? 'Green LED (GPIO 41)' : 'LED Xanh (GPIO 41)'}</span>
                </div>
                <div className="mt-2.5 flex gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_LED_GREEN', { state: 1 }, 'Bật LED Xanh')}
                    className="admin-primary h-8 flex-1 px-2 text-xs"
                  >
                    {isEnglish ? 'On' : 'Bật'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_LED_GREEN', { state: 0 }, 'Tắt LED Xanh')}
                    className="admin-secondary h-8 flex-1 px-2 text-xs"
                  >
                    {isEnglish ? 'Off' : 'Tắt'}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                <div className="flex items-center gap-1.5 text-xs font-bold text-rose-300 [html.light_&]:text-rose-700">
                  <Lightbulb className="size-3.5" />
                  <span>{isEnglish ? 'Red LED (GPIO 42)' : 'LED Đỏ (GPIO 42)'}</span>
                </div>
                <div className="mt-2.5 flex gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_LED_RED', { state: 1 }, 'Bật LED Đỏ')}
                    className="admin-primary h-8 flex-1 px-2 text-xs"
                  >
                    {isEnglish ? 'On' : 'Bật'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_LED_RED', { state: 0 }, 'Tắt LED Đỏ')}
                    className="admin-secondary h-8 flex-1 px-2 text-xs"
                  >
                    {isEnglish ? 'Off' : 'Tắt'}
                  </button>
                </div>
              </div>
            </div>

            {/* Auxiliary Flash LED (PWM) */}
            <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-amber-300 [html.light_&]:text-amber-700">
                <Sun className="size-3.5" />
                <span>{isEnglish ? 'Flash Light PWM (GPIO 2)' : 'Đèn trợ sáng Flash (GPIO 2)'}</span>
              </div>
              <div className="flex items-center gap-2">
                <CosmicSelect
                  size="sm"
                  value={flashDuty}
                  onChange={setFlashDuty}
                  options={flashOptions}
                  className="flex-1"
                  buttonClassName="w-full"
                />
                <button
                  type="button"
                  disabled={Boolean(busyCmd)}
                  onClick={() =>
                    executeCommand('TEST_FLASH', { duty: Number(flashDuty) }, `Đèn Flash (${flashDuty}/255)`)
                  }
                  className="admin-primary h-9 shrink-0 px-3.5 text-xs"
                >
                  {isEnglish ? 'Apply' : 'Áp dụng'}
                </button>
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

            {/* Servo Gate */}
            <div className="rounded-xl border border-white/10 bg-[#0d172e] p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-purple-300 [html.light_&]:text-purple-700">
                  <DoorOpen className="size-3.5" />
                  <span>{isEnglish ? 'Barrier Servo (GPIO 14)' : 'Servo cổng (GPIO 14)'}</span>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_SERVO', { angle: 90 }, 'Mở cổng (90°)')}
                    className="admin-primary h-7 px-2.5 text-[11px]"
                  >
                    {isEnglish ? 'Open 90°' : 'Mở cổng'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyCmd)}
                    onClick={() => executeCommand('TEST_SERVO', { angle: 0 }, 'Đóng cổng (0°)')}
                    className="admin-secondary h-7 px-2.5 text-[11px]"
                  >
                    {isEnglish ? 'Close 0°' : 'Đóng'}
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <CosmicSelect
                  size="sm"
                  value={servoAngle}
                  onChange={setServoAngle}
                  options={servoAngleOptions}
                  className="flex-1"
                  buttonClassName="w-full"
                />
                <button
                  type="button"
                  disabled={Boolean(busyCmd)}
                  onClick={() =>
                    executeCommand('TEST_SERVO', { angle: Number(servoAngle) }, `Xoay Servo ${servoAngle}°`)
                  }
                  className="admin-secondary h-9 shrink-0 px-3.5 text-xs"
                >
                  {isEnglish ? 'Rotate' : 'Xoay góc'}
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
                  className="admin-secondary mt-2.5 h-8 w-full px-2 text-xs"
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
                    ? 'Send a QR pin or hardware test command to view live feedback.'
                    : 'Gửi lệnh ghim QR hoặc kiểm tra phần cứng để xem phản hồi tức thì.'}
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
  )
}

export function DeviceLiveConsoleModal({ open, device, onClose }) {
  const { isEnglish } = useLanguage()

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="max-w-6xl"
      title={
        <div className="flex items-center gap-2.5">
          <Video className="size-5 text-primary" />
          <span className="truncate">
            {isEnglish ? 'Live Camera & Hardware Console' : 'Giám sát Camera & Kiểm tra phần cứng'}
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
      {open && device?.id ? <DeviceLiveConsoleContent key={device.id} device={device} /> : null}
    </Modal>
  )
}


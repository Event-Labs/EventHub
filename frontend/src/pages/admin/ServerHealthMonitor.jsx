import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Clock,
  Cpu,
  Gauge,
  Loader2,
  MemoryStick,
  RefreshCw,
  Server,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { Badge } from '@/components/StatusBadge.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { fetchAdminServersHealth } from '@/services/adminServerHealth.js'
import { Panel } from './AdminComponents.jsx'

const POLL_INTERVAL_MS = 10_000

function formatUptime(uptimeSec, isEnglish = false) {
  if (uptimeSec === null || uptimeSec === undefined) return '—'
  const totalSec = Math.max(0, Math.floor(Number(uptimeSec)))
  if (!Number.isFinite(totalSec)) return '—'

  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60

  if (days > 0) {
    return isEnglish ? `${days}d ${hours}h ${minutes}m` : `${days} ngày ${hours}g ${minutes}p`
  }
  if (hours > 0) {
    return isEnglish ? `${hours}h ${minutes}m ${seconds}s` : `${hours}g ${minutes}p ${seconds}s`
  }
  if (minutes > 0) {
    return isEnglish ? `${minutes}m ${seconds}s` : `${minutes}p ${seconds}s`
  }
  return `${seconds}s`
}

function formatCheckedAt(isoString, isEnglish = false) {
  if (!isoString) return '—'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date)
}

function getGridClass(count) {
  if (count <= 1) return 'grid-cols-1'
  if (count > 9) return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
  return 'grid-cols-1 md:grid-cols-2'
}

function getUsageColor(percent) {
  const val = Number(percent)
  if (!Number.isFinite(val)) return { text: 'text-slate-300', bar: 'bg-slate-400' }
  if (val >= 90) return { text: 'text-rose-400 [html.light_&]:text-rose-600', bar: 'bg-rose-500' }
  if (val >= 75) return { text: 'text-amber-400 [html.light_&]:text-amber-600', bar: 'bg-amber-500' }
  return { text: 'text-emerald-400 [html.light_&]:text-emerald-600', bar: 'bg-emerald-500' }
}

function formatPlatformLabel(platform) {
  if (!platform) return null
  const p = String(platform).toLowerCase()
  if (p === 'linux') return 'Linux'
  if (p === 'win32') return 'Windows'
  if (p === 'darwin') return 'macOS'
  return platform
}

function getLatencyColor(ms) {
  const val = Number(ms)
  if (!Number.isFinite(val)) return 'text-slate-300'
  if (val >= 300) return 'text-rose-400 [html.light_&]:text-rose-600'
  if (val >= 100) return 'text-amber-400 [html.light_&]:text-amber-600'
  return 'text-emerald-400 [html.light_&]:text-emerald-600'
}

function classifyFetchError(err, isEnglish = false) {
  const status = err?.response?.status
  const isNetworkOrTimeout =
    !err?.response ||
    err?.code === 'ERR_NETWORK' ||
    err?.code === 'ECONNABORTED' ||
    err?.message === 'Network Error'
  const isGatewayFailure = status === 502 || status === 503 || status === 504

  if (isNetworkOrTimeout || isGatewayFailure) {
    return {
      isBackendUnreachable: true,
      statusCode: status || null,
      title: isEnglish
        ? 'Backend system is currently unresponsive'
        : 'Hệ thống backend hiện không phản hồi',
      detail: isEnglish
        ? status
          ? `Load Balancer / Gateway returned HTTP ${status}. All backend instances may be down.`
          : 'Unable to establish a network connection to the backend server.'
        : status
          ? `Load Balancer / Gateway trả về HTTP ${status}. Toàn bộ server backend có thể đang ngưng hoạt động.`
          : 'Không thể kết nối mạng tới máy chủ backend hoặc yêu cầu đã quá thời gian chờ.',
    }
  }

  return {
    isBackendUnreachable: false,
    statusCode: status || null,
    title: isEnglish ? 'Unable to load server health metrics' : 'Không thể tải trạng thái máy chủ',
    detail:
      err?.response?.data?.message ||
      err?.message ||
      (isEnglish ? 'Unexpected error while checking cluster health.' : 'Đã xảy ra lỗi khi kiểm tra sức khỏe hệ thống.'),
  }
}

export function ServerHealthMonitor() {
  const { isEnglish } = useLanguage()
  const [healthData, setHealthData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [realtimeEnabled, setRealtimeEnabled] = useState(false)
  const [fetchError, setFetchError] = useState(null)

  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const requestSeqRef = useRef(0)

  const loadHealth = useCallback(
    async ({ manual = false } = {}) => {
      if (inFlightRef.current && !manual) return
      inFlightRef.current = true
      const seq = ++requestSeqRef.current

      if (manual) {
        setRefreshing(true)
      }

      try {
        const data = await fetchAdminServersHealth()
        if (!mountedRef.current || seq !== requestSeqRef.current) return
        setHealthData(data)
        setFetchError(null)
      } catch (err) {
        if (!mountedRef.current || seq !== requestSeqRef.current) return
        setFetchError(classifyFetchError(err, isEnglish))
      } finally {
        inFlightRef.current = false
        if (mountedRef.current && seq === requestSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [isEnglish]
  )

  useEffect(() => {
    mountedRef.current = true
    const initialTimer = setTimeout(() => {
      loadHealth()
    }, 0)

    return () => {
      mountedRef.current = false
      clearTimeout(initialTimer)
    }
  }, [loadHealth])

  useEffect(() => {
    if (!realtimeEnabled) return undefined

    const timerId = setInterval(() => {
      loadHealth()
    }, POLL_INTERVAL_MS)

    return () => {
      clearInterval(timerId)
    }
  }, [realtimeEnabled, loadHealth])

  const servers = healthData?.servers || []
  const summary = healthData?.summary || { total: 0, up: 0, down: 0 }
  const checkedAtLabel = formatCheckedAt(healthData?.checkedAt, isEnglish)

  const allUp = summary.total > 0 && summary.up === summary.total && !fetchError
  const allDown = (summary.total > 0 && summary.up === 0) || Boolean(fetchError?.isBackendUnreachable)

  const summaryBadgeTone = allDown ? 'red' : allUp ? 'green' : summary.total === 0 ? 'gray' : 'amber'

  return (
    <Panel className="mb-6 relative overflow-hidden">
      <div className="pointer-events-none absolute -right-12 -top-12 size-48 rounded-full bg-emerald-500/5 blur-3xl" />

      {/* ── Overview Header Bar ── */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-cyan-500/25 bg-cyan-500/15 text-cyan-300 [html.light_&]:border-cyan-200 [html.light_&]:bg-cyan-50 [html.light_&]:text-cyan-700">
            <Server className="size-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-bold text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Backend Cluster Health & Latency' : 'Giám sát sức khỏe & độ trễ Server'}
              </h2>
              {!loading && (
                <Badge tone={summaryBadgeTone}>
                  {fetchError?.isBackendUnreachable
                    ? isEnglish
                      ? 'Backend Unreachable'
                      : 'Backend mất kết nối'
                    : isEnglish
                      ? `${summary.up}/${summary.total} Servers Online`
                      : `${summary.up}/${summary.total} Server đang hoạt động`}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs font-medium text-subtle">
              {realtimeEnabled
                ? isEnglish
                  ? `On-demand fan-out monitoring · Realtime 10s ON · Last updated: ${checkedAtLabel}`
                  : `Kiểm tra song song trực tiếp · Đang bật Realtime (10s) · Cập nhật lúc: ${checkedAtLabel}`
                : isEnglish
                  ? `On-demand fan-out monitoring · Manual mode (save LB quota) · Last updated: ${checkedAtLabel}`
                  : `Kiểm tra song song trực tiếp · Chế độ thủ công (tiết kiệm quota LB) · Cập nhật lúc: ${checkedAtLabel}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            role="switch"
            aria-checked={realtimeEnabled}
            onClick={() => setRealtimeEnabled((prev) => !prev)}
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer ${
              realtimeEnabled
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 [html.light_&]:border-emerald-400 [html.light_&]:bg-emerald-50 [html.light_&]:text-emerald-700'
                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-700'
            }`}
          >
            <span
              className={`size-2 rounded-full ${
                fetchError?.isBackendUnreachable
                  ? 'bg-rose-500'
                  : realtimeEnabled
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-slate-400'
              }`}
            />
            <span>
              {realtimeEnabled
                ? isEnglish
                  ? 'Realtime: ON (10s)'
                  : 'Realtime: BẬT (10s)'
                : isEnglish
                  ? 'Realtime: OFF'
                  : 'Realtime: TẮT'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => loadHealth({ manual: true })}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-2 rounded-xl border border-[#C99A47]/40 bg-[#C99A47]/15 px-3.5 py-2 text-xs font-bold text-[#E6C17A] transition hover:bg-[#C99A47]/25 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer [html.light_&]:border-[#C99A47] [html.light_&]:bg-[#C99A47]/15 [html.light_&]:text-[#854d0e]"
          >
            <RefreshCw className={`size-3.5 ${refreshing || loading ? 'animate-spin' : ''}`} />
            <span>{isEnglish ? 'Refresh Now' : 'Làm mới ngay'}</span>
          </button>
        </div>
      </div>

      {/* ── Critical Outage / Error Banner ── */}
      {fetchError && (
        <div
          role="alert"
          className="mb-5 flex flex-col gap-3 rounded-2xl border border-rose-500/45 bg-rose-950/50 p-4 shadow-[0_0_24px_rgba(244,63,94,0.18)] sm:flex-row sm:items-center sm:justify-between [html.light_&]:border-rose-300 [html.light_&]:bg-rose-50"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl border border-rose-500/40 bg-rose-500/20 text-rose-300 [html.light_&]:bg-rose-100 [html.light_&]:text-rose-700">
              <AlertTriangle className="size-5" />
            </div>
            <div>
              <p className="text-sm font-black text-rose-200 [html.light_&]:text-rose-900">
                {fetchError.title}
                {fetchError.statusCode ? ` (HTTP ${fetchError.statusCode})` : ''}
              </p>
              <p className="mt-0.5 text-xs font-medium text-rose-200/80 [html.light_&]:text-rose-700">
                {fetchError.detail}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadHealth({ manual: true })}
            disabled={refreshing}
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-xl border border-rose-400/50 bg-rose-500/20 px-3.5 py-2 text-xs font-bold text-rose-100 transition hover:bg-rose-500/30 disabled:opacity-60 cursor-pointer sm:self-center [html.light_&]:border-rose-300 [html.light_&]:bg-white [html.light_&]:text-rose-700"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{isEnglish ? 'Retry' : 'Thử kết nối lại'}</span>
          </button>
        </div>
      )}

      {/* ── Body: Loading / Empty / Server Grid ── */}
      {loading && !healthData ? (
        <div className="flex items-center justify-center gap-3 rounded-2xl border border-white/5 bg-[#091124]/40 py-12 text-sm text-subtle [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
          <Loader2 className="size-5 animate-spin text-[#E6C17A]" />
          <span>{isEnglish ? 'Probing backend servers...' : 'Đang kiểm tra trạng thái các server...'}</span>
        </div>
      ) : servers.length === 0 && !fetchError ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#091124]/30 px-5 py-10 text-center [html.light_&]:border-slate-300 [html.light_&]:bg-slate-50">
          <p className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
            {isEnglish ? 'No backend nodes configured' : 'Chưa cấu hình danh sách server (SERVER_NODES)'}
          </p>
          <p className="mt-1 text-xs text-subtle">
            {isEnglish
              ? 'Set SERVER_NODES in backend .env using format: sv-1|https://sv1.domain.com,sv-2|https://sv2.domain.com'
              : 'Vui lòng cấu hình biến môi trường SERVER_NODES theo định dạng: sv-1|https://sv1.domain.com,sv-2|https://sv2.domain.com'}
          </p>
        </div>
      ) : servers.length > 0 ? (
        <div className={`grid gap-4 ${getGridClass(servers.length)} ${fetchError?.isBackendUnreachable ? 'opacity-65' : ''}`}>
          {servers.map((server, idx) => {
            const isUp = server.status === 'UP'
            const ramColors = getUsageColor(server.ramUsagePercent)
            const cpuColors = getUsageColor(server.cpuUsagePercent)
            const ramWidth = Math.min(100, Math.max(0, Number(server.ramUsagePercent) || 0))
            const platformLabel = formatPlatformLabel(server.platform)
            const hasCpuPercent = server.cpuUsagePercent !== null && server.cpuUsagePercent !== undefined && Number.isFinite(Number(server.cpuUsagePercent))

            return (
              <article
                key={`${server.id}-${idx}`}
                className={`relative flex flex-col justify-between rounded-2xl border p-4 transition-all duration-200 ${
                  isUp
                    ? 'border-emerald-500/25 bg-gradient-to-br from-[#0e172e] via-[#0b1329] to-[#0a241d] hover:border-emerald-400/45 [html.light_&]:border-emerald-200 [html.light_&]:bg-none [html.light_&]:bg-white'
                    : 'border-rose-500/35 bg-gradient-to-br from-[#191024] via-[#120d1d] to-[#2b0e1a] hover:border-rose-400/55 [html.light_&]:border-rose-200 [html.light_&]:bg-none [html.light_&]:bg-rose-50/40'
                }`}
              >
                {/* Card Header: Name + Status Badge */}
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        {isUp ? (
                          <Wifi className="size-4 shrink-0 text-emerald-400 [html.light_&]:text-emerald-600" />
                        ) : (
                          <WifiOff className="size-4 shrink-0 text-rose-400 [html.light_&]:text-rose-600" />
                        )}
                        <h3 className="truncate text-sm font-black text-white [html.light_&]:text-[#0D1B2A]">
                          {server.id}
                        </h3>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 min-w-0">
                        {platformLabel && (
                          <span className="shrink-0 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-bold text-slate-300 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-600">
                            {platformLabel}
                          </span>
                        )}
                        {server.hostname && (
                          <span
                            className="max-w-[130px] truncate rounded border border-cyan-500/20 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300 [html.light_&]:border-cyan-200 [html.light_&]:bg-cyan-50 [html.light_&]:text-cyan-700"
                            title={server.hostname}
                          >
                            {server.hostname}
                          </span>
                        )}
                        <p
                          className="truncate text-[11px] font-medium text-slate-400 [html.light_&]:text-slate-500"
                          title={server.url || ''}
                        >
                          {server.url || '—'}
                        </p>
                      </div>
                    </div>

                    <Badge tone={isUp ? 'green' : 'red'} className="shrink-0">
                      <span className={`size-1.5 rounded-full ${isUp ? 'bg-emerald-300 [html.light_&]:bg-emerald-600' : 'bg-rose-300 [html.light_&]:bg-rose-600'}`} />
                      {server.status}
                    </Badge>
                  </div>

                  {/* Metrics or Error Box */}
                  {isUp ? (
                    <div className="mt-4 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                            <Activity className="size-3" />
                            <span>Ping</span>
                          </div>
                          <p className={`mt-0.5 text-sm font-black ${getLatencyColor(server.pingMs)}`}>
                            {server.pingMs} ms
                          </p>
                        </div>

                        <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                            <Gauge className="size-3" />
                            <span>App Latency</span>
                          </div>
                          <p className={`mt-0.5 text-sm font-black ${getLatencyColor(server.avgAppLatencyMs)}`}>
                            {server.avgAppLatencyMs} ms
                          </p>
                        </div>
                      </div>

                      {/* RAM Usage + Progress Bar */}
                      <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                            <MemoryStick className="size-3" />
                            RAM
                          </span>
                          <span className={`font-black ${ramColors.text}`}>
                            {server.ramUsagePercent}%
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-slate-200">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${ramColors.bar}`}
                            style={{ width: `${ramWidth}%` }}
                          />
                        </div>
                      </div>

                      {/* CPU Load & Uptime */}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                            <Cpu className="size-3" />
                            <span>CPU</span>
                          </div>
                          {hasCpuPercent ? (
                            <div className="mt-0.5">
                              <p className={`text-sm font-black ${cpuColors.text}`}>
                                {server.cpuUsagePercent}%
                              </p>
                              <p className="truncate text-[10px] font-semibold text-slate-400 [html.light_&]:text-slate-500">
                                Load {server.cpuLoad1m}
                                {server.cpuCores ? ` · ${server.cpuCores}c` : ''}
                              </p>
                            </div>
                          ) : (
                            <p className="mt-0.5 text-sm font-black text-white [html.light_&]:text-[#0D1B2A]">
                              {server.cpuLoad1m}
                            </p>
                          )}
                        </div>

                        <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                            <Clock className="size-3" />
                            <span>Uptime</span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-black text-slate-200 [html.light_&]:text-[#0D1B2A]">
                            {formatUptime(server.uptimeSec, isEnglish)}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 [html.light_&]:border-rose-200 [html.light_&]:bg-rose-50">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-rose-300 [html.light_&]:text-rose-700">
                        {isEnglish ? 'Error Details' : 'Chi tiết lỗi'}
                      </p>
                      <p className="mt-1 break-words text-xs font-semibold text-rose-200 [html.light_&]:text-rose-800">
                        {server.error || (isEnglish ? 'Server unreachable' : 'Không thể kết nối tới server')}
                      </p>
                    </div>
                  )}
                </div>

                {/* Card Footer: Last checked timestamp */}
                <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-[11px] font-medium text-slate-400 [html.light_&]:border-slate-200 [html.light_&]:text-slate-500">
                  <span>{isEnglish ? 'Updated' : 'Cập nhật'}</span>
                  <span className="font-semibold text-slate-300 [html.light_&]:text-slate-700">
                    {checkedAtLabel}
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      ) : null}
    </Panel>
  )
}

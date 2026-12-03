import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Bot,
  Clock,
  Cpu,
  Gauge,
  Loader2,
  MemoryStick,
  RefreshCw,
  Server,
  Thermometer,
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

function formatVramMb(mb) {
  const val = Number(mb)
  if (!Number.isFinite(val)) return '—'
  if (val >= 1024) {
    return `${(val / 1024).toFixed(1)} GB`
  }
  return `${Math.round(val)} MB`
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

function getLatencyColor(ms) {
  const val = Number(ms)
  if (!Number.isFinite(val)) return 'text-slate-300'
  if (val >= 300) return 'text-rose-400 [html.light_&]:text-rose-600'
  if (val >= 100) return 'text-amber-400 [html.light_&]:text-amber-600'
  return 'text-emerald-400 [html.light_&]:text-emerald-600'
}

function formatPlatformLabel(platform) {
  if (!platform) return null
  const p = String(platform).toLowerCase()
  if (p === 'linux') return 'Linux'
  if (p === 'win32') return 'Windows'
  if (p === 'darwin') return 'macOS'
  return platform
}

function getDownStatusInfo(rawError, isEnglish = false) {
  const err = String(rawError || '').trim()
  const lower = err.toLowerCase()
  const httpMatch = err.match(/\bHTTP\s+(\d{3})\b/i)
  const httpCode = httpMatch ? Number(httpMatch[1]) : null

  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('abort')) {
    return {
      codeLabel: isEnglish ? 'TIMEOUT' : 'QUÁ HẠN',
      title: isEnglish ? 'Response Timed Out' : 'Phản hồi quá thời gian',
      description: isEnglish
        ? 'The server did not respond within the 2-second health check threshold.'
        : 'Máy chủ không phản hồi trong ngưỡng thời gian kiểm tra (2 giây).',
    }
  }

  if (httpCode === 401 || httpCode === 403) {
    return {
      codeLabel: `HTTP ${httpCode}`,
      title: isEnglish ? 'Authentication Failed' : 'Lỗi xác thực hệ thống',
      description: isEnglish
        ? 'Unable to verify internal access credentials for this server.'
        : 'Không thể xác thực quyền truy cập dữ liệu vận hành trên máy chủ này.',
    }
  }

  if (httpCode === 404) {
    return {
      codeLabel: 'HTTP 404',
      title: isEnglish ? 'Monitoring Not Active' : 'Chưa kích hoạt giám sát',
      description: isEnglish
        ? 'This server has not enabled the health metrics endpoint yet.'
        : 'Máy chủ chưa cập nhật phiên bản hỗ trợ cung cấp chỉ số hệ thống.',
    }
  }

  if (httpCode === 530 || httpCode === 502 || httpCode === 503 || httpCode === 504) {
    return {
      codeLabel: `HTTP ${httpCode}`,
      title: isEnglish ? 'Service Unavailable' : 'Máy chủ không khả dụng',
      description: isEnglish
        ? 'Unable to reach the target server. It may be offline or under maintenance.'
        : 'Không thể thiết lập kết nối tới máy chủ. Dịch vụ có thể đang tạm ngưng hoặc bảo trì.',
    }
  }

  if (httpCode) {
    return {
      codeLabel: `HTTP ${httpCode}`,
      title: isEnglish ? 'Abnormal Response' : 'Phản hồi bất thường',
      description: isEnglish
        ? 'The server returned an unexpected status while collecting health metrics.'
        : 'Máy chủ trả về trạng thái bất thường khi kiểm tra sức khỏe.',
    }
  }

  return {
    codeLabel: isEnglish ? 'OFFLINE' : 'NGOẠI TUYẾN',
    title: isEnglish ? 'Connection Unreachable' : 'Mất kết nối máy chủ',
    description: isEnglish
      ? 'Unable to establish a connection to this server at the moment.'
      : 'Không thể kết nối tới máy chủ ở thời điểm hiện tại.',
  }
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
          ? `Gateway returned HTTP ${status}. All backend instances may be down.`
          : 'Unable to establish a network connection to the backend server.'
        : status
          ? `Cổng kết nối trả về HTTP ${status}. Toàn bộ máy chủ backend có thể đang ngưng hoạt động.`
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

function getSummaryTone(summary) {
  if (!summary || summary.total === 0) return 'gray'
  if (summary.up === summary.total) return 'green'
  if (summary.up === 0) return 'red'
  return 'amber'
}

function ServerCard({ server, checkedAtLabel, isEnglish, isAi = false }) {
  const isUp = server.status === 'UP'
  const isOllamaOnly = isAi && server.metricsSource === 'ollama'
  const ramColors = getUsageColor(server.ramUsagePercent)
  const cpuColors = getUsageColor(server.cpuUsagePercent)
  const ramWidth = Math.min(100, Math.max(0, Number(server.ramUsagePercent) || 0))
  const platformLabel = formatPlatformLabel(server.platform)
  const hasCpuPercent =
    server.cpuUsagePercent !== null &&
    server.cpuUsagePercent !== undefined &&
    Number.isFinite(Number(server.cpuUsagePercent))
  const hasRamPercent =
    server.ramUsagePercent !== null &&
    server.ramUsagePercent !== undefined &&
    Number.isFinite(Number(server.ramUsagePercent))

  const gpu = server.gpu || null
  const hasGpuUtil =
    gpu?.utilizationPercent !== null &&
    gpu?.utilizationPercent !== undefined &&
    Number.isFinite(Number(gpu.utilizationPercent))
  const hasGpuVramTotal =
    gpu?.memoryTotalMb !== null &&
    gpu?.memoryTotalMb !== undefined &&
    Number.isFinite(Number(gpu.memoryTotalMb)) &&
    Number(gpu.memoryTotalMb) > 0
  const hasGpuVramUsed =
    gpu?.memoryUsedMb !== null &&
    gpu?.memoryUsedMb !== undefined &&
    Number.isFinite(Number(gpu.memoryUsedMb))
  const gpuUtilColors = getUsageColor(gpu?.utilizationPercent)
  const gpuUtilWidth = Math.min(100, Math.max(0, Number(gpu?.utilizationPercent) || 0))
  const gpuVramColors = getUsageColor(gpu?.memoryUsagePercent)
  const gpuVramWidth = Math.min(100, Math.max(0, Number(gpu?.memoryUsagePercent) || 0))

  const upCardStyle = isAi
    ? 'border-violet-500/30 bg-gradient-to-br from-[#13122e] via-[#0d1229] to-[#1a1038] hover:border-violet-400/50 [html.light_&]:border-violet-200 [html.light_&]:bg-none [html.light_&]:bg-white'
    : 'border-emerald-500/25 bg-gradient-to-br from-[#0e172e] via-[#0b1329] to-[#0a241d] hover:border-emerald-400/45 [html.light_&]:border-emerald-200 [html.light_&]:bg-none [html.light_&]:bg-white'

  return (
    <article
      className={`relative flex flex-col justify-between rounded-2xl border p-4 transition-all duration-200 ${
        isUp
          ? upCardStyle
          : 'border-rose-500/35 bg-gradient-to-br from-[#191024] via-[#120d1d] to-[#2b0e1a] hover:border-rose-400/55 [html.light_&]:border-rose-200 [html.light_&]:bg-none [html.light_&]:bg-rose-50/40'
      }`}
    >
      <div>
        {/* Card Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {isUp ? (
                isAi ? (
                  <Bot className="size-4 shrink-0 text-violet-400 [html.light_&]:text-violet-600" />
                ) : (
                  <Wifi className="size-4 shrink-0 text-emerald-400 [html.light_&]:text-emerald-600" />
                )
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
              {isOllamaOnly && (
                <span className="shrink-0 rounded border border-violet-500/25 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-300 [html.light_&]:border-violet-200 [html.light_&]:bg-violet-50 [html.light_&]:text-violet-700">
                  Ollama API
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
            <span
              className={`size-1.5 rounded-full ${
                isUp ? 'bg-emerald-300 [html.light_&]:bg-emerald-600' : 'bg-rose-300 [html.light_&]:bg-rose-600'
              }`}
            />
            {isUp ? (isEnglish ? 'Online' : 'Hoạt động') : isEnglish ? 'Offline' : 'Ngưng hoạt động'}
          </Badge>
        </div>

        {/* Metrics or Offline Block */}
        {isUp ? (
          <div className="mt-4 space-y-2.5">
            {/* Latency Row */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                  <Activity className="size-3" />
                  <span>{isEnglish ? 'Network Ping' : 'Độ trễ mạng'}</span>
                </div>
                <p className={`mt-0.5 text-sm font-black ${getLatencyColor(server.pingMs)}`}>
                  {server.pingMs} ms
                </p>
              </div>

              {isOllamaOnly ? (
                <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                    <Bot className="size-3" />
                    <span>{isEnglish ? 'AI Models' : 'Mô hình AI'}</span>
                  </div>
                  <p className="mt-0.5 text-sm font-black text-violet-300 [html.light_&]:text-violet-700">
                    {server.modelsCount ?? 0} {isEnglish ? 'models' : 'mô hình'}
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                    <Gauge className="size-3" />
                    <span>{isEnglish ? 'App Latency' : 'Độ trễ ứng dụng'}</span>
                  </div>
                  <p className={`mt-0.5 text-sm font-black ${getLatencyColor(server.avgAppLatencyMs)}`}>
                    {server.avgAppLatencyMs} ms
                  </p>
                </div>
              )}
            </div>

            {/* GPU Section (AI Servers) */}
            {isAi && (
              <div className="rounded-xl border border-violet-500/20 bg-violet-500/[0.07] px-3 py-2.5 [html.light_&]:border-violet-200 [html.light_&]:bg-violet-50/70">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Cpu className="size-3.5 shrink-0 text-violet-300 [html.light_&]:text-violet-700" />
                    <span className="truncate text-[11px] font-extrabold uppercase tracking-wider text-violet-200 [html.light_&]:text-violet-900">
                      {gpu?.name || 'GPU'}
                    </span>
                  </div>
                  {gpu?.temperatureC !== null && gpu?.temperatureC !== undefined && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-amber-300 [html.light_&]:text-amber-700">
                      <Thermometer className="size-3" />
                      {gpu.temperatureC}°C
                    </span>
                  )}
                </div>

                {gpu ? (
                  <div className="mt-2.5 space-y-2.5">
                    {/* GPU Load Progress Bar */}
                    <div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                          {isEnglish ? 'GPU Load' : 'Tải GPU'}
                        </span>
                        <span className={`font-black ${hasGpuUtil ? gpuUtilColors.text : 'text-slate-400'}`}>
                          {hasGpuUtil ? `${gpu.utilizationPercent}%` : '—'}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-violet-200/70">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            hasGpuUtil ? gpuUtilColors.bar : 'bg-slate-500/40'
                          }`}
                          style={{ width: `${hasGpuUtil ? gpuUtilWidth : 0}%` }}
                        />
                      </div>
                    </div>

                    {/* VRAM Progress Bar */}
                    <div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                          VRAM
                        </span>
                        <span className={`font-black ${gpu?.memoryUsagePercent !== null && gpu?.memoryUsagePercent !== undefined ? gpuVramColors.text : 'text-violet-200 [html.light_&]:text-violet-900'}`}>
                          {hasGpuVramTotal && hasGpuVramUsed
                            ? `${formatVramMb(gpu.memoryUsedMb)} / ${formatVramMb(gpu.memoryTotalMb)} (${gpu.memoryUsagePercent}%)`
                            : hasGpuVramUsed
                              ? `${formatVramMb(gpu.memoryUsedMb)} ${isEnglish ? 'in use' : 'đang dùng'}`
                              : '—'}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-violet-200/70">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            hasGpuVramTotal ? gpuVramColors.bar : 'bg-violet-400/50'
                          }`}
                          style={{ width: `${hasGpuVramTotal ? gpuVramWidth : 0}%` }}
                        />
                      </div>
                    </div>

                    {Array.isArray(server.loadedModels) && server.loadedModels.length > 0 && (
                      <p className="truncate text-[11px] font-medium text-violet-200/85 [html.light_&]:text-violet-800">
                        {isEnglish ? 'Active:' : 'Đang nạp:'}{' '}
                        <span className="font-bold">
                          {server.loadedModels.map((m) => m.name).join(', ')}
                        </span>
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11px] font-medium text-slate-400 [html.light_&]:text-slate-600">
                    {isEnglish
                      ? 'No dedicated NVIDIA GPU telemetry detected (CPU mode).'
                      : 'Không phát hiện thông số GPU chuyên dụng (đang chạy CPU).'}
                  </p>
                )}
              </div>
            )}

            {/* RAM Usage + Progress Bar */}
            {!isOllamaOnly && (
              <>
                <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                      <MemoryStick className="size-3" />
                      RAM
                    </span>
                    <span className={`font-black ${ramColors.text}`}>
                      {hasRamPercent ? `${server.ramUsagePercent}%` : '—'}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${ramColors.bar}`}
                      style={{ width: `${ramWidth}%` }}
                    />
                  </div>
                </div>

                {/* CPU & Uptime */}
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
                          {isEnglish ? 'Load' : 'Tải'} {server.cpuLoad1m}
                          {server.cpuCores ? ` · ${server.cpuCores} ${isEnglish ? 'cores' : 'nhân'}` : ''}
                        </p>
                      </div>
                    ) : (
                      <p className="mt-0.5 text-sm font-black text-white [html.light_&]:text-[#0D1B2A]">
                        {server.cpuLoad1m ?? '—'}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                    <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-slate-500">
                      <Clock className="size-3" />
                      <span>{isEnglish ? 'Uptime' : 'Thời gian chạy'}</span>
                    </div>
                    <p className="mt-0.5 truncate text-xs font-black text-slate-200 [html.light_&]:text-[#0D1B2A]">
                      {formatUptime(server.uptimeSec, isEnglish)}
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
          (() => {
            const downInfo = getDownStatusInfo(server.error, isEnglish)
            return (
              <div className="mt-4 space-y-2.5">
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.08] p-3.5 [html.light_&]:border-rose-200 [html.light_&]:bg-rose-50">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="size-4 shrink-0 text-rose-400 [html.light_&]:text-rose-600" />
                      <p className="text-xs font-extrabold text-rose-200 [html.light_&]:text-rose-900">
                        {downInfo.title}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-md border border-rose-400/30 bg-rose-500/15 px-2 py-0.5 text-[10px] font-black tracking-wider text-rose-300 [html.light_&]:border-rose-300 [html.light_&]:bg-white [html.light_&]:text-rose-700">
                      {downInfo.codeLabel}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-rose-200/80 [html.light_&]:text-rose-800">
                    {downInfo.description}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2 opacity-60">
                  <div className="rounded-xl border border-white/5 bg-white/[0.02] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {isEnglish ? 'Latency' : 'Độ trễ'}
                    </span>
                    <p className="mt-0.5 text-sm font-black text-slate-400">—</p>
                  </div>
                  <div className="rounded-xl border border-white/5 bg-white/[0.02] px-2.5 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {isAi ? 'GPU / VRAM' : 'CPU / RAM'}
                    </span>
                    <p className="mt-0.5 text-sm font-black text-slate-400">—</p>
                  </div>
                </div>
              </div>
            )
          })()
        )}
      </div>

      {/* Card Footer */}
      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-[11px] font-medium text-slate-400 [html.light_&]:border-slate-200 [html.light_&]:text-slate-500">
        <span>{isEnglish ? 'Updated' : 'Cập nhật'}</span>
        <span className="font-semibold text-slate-300 [html.light_&]:text-slate-700">
          {checkedAtLabel}
        </span>
      </div>
    </article>
  )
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

  const backendServers = healthData?.servers || []
  const aiServers = healthData?.aiServers || []
  const summary = healthData?.summary || { total: 0, up: 0, down: 0 }
  const backendSummary = healthData?.backendSummary || {
    total: backendServers.length,
    up: backendServers.filter((s) => s.status === 'UP').length,
    down: backendServers.filter((s) => s.status !== 'UP').length,
  }
  const aiSummary = healthData?.aiSummary || {
    total: aiServers.length,
    up: aiServers.filter((s) => s.status === 'UP').length,
    down: aiServers.filter((s) => s.status !== 'UP').length,
  }
  const checkedAtLabel = formatCheckedAt(healthData?.checkedAt, isEnglish)

  const allDown = (summary.total > 0 && summary.up === 0) || Boolean(fetchError?.isBackendUnreachable)
  const summaryBadgeTone = allDown ? 'red' : getSummaryTone(summary)
  const hasAnyServers = backendServers.length > 0 || aiServers.length > 0

  return (
    <Panel className="mb-6 relative overflow-hidden">
      <div className="pointer-events-none absolute -right-12 -top-12 size-48 rounded-full bg-emerald-500/5 blur-3xl" />

      {/* ── Overview Header Bar ── */}
      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-cyan-500/25 bg-cyan-500/15 text-cyan-300 [html.light_&]:border-cyan-200 [html.light_&]:bg-cyan-50 [html.light_&]:text-cyan-700">
            <Server className="size-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-bold text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'System Infrastructure Health & Latency' : 'Giám sát sức khỏe & độ trễ Hệ thống'}
              </h2>
              {!loading && (
                <Badge tone={summaryBadgeTone}>
                  {fetchError?.isBackendUnreachable
                    ? isEnglish
                      ? 'Backend Unreachable'
                      : 'Hệ thống mất kết nối'
                    : isEnglish
                      ? `${summary.up}/${summary.total} Servers Online`
                      : `${summary.up}/${summary.total} Máy chủ đang hoạt động`}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs font-medium text-subtle">
              {realtimeEnabled
                ? isEnglish
                  ? `Auto-refreshing every 10s · Last updated: ${checkedAtLabel}`
                  : `Đang tự động cập nhật mỗi 10s · Cập nhật lúc: ${checkedAtLabel}`
                : isEnglish
                  ? `Manual check mode · Last updated: ${checkedAtLabel}`
                  : `Chế độ kiểm tra thủ công · Cập nhật lúc: ${checkedAtLabel}`}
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
                  ? 'Auto-refresh: ON (10s)'
                  : 'Tự động làm mới: BẬT (10s)'
                : isEnglish
                  ? 'Auto-refresh: OFF'
                  : 'Tự động làm mới: TẮT'}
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

      {/* ── Body ── */}
      {loading && !healthData ? (
        <div className="flex items-center justify-center gap-3 rounded-2xl border border-white/5 bg-[#091124]/40 py-12 text-sm text-subtle [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
          <Loader2 className="size-5 animate-spin text-[#E6C17A]" />
          <span>{isEnglish ? 'Probing servers...' : 'Đang kiểm tra trạng thái các máy chủ...'}</span>
        </div>
      ) : !hasAnyServers && !fetchError ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#091124]/30 px-5 py-10 text-center [html.light_&]:border-slate-300 [html.light_&]:bg-slate-50">
          <p className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
            {isEnglish ? 'No servers configured' : 'Chưa cấu hình danh sách máy chủ'}
          </p>
          <p className="mt-1 text-xs text-subtle">
            {isEnglish
              ? 'Configure SERVER_NODES and AI_SERVER_NODES in backend environment settings.'
              : 'Vui lòng cấu hình biến môi trường SERVER_NODES và AI_SERVER_NODES ở backend.'}
          </p>
        </div>
      ) : (
        <div className={`space-y-6 ${fetchError?.isBackendUnreachable ? 'opacity-65' : ''}`}>
          {/* ── 1. Backend Servers Section ── */}
          {backendServers.length > 0 && (
            <section>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="size-4 text-cyan-400 [html.light_&]:text-cyan-700" />
                  <h3 className="text-sm font-extrabold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                    {isEnglish ? 'Backend Servers' : 'Máy chủ Backend'}
                  </h3>
                </div>
                <Badge tone={getSummaryTone(backendSummary)}>
                  {isEnglish
                    ? `${backendSummary.up}/${backendSummary.total} Online`
                    : `${backendSummary.up}/${backendSummary.total} Hoạt động`}
                </Badge>
              </div>

              <div className={`grid gap-4 ${getGridClass(backendServers.length)}`}>
                {backendServers.map((server, idx) => (
                  <ServerCard
                    key={`backend-${server.id}-${idx}`}
                    server={server}
                    checkedAtLabel={checkedAtLabel}
                    isEnglish={isEnglish}
                    isAi={false}
                  />
                ))}
              </div>
            </section>
          )}

          {/* ── 2. AI Servers Section ── */}
          {aiServers.length > 0 && (
            <section>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-5 [html.light_&]:border-slate-200">
                <div className="flex items-center gap-2">
                  <Bot className="size-4 text-violet-400 [html.light_&]:text-violet-700" />
                  <h3 className="text-sm font-extrabold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                    {isEnglish ? 'AI Servers' : 'Máy chủ AI'}
                  </h3>
                </div>
                <Badge tone={getSummaryTone(aiSummary)}>
                  {isEnglish
                    ? `${aiSummary.up}/${aiSummary.total} Online`
                    : `${aiSummary.up}/${aiSummary.total} Hoạt động`}
                </Badge>
              </div>

              <div className={`grid gap-4 ${getGridClass(aiServers.length)}`}>
                {aiServers.map((server, idx) => (
                  <ServerCard
                    key={`ai-${server.id}-${idx}`}
                    server={server}
                    checkedAtLabel={checkedAtLabel}
                    isEnglish={isEnglish}
                    isAi
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </Panel>
  )
}

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Cpu,
  DoorOpen,
  Edit3,
  Eye,
  Lock,
  RefreshCw,
  Search,
  Unlock,
  UserCheck,
  Video,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react'
import {
  disableStaffDevice,
  enableStaffDevice,
  fetchStaffDeviceDetail,
  fetchStaffDeviceHistory,
  fetchStaffDevices,
  staffDeviceApiAdapter,
  updateStaffDevice,
} from '@/services/staffDevices.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { Modal } from '@/components/Modal.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { DeviceLiveConsoleModal } from '@/pages/admin/DeviceLiveConsoleModal.jsx'
import {
  Badge,
  KpiGrid,
  Page,
  Panel,
  StatusBadge,
  Table,
  TableActionButton,
} from '@/pages/admin/AdminComponents.jsx'

function formatDateTime(value, isEnglish = false) {
  if (!value) return '—'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value))
}

function formatRelativeTime(value, nowMs, isEnglish = false) {
  if (!value) return isEnglish ? 'Never seen' : 'Chưa kết nối'
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(value).getTime()) / 1000))
  if (diffSec < 15) return isEnglish ? 'Just now' : 'Vừa xong'
  if (diffSec < 60) return isEnglish ? `${diffSec}s ago` : `${diffSec} giây trước`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return isEnglish ? `${diffMin}m ago` : `${diffMin} phút trước`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return isEnglish ? `${diffHour}h ago` : `${diffHour} giờ trước`
  const diffDay = Math.floor(diffHour / 24)
  return isEnglish ? `${diffDay}d ago` : `${diffDay} ngày trước`
}

function formatUptime(sec, isEnglish = false) {
  if (sec === null || sec === undefined) return '—'
  const s = Number(sec)
  if (!Number.isFinite(s)) return '—'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (h > 0) return isEnglish ? `${h}h ${m}m` : `${h}g ${m}p`
  if (m > 0) return isEnglish ? `${m}m ${rem}s` : `${m}p ${rem}s`
  return `${rem}s`
}

function formatHeap(bytes) {
  if (bytes === null || bytes === undefined) return '—'
  const kb = Number(bytes) / 1024
  return Number.isFinite(kb) ? `${kb.toFixed(1)} KB` : '—'
}

function getDeviceStatusMeta(status, isEnglish = false) {
  switch (status) {
    case 'ACTIVE':
      return { tone: 'green', label: isEnglish ? 'Active' : 'Hoạt động' }
    case 'DISABLED':
      return { tone: 'orange', label: isEnglish ? 'Disabled' : 'Đã khóa' }
    default:
      return { tone: 'gray', label: status || '—' }
  }
}

function getRssiMeta(rssi, isEnglish = false) {
  if (rssi === null || rssi === undefined) return { label: '—', tone: 'text-slate-400' }
  const val = Number(rssi)
  if (val >= -60) return { label: `${val} dBm (${isEnglish ? 'Strong' : 'Mạnh'})`, tone: 'text-emerald-400' }
  if (val >= -75) return { label: `${val} dBm (${isEnglish ? 'Fair' : 'Khá'})`, tone: 'text-amber-400' }
  return { label: `${val} dBm (${isEnglish ? 'Weak' : 'Yếu'})`, tone: 'text-rose-400' }
}

function getScanResultMeta(result, isEnglish = false) {
  switch (result) {
    case 'OK':
      return { tone: 'green', label: isEnglish ? 'Checked In' : 'Check-in OK' }
    case 'VERIFIED':
      return { tone: 'cyan', label: isEnglish ? 'Verified Only' : 'Chỉ xác thực' }
    case 'USED':
      return { tone: 'amber', label: isEnglish ? 'Already Used' : 'Đã sử dụng' }
    case 'WRONG_EVENT':
      return { tone: 'orange', label: isEnglish ? 'Wrong Event' : 'Sai sự kiện' }
    case 'CANCELLED':
    case 'INVALID_STATUS':
      return { tone: 'red', label: isEnglish ? 'Invalid Ticket' : 'Không hợp lệ' }
    case 'NOT_FOUND':
      return { tone: 'red', label: isEnglish ? 'Not Found' : 'Không thấy vé' }
    case 'INVALID_QR':
      return { tone: 'red', label: isEnglish ? 'Invalid QR' : 'QR không hợp lệ' }
    default:
      return { tone: 'gray', label: result || '—' }
  }
}

export function StaffDevicesPage() {
  const { isEnglish } = useLanguage()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const [nowMs, setNowMs] = useState(() => Date.now())
  const [filters, setFilters] = useState({
    online: 'ALL',
    search: '',
  })

  const [detailDeviceId, setDetailDeviceId] = useState(null)
  const [historyFilters, setHistoryFilters] = useState({
    page: 1,
    limit: 15,
    result: 'ALL',
    search: '',
  })

  const [liveConsoleDevice, setLiveConsoleDevice] = useState(null)
  const [dismissedQueryDeviceId, setDismissedQueryDeviceId] = useState('')
  const [configModal, setConfigModal] = useState({ open: false, device: null })
  const [configForm, setConfigForm] = useState({ name: '', auto_confirm: false })
  const [toggleModal, setToggleModal] = useState({ open: false, device: null, action: '' })

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [])

  const devicesQuery = useQuery({
    queryKey: ['staff-devices', filters],
    queryFn: () =>
      fetchStaffDevices({
        online: filters.online,
        search: filters.search.trim() || undefined,
      }),
    refetchInterval: 10_000,
  })

  const detailQuery = useQuery({
    queryKey: ['staff-device-detail', detailDeviceId],
    queryFn: () => fetchStaffDeviceDetail(detailDeviceId),
    enabled: Boolean(detailDeviceId),
  })

  const historyQuery = useQuery({
    queryKey: ['staff-device-history', detailDeviceId, historyFilters],
    queryFn: () => fetchStaffDeviceHistory(detailDeviceId, historyFilters),
    enabled: Boolean(detailDeviceId),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }) => updateStaffDevice(id, payload),
    onSuccess: (updated) => {
      toast.success(isEnglish ? 'Device configuration updated.' : 'Đã cập nhật cấu hình thiết bị.')
      setConfigModal({ open: false, device: null })
      if (updated?.id) {
        setLiveConsoleDevice((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
      }
      queryClient.invalidateQueries({ queryKey: ['staff-devices'] })
      if (detailDeviceId) {
        queryClient.invalidateQueries({ queryKey: ['staff-device-detail', detailDeviceId] })
      }
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Failed to update device.' : 'Không thể cập nhật thiết bị.'))
    },
  })

  const statusMutation = useMutation({
    mutationFn: ({ id, action }) => (action === 'disable' ? disableStaffDevice(id) : enableStaffDevice(id)),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.action === 'disable'
          ? (isEnglish ? 'Device disabled.' : 'Đã tạm khóa thiết bị check-in.')
          : (isEnglish ? 'Device enabled.' : 'Đã mở khóa thiết bị check-in.'),
      )
      setToggleModal({ open: false, device: null, action: '' })
      queryClient.invalidateQueries({ queryKey: ['staff-devices'] })
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Action failed.' : 'Thao tác thất bại.'))
    },
  })

  const devices = devicesQuery.data?.items || []
  const stats = devicesQuery.data?.stats || { total: 0, online: 0, auto_confirm_count: 0, disabled: 0 }

  const requestedDeviceId = searchParams.get('deviceId') || ''
  const autoSelectedDevice =
    requestedDeviceId && dismissedQueryDeviceId !== requestedDeviceId
      ? devices.find((d) => d.id === requestedDeviceId && d.status === 'ACTIVE') || null
      : null
  const activeLiveConsoleDevice = liveConsoleDevice || autoSelectedDevice

  const handleCloseLiveConsole = () => {
    setLiveConsoleDevice(null)
    if (requestedDeviceId) {
      setDismissedQueryDeviceId(requestedDeviceId)
      const nextParams = new URLSearchParams(searchParams)
      nextParams.delete('deviceId')
      setSearchParams(nextParams, { replace: true })
    }
  }

  const openDetailModal = (deviceId) => {
    setHistoryFilters({ page: 1, limit: 15, result: 'ALL', search: '' })
    setDetailDeviceId(deviceId)
  }

  const openEditModal = (device) => {
    setConfigForm({
      name: device.name || '',
      auto_confirm: Boolean(device.auto_confirm),
    })
    setConfigModal({ open: true, device })
  }

  const submitConfigForm = (e) => {
    e.preventDefault()
    if (!configModal.device) return
    updateMutation.mutate({
      id: configModal.device.id,
      payload: {
        name: configForm.name.trim(),
        auto_confirm: Boolean(configForm.auto_confirm),
      },
    })
  }

  const onlineOptions = [
    { value: 'ALL', label: isEnglish ? 'All Connections' : 'Tất cả kết nối' },
    { value: 'ONLINE', label: isEnglish ? 'Online' : 'Đang Online' },
    { value: 'OFFLINE', label: isEnglish ? 'Offline' : 'Đang Offline' },
  ]

  const kpiItems = [
    {
      label: isEnglish ? 'Gate Devices' : 'Thiết bị cùng cổng',
      value: stats.total,
      sub: isEnglish ? 'Assigned to your gate' : 'Phân công theo cổng trực',
    },
    {
      label: isEnglish ? 'Online Now' : 'Đang trực tuyến',
      value: stats.online,
      change: stats.online > 0 ? (isEnglish ? 'Live heartbeat' : 'Heartbeat ổn định') : null,
      sub: stats.online === 0 ? (isEnglish ? 'No active heartbeat' : 'Chưa có thiết bị online') : null,
    },
    {
      label: isEnglish ? 'Auto Check-in' : 'Tự động Check-in',
      value: stats.auto_confirm_count || 0,
      sub: isEnglish ? 'Open gate on valid scan' : 'Tự mở cổng khi vé hợp lệ',
    },
    {
      label: isEnglish ? 'Disabled' : 'Đang tạm khóa',
      value: stats.disabled || 0,
      sub: isEnglish ? 'Paused check-in terminals' : 'Tạm ngưng nhận quét vé',
    },
  ]

  const headers = [
    isEnglish ? 'Device' : 'Thiết bị',
    isEnglish ? 'Status' : 'Trạng thái',
    isEnglish ? 'Connection & Signal' : 'Kết nối & Tín hiệu',
    isEnglish ? 'Assigned Event & Gate' : 'Sự kiện & Cổng',
    isEnglish ? 'Mode & Statistics' : 'Chế độ & Thống kê',
    { label: isEnglish ? 'Actions' : 'Thao tác', align: 'center' },
  ]

  const rows = devices.map((device) => {
    const statusMeta = getDeviceStatusMeta(device.status, isEnglish)
    const rssiMeta = getRssiMeta(device.last_rssi, isEnglish)

    return [
      <div key="device" className="min-w-[175px]">
        <p className="truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
          {device.name || (isEnglish ? 'ESP32 Station' : 'Thiết bị ESP32')}
        </p>
        {(device.hardware || device.firmware_version) && (
          <p className="mt-1 text-[11px] text-slate-400">
            {[device.hardware, device.firmware_version ? `fw ${device.firmware_version}` : null]
              .filter(Boolean)
              .join(' • ')}
          </p>
        )}
      </div>,

      <div key="status">
        <StatusBadge status={device.status} tone={statusMeta.tone} label={statusMeta.label} dot />
      </div>,

      <div key="connection" className="min-w-[160px] space-y-1">
        <div className="flex items-center gap-1.5">
          {device.is_online ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 [html.light_&]:text-emerald-700">
              <Wifi className="size-3" />
              Online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-500/30 bg-slate-500/15 px-2.5 py-0.5 text-[11px] font-bold text-slate-400 [html.light_&]:text-slate-600">
              <WifiOff className="size-3" />
              Offline
            </span>
          )}
          <span className="text-[11px] text-slate-400">
            {formatRelativeTime(device.last_seen_at, nowMs, isEnglish)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-400">
          <span>IP: {device.last_ip || '—'}</span>
          {device.last_rssi !== null && device.last_rssi !== undefined && (
            <span className={rssiMeta.tone}>{rssiMeta.label}</span>
          )}
        </div>
      </div>,

      <div key="event" className="max-w-[230px] space-y-1">
        <p className="truncate font-semibold text-white [html.light_&]:text-[#0D1B2A]" title={device.event_title}>
          {device.event_title || '—'}
        </p>
        {device.assigned_gate ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-purple-400/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-bold text-purple-300 [html.light_&]:text-purple-700">
            <DoorOpen className="size-3" />
            {device.assigned_gate}
          </span>
        ) : (
          <Badge tone="gray">{isEnglish ? 'No Gate' : 'Chưa gán cổng'}</Badge>
        )}
      </div>,

      <div key="mode" className="space-y-1">
        <div className="flex items-center gap-1.5">
          {device.auto_confirm ? (
            <Badge tone="cyan" dot>
              <Zap className="size-3" />
              {isEnglish ? 'Auto Check-in' : 'Tự động Check-in'}
            </Badge>
          ) : (
            <Badge tone="slate">{isEnglish ? 'Verify Only' : 'Chỉ xác thực'}</Badge>
          )}
        </div>
        <p className="text-[11px] text-slate-400">
          v{device.config_version || 1} • {device.checked_in_count || 0} {isEnglish ? 'check-ins' : 'lượt check-in'}
        </p>
      </div>,

      <div key="actions" className="flex items-center justify-center gap-1.5">
        {device.status === 'ACTIVE' && (
          <TableActionButton
            icon={Video}
            title={isEnglish ? 'Live Camera & Hardware Test' : 'Camera trực tiếp & Test phần cứng'}
            onClick={() => setLiveConsoleDevice(device)}
          />
        )}
        <TableActionButton
          icon={Eye}
          title={isEnglish ? 'History & Details' : 'Chi tiết & Lịch sử'}
          onClick={() => openDetailModal(device.id)}
        />
        <TableActionButton
          icon={Edit3}
          title={isEnglish ? 'Configure Device' : 'Cấu hình thiết bị'}
          onClick={() => openEditModal(device)}
        />
        <TableActionButton
          icon={device.status === 'DISABLED' ? Unlock : Lock}
          title={
            device.status === 'DISABLED'
              ? (isEnglish ? 'Enable Device' : 'Mở khóa thiết bị')
              : (isEnglish ? 'Disable Device' : 'Khóa tạm thời')
          }
          onClick={() =>
            setToggleModal({
              open: true,
              device,
              action: device.status === 'DISABLED' ? 'enable' : 'disable',
            })
          }
        />
      </div>,
    ]
  })

  return (
    <Page title={isEnglish ? 'Gate IoT Devices' : 'Thiết bị Check-in cùng cổng'}>
      <KpiGrid items={kpiItems} />

      <div className="mt-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filters.search}
            onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
            placeholder={
              isEnglish
                ? 'Search device name, gate, IP or event...'
                : 'Tìm theo tên thiết bị, cổng, IP hoặc sự kiện...'
            }
            className="cosmic-input h-10 w-full !pl-10 pr-4 text-sm"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="w-48">
            <CosmicSelect
              value={filters.online}
              onChange={(val) => setFilters((prev) => ({ ...prev, online: val }))}
              options={onlineOptions}
              className="w-full"
            />
          </div>
          <button
            type="button"
            onClick={() => devicesQuery.refetch()}
            className="admin-secondary h-10 px-4 text-xs flex items-center gap-1.5"
          >
            <RefreshCw className={`size-3.5 ${devicesQuery.isFetching ? 'animate-spin' : ''}`} />
            <span>{isEnglish ? 'Refresh' : 'Làm mới'}</span>
          </button>
        </div>
      </div>

      <div className="mt-5">
        {devicesQuery.isLoading ? (
          <Panel>
            <p className="text-sm text-slate-400">
              {isEnglish ? 'Loading IoT devices at your gate...' : 'Đang tải danh sách thiết bị IoT tại cổng của bạn...'}
            </p>
          </Panel>
        ) : devicesQuery.isError ? (
          <Panel>
            <p className="text-sm text-rose-400">
              {getApiMessage(devicesQuery.error, isEnglish ? 'Failed to load devices.' : 'Không thể tải danh sách thiết bị.')}
            </p>
          </Panel>
        ) : devices.length === 0 ? (
          <Panel>
            <div className="py-6 text-center">
              <Cpu className="mx-auto size-9 text-slate-400" />
              <p className="mt-3 text-base font-bold text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'No IoT devices assigned to your gate' : 'Chưa có thiết bị IoT nào cùng cổng với bạn'}
              </p>
              <p className="mx-auto mt-1 max-w-lg text-xs text-slate-400">
                {isEnglish
                  ? 'You can only monitor and configure ESP32 check-in stations assigned to the same event gate as your staff assignment.'
                  : 'Chỉ nhân viên được phân công đúng cùng cổng với thiết bị check-in mới có quyền xem camera, test phần cứng và cấu hình thiết bị đó.'}
              </p>
            </div>
          </Panel>
        ) : (
          <Table headers={headers} rows={rows} tableClassName="min-w-[920px]" />
        )}
      </div>

      {/* Config Modal (Name + Auto Confirm; no MAC & no Gate reassignment) */}
      <Modal
        open={configModal.open}
        onClose={() => setConfigModal({ open: false, device: null })}
        title={isEnglish ? 'Configure Device' : 'Cấu hình thiết bị check-in'}
        footer={
          <>
            <button
              type="button"
              className="admin-secondary"
              onClick={() => setConfigModal({ open: false, device: null })}
            >
              {isEnglish ? 'Cancel' : 'Hủy bỏ'}
            </button>
            <button
              type="submit"
              form="staff-device-config-form"
              disabled={updateMutation.isPending}
              className="admin-primary"
            >
              {updateMutation.isPending
                ? (isEnglish ? 'Saving...' : 'Đang lưu...')
                : (isEnglish ? 'Save Changes' : 'Lưu cấu hình')}
            </button>
          </>
        }
      >
        {configModal.device && (
          <form id="staff-device-config-form" onSubmit={submitConfigForm} className="space-y-4">
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 text-xs [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <p className="font-bold uppercase tracking-wider text-slate-400">
                {isEnglish ? 'Assigned Event & Gate' : 'Sự kiện & Cổng phụ trách'}
              </p>
              <p className="mt-1 text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                {configModal.device.event_title || '—'}
              </p>
              {configModal.device.assigned_gate && (
                <span className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-purple-400/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-bold text-purple-300 [html.light_&]:text-purple-700">
                  <DoorOpen className="size-3" />
                  {configModal.device.assigned_gate}
                </span>
              )}
            </div>

            <label className="block">
              <span className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Device Display Name' : 'Tên hiển thị thiết bị'}{' '}
                <span className="font-black text-rose-500">*</span>
              </span>
              <input
                type="text"
                required
                value={configForm.name}
                onChange={(e) => setConfigForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder={isEnglish ? 'e.g. Gate A1 Scanner' : 'VD: Trạm quét Cổng A1'}
                className="cosmic-input mt-2 h-10 w-full px-3.5 text-sm"
              />
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-white/10 bg-[#121c38] p-3.5 cursor-pointer [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <input
                type="checkbox"
                checked={configForm.auto_confirm}
                onChange={(e) => setConfigForm((prev) => ({ ...prev, auto_confirm: e.target.checked }))}
                className="mt-1 size-4 accent-[#C99A47]"
              />
              <div>
                <span className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Auto Confirm Check-in' : 'Tự động xác nhận check-in & mở cổng'}
                </span>
                <p className="mt-0.5 text-xs text-slate-400">
                  {isEnglish
                    ? 'When enabled, valid QR scans automatically check in the ticket and activate the servo gate.'
                    : 'Khi bật, quét QR hợp lệ sẽ tự động check-in vé và kích hoạt servo mở cổng.'}
                </p>
              </div>
            </label>
          </form>
        )}
      </Modal>

      {/* Enable / Disable Confirm Modal */}
      <Modal
        open={toggleModal.open}
        onClose={() => setToggleModal({ open: false, device: null, action: '' })}
        title={
          toggleModal.action === 'disable'
            ? (isEnglish ? 'Disable Device' : 'Tạm khóa thiết bị check-in')
            : (isEnglish ? 'Enable Device' : 'Mở khóa thiết bị check-in')
        }
        footer={
          <>
            <button
              type="button"
              className="admin-secondary"
              onClick={() => setToggleModal({ open: false, device: null, action: '' })}
            >
              {isEnglish ? 'Cancel' : 'Hủy bỏ'}
            </button>
            <button
              type="button"
              disabled={statusMutation.isPending}
              onClick={() =>
                statusMutation.mutate({
                  id: toggleModal.device.id,
                  action: toggleModal.action,
                })
              }
              className="admin-primary"
            >
              {statusMutation.isPending
                ? (isEnglish ? 'Processing...' : 'Đang xử lý...')
                : (isEnglish ? 'Confirm' : 'Xác nhận')}
            </button>
          </>
        }
      >
        {toggleModal.device && (
          <p className="text-sm text-slate-300 [html.light_&]:text-slate-700">
            {toggleModal.action === 'disable'
              ? (isEnglish
                  ? `Disable "${toggleModal.device.name}" temporarily? It will stop verifying or checking in tickets until re-enabled.`
                  : `Tạm khóa thiết bị "${toggleModal.device.name}"? Thiết bị sẽ ngưng quét vé cho tới khi được mở khóa lại.`)
              : (isEnglish
                  ? `Enable "${toggleModal.device.name}" so it can resume QR check-ins at your gate?`
                  : `Mở khóa lại thiết bị "${toggleModal.device.name}" để tiếp tục quét vé tại cổng?`)}
          </p>
        )}
      </Modal>

      {/* Device Detail & Shared Gate Scan History Modal (No MAC) */}
      <Modal
        open={Boolean(detailDeviceId)}
        onClose={() => setDetailDeviceId(null)}
        maxWidth="max-w-4xl"
        title={isEnglish ? 'Device Telemetry & Gate History' : 'Chi tiết thiết bị & Lịch sử cổng'}
        footer={
          detailQuery.data?.device?.status === 'ACTIVE' ? (
            <button
              type="button"
              onClick={() => {
                const dev = detailQuery.data.device
                setDetailDeviceId(null)
                setLiveConsoleDevice(dev)
              }}
              className="admin-primary flex items-center gap-2"
            >
              <Video className="size-4" />
              <span>{isEnglish ? 'Live Camera & Hardware Test' : 'Camera trực tiếp & Test phần cứng'}</span>
            </button>
          ) : null
        }
      >
        {detailQuery.isLoading ? (
          <p className="text-sm text-slate-400">{isEnglish ? 'Loading details...' : 'Đang tải chi tiết...'}</p>
        ) : detailQuery.isError ? (
          <p className="text-sm text-rose-400">
            {getApiMessage(detailQuery.error, isEnglish ? 'Failed to load details.' : 'Không thể tải chi tiết.')}
          </p>
        ) : detailQuery.data?.device ? (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                <p className="text-sm font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Device Info' : 'Thông tin thiết bị'}
                </p>
                <p className="mt-1 font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  {detailQuery.data.device.name || 'Thiết bị ESP32'}
                </p>
                <p className="mt-0.5 text-xs text-slate-300 [html.light_&]:text-slate-700">
                  {detailQuery.data.device.event_title || '—'}
                </p>
                {detailQuery.data.device.assigned_gate && (
                  <p className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-purple-400/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-bold text-purple-300 [html.light_&]:text-purple-700">
                    <DoorOpen className="size-3" />
                    {isEnglish ? 'Gate:' : 'Cổng:'} {detailQuery.data.device.assigned_gate}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                <p className="text-sm font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Telemetry' : 'Thông số hoạt động'}
                </p>
                <p className="mt-1 text-xs text-slate-300 [html.light_&]:text-slate-700">
                  IP: <span className="font-mono">{detailQuery.data.device.last_ip || '—'}</span> • RSSI:{' '}
                  <span>{detailQuery.data.device.last_rssi ?? '—'} dBm</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-300 [html.light_&]:text-slate-700">
                  Heap: {formatHeap(detailQuery.data.device.last_free_heap)} • Uptime:{' '}
                  {formatUptime(detailQuery.data.device.last_uptime_sec, isEnglish)}
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Config v{detailQuery.data.device.config_version} • {isEnglish ? 'Last seen:' : 'Lần cuối:'}{' '}
                  {formatDateTime(detailQuery.data.device.last_seen_at, isEnglish)}
                </p>
              </div>
            </div>

            {(() => {
              const historyStats = historyQuery.data?.stats || detailQuery.data.scan_stats || {
                total_scans: 0,
                ok_count: 0,
                verified_count: 0,
                failed_count: 0,
              }
              const historyItems = historyQuery.data?.items || detailQuery.data.recent_checkins || []
              const pagination = historyQuery.data?.pagination || {
                page: 1,
                limit: 15,
                total: historyItems.length,
                total_pages: 1,
              }

              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                      <p className="text-[11px] font-bold uppercase text-slate-400">
                        {isEnglish ? 'Total Scans' : 'Tổng lượt quét'}
                      </p>
                      <p className="mt-0.5 text-lg font-black text-white [html.light_&]:text-[#0D1B2A]">
                        {historyStats.total_scans}
                      </p>
                    </div>
                    <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2">
                      <p className="text-[11px] font-bold uppercase text-emerald-300 [html.light_&]:text-emerald-700">
                        Check-in OK
                      </p>
                      <p className="mt-0.5 text-lg font-black text-emerald-300 [html.light_&]:text-emerald-700">
                        {historyStats.ok_count}
                      </p>
                    </div>
                    <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2">
                      <p className="text-[11px] font-bold uppercase text-amber-300 [html.light_&]:text-amber-700">
                        {isEnglish ? 'Verified Only' : 'Chỉ xác thực'}
                      </p>
                      <p className="mt-0.5 text-lg font-black text-amber-300 [html.light_&]:text-amber-700">
                        {historyStats.verified_count}
                      </p>
                    </div>
                    <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2">
                      <p className="text-[11px] font-bold uppercase text-rose-300 [html.light_&]:text-rose-700">
                        {isEnglish ? 'Failed' : 'Từ chối / Lỗi'}
                      </p>
                      <p className="mt-0.5 text-lg font-black text-rose-300 [html.light_&]:text-rose-700">
                        {historyStats.failed_count}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={historyFilters.search}
                        onChange={(e) =>
                          setHistoryFilters((prev) => ({ ...prev, page: 1, search: e.target.value }))
                        }
                        placeholder={isEnglish ? 'Search ticket code, attendee...' : 'Tìm mã vé, người tham dự...'}
                        className="w-full rounded-xl border border-white/15 bg-[#121c38] py-2 !pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-primary/60 focus:outline-none [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]"
                      />
                    </div>
                    <div className="w-full sm:w-52">
                      <CosmicSelect
                        value={historyFilters.result}
                        onChange={(val) =>
                          setHistoryFilters((prev) => ({ ...prev, page: 1, result: val }))
                        }
                        options={[
                          { value: 'ALL', label: isEnglish ? 'All Results' : 'Tất cả kết quả' },
                          { value: 'OK', label: 'Check-in OK' },
                          { value: 'VERIFIED', label: isEnglish ? 'Verified Only' : 'Chỉ xác thực' },
                          { value: 'FAILED', label: isEnglish ? 'Failed' : 'Thất bại / Từ chối' },
                          { value: 'USED', label: isEnglish ? 'Already Used' : 'Vé đã dùng' },
                        ]}
                        className="w-full"
                        buttonClassName="w-full py-2 text-xs"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => historyQuery.refetch()}
                      className="admin-secondary inline-flex shrink-0 items-center justify-center gap-1.5 px-3 py-2 text-xs"
                    >
                      <RefreshCw className={`size-3.5 ${historyQuery.isFetching ? 'animate-spin' : ''}`} />
                      <span>{isEnglish ? 'Refresh' : 'Làm mới'}</span>
                    </button>
                  </div>

                  {historyQuery.isLoading ? (
                    <p className="rounded-xl border border-white/10 p-4 text-center text-xs text-slate-400">
                      {isEnglish ? 'Loading scan history...' : 'Đang tải lịch sử quét vé...'}
                    </p>
                  ) : historyItems.length > 0 ? (
                    <>
                      <div className="max-h-72 overflow-y-auto rounded-xl border border-white/10 [html.light_&]:border-slate-200">
                        <table className="w-full text-xs">
                          <thead className="sticky top-0 z-20 border-b border-white/10 bg-[#172242] shadow-sm [html.light_&]:border-slate-200 [html.light_&]:bg-slate-100">
                            <tr>
                              <th className="bg-[#172242] px-3 py-2.5 text-center text-sm font-bold text-white [html.light_&]:bg-slate-100 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Ticket / QR' : 'Mã vé / QR'}
                              </th>
                              <th className="bg-[#172242] px-3 py-2.5 text-center text-sm font-bold text-white [html.light_&]:bg-slate-100 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Attendee' : 'Người tham dự'}
                              </th>
                              <th className="bg-[#172242] px-3 py-2.5 text-center text-sm font-bold text-white [html.light_&]:bg-slate-100 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Source' : 'Nguồn'}
                              </th>
                              <th className="bg-[#172242] px-3 py-2.5 text-center text-sm font-bold text-white [html.light_&]:bg-slate-100 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Result' : 'Kết quả'}
                              </th>
                              <th className="bg-[#172242] px-3 py-2.5 text-center text-sm font-bold text-white [html.light_&]:bg-slate-100 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Time' : 'Thời gian'}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/5 [html.light_&]:divide-slate-200">
                            {historyItems.map((item) => {
                              const resultMeta = getScanResultMeta(item.result, isEnglish)
                              return (
                                <tr key={item.id}>
                                  <td className="px-3 py-2 text-center font-mono font-bold text-primary">
                                    {item.ticket_code || '—'}
                                  </td>
                                  <td className="px-3 py-2 text-center">
                                    <p className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                                      {item.attendee_name || '—'}
                                    </p>
                                    {item.ticket_type_name && (
                                      <p className="text-[11px] text-slate-400">{item.ticket_type_name}</p>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-center">
                                    <div className="flex flex-col items-center gap-0.5">
                                      {item.source === 'STAFF' ? (
                                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300 [html.light_&]:text-emerald-700">
                                          <UserCheck className="size-3" />
                                          Staff
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-bold text-cyan-300 [html.light_&]:text-cyan-700">
                                          <Cpu className="size-3" />
                                          IoT
                                        </span>
                                      )}
                                      {item.actor_name && (
                                        <span className="max-w-[130px] truncate text-[11px] text-slate-400">
                                          {item.actor_name}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 text-center">
                                    <StatusBadge
                                      status={item.result}
                                      tone={resultMeta.tone}
                                      label={resultMeta.label}
                                      dot
                                    />
                                  </td>
                                  <td className="px-3 py-2 text-center text-slate-400">
                                    {formatDateTime(item.scanned_at, isEnglish)}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>

                      {pagination.total_pages > 1 && (
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span>
                            {isEnglish ? 'Page' : 'Trang'} {pagination.page} / {pagination.total_pages}
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={pagination.page <= 1}
                              onClick={() => setHistoryFilters((prev) => ({ ...prev, page: prev.page - 1 }))}
                              className="admin-secondary h-8 px-3 text-xs disabled:opacity-40"
                            >
                              {isEnglish ? 'Previous' : 'Trước'}
                            </button>
                            <button
                              type="button"
                              disabled={pagination.page >= pagination.total_pages}
                              onClick={() => setHistoryFilters((prev) => ({ ...prev, page: prev.page + 1 }))}
                              className="admin-secondary h-8 px-3 text-xs disabled:opacity-40"
                            >
                              {isEnglish ? 'Next' : 'Sau'}
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="rounded-xl border border-white/10 p-4 text-center text-xs text-slate-400">
                      {isEnglish ? 'No scans recorded yet.' : 'Chưa có lượt quét nào được ghi nhận.'}
                    </p>
                  )}
                </div>
              )
            })()}
          </div>
        ) : null}
      </Modal>

      <DeviceLiveConsoleModal
        open={Boolean(activeLiveConsoleDevice)}
        device={activeLiveConsoleDevice}
        onClose={handleCloseLiveConsole}
        apiAdapter={staffDeviceApiAdapter}
        hideMac
        onDeviceUpdated={(updated) => {
          setLiveConsoleDevice((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
          queryClient.invalidateQueries({ queryKey: ['staff-devices'] })
        }}
      />
    </Page>
  )
}


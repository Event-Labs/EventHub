import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Cpu,
  DoorOpen,
  Edit3,
  Eye,
  Lock,
  MoreVertical,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldOff,
  Trash2,
  Unlock,
  UserCheck,
  Video,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react'
import {
  approveAdminDevice,
  deleteAdminDevice,
  disableAdminDevice,
  enableAdminDevice,
  fetchAdminDeviceDetail,
  fetchAdminDeviceHistory,
  fetchAdminDevices,
  fetchAssignableEventGates,
  fetchAssignableEvents,
  resetAdminDevicePairing,
  revokeAdminDevice,
  updateAdminDevice,
} from '@/services/adminDevices.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { Modal } from '@/components/Modal.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { DeviceLiveConsoleModal } from './DeviceLiveConsoleModal.jsx'
import {
  Badge,
  KpiGrid,
  Page,
  Panel,
  StatusBadge,
  Table,
  TableActionButton,
} from './AdminComponents.jsx'

function formatDateTime(value, isEnglish = false) {
  if (!value) return '—'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value))
}

function formatRelativeTime(value, isEnglish = false) {
  if (!value) return isEnglish ? 'Never seen' : 'Chưa kết nối'
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000))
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
    case 'PENDING':
      return { tone: 'amber', label: isEnglish ? 'Pending Approval' : 'Chờ duyệt' }
    case 'ACTIVE':
      return { tone: 'green', label: isEnglish ? 'Active' : 'Hoạt động' }
    case 'DISABLED':
      return { tone: 'orange', label: isEnglish ? 'Disabled' : 'Đã khóa' }
    case 'REVOKED':
      return { tone: 'red', label: isEnglish ? 'Revoked' : 'Đã thu hồi' }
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
      return { tone: 'amber', label: isEnglish ? 'Verified' : 'Chỉ xác thực' }
    case 'USED':
      return { tone: 'orange', label: isEnglish ? 'Already Used' : 'Đã sử dụng' }
    case 'WRONG_EVENT':
      return { tone: 'red', label: isEnglish ? 'Wrong Event' : 'Sai sự kiện' }
    case 'NOT_FOUND':
      return { tone: 'red', label: isEnglish ? 'Not Found' : 'Không thấy vé' }
    case 'INVALID_QR':
      return { tone: 'red', label: isEnglish ? 'Invalid QR' : 'QR không hợp lệ' }
    default:
      return { tone: 'red', label: result || '—' }
  }
}

const initialHistoryFilters = {
  page: 1,
  limit: 15,
  result: 'ALL',
  search: '',
}

const emptyConfigForm = {
  name: '',
  assigned_event_id: '',
  assigned_gate_id: '',
  auto_confirm: false,
}

function DeviceActionsDropdown({
  device,
  onApprove,
  onEdit,
  onAction,
  isEnglish,
}) {
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef(null)
  const [coords, setCoords] = useState({ top: 0, left: 0 })

  const items = useMemo(() => {
    const list = []

    if (device.status === 'PENDING') {
      list.push({
        key: 'approve',
        label: isEnglish ? 'Approve & Issue Secret' : 'Duyệt thiết bị',
        icon: CheckCircle2,
        className: 'text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/15 [html.light_&]:text-emerald-700 [html.light_&]:hover:bg-emerald-50',
        onClick: () => onApprove(device),
      })
    }

    if (['ACTIVE', 'DISABLED'].includes(device.status)) {
      list.push({
        key: 'edit',
        label: isEnglish ? 'Configure Device' : 'Cấu hình thiết bị',
        icon: Edit3,
        className: 'text-slate-200 hover:text-white hover:bg-white/10 [html.light_&]:text-[#1B365D] [html.light_&]:hover:bg-[#F8F3EA]',
        onClick: () => onEdit(device),
      })
    }

    if (device.status === 'ACTIVE') {
      list.push({
        key: 'disable',
        label: isEnglish ? 'Disable Device' : 'Khóa thiết bị',
        icon: Lock,
        className: 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/15 [html.light_&]:text-amber-700 [html.light_&]:hover:bg-amber-50',
        onClick: () => onAction('disable', device),
      })
    }

    if (device.status === 'DISABLED') {
      list.push({
        key: 'enable',
        label: isEnglish ? 'Enable Device' : 'Mở khóa thiết bị',
        icon: Unlock,
        className: 'text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/15 [html.light_&]:text-emerald-700 [html.light_&]:hover:bg-emerald-50',
        onClick: () => onAction('enable', device),
      })
    }

    if (['ACTIVE', 'DISABLED'].includes(device.status)) {
      list.push({
        key: 'reset-pairing',
        label: isEnglish ? 'Reset Device Pairing' : 'Đặt lại ghép nối',
        icon: RotateCcw,
        className: 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/15 [html.light_&]:text-amber-700 [html.light_&]:hover:bg-amber-50',
        onClick: () => onAction('reset-pairing', device),
      })
      list.push({
        key: 'revoke',
        label: isEnglish ? 'Revoke Device Access' : 'Thu hồi quyền thiết bị',
        icon: ShieldOff,
        className: 'text-rose-400 hover:text-rose-300 hover:bg-rose-500/15 [html.light_&]:text-rose-700 [html.light_&]:hover:bg-rose-50',
        onClick: () => onAction('revoke', device),
      })
    }

    if (['PENDING', 'REVOKED'].includes(device.status)) {
      list.push({
        key: 'delete',
        label: isEnglish ? 'Delete Device' : 'Xóa thiết bị',
        icon: Trash2,
        className: 'text-rose-400 hover:text-rose-300 hover:bg-rose-500/15 [html.light_&]:text-rose-700 [html.light_&]:hover:bg-rose-50',
        onClick: () => onAction('delete', device),
      })
    }

    return list
  }, [device, onApprove, onEdit, onAction, isEnglish])

  useEffect(() => {
    if (!isOpen) return
    const handleClose = () => setIsOpen(false)
    window.addEventListener('resize', handleClose)
    window.addEventListener('scroll', handleClose, true)
    return () => {
      window.removeEventListener('resize', handleClose)
      window.removeEventListener('scroll', handleClose, true)
    }
  }, [isOpen])

  if (items.length === 0) return null

  const toggleDropdown = (e) => {
    e.stopPropagation()
    if (!isOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect()
      const menuWidth = 200
      let left = rect.right - menuWidth
      if (left < 10) left = 10
      if (left + menuWidth > window.innerWidth - 10) {
        left = window.innerWidth - menuWidth - 10
      }

      const menuHeight = items.length * 38 + 16
      let top = rect.bottom + 6
      if (top + menuHeight > window.innerHeight - 10) {
        top = Math.max(10, rect.top - menuHeight - 6)
      }

      setCoords({ top, left })
    }
    setIsOpen((prev) => !prev)
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        onClick={toggleDropdown}
        title={isEnglish ? 'More options' : 'Thao tác khác'}
        aria-label={isEnglish ? 'More options' : 'Thao tác khác'}
        className={`inline-flex size-8 items-center justify-center rounded-lg border transition-all duration-200 shrink-0 select-none cursor-pointer ${
          isOpen
            ? 'border-primary/60 bg-[#25335c] text-primary shadow-[0_0_10px_rgba(6,182,212,0.2)] [html.light_&]:bg-[#F5EBDD] [html.light_&]:border-[#C99A47] [html.light_&]:text-[#0D1B2A]'
            : 'border-white/10 bg-[#1c2747] text-slate-300 hover:border-primary/50 hover:bg-[#25335c] hover:text-primary hover:shadow-[0_0_10px_rgba(6,182,212,0.2)] [html.light_&]:border-[#C99A47]/35 [html.light_&]:bg-white [html.light_&]:text-[#1B365D] [html.light_&]:hover:bg-[#F5EBDD] [html.light_&]:hover:text-[#0D1B2A] [html.light_&]:hover:border-[#C99A47] [html.light_&]:shadow-sm hover:-translate-y-0.5'
        }`}
      >
        <MoreVertical className="size-4 shrink-0" />
      </button>

      {isOpen &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[999] bg-transparent"
              onClick={(e) => {
                e.stopPropagation()
                setIsOpen(false)
              }}
            />
            <div
              style={{
                position: 'fixed',
                top: `${coords.top}px`,
                left: `${coords.left}px`,
              }}
              className="z-[1000] min-w-[200px] overflow-hidden rounded-xl border border-white/20 bg-[#0d172e] p-1.5 shadow-2xl shadow-black/90 backdrop-blur-xl animate-in fade-in zoom-in-95 duration-100 [html.light_&]:bg-white [html.light_&]:border-[#C99A47]/30 [html.light_&]:shadow-xl"
            >
              <div className="py-0.5 space-y-0.5">
                {items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setIsOpen(false)
                      item.onClick()
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold transition cursor-pointer ${item.className}`}
                  >
                    <item.icon className="size-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </>,
          document.body,
        )}
    </>
  )
}

export function AdminDevicesPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { isEnglish } = useLanguage()

  const [filters, setFilters] = useState({
    status: 'ALL',
    online: 'ALL',
    event_id: '',
    search: '',
  })

  // Modals state
  const [configModal, setConfigModal] = useState({ open: false, mode: 'approve', device: null })
  const [configForm, setConfigForm] = useState(emptyConfigForm)
  const [detailDeviceId, setDetailDeviceId] = useState(null)
  const [liveConsoleDevice, setLiveConsoleDevice] = useState(null)
  const [historyFilters, setHistoryFilters] = useState(initialHistoryFilters)
  const [confirmModal, setConfirmModal] = useState({ open: false, action: null, device: null })

  const devicesQuery = useQuery({
    queryKey: ['admin-devices', filters],
    queryFn: () => fetchAdminDevices(filters),
    refetchInterval: 10000,
  })

  const eventsQuery = useQuery({
    queryKey: ['admin-devices-assignable-events'],
    queryFn: fetchAssignableEvents,
  })

  const configEventGatesQuery = useQuery({
    queryKey: ['admin-device-event-gates', configForm.assigned_event_id],
    queryFn: () => fetchAssignableEventGates(configForm.assigned_event_id),
    enabled: Boolean(configModal.open && configForm.assigned_event_id),
  })

  const detailQuery = useQuery({
    queryKey: ['admin-device-detail', detailDeviceId],
    queryFn: () => fetchAdminDeviceDetail(detailDeviceId),
    enabled: Boolean(detailDeviceId),
  })

  const historyQuery = useQuery({
    queryKey: ['admin-device-history', detailDeviceId, historyFilters],
    queryFn: () => fetchAdminDeviceHistory(detailDeviceId, historyFilters),
    enabled: Boolean(detailDeviceId),
  })

  const openDetailModal = (deviceId) => {
    setHistoryFilters(initialHistoryFilters)
    setDetailDeviceId(deviceId)
  }

  const devices = useMemo(() => devicesQuery.data?.items || [], [devicesQuery.data?.items])
  const stats = devicesQuery.data?.stats || {
    total: 0,
    pending: 0,
    active: 0,
    online: 0,
    disabled: 0,
    revoked: 0,
  }
  const assignableEvents = useMemo(() => eventsQuery.data || [], [eventsQuery.data])

  const pendingDevices = useMemo(
    () => devices.filter((d) => d.status === 'PENDING'),
    [devices],
  )

  const eventOptions = useMemo(() => {
    const base = [
      { value: '', label: isEnglish ? 'Unassigned (Select later)' : 'Chưa gán sự kiện' },
    ]
    return base.concat(
      assignableEvents.map((ev) => ({
        value: ev.id,
        label: `${ev.title}${ev.slug ? ` (${ev.slug})` : ''}`,
      })),
    )
  }, [assignableEvents, isEnglish])

  const selectedConfigEventGates = useMemo(() => {
    if (!configForm.assigned_event_id) return []
    if (Array.isArray(configEventGatesQuery.data)) return configEventGatesQuery.data
    const ev = assignableEvents.find((item) => item.id === configForm.assigned_event_id)
    return Array.isArray(ev?.gates) ? ev.gates : []
  }, [configForm.assigned_event_id, configEventGatesQuery.data, assignableEvents])

  const gateOptions = useMemo(() => {
    const base = [
      {
        value: '',
        label: isEnglish ? 'All gates (No specific gate)' : 'Tất cả cổng (Chưa phân cổng)',
      },
    ]
    return base.concat(
      selectedConfigEventGates.map((g) => ({
        value: g.id,
        label: g.name,
      })),
    )
  }, [selectedConfigEventGates, isEnglish])

  const filterEventOptions = useMemo(() => {
    const base = [
      { value: '', label: isEnglish ? 'All Events' : 'Tất cả sự kiện' },
    ]
    return base.concat(
      assignableEvents.map((ev) => ({
        value: ev.id,
        label: ev.title,
      })),
    )
  }, [assignableEvents, isEnglish])

  const invalidateDevices = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-devices'] })
    if (detailDeviceId) {
      queryClient.invalidateQueries({ queryKey: ['admin-device-detail', detailDeviceId] })
      queryClient.invalidateQueries({ queryKey: ['admin-device-history', detailDeviceId] })
    }
  }

  const approveMutation = useMutation({
    mutationFn: ({ id, payload }) => approveAdminDevice(id, payload),
    onSuccess: () => {
      toast.success(
        isEnglish
          ? 'Device approved. It will claim credentials automatically.'
          : 'Đã duyệt thiết bị. Thiết bị sẽ tự động nhận khóa bảo mật trong vài giây.',
      )
      closeConfigModal()
      invalidateDevices()
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Failed to approve device.' : 'Không thể duyệt thiết bị.'))
    },
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }) => updateAdminDevice(id, payload),
    onSuccess: () => {
      toast.success(isEnglish ? 'Device configuration updated.' : 'Đã cập nhật cấu hình thiết bị.')
      closeConfigModal()
      invalidateDevices()
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Failed to update device.' : 'Không thể cập nhật thiết bị.'))
    },
  })

  const actionMutation = useMutation({
    mutationFn: async ({ action, id }) => {
      switch (action) {
        case 'disable':
          return disableAdminDevice(id)
        case 'enable':
          return enableAdminDevice(id)
        case 'revoke':
          return revokeAdminDevice(id)
        case 'reset-pairing':
          return resetAdminDevicePairing(id)
        case 'delete':
          return deleteAdminDevice(id)
        default:
          throw new Error('Unsupported action')
      }
    },
    onSuccess: (_data, variables) => {
      const messages = {
        disable: isEnglish ? 'Device disabled.' : 'Đã khóa thiết bị từ xa.',
        enable: isEnglish ? 'Device re-enabled.' : 'Đã mở khóa thiết bị.',
        revoke: isEnglish ? 'Device access revoked.' : 'Đã thu hồi quyền thiết bị.',
        'reset-pairing': isEnglish ? 'Device pairing reset.' : 'Đã đặt lại trạng thái ghép nối.',
        delete: isEnglish ? 'Device deleted.' : 'Đã xóa thiết bị.',
      }
      toast.success(messages[variables.action] || (isEnglish ? 'Success' : 'Thành công'))
      setConfirmModal({ open: false, action: null, device: null })
      invalidateDevices()
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Operation failed.' : 'Thao tác thất bại.'))
    },
  })

  const openApproveModal = (device) => {
    setConfigForm({
      name: device.name || '',
      assigned_event_id: device.assigned_event_id || '',
      assigned_gate_id: device.assigned_gate_id || '',
      auto_confirm: Boolean(device.auto_confirm),
    })
    setConfigModal({ open: true, mode: 'approve', device })
  }

  const openEditModal = (device) => {
    setConfigForm({
      name: device.name || '',
      assigned_event_id: device.assigned_event_id || '',
      assigned_gate_id: device.assigned_gate_id || '',
      auto_confirm: Boolean(device.auto_confirm),
    })
    setConfigModal({ open: true, mode: 'edit', device })
  }

  const closeConfigModal = () => {
    setConfigModal({ open: false, mode: 'approve', device: null })
    setConfigForm(emptyConfigForm)
  }

  const submitConfigForm = (e) => {
    e.preventDefault()
    if (!configModal.device) return

    const trimmedName = configForm.name.trim()
    if (!trimmedName) {
      toast.error(isEnglish ? 'Please enter a device name.' : 'Vui lòng nhập tên thiết bị.')
      return
    }

    const payload = {
      name: trimmedName,
      assigned_event_id: configForm.assigned_event_id || null,
      assigned_gate_id: configForm.assigned_event_id ? (configForm.assigned_gate_id || null) : null,
      auto_confirm: Boolean(configForm.auto_confirm),
    }

    if (configModal.mode === 'approve') {
      approveMutation.mutate({ id: configModal.device.id, payload })
    } else {
      updateMutation.mutate({ id: configModal.device.id, payload })
    }
  }

  const openConfirmModal = (action, device) => {
    setConfirmModal({ open: true, action, device })
  }

  const confirmDialogConfig = useMemo(() => {
    const devName = confirmModal.device?.name || confirmModal.device?.mac_address || ''
    switch (confirmModal.action) {
      case 'disable':
        return {
          title: isEnglish ? 'Disable Device' : 'Khóa thiết bị check-in',
          body: isEnglish
            ? `Device "${devName}" will immediately receive HTTP 403 and cannot scan tickets until re-enabled.`
            : `Thiết bị "${devName}" sẽ bị từ chối ngay lập tức (HTTP 403) và không thể quét vé cho tới khi được mở khóa lại.`,
          btnLabel: isEnglish ? 'Disable Device' : 'Xác nhận khóa',
          btnClass: 'admin-primary bg-amber-500 border-none text-slate-950 font-extrabold hover:bg-amber-400',
        }
      case 'enable':
        return {
          title: isEnglish ? 'Enable Device' : 'Mở khóa thiết bị',
          body: isEnglish
            ? `Re-enable "${devName}" so it can resume scanning tickets using its existing secret.`
            : `Mở khóa lại thiết bị "${devName}" để tiếp tục hoạt động với khóa xác thực hiện tại.`,
          btnLabel: isEnglish ? 'Enable Device' : 'Mở khóa',
          btnClass: 'admin-primary bg-emerald-500 border-none text-slate-950 font-extrabold hover:bg-emerald-400',
        }
      case 'revoke':
        return {
          title: isEnglish ? 'Revoke Device Credentials' : 'Thu hồi quyền thiết bị',
          body: isEnglish
            ? `This permanently invalidates the secret and event assignment for "${devName}". The device must re-register and be approved again to work.`
            : `Thao tác này xóa vĩnh viễn khóa xác thực và hủy gán sự kiện của "${devName}". Thiết bị sẽ phải đăng ký ghép nối lại từ đầu.`,
          btnLabel: isEnglish ? 'Revoke Access' : 'Thu hồi quyền',
          btnClass: 'admin-primary bg-rose-500 border-none text-white font-extrabold hover:bg-rose-400',
        }
      case 'reset-pairing':
        return {
          title: isEnglish ? 'Reset Device Pairing' : 'Đặt lại ghép nối (Re-pair)',
          body: isEnglish
            ? `Use this when "${devName}" had its flash erased. Current secret will be cleared so the device can call /register and pair again.`
            : `Dùng khi thiết bị "${devName}" bị xóa bộ nhớ flash. Khóa cũ sẽ bị hủy để thiết bị có thể gọi /register và chờ Admin duyệt lại.`,
          btnLabel: isEnglish ? 'Reset Pairing' : 'Đặt lại ghép nối',
          btnClass: 'admin-primary bg-amber-500 border-none text-slate-950 font-extrabold hover:bg-amber-400',
        }
      case 'delete':
        return {
          title: isEnglish ? 'Delete Device' : 'Xóa thiết bị',
          body: isEnglish
            ? `Remove "${devName}" from the device registry? Historical ticket check-in records remain preserved.`
            : `Xóa thiết bị "${devName}" khỏi danh sách? Lịch sử check-in trên các vé đã quét vẫn được giữ nguyên.`,
          btnLabel: isEnglish ? 'Delete' : 'Xóa thiết bị',
          btnClass: 'admin-primary bg-rose-500 border-none text-white font-extrabold hover:bg-rose-400',
        }
      default:
        return { title: '', body: '', btnLabel: '', btnClass: 'admin-primary' }
    }
  }, [confirmModal, isEnglish])

  const kpiItems = [
    {
      label: isEnglish ? 'Total Devices' : 'Tổng thiết bị',
      value: stats.total,
      sub: isEnglish ? 'Check-in terminals' : 'Thiết bị phần cứng',
    },
    {
      label: isEnglish ? 'Online Now' : 'Đang trực tuyến',
      value: stats.online,
      change: stats.online > 0 ? (isEnglish ? 'Live heartbeat' : 'Heartbeat ổn định') : null,
      sub: stats.online === 0 ? (isEnglish ? 'No active heartbeat' : 'Chưa có thiết bị online') : null,
    },
    {
      label: isEnglish ? 'Pending Approval' : 'Chờ duyệt ghép nối',
      value: stats.pending,
      change: stats.pending > 0 ? (isEnglish ? 'Urgent action' : 'Cần duyệt ngay') : null,
      sub: stats.pending === 0 ? (isEnglish ? 'All paired' : 'Không có yêu cầu mới') : null,
    },
    {
      label: isEnglish ? 'Disabled / Revoked' : 'Đã khóa / Thu hồi',
      value: Number(stats.disabled || 0) + Number(stats.revoked || 0),
      sub: `${stats.disabled || 0} ${isEnglish ? 'disabled' : 'khóa'} • ${stats.revoked || 0} ${isEnglish ? 'revoked' : 'thu hồi'}`,
    },
  ]

  const headers = [
    isEnglish ? 'Device' : 'Thiết bị',
    isEnglish ? 'Status & Pairing' : 'Trạng thái & Mã ghép nối',
    isEnglish ? 'Connection & Signal' : 'Kết nối & Tín hiệu',
    isEnglish ? 'Assigned Event' : 'Sự kiện được gán',
    isEnglish ? 'Mode & Statistics' : 'Chế độ & Thống kê',
    { label: isEnglish ? 'Actions' : 'Thao tác', align: 'center' },
  ]

  const rows = devices.map((device) => {
    const statusMeta = getDeviceStatusMeta(device.status, isEnglish)
    const rssiMeta = getRssiMeta(device.last_rssi, isEnglish)

    return [
      // 1. Device info
      <div key="device" className="min-w-[190px]">
        <div className="min-w-0">
          <p className="truncate font-bold text-white [html.light_&]:text-[#0D1B2A]">
            {device.name || (isEnglish ? 'Unnamed device' : 'Thiết bị chưa đặt tên')}
          </p>
          <p className="font-mono text-xs text-slate-400 [html.light_&]:text-slate-600">
            {device.mac_address}
          </p>
        </div>
        {(device.hardware || device.firmware_version) && (
          <p className="mt-1.5 text-[11px] text-slate-400">
            {[device.hardware, device.firmware_version ? `fw ${device.firmware_version}` : null]
              .filter(Boolean)
              .join(' • ')}
          </p>
        )}
      </div>,

      // 2. Status & pairing code
      <div key="status" className="space-y-1.5">
        <StatusBadge status={device.status} tone={statusMeta.tone} label={statusMeta.label} dot />
        {device.status === 'PENDING' && device.pairing_code && (
          <div className="flex items-center gap-1.5">
            <span className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-xs font-black tracking-widest text-amber-300 [html.light_&]:text-amber-800">
              {device.pairing_code}
            </span>
          </div>
        )}
        {device.status === 'ACTIVE' && device.has_pending_claim && (
          <p className="text-[11px] font-semibold text-amber-300 [html.light_&]:text-amber-700">
            {isEnglish ? 'Waiting for device to claim secret...' : 'Đang chờ thiết bị nhận secret...'}
          </p>
        )}
      </div>,

      // 3. Connection / Online / IP / RSSI
      <div key="connection" className="min-w-[160px] space-y-1">
        <div className="flex items-center gap-1.5">
          {device.is_online ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 [html.light_&]:text-emerald-700">
              <Wifi className="size-3" />
              {isEnglish ? 'Online' : 'Online'}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-500/30 bg-slate-500/15 px-2.5 py-0.5 text-[11px] font-bold text-slate-400 [html.light_&]:text-slate-600">
              <WifiOff className="size-3" />
              {isEnglish ? 'Offline' : 'Offline'}
            </span>
          )}
          <span className="text-[11px] text-slate-400">{formatRelativeTime(device.last_seen_at, isEnglish)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-400">
          <span>IP: {device.last_ip || '—'}</span>
          {device.last_rssi !== null && device.last_rssi !== undefined && (
            <span className={rssiMeta.tone}>{rssiMeta.label}</span>
          )}
        </div>
      </div>,

      // 4. Assigned Event & Gate
      <div key="event" className="max-w-[230px] space-y-1">
        {device.assigned_event_id && device.event_title ? (
          <>
            <p className="truncate font-semibold text-white [html.light_&]:text-[#0D1B2A]" title={device.event_title}>
              {device.event_title}
            </p>
            <p className="truncate font-mono text-[11px] text-slate-400">{device.event_slug}</p>
            {device.assigned_gate ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-purple-400/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-bold text-purple-300 [html.light_&]:text-purple-700">
                <DoorOpen className="size-3" />
                {device.assigned_gate}
              </span>
            ) : (
              <span className="inline-block text-[11px] text-slate-500">
                {isEnglish ? 'All gates' : 'Tất cả cổng'}
              </span>
            )}
          </>
        ) : (
          <Badge tone="gray">{isEnglish ? 'Unassigned' : 'Chưa gán sự kiện'}</Badge>
        )}
      </div>,

      // 5. Mode & Check-in stats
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

      // 6. Actions (Video Live Console for ACTIVE, Eye & 3-dots)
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
        <DeviceActionsDropdown
          device={device}
          onApprove={openApproveModal}
          onEdit={openEditModal}
          onAction={openConfirmModal}
          isEnglish={isEnglish}
        />
      </div>,
    ]
  })

  return (
    <Page
      title={isEnglish ? 'Check-in Devices' : 'Thiết bị Check-in'}
    >
      <KpiGrid items={kpiItems} />

      {/* Pending Pairing Highlight */}
      {pendingDevices.length > 0 && (
        <Panel className="mt-6 border-amber-400/35 bg-amber-500/10">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-widest text-amber-300 [html.light_&]:text-amber-700">
                {isEnglish ? 'New Hardware Waiting for Pairing' : 'Thiết bị mới đang chờ duyệt ghép nối'}
              </p>
              <p className="mt-1 text-sm text-slate-300 [html.light_&]:text-slate-700">
                {isEnglish
                  ? 'Verify the pairing code displayed on the device screen and approve to issue its one-time device secret.'
                  : 'Đối chiếu mã ghép nối hiển thị trên thiết bị và bấm Duyệt để cấp khóa xác thực 1 lần.'}
              </p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {pendingDevices.map((dev) => (
              <div
                key={dev.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-amber-400/30 bg-[#0d172e]/90 p-4 [html.light_&]:bg-white"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-amber-500/20 px-2.5 py-1 font-mono text-sm font-black tracking-widest text-amber-300 [html.light_&]:text-amber-800">
                      {dev.pairing_code || '------'}
                    </span>
                    <span className="text-xs text-slate-400">{dev.hardware || (isEnglish ? 'Device' : 'Thiết bị')}</span>
                  </div>
                  <p className="mt-1.5 font-mono text-xs text-slate-300 [html.light_&]:text-slate-700">
                    MAC: {dev.mac_address}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    IP: {dev.last_ip || '—'} • {formatRelativeTime(dev.last_seen_at, isEnglish)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openApproveModal(dev)}
                  className="admin-primary shrink-0 px-3.5 py-2 text-xs"
                >
                  {isEnglish ? 'Approve' : 'Duyệt'}
                </button>
              </div>
            ))}
          </div>
        </Panel>
      )}

      {/* Filters */}
      <div className="my-6 flex w-full flex-wrap items-center gap-3">
        <div className="relative min-w-[260px] flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filters.search}
            onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
            placeholder={isEnglish ? 'Search by name, MAC, pairing code, IP...' : 'Tìm theo tên cổng, MAC, mã ghép nối, IP...'}
            className="h-10 w-full rounded-xl border border-white/15 bg-[#0d172e] !pl-11 pr-4 text-sm font-normal text-white outline-none transition placeholder:text-white/50 focus:border-primary focus:ring-2 focus:ring-primary/10 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-slate-400"
          />
        </div>

        <CosmicSelect
          value={filters.status}
          onChange={(val) => setFilters((prev) => ({ ...prev, status: val }))}
          className="shrink-0"
          options={[
            { value: 'ALL', label: isEnglish ? 'All Statuses' : 'Tất cả trạng thái' },
            { value: 'PENDING', label: isEnglish ? 'Pending Approval' : 'Chờ duyệt' },
            { value: 'ACTIVE', label: isEnglish ? 'Active' : 'Hoạt động' },
            { value: 'DISABLED', label: isEnglish ? 'Disabled' : 'Đã khóa' },
            { value: 'REVOKED', label: isEnglish ? 'Revoked' : 'Đã thu hồi' },
          ]}
        />

        <CosmicSelect
          value={filters.online}
          onChange={(val) => setFilters((prev) => ({ ...prev, online: val }))}
          className="shrink-0"
          options={[
            { value: 'ALL', label: isEnglish ? 'All Connections' : 'Mọi kết nối' },
            { value: 'ONLINE', label: isEnglish ? 'Online Only' : 'Đang Online' },
            { value: 'OFFLINE', label: isEnglish ? 'Offline Only' : 'Đang Offline' },
          ]}
        />

        <CosmicSelect
          value={filters.event_id}
          onChange={(val) => setFilters((prev) => ({ ...prev, event_id: val }))}
          className="shrink-0"
          options={filterEventOptions}
          minWidth="min-w-[200px]"
          align="right"
        />

        {(filters.search || filters.status !== 'ALL' || filters.online !== 'ALL' || filters.event_id) && (
          <button
            type="button"
            onClick={() => setFilters({ status: 'ALL', online: 'ALL', event_id: '', search: '' })}
            className="shrink-0 text-xs font-bold text-primary hover:underline px-1"
          >
            {isEnglish ? 'Reset' : 'Xóa lọc'}
          </button>
        )}
      </div>

      {/* Devices Table */}
      <div className="mt-6">
        {devicesQuery.isLoading ? (
          <Panel>
            <p className="text-sm font-semibold text-subtle">
              {isEnglish ? 'Loading check-in devices...' : 'Đang tải danh sách thiết bị...'}
            </p>
          </Panel>
        ) : devicesQuery.isError ? (
          <Panel>
            <p className="text-sm font-semibold text-error">
              {getApiMessage(devicesQuery.error, isEnglish ? 'Failed to load devices.' : 'Không thể tải danh sách thiết bị.')}
            </p>
          </Panel>
        ) : devices.length === 0 ? (
          <Panel className="py-12 text-center">
            <Cpu className="mx-auto size-10 text-slate-500" />
            <p className="mt-3 text-base font-bold text-white [html.light_&]:text-[#0D1B2A]">
              {isEnglish ? 'No check-in devices found' : 'Chưa có thiết bị nào'}
            </p>
            <p className="mt-1 text-sm text-slate-400">
              {isEnglish
                ? 'When a device calls POST /api/iot/v1/devices/register, it will appear here for approval.'
                : 'Khi thiết bị gọi POST /api/iot/v1/devices/register, thiết bị sẽ xuất hiện tại đây để Admin duyệt.'}
            </p>
          </Panel>
        ) : (
          <Table headers={headers} rows={rows} tableClassName="min-w-[980px]" />
        )}
      </div>

      {/* Approve / Configure Modal */}
      <Modal
        open={configModal.open}
        onClose={closeConfigModal}
        title={
          configModal.mode === 'approve'
            ? (isEnglish ? 'Approve & Pair Device' : 'Duyệt & Ghép nối thiết bị')
            : (isEnglish ? 'Configure Device' : 'Cấu hình thiết bị check-in')
        }
        footer={
          <>
            <button type="button" className="admin-secondary" onClick={closeConfigModal}>
              {isEnglish ? 'Cancel' : 'Hủy bỏ'}
            </button>
            <button
              type="submit"
              form="device-config-form"
              disabled={approveMutation.isPending || updateMutation.isPending}
              className="admin-primary"
            >
              {approveMutation.isPending || updateMutation.isPending
                ? (isEnglish ? 'Saving...' : 'Đang lưu...')
                : configModal.mode === 'approve'
                  ? (isEnglish ? 'Approve & Issue Secret' : 'Duyệt & Cấp khóa')
                  : (isEnglish ? 'Save Changes' : 'Lưu cấu hình')}
            </button>
          </>
        }
      >
        {configModal.device && (
          <form id="device-config-form" onSubmit={submitConfigForm} className="space-y-4">
            <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                    MAC Address
                  </p>
                  <p className="font-mono text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {configModal.device.mac_address}
                  </p>
                </div>
                {configModal.device.pairing_code && (
                  <div className="text-right">
                    <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                      {isEnglish ? 'Pairing Code' : 'Mã đối chiếu'}
                    </p>
                    <p className="font-mono text-base font-black tracking-widest text-amber-300 [html.light_&]:text-amber-700">
                      {configModal.device.pairing_code}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <label className="block">
              <span className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Device Display Name' : 'Tên hiển thị thiết bị'}{' '}
                <span className="text-rose-500 font-black">*</span>
              </span>
              <input
                type="text"
                required
                value={configForm.name}
                onChange={(e) => setConfigForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder={isEnglish ? 'e.g. Gate A1, VIP Entrance' : 'VD: Cổng A1, Cổng VIP'}
                className="cosmic-input mt-2 h-10 w-full px-3.5 text-sm"
              />
            </label>

            <div>
              <span className="mb-2 block text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Assigned Event' : 'Sự kiện được phép check-in'}
              </span>
              <CosmicSelect
                value={configForm.assigned_event_id}
                onChange={(val) =>
                  setConfigForm((prev) => ({
                    ...prev,
                    assigned_event_id: val,
                    assigned_gate_id: val === prev.assigned_event_id ? prev.assigned_gate_id : '',
                  }))
                }
                options={eventOptions}
                className="w-full"
                buttonClassName="w-full"
              />
              <p className="mt-1.5 text-xs text-slate-400">
                {isEnglish
                  ? 'The device will reject tickets belonging to any other event (WRONG_EVENT).'
                  : 'Thiết bị sẽ từ chối ngay lập tức nếu vé không thuộc sự kiện đang gán.'}
              </p>
            </div>

            <div>
              <span className="mb-2 block text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                {isEnglish ? 'Assigned Check-in Gate' : 'Cổng check-in được phân công'}
              </span>
              <CosmicSelect
                value={configForm.assigned_gate_id}
                onChange={(val) => setConfigForm((prev) => ({ ...prev, assigned_gate_id: val }))}
                options={gateOptions}
                disabled={!configForm.assigned_event_id || configEventGatesQuery.isLoading}
                className="w-full"
                buttonClassName="w-full"
              />
              <p className="mt-1.5 text-xs text-slate-400">
                {!configForm.assigned_event_id
                  ? (isEnglish
                      ? 'Select an event first to choose from its saved gates.'
                      : 'Chọn sự kiện trước để chọn cổng đã được Organizer lưu trong hệ thống.')
                  : selectedConfigEventGates.length === 0
                    ? (isEnglish
                        ? 'This event has no gates configured by the organizer yet.'
                        : 'Sự kiện này chưa có cổng nào được Organizer thiết lập.')
                    : (isEnglish
                        ? 'IoT devices and staff assigned to the same gate share check-in history automatically.'
                        : 'Thiết bị IoT và nhân sự chung cổng sẽ tự động hiển thị lịch sử check-in của nhau.')}
              </p>
            </div>

            <label className="flex cursor-pointer items-start gap-3 pt-1">
              <input
                type="checkbox"
                checked={configForm.auto_confirm}
                onChange={(e) => setConfigForm((prev) => ({ ...prev, auto_confirm: e.target.checked }))}
                className="mt-0.5 size-4 accent-primary cursor-pointer"
              />
              <div>
                <p className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Auto Check-in (auto_confirm)' : 'Tự động Check-in (auto_confirm)'}
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  {isEnglish
                    ? 'When enabled and scan action is "auto", valid tickets are marked USED immediately. When disabled, scanning only verifies the ticket.'
                    : 'Khi bật và thiết bị gửi action="auto", vé hợp lệ sẽ được check-in ngay lập tức. Khi tắt, thiết bị chỉ xác thực (verify).'}
                </p>
              </div>
            </label>
          </form>
        )}
      </Modal>

      {/* Device Detail & History Modal */}
      <Modal
        open={Boolean(detailDeviceId)}
        onClose={() => setDetailDeviceId(null)}
        maxWidth="max-w-4xl"
        title={isEnglish ? 'Device Telemetry & Check-in History' : 'Chi tiết thiết bị & Lịch sử quét vé'}
        footer={
          detailQuery.data?.device?.status === 'ACTIVE' ? (
            <>
              <button
                type="button"
                className="admin-secondary"
                onClick={() => setDetailDeviceId(null)}
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
              <button
                type="button"
                className="admin-primary flex items-center gap-2"
                onClick={() => {
                  const dev = detailQuery.data.device
                  setDetailDeviceId(null)
                  setLiveConsoleDevice(dev)
                }}
              >
                <Video className="size-4" />
                <span>{isEnglish ? 'Live Camera & Hardware Test' : 'Camera trực tiếp & Test phần cứng'}</span>
              </button>
            </>
          ) : null
        }
      >
        {detailQuery.isLoading ? (
          <p className="text-sm text-slate-400">{isEnglish ? 'Loading details...' : 'Đang tải chi tiết...'}</p>
        ) : detailQuery.isError ? (
          <p className="text-sm text-error">
            {getApiMessage(detailQuery.error, isEnglish ? 'Failed to load details.' : 'Không thể tải chi tiết.')}
          </p>
        ) : detailQuery.data?.device ? (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-[#121c38] p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                <p className="text-sm font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Identity' : 'Định danh'}
                </p>
                <p className="mt-1 font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  {detailQuery.data.device.name || '—'}
                </p>
                <p className="font-mono text-xs text-slate-300 [html.light_&]:text-slate-700">
                  MAC: {detailQuery.data.device.mac_address}
                </p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                  ID: {detailQuery.data.device.id}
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
                  {isEnglish ? 'Telemetry' : 'Thông số phần cứng'}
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
                  {detailQuery.data.device.assigned_gate && (
                    <div className="flex items-center gap-2 rounded-xl border border-purple-400/30 bg-purple-500/10 px-3.5 py-2 text-xs font-semibold text-purple-200 [html.light_&]:text-purple-800">
                      <DoorOpen className="size-4 shrink-0 text-purple-400" />
                      <span>
                        {isEnglish
                          ? `Shared gate history active for "${detailQuery.data.device.assigned_gate}" — includes both IoT and Staff check-ins at this gate.`
                          : `Đang đồng bộ lịch sử cùng cổng "${detailQuery.data.device.assigned_gate}" — hiển thị cả lượt check-in của IoT và nhân sự (Staff) tại cổng này.`}
                      </span>
                    </div>
                  )}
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
                        {isEnglish ? 'Check-in OK' : 'Check-in OK'}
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
                        {isEnglish ? 'Rejected / Failed' : 'Từ chối / Lỗi'}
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
                        placeholder={
                          isEnglish
                            ? 'Search ticket code, attendee, QR...'
                            : 'Tìm mã vé, người tham dự, chuỗi QR...'
                        }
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
                          { value: 'OK', label: isEnglish ? 'Check-in OK' : 'Check-in OK' },
                          { value: 'VERIFIED', label: isEnglish ? 'Verified Only' : 'Chỉ xác thực' },
                          { value: 'FAILED', label: isEnglish ? 'Failed / Rejected' : 'Thất bại / Từ chối' },
                          { value: 'USED', label: isEnglish ? 'Already Used' : 'Vé đã dùng (USED)' },
                          { value: 'WRONG_EVENT', label: isEnglish ? 'Wrong Event' : 'Sai sự kiện' },
                          { value: 'NOT_FOUND', label: isEnglish ? 'Not Found' : 'Không tìm thấy vé' },
                          { value: 'INVALID_QR', label: isEnglish ? 'Invalid QR' : 'QR không hợp lệ' },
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
                                {isEnglish ? 'Event' : 'Sự kiện'}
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
                                  <td className="px-3 py-2 text-center">
                                    <p className="font-mono font-bold text-primary">
                                      {item.ticket_code || '—'}
                                    </p>
                                    {!item.ticket_code && item.qr_code_raw && (
                                      <p className="max-w-[140px] mx-auto truncate font-mono text-[11px] text-slate-400">
                                        {item.qr_code_raw}
                                      </p>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-center">
                                    <p className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                                      {item.attendee_name || '—'}
                                    </p>
                                    {item.ticket_type_name && (
                                      <p className="text-[11px] text-slate-400">{item.ticket_type_name}</p>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-center text-slate-300 [html.light_&]:text-slate-700">
                                    {item.event_title || item.event_code || '—'}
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
                                        <span className="max-w-[130px] truncate text-[11px] text-slate-400" title={item.actor_name}>
                                          {item.actor_name}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 text-center">
                                    <div className="flex flex-col items-center justify-center">
                                      <StatusBadge
                                        status={item.result}
                                        tone={resultMeta.tone}
                                        label={resultMeta.label}
                                        dot
                                      />
                                      {item.message && (
                                        <p className="mt-0.5 text-[11px] text-slate-400">{item.message}</p>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-center text-slate-400">
                                    {formatDateTime(item.scanned_at, isEnglish)}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex items-center justify-between text-xs text-slate-400">
                        <span>
                          {isEnglish
                            ? `Page ${pagination.page} / ${pagination.total_pages} (${pagination.total} records)`
                            : `Trang ${pagination.page} / ${pagination.total_pages} (${pagination.total} lượt quét)`}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={pagination.page <= 1}
                            onClick={() =>
                              setHistoryFilters((prev) => ({
                                ...prev,
                                page: Math.max(1, prev.page - 1),
                              }))
                            }
                            className="admin-secondary px-3 py-1.5 text-xs disabled:opacity-40"
                          >
                            {isEnglish ? 'Previous' : 'Trước'}
                          </button>
                          <button
                            type="button"
                            disabled={pagination.page >= pagination.total_pages}
                            onClick={() =>
                              setHistoryFilters((prev) => ({
                                ...prev,
                                page: Math.min(pagination.total_pages, prev.page + 1),
                              }))
                            }
                            className="admin-secondary px-3 py-1.5 text-xs disabled:opacity-40"
                          >
                            {isEnglish ? 'Next' : 'Sau'}
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="rounded-xl border border-white/10 p-4 text-center text-xs text-slate-400 [html.light_&]:border-slate-200">
                      {isEnglish ? 'No scan history matching your filters.' : 'Chưa có lịch sử quét vé phù hợp.'}
                    </p>
                  )}
                </div>
              )
            })()}
          </div>
        ) : null}
      </Modal>

      {/* Confirm Action Modal */}
      <Modal
        open={confirmModal.open}
        onClose={() => setConfirmModal({ open: false, action: null, device: null })}
        title={confirmDialogConfig.title}
        footer={
          <>
            <button
              type="button"
              className="admin-secondary"
              onClick={() => setConfirmModal({ open: false, action: null, device: null })}
            >
              {isEnglish ? 'Cancel' : 'Hủy'}
            </button>
            <button
              type="button"
              disabled={actionMutation.isPending}
              className={confirmDialogConfig.btnClass}
              onClick={() =>
                confirmModal.device &&
                actionMutation.mutate({ action: confirmModal.action, id: confirmModal.device.id })
              }
            >
              {actionMutation.isPending
                ? (isEnglish ? 'Processing...' : 'Đang xử lý...')
                : confirmDialogConfig.btnLabel}
            </button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-slate-300 [html.light_&]:text-slate-700">
          {confirmDialogConfig.body}
        </p>
      </Modal>
      {/* Live Video Stream, QR Pin & Hardware Test Console */}
      <DeviceLiveConsoleModal
        open={Boolean(liveConsoleDevice)}
        device={liveConsoleDevice}
        onClose={() => setLiveConsoleDevice(null)}
        onDeviceUpdated={(updated) => {
          if (updated) {
            setLiveConsoleDevice((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
          }
          queryClient.invalidateQueries({ queryKey: ['admin-devices'] })
        }}
      />
    </Page>
  )
}

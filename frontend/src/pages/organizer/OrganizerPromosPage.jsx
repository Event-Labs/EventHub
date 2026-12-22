import { useState, useEffect, useCallback, useMemo } from 'react'
import {
  Pencil,
  Trash2,
  Eye,
  Plus,
  Search,
  AlertCircle,
  Percent,
  Loader2,
  Lock,
  Check,
  X
} from 'lucide-react'
import {
  Badge,
  OrganizerPage,
  OrganizerTable,
  TableActionButton,
} from './OrganizerComponents.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'
import { Modal } from '../../components/Modal.jsx'
import promotionService from '../../services/promotions'
import { fetchOrganizerEvents } from '../../services/organizerEvents'
import { fetchCurrentPlan } from '@/services/subscriptions.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { isEventEnded } from './eventStatusUtil.js'

const STATUS_LABELS = {
  Active: 'Đang hoạt động',
  Scheduled: 'Đã lên lịch',
  Expired: 'Hết hạn',
  Inactive: 'Ngừng hoạt động',
}

const STATUS_OPTIONS = [
  { value: 'All Statuses', label: 'Tất cả trạng thái' },
  { value: 'Active', label: STATUS_LABELS.Active },
  { value: 'Scheduled', label: STATUS_LABELS.Scheduled },
  { value: 'Expired', label: STATUS_LABELS.Expired },
  { value: 'Inactive', label: STATUS_LABELS.Inactive },
]

const DEFAULT_FILTERS = { keyword: '', status: 'All Statuses' }

const formatVnd = (value) => Number(value || 0).toLocaleString('vi-VN', {
  style: 'currency',
  currency: 'VND',
})

const PROMO_MESSAGE_LABELS = {
  'Promo code has already been used and cannot be deleted': 'Mã khuyến mãi đã được sử dụng và không thể xóa',
  'Promo code already exists': 'Mã khuyến mãi đã tồn tại',
  'Promo code not found': 'Không tìm thấy mã khuyến mãi',
  'Discount type must be PERCENTAGE or FIXED': 'Loại giảm giá không hợp lệ',
  'Discount value must be a number': 'Giá trị giảm phải là số',
  'Discount value must be positive': 'Giá trị giảm phải lớn hơn 0',
  'Code must be at least 3 characters': 'Mã khuyến mãi phải có ít nhất 3 ký tự',
  'Code too long': 'Mã khuyến mãi tối đa 50 ký tự',
}

const PROMO_CODE_ALPHANUMERIC_RE = /^[A-Za-z0-9]+$/

function getPromoCodeValidationError(rawCode) {
  const code = String(rawCode ?? '')
  if (!code) return 'Vui lòng nhập mã khuyến mãi'
  if (!PROMO_CODE_ALPHANUMERIC_RE.test(code)) {
    return 'Mã khuyến mãi phải viết liền, chỉ gồm chữ và số (không dấu cách, không ký tự đặc biệt)'
  }
  if (code.length < 3) return 'Mã khuyến mãi phải có ít nhất 3 ký tự'
  if (code.length > 50) return 'Mã khuyến mãi tối đa 50 ký tự'
  return ''
}

function getStatusLabel(status) {
  return STATUS_LABELS[status] || status
}

function getStatusTone(status) {
  switch (status) {
    case 'Active': return 'green'
    case 'Scheduled': return 'blue'
    case 'Expired': return 'gray'
    case 'Inactive': return 'red'
    default: return 'blue'
  }
}

function getPromoMessage(message, fallback) {
  if (!message) return fallback
  return PROMO_MESSAGE_LABELS[message] || (/[À-ỹ]/.test(message) ? message : fallback)
}

const getAutoLocale = () =>
  ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
   (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
    ? 'en-US'
    : 'vi-VN'

function formatPromoDate(date) {
  return new Date(date).toLocaleDateString(getAutoLocale(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

function formatPromoDateTime(date) {
  const value = new Date(date)
  const time = value.toLocaleTimeString(getAutoLocale(), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  return `${formatPromoDate(value)} ${time}`
}

function toLocalDateTimeInputValue(dateValue) {
  if (!dateValue) return ''
  const date = new Date(dateValue)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function getCurrentMinuteStart() {
  const now = new Date()
  now.setSeconds(0, 0)
  return now
}

function validatePromoTimeFields({
  start_time,
  end_time,
  isEdit = false,
  originalStartTime = '',
  requireBoth = false,
}) {
  const timeErrors = {}
  const currentMinuteStart = getCurrentMinuteStart()
  const startDate = start_time ? new Date(start_time) : null
  const endDate = end_time ? new Date(end_time) : null

  if (!start_time) {
    if (requireBoth) {
      timeErrors.start_time = 'Vui lòng chọn thời gian bắt đầu hợp lệ'
    }
  } else if (Number.isNaN(startDate.getTime())) {
    timeErrors.start_time = 'Thời gian bắt đầu không hợp lệ'
  } else {
    const isUnchangedEditStart = Boolean(isEdit && originalStartTime && start_time === originalStartTime)
    if (!isUnchangedEditStart && startDate < currentMinuteStart) {
      timeErrors.start_time = 'Thời gian bắt đầu phải từ thời điểm hiện tại trở đi, không được trong quá khứ'
    }
  }

  if (!end_time) {
    if (requireBoth) {
      timeErrors.end_time = 'Vui lòng chọn thời gian kết thúc hợp lệ'
    }
  } else if (Number.isNaN(endDate.getTime())) {
    timeErrors.end_time = 'Thời gian kết thúc không hợp lệ'
  } else if (startDate && !Number.isNaN(startDate.getTime()) && endDate <= startDate) {
    timeErrors.end_time = 'Thời gian kết thúc phải sau thời gian bắt đầu'
  }

  return timeErrors
}

function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim()
}

function toPlainIntegerInput(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return ''
  const num = Number(rawValue)
  if (Number.isFinite(num)) {
    return String(Math.max(0, Math.trunc(num)))
  }
  return String(rawValue).replace(/\D/g, '')
}

function formatDotNumber(rawValue) {
  const digits = String(rawValue ?? '').replace(/\D/g, '')
  if (!digits) return ''
  const normalized = digits.replace(/^0+(?=\d)/, '')
  return normalized.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

function parseDotNumberInput(inputValue) {
  const digits = String(inputValue ?? '').replace(/\D/g, '')
  if (!digits) return ''
  return digits.replace(/^0+(?=\d)/, '')
}

function buildPromoSubmissionData(formData) {
  const cleanEventIds = Array.isArray(formData.eventIds) ? formData.eventIds.filter(Boolean) : []
  return {
    ...formData,
    applyToAllEvents: Boolean(formData.applyToAllEvents),
    eventIds: formData.applyToAllEvents ? [] : cleanEventIds,
    event_id: formData.applyToAllEvents ? null : (cleanEventIds.length === 1 ? cleanEventIds[0] : null),
    discount_value: Number(formData.discount_value),
    min_order_value: formData.min_order_value === '' ? 0 : Number(formData.min_order_value),
    max_discount: formData.discount_type === 'PERCENTAGE' && formData.max_discount !== '' ? Number(formData.max_discount) : null,
    usage_limit: formData.usage_limit === '' ? null : Number(formData.usage_limit),
    start_time: formData.start_time ? new Date(formData.start_time).toISOString() : formData.start_time,
    end_time: formData.end_time ? new Date(formData.end_time).toISOString() : formData.end_time,
    is_hidden: Boolean(formData.is_hidden),
  }
}

function isEligiblePromoEvent(e) {
  if (!e) return false
  const status = (e.status || '').toUpperCase()
  const approvalStatus = (e.approval_status || '').toUpperCase()
  const visibility = (e.visibility || 'PUBLIC').toUpperCase()
  const displayState = (e.display_state || 'VISIBLE').toUpperCase()
  const salesStatus = (e.sales_status || '').toUpperCase()

  if (status !== 'PUBLISHED') return false
  if (approvalStatus !== 'APPROVED') return false
  if (visibility !== 'PUBLIC') return false
  if (displayState !== 'VISIBLE') return false
  if (['ENDED', 'CANCELLED'].includes(salesStatus)) return false
  if (isEventEnded(e)) return false

  return true
}

export function OrganizerPromosPage() {
  const toast = useToast()
  const [currentPlan, setCurrentPlan] = useState(null)
  const [promos, setPromos] = useState([])

  useEffect(() => {
    fetchCurrentPlan()
      .then((res) => {
        if (res?.active && res?.plan) {
          setCurrentPlan(res.plan)
        }
      })
      .catch(() => setCurrentPlan(null))
  }, [])

  const isPromoLocked = Boolean(currentPlan && !currentPlan.promo_code_enabled)
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(true)
  const [filters, setFilters] = useState(DEFAULT_FILTERS)

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showDetailModal, setShowDetailModal] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)

  const [selectedPromo, setSelectedPromo] = useState(null)
  const [formData, setFormData] = useState({
    code: '',
    applyToAllEvents: true,
    eventIds: [],
    discount_type: 'PERCENTAGE',
    discount_value: '',
    usage_limit: '',
    start_time: '',
    end_time: '',
    min_order_value: '',
    max_discount: '',
    is_hidden: false,
  })
  const [formErrors, setFormErrors] = useState({})

  const eligibleEvents = useMemo(
    () => (Array.isArray(events) ? events.filter(isEligiblePromoEvent) : []),
    [events],
  )

  const originalEditStartTime = useMemo(
    () => toLocalDateTimeInputValue(selectedPromo?.start_time),
    [selectedPromo],
  )

  const fetchData = useCallback(async (currentFilters) => {
    setLoading(true)
    try {
      const response = await promotionService.getAllPromos(currentFilters)
      setPromos(response.data.data)
    } catch (error) {
      console.error('Error fetching promos:', error)
      toast.error('Không thể tải danh sách mã khuyến mãi.')
    } finally {
      setLoading(false)
    }
  }, [toast])

  const fetchEvents = useCallback(async () => {
    try {
      const eventsList = await fetchOrganizerEvents()
      setEvents(Array.isArray(eventsList) ? eventsList : [])
    } catch (error) {
      console.error('Error fetching events:', error)
      toast.error('Không thể tải danh sách sự kiện.')
    }
  }, [toast])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData(DEFAULT_FILTERS)
    fetchEvents()
  }, [fetchData, fetchEvents])

  const handleFilterChange = (key, value) => {
    const newFilters = { ...filters, [key]: value }
    setFilters(newFilters)
    fetchData(newFilters)
  }

  const validatePromoForm = (isEdit = false) => {
    const errors = {}
    const codeError = getPromoCodeValidationError(formData.code)
    if (codeError) {
      errors.code = codeError
    }
    if (!formData.applyToAllEvents && !formData.eventIds?.length) {
      errors.eventIds = 'Vui lòng chọn ít nhất 1 sự kiện áp dụng'
    }
    Object.assign(
      errors,
      validatePromoTimeFields({
        start_time: formData.start_time,
        end_time: formData.end_time,
        isEdit,
        originalStartTime: originalEditStartTime,
        requireBoth: true,
      }),
    )
    setFormErrors(errors)
    return Object.keys(errors).length === 0
  }

  const handleCreate = async (e) => {
    e.preventDefault()
    if (!validatePromoForm(false)) return
    if (eligibleEvents.length === 0) {
      toast.error('Chưa có sự kiện nào đã được duyệt, công khai và chưa kết thúc để tạo mã khuyến mãi.')
      return
    }

    try {
      const submissionData = buildPromoSubmissionData(formData)

      await promotionService.createPromo(submissionData)
      setShowCreateModal(false)
      resetForm()
      fetchData(filters)
      toast.success('Đã tạo mã khuyến mãi.')
    } catch (error) {
      if (error.response?.data?.errorCode === 'VALIDATION_ERROR') {
        const issues = error.response.data.data || []
        const errors = {}
        issues.forEach(issue => {
          errors[issue.path[0]] = getPromoMessage(issue.message, 'Dữ liệu không hợp lệ')
        })
        setFormErrors(errors)
      } else {
        toast.error(getPromoMessage(error?.response?.data?.message, 'Không thể tạo mã khuyến mãi.'))
      }
    }
  }

  const handleEdit = async (e) => {
    e.preventDefault()
    if (!validatePromoForm(true)) return

    try {
      const submissionData = buildPromoSubmissionData(formData)
      await promotionService.updatePromo(selectedPromo.id, submissionData)
      setShowEditModal(false)
      resetForm()
      fetchData(filters)
      toast.success('Đã cập nhật mã khuyến mãi.')
    } catch (error) {
      if (error.response?.data?.errorCode === 'VALIDATION_ERROR') {
        const issues = error.response.data.data || []
        const errors = {}
        issues.forEach(issue => {
          errors[issue.path[0]] = getPromoMessage(issue.message, 'Dữ liệu không hợp lệ')
        })
        setFormErrors(errors)
      } else {
        toast.error(getPromoMessage(error?.response?.data?.message, 'Không thể cập nhật mã khuyến mãi.'))
      }
    }
  }

  const handleDelete = async () => {
    const usageCount = Number(selectedPromo?.usage_count || selectedPromo?.used_count || 0)
    if (usageCount > 0) {
      toast.error('Mã khuyến mãi đã được sử dụng và không thể xóa.')
      setShowDeleteModal(false)
      return
    }
    try {
      await promotionService.deactivatePromo(selectedPromo.id)
      setShowDeleteModal(false)
      fetchData(filters)
      toast.success('Đã ngừng hoạt động mã khuyến mãi.')
    } catch (error) {
      console.error('Error deactivating promo:', error)
      toast.error(getPromoMessage(error?.response?.data?.message, 'Không thể ngừng hoạt động mã khuyến mãi.'))
    }
  }

  const openEdit = (promo) => {
    const promoEventIds = (
      Array.isArray(promo.eventIds)
        ? promo.eventIds
        : Array.isArray(promo.event_ids)
          ? promo.event_ids
          : promo.event_id
            ? [promo.event_id]
            : []
    ).filter(Boolean).map(String)
    const applyToAllEvents = promo.applyToAllEvents ?? (!promo.event_id && promoEventIds.length === 0)
    setSelectedPromo(promo)
    setFormErrors({})
    setFormData({
      code: promo.code,
      applyToAllEvents,
      eventIds: applyToAllEvents ? [] : promoEventIds,
      discount_type: promo.discount_type,
      discount_value: promo.discount_type === 'FIXED' ? toPlainIntegerInput(promo.discount_value) : String(promo.discount_value ?? ''),
      usage_limit: promo.usage_limit || '',
      start_time: toLocalDateTimeInputValue(promo.start_time),
      end_time: toLocalDateTimeInputValue(promo.end_time),
      min_order_value: Number(promo.min_order_value) > 0 ? toPlainIntegerInput(promo.min_order_value) : '',
      max_discount: Number(promo.max_discount) > 0 ? toPlainIntegerInput(promo.max_discount) : '',
      is_hidden: Boolean(promo.is_hidden),
    })
    setShowEditModal(true)
  }

  const openDetail = (promo) => {
    setSelectedPromo(promo)
    setShowDetailModal(true)
  }

  const resetForm = () => {
    setSelectedPromo(null)
    setFormData({
      code: '',
      applyToAllEvents: true,
      eventIds: [],
      discount_type: 'PERCENTAGE',
      discount_value: '',
      usage_limit: '',
      start_time: '',
      end_time: '',
      min_order_value: '',
      max_discount: '',
      is_hidden: false,
    })
    setFormErrors({})
  }

  const getDiscountLabel = (promo) => {
    const value = parseFloat(promo.discount_value).toLocaleString('vi-VN')
    if (promo.discount_type === 'PERCENTAGE') {
      const cap = promo.max_discount ? ` (tối đa ${formatVnd(promo.max_discount)})` : ''
      return `Giảm ${value}%${cap}`
    }
    return `Giảm ${formatVnd(promo.discount_value)}`
  }

  return (
    <OrganizerPage
      title="Quản lý Mã khuyến mãi"
      action={
        <button
          className="flex items-center gap-2 org-btn-primary"
          title={isPromoLocked ? 'Cần nâng cấp gói để tạo mã khuyến mãi' : 'Tạo mã khuyến mãi'}
          onClick={() => {
            if (isPromoLocked) {
              toast.error('Gói dịch vụ hiện tại không hỗ trợ tạo mã khuyến mãi. Vui lòng nâng cấp gói để sử dụng.')
              return
            }
            resetForm();
            setShowCreateModal(true);
          }}
        >
          {isPromoLocked ? <Lock className="size-4" /> : <Plus className="size-4" />}
          Tạo mã khuyến mãi
        </button>
      }
    >
      <div className="mb-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 size-4 -translate-y-1/2 text-white" />
            <input
              className="h-10 w-full rounded-full border border-white/15 bg-[#0d172e] pl-11 pr-4 text-sm font-normal text-white outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 placeholder:text-white/50"
              placeholder="Tìm kiếm theo mã khuyến mãi hoặc tên sự kiện..."
              value={filters.keyword}
              onChange={(e) => handleFilterChange('keyword', e.target.value)}
            />
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">Trạng thái:</span>
            <CosmicSelect
              value={filters.status}
              onChange={(val) => handleFilterChange('status', val)}
              options={STATUS_OPTIONS}
              minWidth="min-w-[160px]"
              buttonClassName="!rounded-full px-4"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-border-soft/30 bg-surface/80">
          <Loader2 className="size-8 animate-spin text-[#E6C17A]" />
          <p className="text-sm text-muted">Đang tải dữ liệu khuyến mãi...</p>
        </div>
      ) : (
        <OrganizerTable
          minWidth="min-w-full"
          headers={['Mã khuyến mãi', 'Sự kiện áp dụng', 'Loại giảm giá', 'Theo dõi sử dụng', 'Thời gian áp dụng', 'Trạng thái', 'Thao tác']}
          rows={promos.map((promo) => [
            <span key="promo" className="font-mono text-sm font-bold text-white tracking-wider whitespace-nowrap">{promo.code}</span>,
            <span key="event" className="line-clamp-2 max-w-[200px] text-sm font-semibold text-white" title={promo.applyToAllEvents ? 'Tất cả sự kiện' : (promo.event_name || 'Sự kiện đã chọn')}>
              {promo.applyToAllEvents ? 'Tất cả sự kiện' : (promo.event_name || 'Sự kiện đã chọn')}
            </span>,
            <span key="type" className="text-sm font-medium text-white whitespace-nowrap">{getDiscountLabel(promo)}</span>,
            <Usage key="usage" used={promo.used_count} limit={promo.usage_limit} percent={promo.usage_percentage} />,
            <div key="period" className="whitespace-nowrap text-sm font-medium text-white leading-5">
              <div>Từ {formatPromoDateTime(promo.start_time)}</div>
              <div>Đến {formatPromoDateTime(promo.end_time)}</div>
            </div>,
            <StatusBadge key="status" status={promo.status} />,
            <div key="actions" className="flex items-center justify-center gap-1.5 whitespace-nowrap">
              <TableActionButton
                icon={Eye}
                tone="default"
                title="Xem chi tiết"
                onClick={() => openDetail(promo)}
              />
              <TableActionButton
                icon={Pencil}
                tone="primary"
                title="Chỉnh sửa"
                disabled={promo.status === 'Expired'}
                onClick={() => openEdit(promo)}
              />
              <TableActionButton
                icon={Trash2}
                tone="danger"
                title={Number(promo.usage_count || promo.used_count || 0) > 0 ? 'Mã đã được sử dụng, không thể ngừng hoạt động' : 'Ngừng hoạt động'}
                disabled={Number(promo.usage_count || promo.used_count || 0) > 0}
                onClick={() => { setSelectedPromo(promo); setShowDeleteModal(true); }}
              />
            </div>,
          ])}
        />
      )}

      {/* Modals */}
      <PromoFormModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Tạo mã khuyến mãi mới"
        onSubmit={handleCreate}
        formData={formData}
        setFormData={setFormData}
        errors={formErrors}
        setErrors={setFormErrors}
        events={eligibleEvents}
      />

      <PromoFormModal
        open={showEditModal}
        onClose={() => setShowEditModal(false)}
        title="Chỉnh sửa mã khuyến mãi"
        onSubmit={handleEdit}
        formData={formData}
        setFormData={setFormData}
        errors={formErrors}
        setErrors={setFormErrors}
        events={events}
        isEdit
        currentUsage={selectedPromo?.usage_percentage}
        originalStartTime={originalEditStartTime}
      />

      <PromoDetailModal
        open={showDetailModal}
        onClose={() => setShowDetailModal(false)}
        promo={selectedPromo}
        events={events}
      />

      <Modal
        open={showDeleteModal}
        title="Xác nhận ngừng hoạt động"
        onClose={() => setShowDeleteModal(false)}
        footer={
          <>
            <button className="org-btn-secondary px-6" onClick={() => setShowDeleteModal(false)}>Hủy</button>
            <button className="inline-flex items-center justify-center gap-2 rounded-full bg-error px-6 py-2.5 text-sm font-bold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60" onClick={handleDelete}>Ngừng hoạt động</button>
          </>
        }
      >
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <div className="bg-error/10 p-3 rounded-full">
            <AlertCircle className="size-8 text-error" />
          </div>
          <div>
            <h4 className="font-bold text-lg text-content">Bạn có chắc chắn?</h4>
            <p className="text-sm text-subtle mt-2">
              Thao tác này sẽ ngừng hoạt động mã khuyến mãi <strong>{selectedPromo?.code}</strong>.
              Người dùng sẽ không thể sử dụng mã này nữa, nhưng các bản ghi hiện có vẫn được giữ lại.
            </p>
          </div>
        </div>
      </Modal>
    </OrganizerPage>
  )
}

function Usage({ used, limit, percent }) {
  if (limit === null || limit === undefined || limit === 0) {
    return <span className="text-sm font-medium text-slate-300 whitespace-nowrap">Không giới hạn</span>
  }

  return (
    <div className="w-28">
      <div className="mb-1 flex justify-between text-xs font-bold font-display tracking-tight">
        <span className="text-white">{used} / {limit}</span>
        <span className="text-cyan-400">{percent}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-panel-soft overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${percent > 90 ? 'bg-error' : 'bg-primary'}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function StatusBadge({ status }) {
  return (
    <span className="inline-flex items-center">
      <Badge tone={getStatusTone(status)}>{getStatusLabel(status)}</Badge>
    </span>
  )
}

function FormattedMoneyInput({ value, onChangeDigits, className, placeholder = '0', required = false }) {
  const formattedValue = formatDotNumber(value)

  const handleChange = (e) => {
    const inputEl = e.target
    const rawInput = inputEl.value
    const cursorPos = inputEl.selectionStart ?? rawInput.length
    const digitsBeforeCursor = rawInput.slice(0, cursorPos).replace(/\D/g, '').length
    const nextDigits = parseDotNumberInput(rawInput)

    onChangeDigits(nextDigits)

    const nextFormatted = formatDotNumber(nextDigits)
    window.requestAnimationFrame(() => {
      if (document.activeElement !== inputEl) return
      let count = 0
      let nextPos = nextFormatted.length
      for (let i = 0; i < nextFormatted.length; i += 1) {
        if (count >= digitsBeforeCursor) {
          nextPos = i
          break
        }
        if (/\d/.test(nextFormatted[i])) count += 1
      }
      inputEl.setSelectionRange(nextPos, nextPos)
    })
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      className={className}
      placeholder={placeholder}
      value={formattedValue}
      onChange={handleChange}
      required={required}
    />
  )
}

function PromoFormModal({ open, onClose, title, onSubmit, formData, setFormData, errors = {}, setErrors, events, isEdit, currentUsage, originalStartTime = '' }) {
  const [eventSearch, setEventSearch] = useState('')
  const fieldClass = 'mt-1.5 h-11 w-full rounded-lg border border-white/15 bg-[#0d172e] px-3 text-sm text-white font-medium outline-none transition focus:border-tertiary focus:ring-2 focus:ring-tertiary/15 placeholder:text-slate-400 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-slate-400'
  const errorFieldClass = 'border-error bg-error/5 ring-1 ring-error/20 text-white'
  const currentMinDateTime = open ? toLocalDateTimeInputValue(getCurrentMinuteStart()) : ''
  const startInputMin = !isEdit || (originalStartTime && originalStartTime >= currentMinDateTime)
    ? currentMinDateTime
    : undefined
  const endInputMin = formData.start_time || (!isEdit ? currentMinDateTime : undefined)

  const handleDateTimeChange = (field, e) => {
    const nextValue = e.target.value
    const hasBadInput = Boolean(e.target.validity?.badInput)
    const nextFormData = { ...formData, [field]: nextValue }
    setFormData(nextFormData)

    if (typeof setErrors !== 'function') return

    const nextTimeErrors = validatePromoTimeFields({
      start_time: nextFormData.start_time,
      end_time: nextFormData.end_time,
      isEdit,
      originalStartTime,
      requireBoth: false,
    })

    if (hasBadInput && !nextValue) {
      nextTimeErrors[field] =
        field === 'start_time'
          ? 'Thời gian bắt đầu không hợp lệ'
          : 'Thời gian kết thúc không hợp lệ'
    }

    setErrors((prev) => {
      const updated = { ...prev }
      if (nextTimeErrors.start_time) {
        updated.start_time = nextTimeErrors.start_time
      } else {
        delete updated.start_time
      }
      if (nextTimeErrors.end_time) {
        updated.end_time = nextTimeErrors.end_time
      } else {
        delete updated.end_time
      }
      return updated
    })
  }

  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEventSearch('')
    }
  }, [open])

  const eligibleEvents = useMemo(
    () => (events || []).filter(isEligiblePromoEvent),
    [events],
  )

  const selectedEventIds = useMemo(
    () => (Array.isArray(formData.eventIds) ? formData.eventIds.filter(Boolean).map(String) : []),
    [formData.eventIds],
  )

  const selectedEventIdSet = useMemo(
    () => new Set(selectedEventIds),
    [selectedEventIds],
  )

  const eventLabelById = useMemo(() => {
    const map = new Map()
    ;(events || []).forEach((ev) => {
      const id = String(ev.id || ev._id || '')
      if (id) {
        map.set(id, ev.title || ev.name || ev.eventName || 'Sự kiện chưa đặt tên')
      }
    })
    return map
  }, [events])

  const filteredEvents = useMemo(() => {
    const q = normalizeSearchText(eventSearch)
    if (!q) return eligibleEvents
    return eligibleEvents.filter((ev) =>
      normalizeSearchText(ev.title || ev.name || ev.eventName || '').includes(q),
    )
  }, [eligibleEvents, eventSearch])

  const clearEventSelectionError = () => {
    if (errors?.eventIds && typeof setErrors === 'function') {
      setErrors((prev) => {
        if (!prev?.eventIds) return prev
        const next = { ...prev }
        delete next.eventIds
        return next
      })
    }
  }

  const handleScopeChange = (applyAll) => {
    setFormData((prev) => ({
      ...prev,
      applyToAllEvents: applyAll,
    }))
    if (applyAll) {
      clearEventSelectionError()
    }
  }

  const toggleEventSelection = (rawId) => {
    const targetId = String(rawId)
    const exists = selectedEventIdSet.has(targetId)
    const nextIds = exists
      ? selectedEventIds.filter((id) => id !== targetId)
      : [...selectedEventIds, targetId]

    setFormData((prev) => ({
      ...prev,
      applyToAllEvents: false,
      eventIds: nextIds,
    }))
    if (nextIds.length > 0) {
      clearEventSelectionError()
    }
  }

  return (
    <Modal open={open} title={title} onClose={onClose} maxWidth="max-w-3xl" bodyClassName="gold-scrollbar"
      footer={
        <>
          <button className="org-btn-secondary" onClick={onClose}>Hủy</button>
          <button className="org-btn-primary" onClick={onSubmit}>{isEdit ? 'Lưu thay đổi' : 'Tạo mã khuyến mãi'}</button>
        </>
      }
    >
      <form className="space-y-6" onSubmit={onSubmit}>
        {isEdit && currentUsage !== null && (
          <>
            <div>
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Hiệu quả sử dụng hiện tại</p>
                <span className="text-sm font-extrabold text-white [html.light_&]:text-[#0D1B2A]">{currentUsage}%</span>
              </div>
              <div className="mt-2 flex items-center gap-4">
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-slate-200">
                  <div className="h-full rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A]" style={{ width: `${currentUsage}%` }} />
                </div>
              </div>
              <p className="mt-2 text-xs text-slate-300 [html.light_&]:text-slate-600">Hãy cẩn thận khi giảm giới hạn sử dụng xuống thấp hơn số lượt đã dùng hiện tại.</p>
            </div>
            <div className="border-t border-white/10 [html.light_&]:border-slate-200" />
          </>
        )}

        {/* Phần 1: Mã khuyến mãi & Sự kiện áp dụng */}
        <div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Mã khuyến mãi</span>
              <input
                type="text"
                className={`${fieldClass} font-extrabold uppercase tracking-widest ${errors.code ? errorFieldClass : ''}`}
                placeholder="VD: SUMMER50"
                value={formData.code}
                onChange={(e) => {
                  const nextCode = e.target.value.toUpperCase()
                  setFormData({ ...formData, code: nextCode })
                  if (typeof setErrors === 'function') {
                    const invalidChars = nextCode && !PROMO_CODE_ALPHANUMERIC_RE.test(nextCode)
                    setErrors((prev) => {
                      if (invalidChars) {
                        return { ...prev, code: 'Mã khuyến mãi phải viết liền, chỉ gồm chữ và số (không dấu cách, không ký tự đặc biệt)' }
                      }
                      if (!prev?.code) return prev
                      const next = { ...prev }
                      delete next.code
                      return next
                    })
                  }
                }}
                required
              />
              {errors.code && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.code}</p>}
            </label>

            <div className="min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Sự kiện áp dụng</span>
              <div className="mt-1.5 flex flex-wrap items-center gap-6" role="radiogroup" aria-label="Sự kiện áp dụng">
                <label className={`flex h-11 items-center gap-2.5 text-sm font-bold transition cursor-pointer ${formData.applyToAllEvents
                  ? 'text-white [html.light_&]:text-[#0D1B2A]'
                  : 'text-slate-300 hover:text-white [html.light_&]:text-slate-600 [html.light_&]:hover:text-[#0D1B2A]'
                  }`}>
                  <input
                    type="radio"
                    name="promo-apply-scope"
                    className="size-4 shrink-0 accent-[#C99A47] cursor-pointer"
                    checked={Boolean(formData.applyToAllEvents)}
                    onChange={() => handleScopeChange(true)}
                  />
                  <span className="truncate">Tất cả sự kiện</span>
                </label>

                <label className={`flex h-11 items-center gap-2.5 text-sm font-bold transition cursor-pointer ${!formData.applyToAllEvents
                  ? 'text-white [html.light_&]:text-[#0D1B2A]'
                  : 'text-slate-300 hover:text-white [html.light_&]:text-slate-600 [html.light_&]:hover:text-[#0D1B2A]'
                  }`}>
                  <input
                    type="radio"
                    name="promo-apply-scope"
                    className="size-4 shrink-0 accent-[#C99A47] cursor-pointer"
                    checked={!formData.applyToAllEvents}
                    onChange={() => handleScopeChange(false)}
                  />
                  <span className="truncate">Sự kiện cụ thể</span>
                </label>
              </div>
            </div>

            {!formData.applyToAllEvents && (
              <div className="min-w-0 md:col-span-2">
                <div className={`rounded-xl border bg-[#0d172e] p-3.5 transition [html.light_&]:bg-slate-50 ${errors.eventIds
                  ? 'border-error ring-1 ring-error/25'
                  : 'border-white/15 [html.light_&]:border-slate-300'
                  }`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-300 [html.light_&]:text-slate-700">
                      Đã chọn {selectedEventIds.length} sự kiện
                    </span>
                    {selectedEventIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormData((prev) => ({ ...prev, eventIds: [] }))}
                        className="text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer [html.light_&]:text-slate-500 [html.light_&]:hover:text-slate-900"
                      >
                        Bỏ chọn tất cả
                      </button>
                    )}
                  </div>

                  {selectedEventIds.length > 0 && (
                    <div className="mb-3 flex flex-wrap gap-1.5">
                      {selectedEventIds.map((id) => {
                        const label = eventLabelById.get(id) || `Sự kiện #${id.slice(0, 8)}`
                        return (
                          <span
                            key={id}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#C99A47]/45 bg-[#C99A47]/15 px-2.5 py-1 text-xs font-semibold text-[#E6C17A] [html.light_&]:border-amber-400 [html.light_&]:bg-amber-100 [html.light_&]:text-amber-900"
                          >
                            <span className="truncate max-w-[220px]">{label}</span>
                            <button
                              type="button"
                              onClick={() => toggleEventSelection(id)}
                              className="shrink-0 rounded-full p-0.5 hover:bg-white/10 transition cursor-pointer"
                              aria-label={`Bỏ chọn ${label}`}
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                        )
                      })}
                    </div>
                  )}

                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-slate-400" />
                    <input
                      type="text"
                      className="h-10 w-full rounded-full border border-white/15 bg-[#091224] pl-10 pr-4 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-[#C99A47] [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]"
                      placeholder="Tìm kiếm sự kiện theo tên..."
                      value={eventSearch}
                      onChange={(e) => setEventSearch(e.target.value)}
                    />
                  </div>

                  {filteredEvents.length > 0 ? (
                    <div className="gold-scrollbar mt-2.5 max-h-44 overflow-y-auto divide-y divide-white/5 rounded-lg border border-white/10 bg-[#091224]/60 [html.light_&]:border-slate-200 [html.light_&]:bg-white [html.light_&]:divide-slate-100">
                      {filteredEvents.map((ev) => {
                        const evId = String(ev.id || ev._id || '')
                        const evName = ev.title || ev.name || ev.eventName || 'Sự kiện chưa đặt tên'
                        const isChecked = selectedEventIdSet.has(evId)
                        return (
                          <button
                            key={evId}
                            type="button"
                            onClick={() => toggleEventSelection(evId)}
                            className={`flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition cursor-pointer ${isChecked
                              ? 'bg-[#C99A47]/10 text-white font-semibold [html.light_&]:bg-amber-50 [html.light_&]:text-[#0D1B2A]'
                              : 'text-slate-300 hover:bg-white/5 [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-50'
                              }`}
                          >
                            <span className="truncate">{evName}</span>
                            <span
                              className={`grid size-4.5 shrink-0 place-items-center rounded border transition ${isChecked
                                ? 'border-[#C99A47] bg-[#C99A47] text-[#0D1B2A]'
                                : 'border-white/25 bg-transparent [html.light_&]:border-slate-300'
                                }`}
                            >
                              {isChecked && <Check className="size-3 stroke-[3]" />}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="mt-3 text-center text-xs italic text-slate-400">
                      {eligibleEvents.length === 0
                        ? 'Chưa có sự kiện nào đủ điều kiện áp dụng.'
                        : 'Không tìm thấy sự kiện phù hợp.'}
                    </p>
                  )}
                </div>
                {errors.eventIds && (
                  <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">
                    {errors.eventIds}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Dấu gạch ngang ngăn cách */}
        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* Phần 2: Loại giảm giá, Giá trị giảm, Giảm tối đa (Bằng nhau trên 1 hàng) */}
        <div>
          <div className={`grid grid-cols-1 gap-4 ${formData.discount_type === 'PERCENTAGE' ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
            <label className="block min-w-0">
              <span className="text-sm font-bold text-white uppercase font-display tracking-tight [html.light_&]:text-[#0D1B2A]">Loại giảm giá</span>
              <select
                className={fieldClass}
                value={formData.discount_type}
                onChange={(e) => setFormData({
                  ...formData,
                  discount_type: e.target.value,
                  max_discount: e.target.value === 'PERCENTAGE' ? formData.max_discount : '',
                })}
              >
                <option value="PERCENTAGE" className="bg-[#0b1329] text-white [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]">Phần trăm (%)</option>
                <option value="FIXED" className="bg-[#0b1329] text-white [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]">Số tiền cố định (VND)</option>
              </select>
            </label>

            <label className="block min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Giá trị giảm</span>
              <div className="relative mt-1.5">
                {formData.discount_type === 'FIXED' ? (
                  <FormattedMoneyInput
                    className={`h-11 w-full rounded-lg border border-white/15 bg-[#0d172e] pl-3 pr-12 text-sm text-white font-extrabold outline-none transition focus:border-tertiary focus:ring-2 focus:ring-tertiary/15 placeholder:text-slate-400 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] ${errors.discount_value ? errorFieldClass : ''}`}
                    placeholder="0"
                    value={formData.discount_value}
                    onChangeDigits={(digits) => setFormData({ ...formData, discount_value: digits })}
                    required
                  />
                ) : (
                  <input
                    type="number"
                    className={`h-11 w-full rounded-lg border border-white/15 bg-[#0d172e] pl-3 pr-9 text-sm text-white font-extrabold outline-none transition focus:border-tertiary focus:ring-2 focus:ring-tertiary/15 placeholder:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] ${errors.discount_value ? errorFieldClass : ''}`}
                    placeholder="0"
                    value={formData.discount_value}
                    onChange={(e) => setFormData({ ...formData, discount_value: e.target.value })}
                    required
                  />
                )}
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 [html.light_&]:text-slate-600">
                  {formData.discount_type === 'PERCENTAGE' ? <Percent className="size-4" /> : 'VND'}
                </span>
              </div>
              {errors.discount_value && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.discount_value}</p>}
            </label>

            {formData.discount_type === 'PERCENTAGE' && (
              <label className="block min-w-0">
                <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Giảm tối đa</span>
                <div className="relative mt-1.5">
                  <FormattedMoneyInput
                    className={`h-11 w-full rounded-lg border border-white/15 bg-[#0d172e] pl-3 pr-12 text-sm text-white font-extrabold outline-none transition focus:border-tertiary focus:ring-2 focus:ring-tertiary/15 placeholder:text-slate-400 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] ${errors.max_discount ? errorFieldClass : ''}`}
                    placeholder="0"
                    value={formData.max_discount}
                    onChangeDigits={(digits) => setFormData({ ...formData, max_discount: digits })}
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 [html.light_&]:text-slate-600">
                    VND
                  </span>
                </div>
                {errors.max_discount && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.max_discount}</p>}
              </label>
            )}
          </div>
        </div>

        {/* Dấu gạch ngang ngăn cách */}
        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* Phần 3: Giới hạn lượt dùng, Đơn hàng tối thiểu, Thời gian bắt đầu & kết thúc */}
        <div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Giới hạn lượt dùng</span>
              <input
                type="number"
                className={`${fieldClass} ${errors.usage_limit ? errorFieldClass : ''}`}
                placeholder="Để trống nếu không giới hạn"
                value={formData.usage_limit}
                onChange={(e) => setFormData({ ...formData, usage_limit: e.target.value })}
              />
              {errors.usage_limit && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.usage_limit}</p>}
            </label>

            <label className="block min-w-0">
              <span className="text-sm font-bold text-white uppercase font-display tracking-tight [html.light_&]:text-[#0D1B2A]">Giá trị đơn hàng tối thiểu</span>
              <div className="relative mt-1.5">
                <FormattedMoneyInput
                  className="h-11 w-full rounded-lg border border-white/15 bg-[#0d172e] pl-3 pr-12 text-sm text-white font-medium outline-none transition focus:border-tertiary focus:ring-2 focus:ring-tertiary/15 placeholder:text-slate-400 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A]"
                  placeholder="0"
                  value={formData.min_order_value}
                  onChangeDigits={(digits) => setFormData({ ...formData, min_order_value: digits })}
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 [html.light_&]:text-slate-600">
                  VND
                </span>
              </div>
            </label>

            <label className="block min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Thời gian bắt đầu</span>
              <input
                type="datetime-local"
                min={startInputMin}
                className={`${fieldClass} ${errors.start_time ? errorFieldClass : ''}`}
                value={formData.start_time}
                onChange={(e) => handleDateTimeChange('start_time', e)}
                required
              />
              {errors.start_time && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.start_time}</p>}
            </label>

            <label className="block min-w-0">
              <span className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">Thời gian kết thúc</span>
              <input
                type="datetime-local"
                min={endInputMin}
                className={`${fieldClass} ${errors.end_time ? errorFieldClass : ''}`}
                value={formData.end_time}
                onChange={(e) => handleDateTimeChange('end_time', e)}
                required
              />
              {errors.end_time && <p className="mt-1 text-xs font-medium text-error animate-in fade-in slide-in-from-top-1">{errors.end_time}</p>}
            </label>
          </div>
        </div>

        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* Phần 4: Hiển thị trong danh sách voucher của khách hàng */}
        <div>
          <label className="flex items-start justify-between gap-4 cursor-pointer text-white [html.light_&]:text-[#0D1B2A]">
            <div className="space-y-1">
              <div className="text-sm font-bold uppercase font-display tracking-tight text-white [html.light_&]:text-[#0D1B2A]">
                ẨN KHỎI DANH SÁCH VOUCHER
              </div>
              <p className="text-sm font-normal text-slate-300 [html.light_&]:text-slate-600">
                Khi bật, mã khuyến mãi sẽ không hiển thị trong danh sách voucher có sẵn khi khách hàng đặt vé. Khách hàng cần nhập mã thủ công để sử dụng.
              </p>
            </div>
            <input
              type="checkbox"
              className="mt-0.5 size-4.5 shrink-0 rounded accent-[#C99A47] cursor-pointer"
              checked={Boolean(formData.is_hidden)}
              onChange={(e) => setFormData({ ...formData, is_hidden: e.target.checked })}
            />
          </label>
        </div>
      </form>
    </Modal>
  )
}

function PromoDetailModal({ open, onClose, promo, events = [] }) {
  if (!promo) return null

  const discountValue = parseFloat(promo.discount_value).toLocaleString('vi-VN')
  const discountTypeLabel = promo.discount_type === 'PERCENTAGE' ? 'Giảm theo phần trăm (%)' : 'Giảm số tiền cố định (VND)'
  const discountDisplay = promo.discount_type === 'PERCENTAGE' ? `Giảm ${discountValue}%` : `Giảm ${formatVnd(promo.discount_value)}`
  const maxDiscountDisplay = promo.discount_type === 'PERCENTAGE' && promo.max_discount ? formatVnd(promo.max_discount) : 'Không giới hạn'
  const offerSummary = promo.discount_type === 'PERCENTAGE' ? `${discountDisplay} (tối đa ${maxDiscountDisplay})` : discountDisplay
  const minOrderDisplay = Number(promo.min_order_value) > 0 ? formatVnd(promo.min_order_value) : 'Không yêu cầu'
  const hasLimit = Boolean(promo.usage_limit && Number(promo.usage_limit) > 0)
  const usedCount = Number(promo.used_count || promo.usage_count || 0)
  const usageLimit = hasLimit ? Number(promo.usage_limit).toLocaleString('vi-VN') : 'Không giới hạn'
  const remainingUsage = hasLimit ? Number(promo.remaining_usage ?? Math.max(0, Number(promo.usage_limit) - usedCount)).toLocaleString('vi-VN') : 'Không giới hạn'
  const usagePercentage = Math.min(100, Math.max(0, Number(promo.usage_percentage || 0)))

  const eventTitleMap = new Map(
    (events || []).map((ev) => [String(ev.id || ev._id || ''), ev.title || ev.name || ev.eventName]),
  )
  const promoEventIds = (
    Array.isArray(promo.eventIds)
      ? promo.eventIds
      : Array.isArray(promo.event_ids)
        ? promo.event_ids
        : promo.event_id
          ? [promo.event_id]
          : []
  ).filter(Boolean).map(String)
  const resolvedEventNames = promoEventIds
    .map((id) => eventTitleMap.get(id))
    .filter(Boolean)

  return (
    <Modal
      open={open}
      title={`Chi tiết mã khuyến mãi: ${promo.code}`}
      onClose={onClose}
      maxWidth="max-w-2xl"
      bodyClassName="gold-scrollbar"
    >
      <div className="space-y-6">
        {/* 1. Mã khuyến mãi & Trạng thái */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
              Mã khuyến mãi
            </p>
            <p className="mt-1 font-mono text-3xl font-extrabold tracking-widest text-[#E6C17A] [html.light_&]:text-[#C99A47]">
              {promo.code}
            </p>
          </div>
          <StatusBadge status={promo.status} />
        </div>

        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* 2. Thông tin ưu đãi & Phạm vi áp dụng (từ trên xuống) */}
        <dl className="divide-y divide-white/10 text-sm [html.light_&]:divide-slate-200">
          <PromoDetailRow label="Loại giảm giá" value={discountTypeLabel} />
          <PromoDetailRow
            label="Giá trị ưu đãi"
            value={<span className="font-bold text-[#E6C17A] [html.light_&]:text-[#B4822B]">{offerSummary}</span>}
          />
          <PromoDetailRow label="Đơn hàng tối thiểu" value={minOrderDisplay} />
          <PromoDetailRow
            label="Sự kiện áp dụng"
            value={
              promo.applyToAllEvents ? (
                'Tất cả sự kiện của nhà tổ chức'
              ) : resolvedEventNames.length > 0 ? (
                <ul className="space-y-1 sm:text-right">
                  {resolvedEventNames.map((name, idx) => (
                    <li key={`${name}-${idx}`} className="font-semibold">
                      {name}
                    </li>
                  ))}
                </ul>
              ) : (
                promo.event_name || 'Sự kiện đã chọn'
              )
            }
          />
          <PromoDetailRow
            label="Hiển thị với khách hàng"
            value={promo.is_hidden ? 'Ẩn khỏi danh sách voucher (chỉ nhập mã thủ công)' : 'Hiển thị trong danh sách voucher'}
          />
        </dl>

        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* 3. Hiệu quả sử dụng */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
              Hiệu quả sử dụng
            </p>
            <span className="text-sm font-bold text-[#E6C17A] [html.light_&]:text-[#B4822B]">
              {hasLimit ? `${usedCount.toLocaleString('vi-VN')} / ${usageLimit} (${usagePercentage}%)` : `${usedCount.toLocaleString('vi-VN')} lượt (Không giới hạn)`}
            </span>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10 [html.light_&]:bg-slate-200">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] transition-all duration-500"
              style={{ width: `${hasLimit ? usagePercentage : 0}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-white [html.light_&]:text-[#0D1B2A]">
            <span>
              Đã dùng: <strong>{usedCount.toLocaleString('vi-VN')}</strong>
            </span>
            <span>
              Còn lại: <strong>{remainingUsage}</strong>
            </span>
            <span>
              Giới hạn: <strong>{usageLimit}</strong>
            </span>
          </div>
        </div>

        <div className="border-t border-white/10 [html.light_&]:border-slate-200" />

        {/* 4. Thời gian áp dụng & Lịch sử */}
        <dl className="divide-y divide-white/10 text-sm [html.light_&]:divide-slate-200">
          <PromoDetailRow
            label="Thời gian áp dụng"
            value={
              <div className="space-y-0.5">
                <div>Từ {formatPromoDateTime(promo.start_time)}</div>
                <div>Đến {formatPromoDateTime(promo.end_time)}</div>
              </div>
            }
          />
          <PromoDetailRow label="Ngày tạo" value={formatPromoDateTime(promo.created_at || new Date())} />
          <PromoDetailRow label="Cập nhật lần cuối" value={formatPromoDateTime(promo.updated_at || new Date())} />
        </dl>
      </div>
    </Modal>
  )
}

function PromoDetailRow({ label, value }) {
  return (
    <div className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <dt className="shrink-0 text-xs font-bold uppercase tracking-wider text-white sm:w-48 sm:pt-0.5 [html.light_&]:text-[#0D1B2A]">
        {label}
      </dt>
      <dd className="min-w-0 flex-1 font-medium text-white sm:text-right [html.light_&]:text-[#0D1B2A]">
        {value}
      </dd>
    </div>
  )
}

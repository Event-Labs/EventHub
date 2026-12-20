import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  Calendar,
  MapPin,
  Ticket,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  X,
  ArrowRight,
  Building2,
  Layers,
  ShoppingBag,
  Tag,
} from 'lucide-react'
import {
  fetchOrganizerRescheduleContext,
  fetchOrganizerRescheduleRequests,
  checkSessionRescheduleCompatibility,
  submitOrganizerRescheduleRequest,
  reopenOrganizerRescheduledSales,
} from '@/services/rescheduling.js'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { useToast } from '@/providers/ToastProvider.jsx'
import { getApiMessage } from '@/lib/messages.js'

const REASON_OPTIONS = [
  { value: 'ORGANIZER_REASON', vi: 'Lý do từ Ban tổ chức', en: 'Organizer Reason' },
  { value: 'VENUE_INCIDENT', vi: 'Sự cố địa điểm', en: 'Venue Incident' },
  { value: 'WEATHER_FORCE_MAJEURE', vi: 'Thời tiết / Bất khả kháng', en: 'Weather / Force Majeure' },
  { value: 'REGULATORY_REQUEST', vi: 'Yêu cầu từ cơ quan quản lý', en: 'Regulatory Request' },
  { value: 'OTHER', vi: 'Lý do khác', en: 'Other' },
]

function toLocalDateInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function toLocalTimeInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function combineDateTimeIso(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null
  const dt = new Date(`${dateStr}T${timeStr}:00`)
  if (Number.isNaN(dt.getTime())) return null
  return dt.toISOString()
}

function formatDateTime(iso, isEnglish = false) {
  if (!iso) return '—'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))
}

function requestStatusBadge(status, isEnglish = false) {
  const map = {
    PENDING_REVIEW: {
      cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      vi: 'Chờ Admin duyệt',
      en: 'Pending Review',
    },
    AWAITING_CUSTOMER_RESPONSE: {
      cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      vi: 'Đang chờ khách phản hồi',
      en: 'Awaiting Customers',
    },
    PROCESSING_REFUNDS: {
      cls: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
      vi: 'Đang xử lý hoàn tiền',
      en: 'Processing Refunds',
    },
    COMPLETED: {
      cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      vi: 'Đã hoàn tất',
      en: 'Completed',
    },
    REJECTED: {
      cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      vi: 'Đã từ chối',
      en: 'Rejected',
    },
  }
  const cfg = map[status] || { cls: 'bg-white/10 text-slate-300 border-white/15', vi: status, en: status }
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${cfg.cls}`}>
      {isEnglish ? cfg.en : cfg.vi}
    </span>
  )
}

function formatSessionStatus(status, isEnglish = false) {
  const upper = String(status || 'UPCOMING').trim().toUpperCase()
  const map = {
    UPCOMING: { vi: 'Sắp diễn ra', en: 'Upcoming' },
    HAPPENING: { vi: 'Đang diễn ra', en: 'Happening' },
    ONGOING: { vi: 'Đang diễn ra', en: 'Ongoing' },
    IN_PROGRESS: { vi: 'Đang diễn ra', en: 'In Progress' },
    OPEN: { vi: 'Đang mở', en: 'Open' },
    ENDED: { vi: 'Đã kết thúc', en: 'Ended' },
    COMPLETED: { vi: 'Đã kết thúc', en: 'Completed' },
    PAST: { vi: 'Đã kết thúc', en: 'Ended' },
    CANCELLED: { vi: 'Đã hủy', en: 'Cancelled' },
    PAUSED: { vi: 'Tạm dừng', en: 'Paused' },
    POSTPONED: { vi: 'Đã dời lịch', en: 'Rescheduled' },
    DRAFT: { vi: 'Bản nháp', en: 'Draft' },
  }
  const entry = map[upper]
  if (!entry) return status || (isEnglish ? 'Upcoming' : 'Sắp diễn ra')
  return isEnglish ? entry.en : entry.vi
}

export function RescheduleEventModal({ event, onClose, onSuccess }) {
  const { isEnglish } = useLanguage()
  const toast = useToast()

  const [activeTab, setActiveTab] = useState('CREATE') // 'CREATE' | 'HISTORY'
  const [loadingContext, setLoadingContext] = useState(true)
  const [contextError, setContextError] = useState('')
  const [context, setContext] = useState(null)

  const [scope, setScope] = useState('ALL_SESSIONS') // 'ALL_SESSIONS' | 'SINGLE_SESSION' | 'MULTIPLE_SESSIONS'
  const [selectedSessionIds, setSelectedSessionIds] = useState([])
  const [sessionSchedules, setSessionSchedules] = useState({})
  const [compatBySession, setCompatBySession] = useState({})
  const [checkingCompatId, setCheckingCompatId] = useState(null)

  // Bulk schedule helper
  const [bulkShiftDays, setBulkShiftDays] = useState(7)
  const [bulkStartDate, setBulkStartDate] = useState('')
  const [bulkStartTime, setBulkStartTime] = useState('')

  const [reasonCode, setReasonCode] = useState('ORGANIZER_REASON')
  const [reasonNote, setReasonNote] = useState('')
  const [commitmentAccepted, setCommitmentAccepted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [requestsList, setRequestsList] = useState([])
  const [reopeningId, setReopeningId] = useState(null)

  const loadContextAndRequests = () => {
    if (!event?.id) return
    setLoadingContext(true)
    setContextError('')
    Promise.all([
      fetchOrganizerRescheduleContext(event.id),
      fetchOrganizerRescheduleRequests(event.id).catch(() => null),
    ])
      .then(([data, reqs]) => {
        setContext(data)
        if (Array.isArray(reqs)) {
          setRequestsList(reqs)
        } else if (Array.isArray(data?.history)) {
          setRequestsList(data.history)
        }
        const sessions = data?.sessions || []
        const eligible = sessions.filter((s) => s.eligible_for_reschedule)
        const initialIds = eligible.map((s) => String(s.id))
        setSelectedSessionIds(initialIds)

        const initSchedules = {}
        sessions.forEach((s) => {
          const oldStart = s.start_time ? new Date(s.start_time) : new Date()
          const oldEnd = s.end_time ? new Date(s.end_time) : new Date(oldStart.getTime() + 2 * 3600 * 1000)
          const durationMs = Math.max(30 * 60 * 1000, oldEnd.getTime() - oldStart.getTime())
          const suggestedStart = new Date(Math.max(Date.now() + 24 * 3600 * 1000, oldStart.getTime() + 7 * 24 * 3600 * 1000))
          const suggestedEnd = new Date(suggestedStart.getTime() + durationMs)

          initSchedules[String(s.id)] = {
            startDate: toLocalDateInput(suggestedStart),
            startTime: toLocalTimeInput(suggestedStart),
            endDate: toLocalDateInput(suggestedEnd),
            endTime: toLocalTimeInput(suggestedEnd),
            durationMs,
            venueMode: 'KEEP',
            newVenueId: s.venue_id || '',
            newSeatMapId: s.seat_map_id || '',
          }
        })
        setSessionSchedules(initSchedules)
        if (eligible.length === 0 && (data?.history || []).length > 0) {
          setActiveTab('HISTORY')
        }
      })
      .catch((err) => {
        setContextError(getApiMessage(err, isEnglish ? 'Failed to load reschedule details.' : 'Không thể tải thông tin dời lịch.'))
      })
      .finally(() => {
        setLoadingContext(false)
      })
  }

  useEffect(() => {
    loadContextAndRequests()
  }, [event?.id, isEnglish])

  const sessions = context?.sessions || []
  const eligibleSessions = useMemo(() => sessions.filter((s) => s.eligible_for_reschedule), [sessions])
  const venues = context?.venues || []
  const history = context?.history || []

  const handleScopeChange = (nextScope) => {
    setScope(nextScope)
    if (nextScope === 'ALL_SESSIONS') {
      setSelectedSessionIds(eligibleSessions.map((s) => String(s.id)))
    } else if (nextScope === 'SINGLE_SESSION') {
      setSelectedSessionIds(eligibleSessions[0] ? [String(eligibleSessions[0].id)] : [])
    } else {
      setSelectedSessionIds((prev) => (prev.length > 0 ? prev : eligibleSessions[0] ? [String(eligibleSessions[0].id)] : []))
    }
  }

  const toggleSessionSelection = (sessionId) => {
    const sid = String(sessionId)
    if (scope === 'SINGLE_SESSION') {
      setSelectedSessionIds([sid])
    } else if (scope === 'MULTIPLE_SESSIONS') {
      setSelectedSessionIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]))
    }
  }

  const updateSessionScheduleField = (sid, field, value) => {
    setSessionSchedules((prev) => {
      const cur = prev[sid] || {}
      const updated = { ...cur, [field]: value }
      // Preserve original duration automatically if start date/time changes unless organizer explicitly edits end
      if ((field === 'startDate' || field === 'startTime') && updated.startDate && updated.startTime && cur.durationMs) {
        const startDt = new Date(`${updated.startDate}T${updated.startTime}:00`)
        if (!Number.isNaN(startDt.getTime())) {
          const endDt = new Date(startDt.getTime() + cur.durationMs)
          updated.endDate = toLocalDateInput(endDt)
          updated.endTime = toLocalTimeInput(endDt)
        }
      }
      return { ...prev, [sid]: updated }
    })
  }

  const handleBulkShiftDays = () => {
    const shift = Number(bulkShiftDays || 0)
    if (!shift) return
    setSessionSchedules((prev) => {
      const next = { ...prev }
      selectedSessionIds.forEach((sid) => {
        const sess = sessions.find((s) => String(s.id) === sid)
        if (!sess) return
        const baseStart = new Date(sess.start_time)
        const baseEnd = new Date(sess.end_time)
        const newStart = new Date(baseStart.getTime() + shift * 24 * 3600 * 1000)
        const newEnd = new Date(baseEnd.getTime() + shift * 24 * 3600 * 1000)
        next[sid] = {
          ...(next[sid] || {}),
          startDate: toLocalDateInput(newStart),
          startTime: toLocalTimeInput(newStart),
          endDate: toLocalDateInput(newEnd),
          endTime: toLocalTimeInput(newEnd),
        }
      })
      return next
    })
    toast.success(isEnglish ? `Shifted ${selectedSessionIds.length} session(s) by ${shift} days.` : `Đã cộng ${shift} ngày cho ${selectedSessionIds.length} phiên đã chọn.`)
  }

  const handleBulkApplyFixedDate = () => {
    if (!bulkStartDate || !bulkStartTime) return
    const baseDt = new Date(`${bulkStartDate}T${bulkStartTime}:00`)
    if (Number.isNaN(baseDt.getTime())) return
    setSessionSchedules((prev) => {
      const next = { ...prev }
      selectedSessionIds.forEach((sid) => {
        const cur = next[sid] || {}
        const dur = cur.durationMs || 2 * 3600 * 1000
        const endDt = new Date(baseDt.getTime() + dur)
        next[sid] = {
          ...cur,
          startDate: toLocalDateInput(baseDt),
          startTime: toLocalTimeInput(baseDt),
          endDate: toLocalDateInput(endDt),
          endTime: toLocalTimeInput(endDt),
        }
      })
      return next
    })
    toast.success(isEnglish ? 'Applied common start time while preserving each session duration.' : 'Đã áp dụng lịch mới hàng loạt (giữ nguyên thời lượng từng phiên).')
  }

  const runCompatibilityCheck = async (sid, venueId, seatMapId) => {
    if (!venueId) return
    setCheckingCompatId(sid)
    try {
      const res = await checkSessionRescheduleCompatibility(event.id, sid, {
        new_venue_id: venueId,
        new_seat_map_id: seatMapId || null,
      })
      setCompatBySession((prev) => ({ ...prev, [sid]: res }))
    } catch (err) {
      setCompatBySession((prev) => ({
        ...prev,
        [sid]: {
          compatible: false,
          capacity_ok: false,
          reason: getApiMessage(err, 'Không thể kiểm tra tương thích địa điểm/sơ đồ ghế.'),
        },
      }))
    } finally {
      setCheckingCompatId(null)
    }
  }

  const selectedSessions = useMemo(
    () => sessions.filter((s) => selectedSessionIds.includes(String(s.id))),
    [sessions, selectedSessionIds],
  )

  const summaryStats = useMemo(() => {
    const affectedTickets = selectedSessions.reduce((sum, s) => sum + Number(s.sold_tickets_count || 0), 0)
    const validTickets = selectedSessions.reduce((sum, s) => sum + Number(s.valid_tickets_count || 0), 0)
    const uniqueCustomerKeys = new Set()
    let hasKeys = false
    selectedSessions.forEach((s) => {
      if (Array.isArray(s.customer_keys)) {
        hasKeys = true
        s.customer_keys.forEach((k) => {
          if (k) uniqueCustomerKeys.add(String(k))
        })
      }
    })
    const affectedCustomers = hasKeys
      ? uniqueCustomerKeys.size
      : selectedSessions.reduce((sum, s) => sum + Number(s.customers_count || 0), 0)
    const affectedOrders = selectedSessions.reduce((sum, s) => sum + Number(s.orders_count || 0), 0)
    return { affectedTickets, validTickets, affectedCustomers, affectedOrders }
  }, [selectedSessions])

  const scheduleErrors = useMemo(() => {
    const errs = {}
    const now = Date.now()
    selectedSessionIds.forEach((sid) => {
      const sc = sessionSchedules[sid]
      if (!sc) return
      const sIso = combineDateTimeIso(sc.startDate, sc.startTime)
      const eIso = combineDateTimeIso(sc.endDate, sc.endTime)
      if (!sIso || !eIso) {
        errs[sid] = isEnglish ? 'Please complete start and end date/time.' : 'Vui lòng nhập đầy đủ ngày giờ bắt đầu và kết thúc.'
      } else if (new Date(sIso).getTime() <= now) {
        errs[sid] = isEnglish ? 'New start time must be in the future.' : 'Thời gian bắt đầu mới phải lớn hơn hiện tại.'
      } else if (new Date(eIso).getTime() <= new Date(sIso).getTime()) {
        errs[sid] = isEnglish ? 'End time must be after start time.' : 'Thời gian kết thúc phải sau thời gian bắt đầu.'
      }
      const compat = compatBySession[sid]
      if (sc.venueMode === 'CHANGE' && compat && compat.capacity_ok === false) {
        errs[sid] = compat.reason || (isEnglish ? 'New venue capacity is insufficient.' : 'Sức chứa địa điểm mới không đủ.')
      }
    })
    return errs
  }, [selectedSessionIds, sessionSchedules, compatBySession, isEnglish])

  const isFormValid =
    Boolean(context?.event?.eligible_for_reschedule) &&
    selectedSessionIds.length > 0 &&
    Object.keys(scheduleErrors).length === 0 &&
    reasonNote.trim().length >= 20 &&
    commitmentAccepted &&
    !submitting

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!isFormValid) return
    setSubmitError('')
    setSubmitting(true)

    try {
      const session_changes = selectedSessionIds.map((sid) => {
        const sc = sessionSchedules[sid]
        return {
          session_id: sid,
          new_start_time: combineDateTimeIso(sc.startDate, sc.startTime),
          new_end_time: combineDateTimeIso(sc.endDate, sc.endTime),
          venue_change_mode: sc.venueMode || 'KEEP',
          new_venue_id: sc.venueMode === 'CHANGE' ? sc.newVenueId || null : null,
          new_seat_map_id: sc.venueMode === 'CHANGE' ? sc.newSeatMapId || null : null,
        }
      })

      await submitOrganizerRescheduleRequest(event.id, {
        scope,
        reason_code: reasonCode,
        reason_note: reasonNote.trim(),
        commitment_accepted: true,
        session_changes,
      })

      toast.success(
        isEnglish
          ? 'Rescheduling request submitted for Admin review!'
          : 'Đã gửi yêu cầu dời lịch sự kiện để Admin kiểm duyệt!',
      )
      if (onSuccess) onSuccess()
      onClose()
    } catch (err) {
      setSubmitError(getApiMessage(err, isEnglish ? 'Failed to submit rescheduling request.' : 'Không thể gửi yêu cầu dời lịch.'))
    } finally {
      setSubmitting(false)
    }
  }

  if (!event) return null

  const evInfo = context?.event || event

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={() => {
        if (!submitting) onClose()
      }}
    >
      <div
        className="flex max-h-[90vh] w-full min-w-0 max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0b1329] text-white shadow-2xl shadow-black/90 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Fixed Header */}
        <div className="shrink-0 border-b border-white/10 bg-[#111c3a] px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-xl sm:text-2xl font-black">
              {isEnglish ? 'Reschedule Event' : 'Dời lịch sự kiện'}
            </h3>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="grid size-8 shrink-0 place-items-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
              title={isEnglish ? 'Close' : 'Đóng'}
            >
              <X className="size-5" />
            </button>
          </div>

          {/* Sub-tabs: Create vs History (pinned in Header) */}
          <div className="mt-3.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('CREATE')}
              className={`inline-flex items-center rounded-full px-4 py-2 text-xs font-bold transition ${
                activeTab === 'CREATE'
                  ? 'bg-[#C99A47] text-[#0D1B2A]'
                  : 'border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 [html.light_&]:bg-white [html.light_&]:text-slate-700 [html.light_&]:border-slate-300'
              }`}
            >
              {isEnglish ? 'Submit Reschedule Request' : 'Tạo yêu cầu dời lịch'}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('HISTORY')}
              className={`inline-flex items-center rounded-full px-4 py-2 text-xs font-bold transition ${
                activeTab === 'HISTORY'
                  ? 'bg-[#C99A47] text-[#0D1B2A]'
                  : 'border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 [html.light_&]:bg-white [html.light_&]:text-slate-700 [html.light_&]:border-slate-300'
              }`}
            >
              {isEnglish ? `History (${history.length})` : `Lịch sử dời lịch (${history.length})`}
            </button>
          </div>
        </div>

        {loadingContext ? (
          <>
            <div className="flex-1 overflow-y-auto px-6 py-16 text-center">
              <RefreshCw className="mx-auto mb-3 size-6 animate-spin text-[#E6C17A]" />
              <p className="text-sm text-slate-300 [html.light_&]:text-slate-600">
                {isEnglish ? 'Loading sessions and impact data...' : 'Đang tải danh sách phiên và dữ liệu ảnh hưởng...'}
              </p>
            </div>
            <div className="flex shrink-0 justify-end gap-3 border-t border-white/10 bg-[#111c3a]/70 px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/10 [html.light_&]:border-slate-300 [html.light_&]:text-slate-700"
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
            </div>
          </>
        ) : contextError ? (
          <>
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
                {contextError}
              </div>
            </div>
            <div className="flex shrink-0 justify-end gap-3 border-t border-white/10 bg-[#111c3a]/70 px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/10 [html.light_&]:border-slate-300 [html.light_&]:text-slate-700"
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
            </div>
          </>
        ) : activeTab === 'HISTORY' ? (
          <>
            <div className="flex-1 overflow-y-auto px-6 py-6 divide-y divide-white/15 [html.light_&]:divide-slate-200">
            {history.length === 0 ? (
              <p className="py-12 text-center text-base italic text-white/70 [html.light_&]:text-slate-500">
                {isEnglish ? 'No rescheduling requests recorded for this event.' : 'Sự kiện chưa có yêu cầu dời lịch nào.'}
              </p>
            ) : (
              history.map((req) => {
                const enriched = requestsList.find((r) => String(r.id) === String(req.id)) || req
                const stats = enriched.response_stats || {}
                const pendingOrders = Array.isArray(enriched.pending_orders) ? enriched.pending_orders : []
                const isApproved = ['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED'].includes(enriched.status)

                return (
                <div key={enriched.id} className="py-6 first:pt-0 last:pb-0 space-y-5 text-white [html.light_&]:text-[#0D1B2A]">
                  {/* Header meta */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {requestStatusBadge(enriched.status, isEnglish)}
                      {isApproved && (
                        <span className={`inline-flex items-center rounded-full border px-3 py-0.5 text-xs font-bold ${
                          enriched.sales_reopened
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 [html.light_&]:bg-emerald-50 [html.light_&]:text-emerald-700 [html.light_&]:border-emerald-300'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-700 [html.light_&]:border-amber-300'
                        }`}>
                          {enriched.sales_reopened
                            ? (isEnglish ? 'Sales Reopened' : 'Đã mở bán lại')
                            : (isEnglish ? 'Sales Locked' : 'Đang khóa bán')}
                        </span>
                      )}
                      <span className="text-sm font-semibold text-white/90 [html.light_&]:text-slate-700">
                        {enriched.scope === 'ALL_SESSIONS'
                          ? (isEnglish ? 'All Sessions' : 'Toàn bộ sự kiện')
                          : enriched.scope === 'SINGLE_SESSION'
                            ? (isEnglish ? 'Single Session' : 'Một phiên cụ thể')
                            : (isEnglish ? 'Multiple Sessions' : 'Nhiều phiên')}
                      </span>
                    </div>
                    <span className="text-sm text-white/75 [html.light_&]:text-slate-600">{formatDateTime(enriched.created_at, isEnglish)}</span>
                  </div>

                  {/* Reason */}
                  <div className="space-y-2">
                    <p className="text-base text-white leading-relaxed [html.light_&]:text-[#0D1B2A]">
                      <span className="mr-2 text-white/80 [html.light_&]:text-slate-500">•</span>
                      <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                        {isEnglish ? 'Reschedule reason:' : 'Lý do dời lịch:'}
                      </span>{' '}
                      {enriched.reason_note}
                    </p>
                    {enriched.admin_note && (
                      <p className="text-sm text-white/90 [html.light_&]:text-slate-700">
                        <span className="mr-2 text-white/80 [html.light_&]:text-slate-500">•</span>
                        <strong className="text-white [html.light_&]:text-[#0D1B2A]">{isEnglish ? 'Admin note:' : 'Phản hồi Admin:'}</strong>{' '}
                        {enriched.admin_note}
                      </p>
                    )}
                  </div>

                  {/* Phiên thay đổi (không bọc khung) */}
                  <div className="space-y-2 pt-1">
                    <h4 className="text-sm font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                      {isEnglish ? 'Affected Sessions' : 'Phiên thay đổi'}
                    </h4>
                    <div className="divide-y divide-white/10 [html.light_&]:divide-slate-200">
                      {(enriched.session_items || []).map((si) => (
                        <div key={si.id} className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3">
                          <span className="text-base font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                            {si.session_name || 'Phiên'}
                          </span>
                          <span className="text-sm text-white flex flex-wrap items-center gap-2 [html.light_&]:text-[#0D1B2A]">
                            <span className="text-white/75 [html.light_&]:text-slate-600">{formatDateTime(si.old_start_time, isEnglish)}</span>
                            <ArrowRight className="size-4 text-white/75 [html.light_&]:text-slate-500" />
                            <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">{formatDateTime(si.new_start_time, isEnglish)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {isApproved && (
                    <>
                      {/* Phản hồi khách hàng */}
                      <div className="space-y-4">
                        {enriched.can_reopen_sales && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={reopeningId === enriched.id}
                              onClick={async () => {
                                setReopeningId(enriched.id)
                                try {
                                  await reopenOrganizerRescheduledSales(event.id, enriched.id, {})
                                  toast.success(isEnglish ? 'Sales reopened for rescheduled sessions.' : 'Đã đồng bộ tồn kho và mở bán lại thành công.')
                                  loadContextAndRequests()
                                  onSuccess?.()
                                } catch (err) {
                                  toast.error(getApiMessage(err, isEnglish ? 'Failed to reopen sales.' : 'Không thể mở bán lại lúc này.'))
                                } finally {
                                  setReopeningId(null)
                                }
                              }}
                              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2 text-sm font-bold text-[#0b1329] hover:bg-white/90 disabled:opacity-50 cursor-pointer [html.light_&]:bg-[#0D1B2A] [html.light_&]:text-white"
                            >
                              {reopeningId === enriched.id
                                ? (isEnglish ? 'Reopening...' : 'Đang mở bán lại...')
                                : (isEnglish ? 'Reopen Sales' : 'Mở bán lại các phiên này')}
                            </button>
                          </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                            <span className="text-xs sm:text-sm text-white/80 block [html.light_&]:text-slate-600">
                              {isEnglish ? 'Pending' : 'Chờ chọn'}
                            </span>
                            <strong className="mt-1 block text-2xl font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              {stats.pending ?? 0}
                            </strong>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                            <span className="text-xs sm:text-sm text-white/80 block [html.light_&]:text-slate-600">
                              {isEnglish ? 'Accepted' : 'Đồng ý lịch mới'}
                            </span>
                            <strong className="mt-1 block text-2xl font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              {stats.accepted ?? 0}
                            </strong>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                            <span className="text-xs sm:text-sm text-white/80 block [html.light_&]:text-slate-600">
                              {isEnglish ? 'Refunds' : 'Yêu cầu hoàn'}
                            </span>
                            <strong className="mt-1 block text-2xl font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              {stats.refund_requested ?? 0}
                            </strong>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-white">
                            <span className="text-xs sm:text-sm text-white/80 block [html.light_&]:text-slate-600">
                              {isEnglish ? 'Expired (Kept)' : 'Hết hạn (Bảo lưu)'}
                            </span>
                            <strong className="mt-1 block text-2xl font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              {stats.expired ?? 0}
                            </strong>
                          </div>
                        </div>
                      </div>

                      {/* Đơn hàng chưa xác nhận */}
                      <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5 space-y-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-sm font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">
                            {isEnglish ? `Unconfirmed Orders (${pendingOrders.length})` : `Đơn hàng chưa xác nhận (${pendingOrders.length})`}
                          </h4>
                        </div>
                        {pendingOrders.length === 0 ? (
                          <p className="text-sm text-white/75 [html.light_&]:text-slate-600">
                            {isEnglish ? 'No orders pending customer confirmation.' : 'Không còn đơn hàng nào đang chờ khách hàng xác nhận.'}
                          </p>
                        ) : (
                          <div className="divide-y divide-white/10 [html.light_&]:divide-slate-200">
                            {pendingOrders.map((po) => (
                              <div key={po.order_id || po.order_code} className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                                <div className="space-y-1.5">
                                  <p className="text-base font-bold text-white [html.light_&]:text-[#0D1B2A]">
                                    {po.order_code}
                                  </p>
                                  <ul className="space-y-1 text-sm text-white/90 [html.light_&]:text-slate-700">
                                    <li>
                                      <span className="mr-2 text-white/75 [html.light_&]:text-slate-500">•</span>
                                      {po.pending_ticket_count}{' '}
                                      {isEnglish
                                        ? 'ticket(s) pending confirm / refund choice'
                                        : 'vé chưa chọn xác nhận / hoàn tiền'}
                                    </li>
                                    <li>
                                      <span className="mr-2 text-white/75 [html.light_&]:text-slate-500">•</span>
                                      <span className="text-white/75 [html.light_&]:text-slate-500">
                                        {isEnglish ? 'Buyer:' : 'Người đặt:'}
                                      </span>{' '}
                                      {po.customer_name || (isEnglish ? 'Customer' : 'Khách hàng')}
                                    </li>
                                    {po.customer_email && (
                                      <li>
                                        <span className="mr-2 text-white/75 [html.light_&]:text-slate-500">•</span>
                                        <span className="text-white/75 [html.light_&]:text-slate-500">Email:</span>{' '}
                                        {po.customer_email}
                                      </li>
                                    )}
                                    {po.customer_phone && (
                                      <li>
                                        <span className="mr-2 text-white/75 [html.light_&]:text-slate-500">•</span>
                                        <span className="text-white/75 [html.light_&]:text-slate-500">
                                          {isEnglish ? 'Phone:' : 'Số điện thoại:'}
                                        </span>{' '}
                                        {po.customer_phone}
                                      </li>
                                    )}
                                    {Array.isArray(po.ticket_codes) && po.ticket_codes.length > 0 && (
                                      <li>
                                        <span className="mr-2 text-white/75 [html.light_&]:text-slate-500">•</span>
                                        <span className="text-white/75 [html.light_&]:text-slate-500">
                                          {isEnglish ? 'Tickets:' : 'Mã vé:'}
                                        </span>{' '}
                                        {po.ticket_codes.join(', ')}
                                      </li>
                                    )}
                                  </ul>
                                </div>
                                <div className="sm:text-right space-y-1 text-sm text-white/85 [html.light_&]:text-slate-600">
                                  {po.response_deadline && (
                                    <p>
                                      {isEnglish ? 'Deadline:' : 'Hạn phản hồi:'} {formatDateTime(po.response_deadline, isEnglish)}
                                    </p>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
                )
              })
            )}
            </div>
            <div className="flex shrink-0 justify-end gap-3 border-t border-white/10 bg-[#111c3a]/70 px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/10 [html.light_&]:border-slate-300 [html.light_&]:text-slate-700"
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-w-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {/* A. Thông tin Event */}
            <div className="flex flex-col sm:flex-row items-start gap-4">
              {(evInfo.banner_url || evInfo.thumbnail_url) && (
                <img
                  src={evInfo.banner_url || evInfo.thumbnail_url}
                  alt={evInfo.title}
                  className="h-28 w-44 rounded-lg object-cover shrink-0 border border-white/10"
                />
              )}
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-base font-bold truncate">{evInfo.title}</p>
                <div className="space-y-1 text-sm text-slate-300 [html.light_&]:text-slate-600">
                  <p className="flex items-center gap-2">
                    <Calendar className="size-4 shrink-0 text-[#E6C17A]" />
                    <span>
                      {isEnglish ? 'From ' : 'Từ '}
                      {formatDateTime(evInfo.start_time, isEnglish)}
                      {isEnglish ? ' to ' : ' đến '}
                      {formatDateTime(evInfo.end_time, isEnglish)}
                    </span>
                  </p>
                  <p className="flex items-center gap-2">
                    <Layers className="size-4 shrink-0 text-[#E6C17A]" />
                    <span>
                      {isEnglish ? 'Total sessions:' : 'Tổng số phiên:'}{' '}
                      <strong className="font-semibold">{evInfo.total_sessions ?? sessions.length}</strong>
                    </span>
                  </p>
                  <p className="flex items-center gap-2">
                    <Ticket className="size-4 shrink-0 text-[#E6C17A]" />
                    <span>
                      {isEnglish ? 'Tickets sold:' : 'Vé đã bán:'}{' '}
                      <strong className="font-semibold">{evInfo.total_sold_tickets || 0}</strong>
                    </span>
                  </p>
                  <p className="flex items-center gap-2">
                    <ShoppingBag className="size-4 shrink-0 text-[#E6C17A]" />
                    <span>
                      {isEnglish ? 'Paid orders:' : 'Đơn đã thanh toán:'}{' '}
                      <strong className="font-semibold">{evInfo.paid_orders_count || 0}</strong>
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {!evInfo.eligible_for_reschedule && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <span>
                  {isEnglish
                    ? 'This event currently has no eligible sessions for rescheduling (ended, cancelled, or all sessions already have active requests).'
                    : 'Sự kiện hiện không có phiên nào đủ điều kiện dời lịch (đã kết thúc, đã hủy, hoặc toàn bộ các phiên đang có yêu cầu chờ xử lý).'}
                </span>
              </div>
            )}

            {/* B. Chọn phạm vi dời lịch */}
            <div>
              <label className="block text-sm font-bold mb-2.5">
                {isEnglish ? '1. Select Rescheduling Scope' : '1. Chọn phạm vi dời lịch'} <span className="text-rose-400">*</span>
              </label>
              <div className="flex flex-wrap items-center gap-x-8 gap-y-2.5">
                {[
                  {
                    value: 'ALL_SESSIONS',
                    title: isEnglish ? 'Reschedule Entire Event' : 'Dời toàn bộ sự kiện',
                  },
                  {
                    value: 'SINGLE_SESSION',
                    title: isEnglish ? 'Reschedule Single Session' : 'Dời một phiên cụ thể',
                  },
                  {
                    value: 'MULTIPLE_SESSIONS',
                    title: isEnglish ? 'Reschedule Multiple Sessions' : 'Dời nhiều phiên',
                  },
                ].map((opt) => {
                  const active = scope === opt.value
                  return (
                    <label
                      key={opt.value}
                      className="inline-flex items-center gap-2 text-sm font-medium text-slate-300 transition hover:text-white cursor-pointer [html.light_&]:text-slate-600 [html.light_&]:hover:text-[#0D1B2A]"
                    >
                      <input
                        type="radio"
                        name="reschedule_scope"
                        checked={active}
                        onChange={() => handleScopeChange(opt.value)}
                        className="size-4 accent-[#C99A47] cursor-pointer"
                      />
                      <span>{opt.title}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            {/* C. Danh sách Session & Thiết lập lịch mới (D + E) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <label className="text-sm font-bold">
                  {isEnglish ? '2. Sessions & New Schedule Setup' : '2. Danh sách phiên & Thiết lập lịch mới'}
                </label>

                {/* Bulk schedule helper for multi/all sessions */}
                {selectedSessionIds.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2.5 text-sm">
                    <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                      {isEnglish ? 'Bulk shift:' : 'Dời nhanh:'}
                    </span>
                    <input
                      type="number"
                      min="1"
                      max="365"
                      value={bulkShiftDays}
                      onChange={(e) => setBulkShiftDays(e.target.value)}
                      className="h-9 w-20 rounded-lg border border-white/15 bg-[#121c38] px-3 text-sm text-white outline-none focus:border-[#C99A47] [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                    />
                    <button
                      type="button"
                      onClick={handleBulkShiftDays}
                      className="h-9 rounded-lg border border-[#C99A47]/40 bg-[#C99A47]/15 px-3.5 text-sm font-semibold text-[#E6C17A] transition hover:bg-[#C99A47]/25"
                    >
                      +{bulkShiftDays} {isEnglish ? 'days' : 'ngày'}
                    </button>
                    <span className="text-slate-500">|</span>
                    <input
                      type="date"
                      value={bulkStartDate}
                      onChange={(e) => setBulkStartDate(e.target.value)}
                      className="h-9 w-40 rounded-lg border border-white/15 bg-[#121c38] px-3 text-sm text-white outline-none focus:border-[#C99A47] [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                    />
                    <input
                      type="time"
                      value={bulkStartTime}
                      onChange={(e) => setBulkStartTime(e.target.value)}
                      className="h-9 w-[152px] rounded-lg border border-white/15 bg-[#121c38] px-3 text-sm text-white outline-none focus:border-[#C99A47] [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                    />
                    <button
                      type="button"
                      onClick={handleBulkApplyFixedDate}
                      className="h-9 rounded-lg border border-[#C99A47]/60 bg-[#C99A47]/10 px-3.5 text-sm font-semibold text-[#E6C17A] transition hover:bg-[#C99A47]/20 [html.light_&]:border-[#C99A47] [html.light_&]:bg-[#C99A47]/10 [html.light_&]:text-[#9c7224]"
                    >
                      {isEnglish ? 'Apply all' : 'Áp dụng hàng loạt'}
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                {sessions.map((s, idx) => {
                  const sid = String(s.id)
                  const isSelected = selectedSessionIds.includes(sid)
                  const sc = sessionSchedules[sid] || {}
                  const compat = compatBySession[sid]
                  const selectedVenue = venues.find((v) => String(v.id) === String(sc.newVenueId))
                  const venueSeatMaps = selectedVenue?.seat_maps || []

                  return (
                    <div
                      key={sid}
                      className={`rounded-xl border p-4 transition ${
                        !s.eligible_for_reschedule
                          ? 'border-white/5 bg-white/[0.02] opacity-65'
                          : isSelected
                            ? 'border-[#C99A47]/60 bg-[#121c38]'
                            : 'border-white/10 bg-[#121c38]/60 hover:border-white/25'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div
                          onClick={() => {
                            if (scope !== 'ALL_SESSIONS' && s.eligible_for_reschedule) {
                              toggleSessionSelection(sid)
                            }
                          }}
                          className={`flex items-start gap-3 flex-1 min-w-0 ${
                            scope !== 'ALL_SESSIONS' && s.eligible_for_reschedule ? 'cursor-pointer' : ''
                          }`}
                        >
                          {scope === 'SINGLE_SESSION' && (
                            <input
                              type="radio"
                              name="reschedule_single_session"
                              disabled={!s.eligible_for_reschedule}
                              checked={isSelected}
                              onChange={() => toggleSessionSelection(sid)}
                              onClick={(e) => e.stopPropagation()}
                              className="mt-1 size-4 shrink-0 accent-[#C99A47] cursor-pointer"
                            />
                          )}
                          {scope === 'MULTIPLE_SESSIONS' && (
                            <input
                              type="checkbox"
                              disabled={!s.eligible_for_reschedule}
                              checked={isSelected}
                              onChange={() => toggleSessionSelection(sid)}
                              onClick={(e) => e.stopPropagation()}
                              className="mt-1 size-4 shrink-0 accent-[#C99A47] cursor-pointer"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-sm">
                                {s.session_name || (isEnglish ? `Session ${idx + 1}` : `Phiên ${idx + 1}`)}
                              </span>
                              <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-semibold">
                                {formatSessionStatus(s.status, isEnglish)}
                              </span>
                              {!s.eligible_for_reschedule && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                                  <Lock className="size-3" /> {s.ineligible_reason}
                                </span>
                              )}
                            </div>

                            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs text-slate-300 [html.light_&]:text-slate-600">
                              <p className="flex items-center gap-2 min-w-0">
                                <Clock className="size-3.5 shrink-0 text-[#E6C17A]" />
                                <span className="truncate">
                                  {isEnglish ? 'From ' : 'Từ '}
                                  {formatDateTime(s.start_time, isEnglish)}
                                  {isEnglish ? ' to ' : ' đến '}
                                  {formatDateTime(s.end_time, isEnglish)}
                                </span>
                              </p>
                              <p className="flex items-center gap-2 min-w-0">
                                <MapPin className="size-3.5 shrink-0 text-[#E6C17A]" />
                                <span className="truncate">{s.venue_name || '—'}</span>
                              </p>
                              <p className="flex items-center gap-2 min-w-0">
                                <Ticket className="size-3.5 shrink-0 text-[#E6C17A]" />
                                <span>
                                  {isEnglish ? 'Sold:' : 'Đã bán:'} {s.sold_tickets_count} / {s.total_capacity}{' '}
                                  ({isEnglish ? 'Remaining:' : 'Còn lại:'} {s.remaining_tickets_count})
                                </span>
                              </p>
                              <p className="flex items-center gap-2 min-w-0">
                                <ShoppingBag className="size-3.5 shrink-0 text-[#E6C17A]" />
                                <span>
                                  {isEnglish ? 'Orders:' : 'Đơn hàng:'} {s.orders_count}
                                </span>
                              </p>
                              <p className="flex items-center gap-2 sm:col-span-2 min-w-0">
                                <Tag className="size-3.5 shrink-0 text-[#E6C17A]" />
                                <span>{(s.ticket_types || []).map((tt) => tt.name).join(', ') || '—'}</span>
                              </p>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* New schedule + Venue change controls for selected session */}
                      {isSelected && s.eligible_for_reschedule && (
                        <div className="mt-4 border-t border-white/10 pt-3.5 space-y-3.5">
                          {/* Venue Change Option grouped right above schedule controls */}
                          <div className="space-y-2.5">
                            <div className="flex flex-wrap items-center gap-3 text-xs">
                              <span className="font-semibold text-white flex items-center gap-1.5 [html.light_&]:text-[#0D1B2A]">
                                <Building2 className="size-3.5 text-[#E6C17A]" />
                                {isEnglish ? 'Venue:' : 'Địa điểm:'}
                              </span>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300 [html.light_&]:text-slate-600">
                                <input
                                  type="radio"
                                  name={`venue_mode_${sid}`}
                                  checked={(sc.venueMode || 'KEEP') === 'KEEP'}
                                  onChange={() => updateSessionScheduleField(sid, 'venueMode', 'KEEP')}
                                  className="accent-[#C99A47]"
                                />
                                {isEnglish ? 'Keep current venue' : 'Giữ nguyên địa điểm'}
                              </label>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300 [html.light_&]:text-slate-600">
                                <input
                                  type="radio"
                                  name={`venue_mode_${sid}`}
                                  checked={sc.venueMode === 'CHANGE'}
                                  onChange={() => {
                                    updateSessionScheduleField(sid, 'venueMode', 'CHANGE')
                                    runCompatibilityCheck(sid, sc.newVenueId || s.venue_id, sc.newSeatMapId)
                                  }}
                                  className="accent-[#C99A47]"
                                />
                                {isEnglish ? 'Change venue' : 'Thay đổi địa điểm'}
                              </label>
                              <Link
                                to="/organizer/venues"
                                target="_blank"
                                className="text-xs text-[#E6C17A] underline hover:brightness-110"
                              >
                                {isEnglish ? 'Manage venues' : 'Quản lý địa điểm'}
                              </Link>
                            </div>

                            {sc.venueMode === 'CHANGE' && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-lg border border-white/10 bg-[#0b1329] p-3">
                                <div>
                                  <label className="block text-xs font-semibold text-white mb-1 [html.light_&]:text-[#0D1B2A]">
                                    {isEnglish ? 'Select New Venue' : 'Chọn địa điểm mới'}
                                  </label>
                                  <select
                                    value={sc.newVenueId || ''}
                                    onChange={(e) => {
                                      const nextVenueId = e.target.value
                                      const nextVenue = venues.find((v) => String(v.id) === String(nextVenueId))
                                      const defaultSmId = nextVenue?.seat_maps?.[0]?.id || ''
                                      updateSessionScheduleField(sid, 'newVenueId', nextVenueId)
                                      updateSessionScheduleField(sid, 'newSeatMapId', defaultSmId)
                                      runCompatibilityCheck(sid, nextVenueId, defaultSmId)
                                    }}
                                    className="w-full rounded-lg border border-white/15 bg-[#121c38] px-2.5 py-1.5 text-xs text-white"
                                  >
                                    <option value="">{isEnglish ? '-- Select venue --' : '-- Chọn địa điểm --'}</option>
                                    {venues.map((v) => (
                                      <option key={v.id} value={v.id}>
                                        {v.name} {v.city ? `(${v.city})` : ''}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-xs font-semibold text-white mb-1 [html.light_&]:text-[#0D1B2A]">
                                    {isEnglish ? 'Seat Map at New Venue (if seated)' : 'Sơ đồ ghế tại địa điểm mới (nếu có)'}
                                  </label>
                                  <select
                                    value={sc.newSeatMapId || ''}
                                    onChange={(e) => {
                                      const nextSmId = e.target.value
                                      updateSessionScheduleField(sid, 'newSeatMapId', nextSmId)
                                      runCompatibilityCheck(sid, sc.newVenueId, nextSmId)
                                    }}
                                    className="w-full rounded-lg border border-white/15 bg-[#121c38] px-2.5 py-1.5 text-xs text-white"
                                  >
                                    <option value="">{isEnglish ? 'None / General Admission' : 'Không dùng sơ đồ ghế (GA)'}</option>
                                    {venueSeatMaps.map((sm) => (
                                      <option key={sm.id} value={sm.id}>
                                        {sm.name} ({sm.seat_count} {isEnglish ? 'seats' : 'ghế'})
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                {checkingCompatId === sid ? (
                                  <p className="sm:col-span-2 text-xs text-slate-400">
                                    {isEnglish ? 'Checking capacity and seat layout compatibility...' : 'Đang kiểm tra sức chứa và sơ đồ ghế...'}
                                  </p>
                                ) : compat ? (
                                  <p
                                    className={`sm:col-span-2 text-xs font-medium ${
                                      compat.compatible
                                        ? 'text-emerald-300'
                                        : compat.capacity_ok
                                          ? 'text-amber-200'
                                          : 'text-rose-300'
                                    }`}
                                  >
                                    {compat.reason ||
                                      (compat.compatible
                                        ? (isEnglish ? 'Seat map and capacity are fully compatible.' : 'Sơ đồ ghế và sức chứa tương thích hoàn toàn.')
                                        : (isEnglish ? 'Please review seat layout compatibility.' : 'Cần lưu ý về tương thích ghế ngồi.'))}
                                  </p>
                                ) : null}
                              </div>
                            )}
                          </div>

                          {/* Date & Time paired tightly */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-xs font-semibold text-white mb-1.5 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'Start Date & Time' : 'Ngày, giờ bắt đầu'}
                              </label>
                              <div className="flex items-center">
                                <input
                                  type="date"
                                  value={sc.startDate || ''}
                                  onChange={(e) => updateSessionScheduleField(sid, 'startDate', e.target.value)}
                                  className="min-w-0 flex-1 rounded-l-lg border border-r-0 border-white/15 bg-[#0b1329] px-2.5 py-2 text-xs text-white focus:border-[#C99A47] focus:z-10 outline-none [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                                  required
                                />
                                <input
                                  type="time"
                                  value={sc.startTime || ''}
                                  onChange={(e) => updateSessionScheduleField(sid, 'startTime', e.target.value)}
                                  className="w-[148px] shrink-0 rounded-r-lg border border-white/15 bg-[#0b1329] px-2.5 py-2 text-xs text-white focus:border-[#C99A47] focus:z-10 outline-none [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                                  required
                                />
                              </div>
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-white mb-1.5 [html.light_&]:text-[#0D1B2A]">
                                {isEnglish ? 'End Date & Time' : 'Ngày, giờ kết thúc'}
                              </label>
                              <div className="flex items-center">
                                <input
                                  type="date"
                                  value={sc.endDate || ''}
                                  onChange={(e) => updateSessionScheduleField(sid, 'endDate', e.target.value)}
                                  className="min-w-0 flex-1 rounded-l-lg border border-r-0 border-white/15 bg-[#0b1329] px-2.5 py-2 text-xs text-white focus:border-[#C99A47] focus:z-10 outline-none [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                                  required
                                />
                                <input
                                  type="time"
                                  value={sc.endTime || ''}
                                  onChange={(e) => updateSessionScheduleField(sid, 'endTime', e.target.value)}
                                  className="w-[148px] shrink-0 rounded-r-lg border border-white/15 bg-[#0b1329] px-2.5 py-2 text-xs text-white focus:border-[#C99A47] focus:z-10 outline-none [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:border-slate-300"
                                  required
                                />
                              </div>
                            </div>
                          </div>

                          {scheduleErrors[sid] && (
                            <p className="text-xs text-rose-400 font-medium">{scheduleErrors[sid]}</p>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* F. Lý do dời lịch */}
            <div className="grid grid-cols-1 gap-4">
              <div>
                <label className="block text-sm font-bold text-white mb-1 [html.light_&]:text-[#0D1B2A]">
                  {isEnglish ? 'Reschedule Reason Category' : 'Nhóm lý do dời lịch'} <span className="text-rose-400">*</span>
                </label>
                <select
                  value={reasonCode}
                  onChange={(e) => setReasonCode(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-[#121c38] px-3 py-2 text-sm text-white outline-none focus:border-[#C99A47]"
                >
                  {REASON_OPTIONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {isEnglish ? r.en : r.vi}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {isEnglish ? 'Detailed Explanation' : 'Giải trình chi tiết'} <span className="text-rose-400">*</span>
                  </label>
                  <span className={`text-[11px] ${reasonNote.trim().length >= 20 ? 'text-emerald-400' : 'text-slate-400'}`}>
                    {reasonNote.trim().length}/20 {isEnglish ? 'chars' : 'ký tự'}
                  </span>
                </div>
                <textarea
                  rows={3}
                  value={reasonNote}
                  onChange={(e) => setReasonNote(e.target.value)}
                  placeholder={
                    isEnglish
                      ? 'Explain clearly why you need to reschedule and your plan for attendees (min 20 chars)...'
                      : 'Nêu rõ lý do dời lịch và phương án hỗ trợ khách hàng để Admin xem xét phê duyệt (tối thiểu 20 ký tự)...'
                  }
                  className="w-full rounded-xl border border-white/15 bg-[#121c38] p-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-[#C99A47] resize-none"
                />
              </div>
            </div>

            {/* H. Bản tổng hợp trước khi gửi */}
            {selectedSessions.length > 0 && (
              <div className="rounded-xl border border-white/10 bg-[#121c38] p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                  <span className="font-bold text-[#E6C17A]">
                    {isEnglish ? 'Reschedule Summary' : 'Tổng hợp trước khi gửi'}
                  </span>
                  <div className="flex flex-wrap gap-3">
                    <span>
                      {isEnglish ? 'Scope:' : 'Phạm vi:'}{' '}
                      <strong>
                        {scope === 'ALL_SESSIONS'
                          ? (isEnglish ? 'All sessions' : 'Toàn bộ sự kiện')
                          : scope === 'SINGLE_SESSION'
                            ? (isEnglish ? 'Single session' : 'Một phiên')
                            : (isEnglish ? 'Multiple sessions' : 'Nhiều phiên')}
                      </strong>
                    </span>
                    <span>• {isEnglish ? 'Sessions:' : 'Số phiên:'} <strong>{selectedSessions.length}</strong></span>
                    <span>
                      • {isEnglish ? 'Affected tickets:' : 'Vé ảnh hưởng:'}{' '}
                      <strong className="text-amber-300">{summaryStats.affectedTickets}</strong>
                      {summaryStats.affectedTickets > 0 && summaryStats.validTickets < summaryStats.affectedTickets && (
                        <span className="ml-1 text-[11px] text-slate-400">
                          ({summaryStats.validTickets} {isEnglish ? 'active' : 'đang hiệu lực'})
                        </span>
                      )}
                    </span>
                    <span>• {isEnglish ? 'Customers:' : 'Khách hàng:'} <strong className="text-sky-300">{summaryStats.affectedCustomers}</strong></span>
                  </div>
                </div>
                <div className="space-y-1.5">
                  {selectedSessions.map((s) => {
                    const sid = String(s.id)
                    const sc = sessionSchedules[sid] || {}
                    const newStartIso = combineDateTimeIso(sc.startDate, sc.startTime)
                    const newVenueName =
                      sc.venueMode === 'CHANGE'
                        ? venues.find((v) => String(v.id) === String(sc.newVenueId))?.name || '—'
                        : s.venue_name || '—'
                    return (
                      <div key={sid} className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-black/20 rounded-lg px-3 py-1.5">
                        <span className="font-semibold">{s.session_name || 'Phiên'}</span>
                        <span className="text-slate-300">
                          {formatDateTime(s.start_time, isEnglish)} → <strong className="text-[#E6C17A]">{formatDateTime(newStartIso, isEnglish)}</strong>
                          {' • '}{s.venue_name || '—'} → {newVenueName}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* G. Cam kết */}
            <label className="flex items-start gap-2.5 cursor-pointer text-sm leading-relaxed text-white [html.light_&]:text-[#0D1B2A]">
              <input
                type="checkbox"
                checked={commitmentAccepted}
                onChange={(e) => setCommitmentAccepted(e.target.checked)}
                className="mt-1 size-4 accent-[#C99A47] shrink-0"
              />
              <span>
                {isEnglish
                  ? 'I understand that customers unable to attend the rescheduled sessions have the right to request a refund under EventHub policy. I commit to coordinating refund requests and fulfilling all financial obligations of the Organizer.'
                  : 'Tôi hiểu rằng khách hàng không thể tham gia các phiên có lịch mới có quyền yêu cầu hoàn tiền theo chính sách áp dụng của EventHub. Tôi cam kết phối hợp xử lý các yêu cầu hoàn tiền và thực hiện đầy đủ nghĩa vụ tài chính thuộc trách nhiệm của Ban tổ chức.'}{' '}
                <span className="text-rose-400 font-bold">*</span>
              </span>
            </label>

            {submitError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {submitError}
              </div>
            )}
            </div>

            {/* Fixed Footer */}
            <div className="flex shrink-0 items-center justify-end gap-3 border-t border-white/10 bg-[#111c3a]/70 px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="rounded-full border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-bold text-slate-200 transition hover:bg-white/10 disabled:opacity-50 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700"
              >
                {isEnglish ? 'Cancel' : 'Hủy'}
              </button>
              <button
                type="submit"
                disabled={!isFormValid}
                className="rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-6 py-2.5 text-sm font-black text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 transition hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting
                  ? (isEnglish ? 'Submitting...' : 'Đang gửi...')
                  : (isEnglish ? 'Submit Reschedule Request' : 'Gửi yêu cầu dời lịch')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

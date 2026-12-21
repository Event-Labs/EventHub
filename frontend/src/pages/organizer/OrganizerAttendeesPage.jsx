import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Lock,
  Search,
  Ticket,
  X,
} from 'lucide-react'
import { fetchOrganizerEvents } from '@/services/organizerEvents.js'
import {
  exportOrganizerAttendees,
  fetchOrganizerAttendees,
} from '@/services/organizerOrders.js'
import { fetchCurrentPlan } from '@/services/subscriptions.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import {
  AvatarInitials,
  Badge,
  OrganizerPage,
  OrganizerPanel,
} from './OrganizerComponents.jsx'
import AnimatedNumber from '@/components/AnimatedNumber.jsx'
import { OrganizerEventPicker } from './OrganizerEventPicker.jsx'
import { CosmicSelect } from '@/components/CosmicSelect.jsx'

const EVENT_PICKER_PRIORITY = ['RUNNING', 'ENDED', 'UPCOMING', 'HIDDEN', 'DRAFT', 'CANCELLED']

// ─── Constants ───────────────────────────────────────────────────────────────

const TICKET_STATUSES = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'VALID', label: 'Hợp lệ' },
  { value: 'USED', label: 'Đã check-in' },
  { value: 'CANCELLED', label: 'Đã hủy' },
]

const TICKET_STATUS_TONE = { VALID: 'blue', USED: 'green', CANCELLED: 'red' }
const TICKET_STATUS_LABEL = { VALID: 'Hợp lệ', USED: 'Đã check-in', CANCELLED: 'Đã hủy' }

function safeFilenamePart(value) {
  return String(value || 'event')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    .replace(/\s+/g, ' ') || 'event'
}

function getExportFilename(contentDisposition, eventTitle) {
  const fallback = `${safeFilenamePart(eventTitle)}-attendee-list-${new Date().toISOString().slice(0, 10)}.csv`
  if (!contentDisposition) return fallback
  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (utf8Match?.[1]) return decodeURIComponent(utf8Match[1])
  const quotedMatch = contentDisposition.match(/filename="?([^"]+)"?/i)
  return quotedMatch?.[1] || fallback
}

const getAutoLocale = () =>
  ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
   (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
    ? 'en-US'
    : 'vi-VN'

function formatDateTime(dateStr) {
  if (!dateStr) return '—'
  return new Date(dateStr).toLocaleString(getAutoLocale(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export function OrganizerAttendeesPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [searchParams] = useSearchParams()
  const initialEventId = searchParams.get('eventId') || ''

  const [currentPlan, setCurrentPlan] = useState(null)
  const [events, setEvents] = useState([])
  const [eventsLoading, setEventsLoading] = useState(true)
  const [selectedEventId, setSelectedEventId] = useState(initialEventId)

  // Load current subscription plan
  useEffect(() => {
    fetchCurrentPlan()
      .then((res) => {
        if (res?.active && res?.plan) {
          setCurrentPlan(res.plan)
        }
      })
      .catch(() => setCurrentPlan(null))
  }, [])

  // Attendees state
  const [attendees, setAttendees] = useState([])
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, total_pages: 1 })
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')

  // Filters
  const [sessions, setSessions] = useState([])
  const [ticketTypes, setTicketTypes] = useState([])
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [selectedTicketTypeId, setSelectedTicketTypeId] = useState('')
  const [selectedStatus, setSelectedStatus] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  const buildAttendeeParams = useCallback((includePagination = true) => {
    const params = includePagination ? { page, limit: 50 } : {}
    if (selectedSessionId) params.sessionId = selectedSessionId
    if (selectedTicketTypeId) params.ticketTypeId = selectedTicketTypeId
    if (selectedStatus) params.status = selectedStatus
    if (search) params.search = search
    return params
  }, [page, selectedSessionId, selectedTicketTypeId, selectedStatus, search])

  // Load events once (published, completed, or events with ticket sales)
  useEffect(() => {
    setEventsLoading(true)
    fetchOrganizerEvents()
      .then((data) => {
        const eligibleEvents = (data || []).filter(
          (ev) =>
            ['PUBLISHED', 'COMPLETED', 'CANCELLED'].includes(ev.status) ||
            Number(ev.paid_orders_count || 0) > 0 ||
            (ev.status !== 'DRAFT' && ev.status !== 'PENDING_REVIEW')
        )
        setEvents(eligibleEvents)
        if (!initialEventId && eligibleEvents.length > 0) setSelectedEventId(eligibleEvents[0].id)
      })
      .catch(() => setEvents([]))
      .finally(() => setEventsLoading(false))
  }, [initialEventId])

  // Populate session & ticketType dropdowns from selected event
  useEffect(() => {
    if (!selectedEventId) {
      setSessions([])
      setTicketTypes([])
      return
    }
    const ev = events.find((e) => e.id === selectedEventId)
    if (!ev) return

    const allSessions = ev.sessions || []
    setSessions(allSessions)

    const allTicketTypes = ev.ticket_types || []
    setTicketTypes(allTicketTypes)

    // Reset dependent filters
    setSelectedSessionId('')
    setSelectedTicketTypeId('')
    setSearch('')
    setSearchInput('')
    setPage(1)
  }, [selectedEventId, events])

  const displayedTicketTypes = useMemo(() => {
    if (selectedSessionId) {
      return ticketTypes.filter((tt) => String(tt.event_session_id) === String(selectedSessionId))
    }
    return ticketTypes
  }, [ticketTypes, selectedSessionId])

  // Load attendees
  const loadAttendees = useCallback(async () => {
    if (!selectedEventId) return
    setLoading(true)
    setError('')
    try {
      const data = await fetchOrganizerAttendees(selectedEventId, buildAttendeeParams())
      setAttendees(data.items || [])
      setPagination(data.pagination || { page: 1, limit: 50, total: 0, total_pages: 1 })
    } catch (err) {
      setError(err.response?.data?.message || 'Không thể tải danh sách người tham dự.')
    } finally {
      setLoading(false)
    }
  }, [selectedEventId, buildAttendeeParams])

  useEffect(() => {
    if (selectedEventId) loadAttendees()
  }, [loadAttendees, selectedEventId])

  // Reset page when filters change
  useEffect(() => {
    setPage(1)
  }, [selectedSessionId, selectedTicketTypeId, selectedStatus, search])

  const handleSearch = (e) => {
    e.preventDefault()
    setSearch(searchInput.trim())
  }

  const clearSearch = () => {
    setSearchInput('')
    setSearch('')
  }

  const handleExport = async () => {
    if (!selectedEventId || exporting) return

    if (currentPlan && !currentPlan.attendee_export_enabled) {
      toast.error('Gói dịch vụ hiện tại không hỗ trợ tính năng xuất danh sách người tham dự. Vui lòng nâng cấp gói để sử dụng.')
      navigate('/organizer/subscriptions', {
        state: {
          returnTo: selectedEventId ? `/organizer/attendees?eventId=${selectedEventId}` : '/organizer/attendees',
          message: 'Tính năng Xuất danh sách người tham dự yêu cầu gói hỗ trợ xuất dữ liệu. Vui lòng nâng cấp gói dịch vụ.',
        },
      })
      return
    }

    setExporting(true)
    setError('')
    try {
      const response = await exportOrganizerAttendees(selectedEventId, buildAttendeeParams(false))
      const selectedEvent = events.find((event) => event.id === selectedEventId)
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8' })
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = getExportFilename(
        response.headers?.['content-disposition'],
        selectedEvent?.title,
      )
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      setError(err.response?.data?.message || 'Không thể xuất danh sách người tham dự.')
    } finally {
      setExporting(false)
    }
  }

  // Stats from current page data
  const checkedInCount = attendees.filter((a) => a.status === 'USED').length
  const validCount = attendees.filter((a) => a.status === 'VALID').length

  return (
    <OrganizerPage
      title="Người tham dự"
    >
      {/* ── Event selector with Smart Event Picker ── */}
      <div className="mb-6 max-w-xl">
        {eventsLoading ? (
          <div className="flex items-center gap-2 text-sm text-subtle">
            <Loader2 className="size-4 animate-spin text-[#E6C17A]" />
            Đang tải sự kiện...
          </div>
        ) : events.length === 0 ? (
          <p className="text-sm text-subtle">Bạn chưa có sự kiện nào.</p>
        ) : (
          <OrganizerEventPicker
            events={events}
            selectedEventId={selectedEventId}
            onSelectEvent={setSelectedEventId}
            loading={eventsLoading}
            label="Chọn sự kiện"
            allowAll={false}
            placeholder="Chọn sự kiện để xem người tham dự..."
            priorityOrder={EVENT_PICKER_PRIORITY}
          />
        )}
      </div>

      {selectedEventId && (
        <>
          {/* ── KPI row ── */}
          {!loading && pagination.total > 0 && (
            <div className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <KpiCard label="Tổng người tham dự" value={pagination.total} />
              <KpiCard label="Trang này: Đã check-in" value={checkedInCount} tone="green" />
              <KpiCard label="Trang này: Chưa check-in" value={validCount} tone="blue" />
              <KpiCard
                label="Tỷ lệ check-in (trang này)"
                value={
                  attendees.length > 0
                    ? `${Math.round((checkedInCount / attendees.length) * 100)}%`
                    : '—'
                }
              />
            </div>
          )}

          {/* ── Filters ── */}
          <div className="mb-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              {/* Search */}
              <form className="relative flex-1" onSubmit={handleSearch}>
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-white" />
                <input
                  className="h-10 w-full rounded-xl border border-white/15 bg-[#0d172e] pl-10 pr-8 text-sm font-normal text-white outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 placeholder:text-white/50"
                  placeholder="Tìm tên, email hoặc mã vé..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
                {searchInput && (
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-white/60 hover:text-white"
                    onClick={clearSearch}
                  >
                    <X className="size-4" />
                  </button>
                )}
              </form>

              {/* Session filter */}
              {sessions.length > 0 && (
                <CosmicSelect
                  value={selectedSessionId}
                  onChange={setSelectedSessionId}
                  options={[
                    { value: '', label: 'Tất cả phiên' },
                    ...sessions.map((s) => ({
                      value: s.id,
                      label: s.session_name || new Date(s.start_time).toLocaleDateString(getAutoLocale()),
                    })),
                  ]}
                  minWidth="min-w-[170px]"
                />
              )}

              {/* Ticket type filter */}
              {displayedTicketTypes.length > 0 && (
                <CosmicSelect
                  value={selectedTicketTypeId}
                  onChange={setSelectedTicketTypeId}
                  options={[
                    { value: '', label: 'Tất cả loại vé' },
                    ...displayedTicketTypes.map((tt) => {
                      const session = sessions.find((s) => String(s.id) === String(tt.event_session_id))
                      const label = !selectedSessionId && sessions.length > 1 && session
                        ? `${tt.name} (${session.session_name || 'Phiên'})`
                        : tt.name
                      return {
                        value: tt.id,
                        label,
                      }
                    }),
                  ]}
                  minWidth="min-w-[160px]"
                />
              )}

              {/* Status filter */}
              <CosmicSelect
                value={selectedStatus}
                onChange={setSelectedStatus}
                options={TICKET_STATUSES}
                minWidth="min-w-[160px]"
              />

              <button
                type="button"
                className="org-btn-primary flex items-center gap-2"
                onClick={handleExport}
                disabled={exporting || loading}
                title={currentPlan && !currentPlan.attendee_export_enabled ? 'Cần nâng cấp gói dịch vụ để xuất danh sách' : 'Xuất danh sách'}
              >
                {exporting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : currentPlan && !currentPlan.attendee_export_enabled ? (
                  <Lock className="size-4" />
                ) : (
                  <Download className="size-4" />
                )}
                <span>Xuất danh sách</span>
              </button>
            </div>
          </div>

          {/* ── Error ── */}
          {error && (
            <div className="mb-4 rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-semibold text-error">
              {error}
            </div>
          )}

          {/* ── Table ── */}
          {loading ? (
            <OrganizerPanel className="flex items-center justify-center py-16">
              <Loader2 className="size-7 animate-spin text-[#E6C17A]" />
            </OrganizerPanel>
          ) : attendees.length === 0 ? (
            <OrganizerPanel className="py-14 text-center">
              <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-[#C99A47]/30 bg-[#C99A47]/10 text-[#E6C17A] shadow-[0_0_20px_rgba(201,154,71,0.15)] mb-3">
                <Ticket className="size-6 text-[#E6C17A]" />
              </div>
              <h3 className="text-base font-bold text-content">Không tìm thấy người tham dự nào</h3>
              <p className="mt-1 text-sm text-subtle">
                Thử thay đổi bộ lọc tìm kiếm hoặc chọn sự kiện khác.
              </p>
            </OrganizerPanel>
          ) : (
            <div className="w-full max-w-full min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#121b33]">
              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[880px] text-left text-sm">
                  <thead className="border-b border-white/10 bg-[#172242] text-xs font-bold uppercase tracking-wider text-white">
                    <tr>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Người đặt vé</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Loại vé</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Phiên</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Ghế / Khu vực</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Mã vé</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap !text-left" style={{ textAlign: 'left' }}>Trạng thái</th>
                      <th className="px-3.5 py-3 font-bold uppercase tracking-wider text-white whitespace-nowrap">Check-in lúc</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-medium text-slate-300">
                    {attendees.map((att) => (
                      <tr
                        key={att.id}
                        className="hover:bg-white/[0.02] transition-colors"
                      >
                        <td className="px-3.5 py-3">
                          <div className="flex items-center gap-3">
                            <AvatarInitials
                              name={att.attendee_name || att.attendee_email || 'A'}
                              src={att.attendee_avatar_url}
                              className="size-8 shrink-0 animate-pulse-slow"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-content">{att.attendee_name}</p>
                              <p className="truncate text-xs text-subtle">{att.attendee_email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <Badge tone="blue">{att.ticket_type_name}</Badge>
                        </td>
                        <td className="px-3.5 py-3 text-subtle">
                          <p className="text-sm font-semibold text-content">{att.session_name || '—'}</p>
                          <p className="text-xs mt-0.5">{att.venue_name}</p>
                        </td>
                        <td className="px-3.5 py-3 text-subtle text-sm whitespace-nowrap">
                          {att.row_label && att.seat_number
                            ? `${att.row_label}${att.seat_number}`
                            : 'Không có ghế'}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span className="font-mono text-sm font-bold text-content">
                            {att.ticket_code}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap !text-left" style={{ textAlign: 'left' }}>
                          <div className="flex items-center justify-start text-left">
                            <Badge
                              tone={TICKET_STATUS_TONE[att.status] || 'gray'}
                            >
                              {TICKET_STATUS_LABEL[att.status] || att.status}
                            </Badge>
                          </div>
                        </td>
                        <td className="px-3.5 py-3 text-subtle text-sm whitespace-nowrap">
                          {formatDateTime(att.checked_in_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── Pagination ── */}
          {!loading && pagination.total > 0 && (
            <div className="mt-4 flex items-center justify-between text-sm text-subtle">
              <span>
                Hiển thị {(pagination.page - 1) * pagination.limit + 1}–
                {Math.min(pagination.page * pagination.limit, pagination.total)} trong{' '}
                {pagination.total} người tham dự
              </span>
              <div className="flex items-center gap-2">
                <button
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 bg-panel-soft text-subtle hover:border-tertiary hover:text-tertiary disabled:opacity-40"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  <ChevronLeft className="size-4" />
                </button>
                <span className="font-bold text-content">
                  {pagination.page} / {pagination.total_pages}
                </span>
                <button
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 bg-panel-soft text-subtle hover:border-tertiary hover:text-tertiary disabled:opacity-40"
                  disabled={page >= pagination.total_pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </OrganizerPage>
  )
}

// ─── KPI card ─────────────────────────────────────────────────────────────────

function KpiCard({ label, value, tone }) {
  const valueClass =
    tone === 'green'
      ? 'text-success'
      : tone === 'blue'
        ? 'text-primary'
        : 'text-white [html.light_&]:text-[#0D1B2A]'

  return (
    <div className="rounded-2xl border border-border-soft/30 bg-panel-soft p-5 min-h-[105px] flex flex-col justify-between shadow-sm transition-all hover:border-border-soft/60">
      <p className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#0D1B2A]">{label}</p>
      <p className={`mt-3 text-2xl sm:text-3xl font-display font-black ${valueClass}`}>
        <AnimatedNumber value={value} />
      </p>
    </div>
  )
}

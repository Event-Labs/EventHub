import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Star } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { getPaginationItems } from '@/utils/pagination.js'
import {
  fetchOrganizerFeedbackEvents,
  fetchOrganizerFeedbackReport,
} from '@/services/feedbacks.js'
import {
  OrganizerPage,
  OrganizerPanel,
  OrganizerTable,
} from './OrganizerComponents.jsx'
import { OrganizerEventPicker } from './OrganizerEventPicker.jsx'

const FEEDBACK_EVENT_PRIORITY = ['RUNNING', 'ENDED', 'HIDDEN', 'CANCELLED']

function getFeedbackEventStatus(ev) {
  if (!ev) {
    return {
      key: 'ALL',
      label: '—',
      badgeClass: 'bg-slate-700 text-slate-300',
      dotClass: 'bg-slate-400',
      group: 'ENDED',
    }
  }

  if (ev.status === 'CANCELLED') {
    return {
      key: 'CANCELLED',
      label: 'Đã hủy',
      badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      dotClass: 'bg-rose-400',
      group: 'CANCELLED',
    }
  }

  if (ev.display_state === 'SUSPENDED_BY_ADMIN') {
    return {
      key: 'SUSPENDED',
      label: 'Bị đình chỉ (Admin)',
      badgeClass: 'border-rose-600/40 bg-rose-900/30 text-rose-300',
      dotClass: 'bg-rose-500',
      group: 'HIDDEN',
    }
  }

  if (ev.display_state === 'HIDDEN_BY_ORGANIZER' || ev.status === 'HIDDEN') {
    return {
      key: 'HIDDEN',
      label: 'Đã ẩn',
      badgeClass:
        'border-zinc-500/30 bg-zinc-800/60 text-zinc-400 [html.light_&]:bg-zinc-100 [html.light_&]:text-zinc-600 [html.light_&]:border-zinc-300',
      dotClass: 'bg-zinc-400',
      group: 'HIDDEN',
    }
  }

  const now = new Date()
  const start = ev.start_time ? new Date(ev.start_time) : null
  const end = ev.end_time
    ? new Date(ev.end_time)
    : start
      ? new Date(start.getTime() + 4 * 3600000)
      : null

  if (start && end && now >= start && now <= end) {
    return {
      key: 'RUNNING',
      label: 'Đang diễn ra',
      badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      dotClass: 'bg-emerald-400 animate-pulse',
      isLive: true,
      group: 'RUNNING',
    }
  }

  return {
    key: 'ENDED',
    label: 'Đã kết thúc',
    badgeClass:
      'border-purple-500/40 bg-purple-500/20 text-purple-300 shadow-[0_0_10px_rgba(168,85,247,0.2)] [html.light_&]:bg-[#f3e8ff] [html.light_&]:text-[#6b21a8] [html.light_&]:border-[#a855f7]',
    dotClass: 'bg-purple-400',
    group: 'ENDED',
  }
}

function RatingStars({ value }) {
  return (
    <div className="flex gap-0.5">
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          className={`size-4 ${star <= value ? 'fill-amber-400 text-amber-400' : 'text-border-soft/40'
            }`}
        />
      ))}
    </div>
  )
}

export function OrganizerFeedbackReportPage() {
  const [eventId, setEventId] = useState('')
  const [ratingFilter, setRatingFilter] = useState('ALL')
  const [page, setPage] = useState(1)
  const { isEnglish } = useLanguage()
  const PAGE_SIZE = 8

  const feedbackTabs = useMemo(
    () => [
      { key: 'ALL', label: isEnglish ? 'All' : 'Tất cả' },
      {
        key: 'RUNNING',
        label: isEnglish ? 'Happening Now' : 'Đang diễn ra',
        isLive: true,
      },
      { key: 'ENDED', label: isEnglish ? 'Ended' : 'Đã kết thúc' },
      { key: 'HIDDEN', label: isEnglish ? 'Hidden' : 'Đã ẩn' },
      { key: 'CANCELLED', label: isEnglish ? 'Cancelled' : 'Đã hủy' },
    ],
    [isEnglish],
  )

  const eventsQuery = useQuery({
    queryKey: ['organizer-feedback-events'],
    queryFn: fetchOrganizerFeedbackEvents,
  })

  const events = useMemo(() => eventsQuery.data || [], [eventsQuery.data])

  const selectedEventId = useMemo(() => {
    if (events.length === 0) return ''
    if (eventId && events.some((e) => e.id === eventId)) return eventId

    const endedEvents = events.filter(
      (e) => getFeedbackEventStatus(e).group === 'ENDED',
    )
    if (endedEvents.length > 0) {
      const getEndedTimestamp = (ev) => {
        const raw = ev.end_time || ev.start_time
        const ts = raw ? new Date(raw).getTime() : 0
        return Number.isNaN(ts) ? 0 : ts
      }
      const latestEnded = endedEvents.reduce((latest, curr) =>
        getEndedTimestamp(curr) > getEndedTimestamp(latest) ? curr : latest,
      )
      return latestEnded.id
    }

    return events[0].id
  }, [events, eventId])

  const reportQuery = useQuery({
    queryKey: ['organizer-feedback-report', selectedEventId],
    queryFn: () => fetchOrganizerFeedbackReport(selectedEventId),
    enabled: Boolean(selectedEventId),
  })

  const report = reportQuery.data
  const summary = report?.summary
  const distribution = summary?.distribution || {}
  const feedbacks = useMemo(() => report?.feedbacks || [], [report?.feedbacks])
  const filteredFeedbacks = useMemo(() => {
    if (ratingFilter === 'ALL') return feedbacks
    return feedbacks.filter((item) => Number(item.rating) === Number(ratingFilter))
  }, [feedbacks, ratingFilter])
  const totalPages = Math.max(1, Math.ceil(filteredFeedbacks.length / PAGE_SIZE))
  const paginatedFeedbacks = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE
    return filteredFeedbacks.slice(start, start + PAGE_SIZE)
  }, [filteredFeedbacks, page])

  useEffect(() => {
    setRatingFilter('ALL')
    setPage(1)
  }, [selectedEventId])

  useEffect(() => {
    if (page > totalPages) {
      setPage(1)
    }
  }, [totalPages, page])

  return (
    <OrganizerPage
      title="Báo cáo Phản hồi"
    >
      {/* ── Event selector with Smart Event Picker ── */}
      <div className="mb-6 max-w-xl">
        {eventsQuery.isLoading ? (
          <p className="text-sm text-muted animate-pulse">Đang tải sự kiện...</p>
        ) : eventsQuery.isError ? (
          <p className="text-sm text-error">Không thể tải danh sách sự kiện.</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted">
            Chưa có sự kiện nào đang diễn ra, đã ẩn hoặc đã kết thúc.
          </p>
        ) : (
          <OrganizerEventPicker
            events={events}
            selectedEventId={selectedEventId}
            onSelectEvent={setEventId}
            loading={eventsQuery.isLoading}
            label="Chọn sự kiện"
            allowAll={false}
            placeholder="Chọn sự kiện để xem báo cáo phản hồi..."
            statusResolver={getFeedbackEventStatus}
            customTabs={feedbackTabs}
            showTabsScrollbar
            priorityOrder={FEEDBACK_EVENT_PRIORITY}
          />
        )}
      </div>

      {reportQuery.isLoading && selectedEventId && (
        <OrganizerPanel className="animate-pulse">Đang tải báo cáo...</OrganizerPanel>
      )}

      {reportQuery.isError && (
        <OrganizerPanel className="text-error">Không thể tải báo cáo phản hồi.</OrganizerPanel>
      )}

      {report && (
        <>
          <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Tổng phản hồi" value={summary.total_feedbacks} />
            <Kpi
              label="Điểm trung bình"
              value={summary.average_rating != null ? `${summary.average_rating}/5` : '—'}
            />
            <Kpi
              label="Hài lòng (4–5★)"
              value={
                summary.satisfaction_percent != null
                  ? `${summary.satisfaction_percent}%`
                  : '—'
              }
            />
            <Kpi
              label="Trạng thái sự kiện"
              value={report.event ? getFeedbackEventStatus(report.event).label : '—'}
            />
          </div>

          <OrganizerPanel className="mb-5 text-content">
            <h3 className="font-bold text-content">Phân bố đánh giá</h3>
            <div className="mt-4 space-y-2">
              {[5, 4, 3, 2, 1].map((star) => {
                const count = distribution[star] || 0
                const total = summary.total_feedbacks || 1
                const width = summary.total_feedbacks
                  ? `${Math.round((count / total) * 100)}%`
                  : '0%'
                return (
                  <div key={star} className="flex items-center gap-3 text-sm">
                    <span className="w-8 font-semibold">{star}★</span>
                    <div className="h-2 flex-1 rounded-full bg-panel-soft border border-border-soft/10">
                      <div
                        className="h-2 rounded-full bg-primary"
                        style={{ width }}
                      />
                    </div>
                    <span className="w-10 text-right text-muted">{count}</span>
                  </div>
                )
              })}
            </div>
          </OrganizerPanel>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-muted mr-1">
              {isEnglish ? 'Filter by rating:' : 'Lọc theo đánh giá:'}
            </span>
            <button
              type="button"
              onClick={() => {
                setRatingFilter('ALL')
                setPage(1)
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                ratingFilter === 'ALL'
                  ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] font-black shadow-md shadow-[#C99A47]/30'
                  : 'border border-border-soft/40 bg-panel-soft text-subtle hover:border-tertiary hover:text-tertiary'
              }`}
            >
              {isEnglish ? `All (${feedbacks.length})` : `Tất cả (${feedbacks.length})`}
            </button>
            {[5, 4, 3, 2, 1].map((star) => {
              const active = ratingFilter === String(star)
              return (
                <button
                  key={star}
                  type="button"
                  onClick={() => {
                    setRatingFilter(String(star))
                    setPage(1)
                  }}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] font-black shadow-md shadow-[#C99A47]/30'
                      : 'border border-border-soft/40 bg-panel-soft text-subtle hover:border-tertiary hover:text-tertiary'
                  }`}
                >
                  {star}★ ({distribution[star] || 0})
                </button>
              )
            })}
          </div>

          <OrganizerTable
            headers={['Khách hàng', 'Đánh giá', 'Nội dung', 'Thời gian']}
            rows={paginatedFeedbacks.map((item) => [
              <div key="user" className="text-content">
                <p className="font-semibold">{item.user?.full_name || '—'}</p>
                <p className="text-xs text-muted">{item.user?.email}</p>
              </div>,
              <RatingStars key="rating" value={item.rating} />,
              <p key="content" className="max-w-md text-sm text-subtle">
                {item.content}
              </p>,
              <span key="time" className="text-sm text-muted whitespace-nowrap">
                {new Date(item.created_at).toLocaleString('vi-VN')}
              </span>,
            ])}
          />

          {totalPages > 1 && (
            <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 px-2 py-3 border-t border-white/5">
              <span className="text-xs text-subtle font-medium">
                {isEnglish
                  ? `Showing ${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filteredFeedbacks.length)} of ${filteredFeedbacks.length} feedbacks`
                  : `Hiển thị ${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filteredFeedbacks.length)} trong tổng số ${filteredFeedbacks.length} phản hồi`}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  title={isEnglish ? 'Previous page' : 'Trang trước'}
                >
                  <ChevronLeft className="size-4" />
                </button>
                {getPaginationItems(page, totalPages).map((item) => {
                  if (typeof item === 'string') {
                    return (
                      <span
                        key={item}
                        className="grid size-8 place-items-center text-xs font-bold text-slate-500 select-none"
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
                      onClick={() => setPage(pNum)}
                      className={`size-8 rounded-xl text-xs font-bold transition cursor-pointer ${page === pNum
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
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  title={isEnglish ? 'Next page' : 'Trang kế tiếp'}
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
          )}

          {filteredFeedbacks.length === 0 && (
            <p className="mt-4 text-sm text-muted text-center py-4 bg-panel-soft/30 rounded-xl border border-border-soft/20">
              {ratingFilter !== 'ALL'
                ? isEnglish
                  ? `No ${ratingFilter}★ feedbacks for this event.`
                  : `Không có phản hồi ${ratingFilter}★ nào cho sự kiện này.`
                : 'Chưa có phản hồi nào cho sự kiện này.'}
            </p>
          )}
        </>
      )}
    </OrganizerPage>
  )
}

function Kpi({ label, value }) {
  return (
    <OrganizerPanel className="min-h-24 flex flex-col justify-between">
      <p className="text-xs font-bold text-muted uppercase tracking-wider">{label}</p>
      <p className="mt-3 text-xl sm:text-2xl font-extrabold text-content">{value}</p>
    </OrganizerPanel>
  )
}

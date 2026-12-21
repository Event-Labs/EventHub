import { useQuery } from '@tanstack/react-query'
import { Star } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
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
  const { isEnglish } = useLanguage()

  const feedbackTabs = useMemo(
    () => [
      { key: 'ALL', label: isEnglish ? 'All' : 'Tất cả' },
      {
        key: 'RUNNING',
        label: isEnglish ? 'Happening Now' : 'Đang diễn ra',
        isLive: true,
      },
      { key: 'HIDDEN', label: isEnglish ? 'Hidden' : 'Đã ẩn' },
      { key: 'ENDED', label: isEnglish ? 'Ended' : 'Đã kết thúc' },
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

          <OrganizerTable
            headers={['Khách hàng', 'Đánh giá', 'Nội dung', 'Thời gian']}
            rows={(report.feedbacks || []).map((item) => [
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

          {report.feedbacks?.length === 0 && (
            <p className="mt-4 text-sm text-muted text-center py-4 bg-panel-soft/30 rounded-xl border border-border-soft/20">
              Chưa có phản hồi nào cho sự kiện này.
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

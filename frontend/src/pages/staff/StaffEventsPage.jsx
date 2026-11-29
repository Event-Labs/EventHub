import { useEffect, useMemo, useState } from 'react'
import { Calendar, Clock3, DoorOpen, Layers, MapPin, UserCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { fetchAssignedStaffEvents } from '@/services/operations.js'
import { StaffPage, StaffPanel, StaffSearch } from './StaffComponents.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { cleanAndFormatVenue } from '@/i18n/eventTranslations.js'
import { translatePhrase } from '@/i18n/phraseDictionary.js'

const STAFF_ROLE_LABELS = {
  staff: { vi: 'Nhân sự', en: 'Staff' },
  checkin: { vi: 'Nhân sự soát vé', en: 'Check-in Staff' },
  check_in: { vi: 'Nhân sự soát vé', en: 'Check-in Staff' },
  supervisor: { vi: 'Giám sát viên', en: 'Supervisor' },
  security: { vi: 'Nhân viên an ninh', en: 'Security' },
}

function staffRoleLabel(role, isEnglish) {
  if (!role) return isEnglish ? 'Staff' : 'Nhân sự'
  const mapping = STAFF_ROLE_LABELS[String(role).toLowerCase()]
  if (!mapping) return role
  return isEnglish ? mapping.en : mapping.vi
}

export function StaffEventsPage({ empty = false }) {
  const { isEnglish } = useLanguage()
  const [events, setEvents] = useState([])
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [currentTime, setCurrentTime] = useState(() => Date.now())

  useEffect(() => {
    let active = true

    async function loadEvents() {
      setLoading(true)
      setError('')
      try {
        const data = await fetchAssignedStaffEvents()
        if (active) {
          setEvents(data)
          setCurrentTime(Date.now())
        }
      } catch (err) {
        if (active) setError(err.response?.data?.message || (isEnglish ? 'Failed to load assigned events.' : 'Không thể tải sự kiện được giao.'))
      } finally {
        if (active) setLoading(false)
      }
    }

    loadEvents()
    return () => {
      active = false
    }
  }, [isEnglish])

  useEffect(() => {
    const timerId = window.setInterval(() => setCurrentTime(Date.now()), 1000)
    return () => window.clearInterval(timerId)
  }, [])

  const filteredEvents = useMemo(() => {
    const normalized = keyword.trim().toLowerCase()
    if (!normalized) return events
    return events.filter((event) => {
      const title = String(event.title || '').toLowerCase()
      const enTitle = String(translatePhrase(event.title, 'en') || '').toLowerCase()
      const venue = String(event.venue_name || '').toLowerCase()
      return title.includes(normalized) || enTitle.includes(normalized) || venue.includes(normalized)
    })
  }, [events, keyword])

  if (empty) {
    return <NoAssignedEventsPage isEnglish={isEnglish} />
  }

  return (
    <StaffPage
      title={isEnglish ? 'Assigned Events' : 'Sự kiện được giao'}
      action={
        <div className="w-full sm:w-72">
          <StaffSearch
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={isEnglish ? 'Search events, venues...' : 'Tìm kiếm sự kiện, địa điểm...'}
          />
        </div>
      }
    >
      {error && (
        <div className="mb-6 rounded-xl border border-error/30 bg-error/10 p-4 text-sm font-semibold text-error">
          {error}
        </div>
      )}

      {loading ? (
        <StaffPanel>{isEnglish ? 'Loading data...' : 'Đang tải dữ liệu...'}</StaffPanel>
      ) : filteredEvents.length === 0 ? (
        <NoAssignedEventsPage isEnglish={isEnglish} />
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filteredEvents.map((event) => (
            <AssignedEventCard key={event.id} event={event} currentTime={currentTime} isEnglish={isEnglish} />
          ))}
        </div>
      )}
    </StaffPage>
  )
}

function resolveCheckInWindow(event, currentTime) {
  const assignedSessions = Array.isArray(event?.assigned_sessions) ? event.assigned_sessions : []
  const allSessions = Array.isArray(event?.sessions) ? event.sessions : []
  const sessionsPool = (assignedSessions.length > 0 ? assignedSessions : allSessions)
    .filter((s) => s && (s.checkin_start_time || s.start_time))
    .slice()
    .sort((a, b) => new Date(a.start_time || a.checkin_start_time).getTime() - new Date(b.start_time || b.checkin_start_time).getTime())

  if (sessionsPool.length > 0) {
    const parsed = sessionsPool.map((sess) => {
      const start = new Date(sess.checkin_start_time || sess.start_time).getTime()
      const end = new Date(sess.end_time || sess.start_time).getTime()
      return { sess, start, end }
    })

    const openItem = parsed.find(
      ({ start, end }) => Number.isFinite(start) && currentTime >= start && (!Number.isFinite(end) || currentTime <= end),
    )
    if (openItem) {
      return {
        status: 'OPEN',
        startTime: openItem.start,
        endTime: openItem.end,
        displayStartTime: openItem.sess.start_time || openItem.start,
        activeSessions: parsed.filter(({ end }) => !Number.isFinite(end) || currentTime <= end).map(({ sess }) => sess),
      }
    }

    const upcomingItem = parsed.find(
      ({ start, end }) => Number.isFinite(start) && currentTime < start && (!Number.isFinite(end) || currentTime <= end),
    )
    if (upcomingItem) {
      return {
        status: 'NOT_OPEN',
        startTime: upcomingItem.start,
        endTime: upcomingItem.end,
        displayStartTime: upcomingItem.sess.start_time || upcomingItem.start,
        activeSessions: parsed.filter(({ end }) => !Number.isFinite(end) || currentTime <= end).map(({ sess }) => sess),
      }
    }

    const lastItem = parsed[parsed.length - 1]
    return {
      status: 'ENDED',
      startTime: lastItem?.start ?? NaN,
      endTime: lastItem?.end ?? NaN,
      displayStartTime: lastItem?.sess?.start_time || event.start_time,
      activeSessions: [],
    }
  }

  const start = new Date(event?.checkin_start_time || event?.start_time).getTime()
  const end = new Date(event?.checkin_end_time || event?.end_time || event?.start_time).getTime()
  if (!Number.isFinite(start)) {
    return {
      status: 'UNKNOWN',
      startTime: NaN,
      endTime: NaN,
      displayStartTime: event?.start_time,
      activeSessions: [],
    }
  }
  if (Number.isFinite(end) && currentTime > end) {
    return {
      status: 'ENDED',
      startTime: start,
      endTime: end,
      displayStartTime: event?.start_time,
      activeSessions: [],
    }
  }
  if (currentTime >= start) {
    return {
      status: 'OPEN',
      startTime: start,
      endTime: end,
      displayStartTime: event?.start_time,
      activeSessions: [],
    }
  }
  return {
    status: 'NOT_OPEN',
    startTime: start,
    endTime: end,
    displayStartTime: event?.start_time,
    activeSessions: [],
  }
}

function AssignedEventCard({ event, currentTime, isEnglish }) {
  const checkedIn = Number(event.checked_in || 0)
  const totalValid = Number(event.total_valid || 0)
  const progress = totalValid > 0 ? Math.min(100, Math.round((checkedIn / totalValid) * 100)) : 0
  const checkInWindow = resolveCheckInWindow(event, currentTime)
  const isCheckInOpen = checkInWindow.status === 'OPEN'
  const isCheckInEnded = checkInWindow.status === 'ENDED'
  const eventTitle = isEnglish ? (translatePhrase(event.title, 'en') || event.title) : event.title
  const venue = cleanAndFormatVenue(event, isEnglish)
  const imageSrc = event.banner_url || event.thumbnail_url
  const sessionText = checkInWindow.activeSessions.length > 0
    ? checkInWindow.activeSessions.map((s) => s.session_name || (isEnglish ? 'Session' : 'Phiên làm việc')).join(', ')
    : (event.session_name ||
      (event.assigned_sessions && event.assigned_sessions.length > 0
        ? event.assigned_sessions.map((s) => s.session_name || (isEnglish ? 'Session' : 'Phiên làm việc')).join(', ')
        : (isEnglish ? 'Full Event' : 'Toàn bộ sự kiện')))

  return (
    <StaffPanel className="flex h-full flex-col">
      <div className="mb-4 grid h-36 shrink-0 place-items-center overflow-hidden rounded-md bg-tertiary/15 text-tertiary">
        {imageSrc ? (
          <img src={imageSrc} alt={eventTitle} className="h-full w-full object-cover" />
        ) : (
          <Calendar className="size-12" />
        )}
      </div>
      <div className="flex flex-1 flex-col">
        <h3 className="min-w-0 break-words font-extrabold leading-6">{eventTitle}</h3>
        <p className="mt-3 flex items-start gap-2 text-sm text-subtle">
          <Calendar className="mt-0.5 size-4 shrink-0" />
          <span>{new Date(checkInWindow.displayStartTime || event.start_time).toLocaleString(isEnglish ? 'en-US' : 'vi-VN')}</span>
        </p>
        <p className="mt-2 flex items-start gap-2 text-sm leading-5 text-subtle">
          <MapPin className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{venue || (isEnglish ? 'Venue TBD' : 'Chưa cập nhật địa điểm')}</span>
        </p>
        <p className="mt-2 flex items-start gap-2 text-sm leading-5 text-subtle">
          <UserCheck className="mt-0.5 size-4 shrink-0" />
          <span>{isEnglish ? 'Role: ' : 'Vai trò: '}{staffRoleLabel(event.staff_role, isEnglish)}</span>
        </p>
        <p className="mt-2 flex items-start gap-2 text-sm leading-5 text-subtle">
          <Clock3 className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{isEnglish ? 'Session: ' : 'Phiên: '}{sessionText}</span>
        </p>
        <p className="mt-2 flex items-start gap-2 text-sm leading-5 text-subtle">
          <DoorOpen className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{isEnglish ? 'Gate: ' : 'Cổng: '}{event.gate || (isEnglish ? 'All Gates' : 'Tất cả cổng')}</span>
        </p>
        {event.zone && (
          <p className="mt-2 flex items-start gap-2 text-sm leading-5 text-subtle">
            <Layers className="mt-0.5 size-4 shrink-0" />
            <span className="break-words">{isEnglish ? 'Zone: ' : 'Khu vực: '}{event.zone}</span>
          </p>
        )}

        <CheckInAvailability
          windowInfo={checkInWindow}
          currentTime={currentTime}
          isEnglish={isEnglish}
        />

        <div className="mt-auto pt-5">
          <p className="flex items-center justify-between gap-3 text-sm font-semibold">
            <span>{isEnglish ? 'Check-in Progress' : 'Tiến độ soát vé'}</span>
            <span className="shrink-0">{checkedIn} / {totalValid}</span>
          </p>
          <div className="mt-2 h-2 rounded bg-panel-soft">
            <div className="h-full rounded bg-primary" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-5 flex gap-3">
            {isCheckInOpen ? (
              <Link to="/staff/qr-check-in" className="admin-primary flex-1">{isEnglish ? 'Check-in' : 'Check-in'}</Link>
            ) : (
              <button
                type="button"
                className="admin-primary flex-1 cursor-not-allowed opacity-50"
                disabled
                title={
                  isCheckInEnded
                    ? (isEnglish ? 'Check-in window has ended' : 'Đã hết giờ check-in')
                    : (isEnglish ? 'Check-in window not yet opened by organizer' : 'Chưa đến giờ check-in do ban tổ chức thiết lập')
                }
              >
                Check-in
              </button>
            )}
            <Link to={`/staff/events/${event.id}`} className="admin-secondary flex-1">
              {isEnglish ? 'Details' : 'Chi tiết'}
            </Link>
          </div>
        </div>
      </div>
    </StaffPanel>
  )
}

function CheckInAvailability({ windowInfo, currentTime, isEnglish }) {
  const { status, startTime, endTime } = windowInfo

  if (status === 'UNKNOWN' || !Number.isFinite(startTime)) {
    return (
      <div className="mt-4 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm font-semibold text-warning">
        {isEnglish ? 'Check-in time not specified.' : 'Chưa xác định giờ check-in.'}
      </div>
    )
  }

  const formatter = new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'short',
    timeStyle: 'medium',
  })

  if (status === 'ENDED') {
    const formattedEnd = Number.isFinite(endTime) ? formatter.format(new Date(endTime)) : ''
    return (
      <div className="mt-4 flex items-start gap-2 rounded-xl border border-error/30 bg-error/10 p-3 text-sm text-error">
        <Clock3 className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-extrabold">{isEnglish ? 'Check-in Ended' : 'Đã hết giờ check-in'}</p>
          {formattedEnd && (
            <p className="mt-0.5 text-xs font-semibold">
              {isEnglish ? `Ended at ${formattedEnd}` : `Kết thúc lúc ${formattedEnd}`}
            </p>
          )}
        </div>
      </div>
    )
  }

  const formattedStart = formatter.format(new Date(startTime))

  if (status === 'OPEN') {
    const formattedEnd = Number.isFinite(endTime) ? formatter.format(new Date(endTime)) : ''
    return (
      <div className="mt-4 flex items-start gap-2 rounded-xl border border-success/30 bg-success/10 p-3 text-sm text-success">
        <Clock3 className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-extrabold">{isEnglish ? 'Check-in is Open' : 'Đã đến giờ check-in'}</p>
          <p className="mt-0.5 text-xs font-semibold">
            {isEnglish ? `Opened since ${formattedStart}` : `Mở từ ${formattedStart}`}
          </p>
          {formattedEnd && (
            <p className="mt-0.5 text-xs font-semibold">
              {isEnglish ? `Closes at ${formattedEnd}` : `Đóng lúc ${formattedEnd}`}
            </p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="mt-4 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
      <Clock3 className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-extrabold">{isEnglish ? 'Check-in Not Started' : 'Chưa đến giờ check-in'}</p>
        <p className="mt-0.5 text-xs font-semibold">{isEnglish ? `Opens at ${formattedStart}` : `Mở lúc ${formattedStart}`}</p>
        <p className="mt-1 font-mono text-sm font-extrabold tabular-nums">
          {isEnglish ? 'Opens in ' : 'Còn '}{formatCheckInCountdown(startTime - currentTime, isEnglish)}
        </p>
      </div>
    </div>
  )
}

function formatCheckInCountdown(remainingMs, isEnglish) {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (totalSeconds <= 86400) {
    const totalHours = Math.floor(totalSeconds / 3600)
    return `${String(totalHours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }

  if (isEnglish) {
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`
  }
  return `${days} ngày ${String(hours).padStart(2, '0')} giờ ${String(minutes).padStart(2, '0')} phút`
}

export function NoAssignedEventsPage({ isEnglish }) {
  return (
    <div className="grid min-h-[calc(100vh-140px)] place-items-center">
      <div className="max-w-md text-center">
        <div className="mx-auto grid size-32 place-items-center rounded-md bg-panel-soft text-muted">
          <Calendar className="size-16" />
        </div>
        <h1 className="mt-6 text-xl font-extrabold text-content">
          {isEnglish ? 'No Assigned Events' : 'Chưa có sự kiện được giao'}
        </h1>
        <p className="mt-3 text-sm leading-6 text-subtle">
          {isEnglish
            ? 'You have not been assigned to any events. Please contact the organizer if this is a mistake.'
            : 'Bạn chưa được phân công vào sự kiện nào. Vui lòng liên hệ ban tổ chức nếu có nhầm lẫn.'}
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Link to="/" className="admin-primary">
            {isEnglish ? 'Back to Customer Site' : 'Về trang khách hàng'}
          </Link>
        </div>
      </div>
    </div>
  )
}

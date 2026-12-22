import { getAuthToken } from '@/lib/auth.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Calendar,
  ChevronDown,
  ChevronUp,
  Heart,
  MapPin,
  UserCircle,
  XCircle,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { fetchEventDetail, fetchEventDescription, toggleFavorite, fetchActiveHold, cancelActiveHold } from '@/services/events.js'
import { cn } from '@/lib/utils.js'
import { sanitizeHtml } from '@/lib/sanitize.js'
import { getApiMessage } from '@/lib/messages.js'
import { optimisticallySetFavorite, refreshFavoriteQueries, restoreFavoriteSnapshots } from '@/lib/favoriteCache.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import {
  getResumeBookingPath,
  hasActiveSeatHold,
  readBookingDraft,
  saveBookingDraft,
  clearBookingDraft,
  formatCountdown,
  secondsLeft,
} from '@/utils/bookingDraft.js'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { getCategoryName } from '@/i18n/categoryNames.js'
import { translatePhrase } from '@/i18n/phraseDictionary.js'
import {
  cleanAndFormatVenue,
  translateEventHtmlDescription,
  translateEventTitle,
  translateTicketName,
  formatOrganizerName
} from '@/i18n/eventTranslations.js'
import '@/components/RichTextEditor.css'

function getActiveIsEnglish(explicitIsEnglish) {
  if (typeof explicitIsEnglish === 'boolean') return explicitIsEnglish
  if (typeof document !== 'undefined' && document.documentElement.lang === 'en') return true
  if (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en') return true
  return false
}

function formatDateTime(value, isEnglish = getActiveIsEnglish()) {
  if (!value) return isEnglish ? 'Updating' : 'Chưa cập nhật'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function formatTime(value, isEnglish = getActiveIsEnglish()) {
  if (!value) return ''
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function formatShortDate(value, isEnglish = getActiveIsEnglish()) {
  if (!value) return isEnglish ? 'Updating' : 'Chưa cập nhật'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    weekday: 'short',
    day: '2-digit',
    month: isEnglish ? 'short' : 'long',
    year: 'numeric',
  }).format(new Date(value))
}

function formatPrice(value, isEnglish = getActiveIsEnglish()) {
  const number = Number(value)
  if (Number.isNaN(number)) return isEnglish ? 'Contact' : 'Liên hệ'
  if (number === 0) return isEnglish ? 'Free' : 'Miễn phí'
  return `${number.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} ₫`
}

function formatSessionName(name, isEnglish = getActiveIsEnglish()) {
  if (!name) return ''
  if (!isEnglish) return name
  return name
    .replace(/^(?:Phiên|Session)?\s*Ngày\s*(\d+)/i, 'Day $1')
    .replace(/^Ngày\s*(\d+)/i, 'Day $1')
    .replace(/^Phiên\s*(\d+)/i, 'Session $1')
    .replace(/^Buổi\s*(\d+)/i, 'Session $1')
    .replace(/^Suất\s*(?:diễn)?\s*(\d+)/i, 'Showtime $1')
    .replace(/^Ca\s*(\d+)/i, 'Shift $1')
    .replace(/Buổi sáng/i, 'Morning Session')
    .replace(/Buổi chiều/i, 'Afternoon Session')
    .replace(/Buổi tối/i, 'Evening Session')
}

function venueSummary(venue, isEnglish = getActiveIsEnglish()) {
  return cleanAndFormatVenue(venue, isEnglish)
}

function getGoogleMapUrl(venue) {
  const latitude = Number(venue?.latitude)
  const longitude = Number(venue?.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  return `https://www.google.com/maps?q=${latitude},${longitude}&z=16&output=embed`
}

function isSaleOpen(ticketType, now) {
  const saleStart = ticketType.sale_start ? new Date(ticketType.sale_start).getTime() : null
  const saleEnd = ticketType.sale_end ? new Date(ticketType.sale_end).getTime() : null
  return (!saleStart || saleStart <= now) && (!saleEnd || saleEnd >= now)
}

function formatOverviewHtml(content, isEnglish = false) {
  return translateEventHtmlDescription(content, isEnglish)
}

function isPastTime(value, now) {
  return value ? new Date(value).getTime() <= now : false
}

function findCachedEventPreview(queryClient, identifier, locationPreview) {
  if (locationPreview && (String(locationPreview.id) === String(identifier) || String(locationPreview.slug) === String(identifier))) {
    return locationPreview
  }

  const candidateQueries = [
    ...queryClient.getQueriesData({ queryKey: ['events'] }),
    ...queryClient.getQueriesData({ queryKey: ['home-featured-events'] }),
    ...queryClient.getQueriesData({ queryKey: ['favorite-events'] }),
  ]

  for (const [, data] of candidateQueries) {
    const items = Array.isArray(data) ? data : data?.items
    if (!Array.isArray(items)) continue
    const match = items.find(
      (item) => item && (String(item.id) === String(identifier) || String(item.slug) === String(identifier)),
    )
    if (match) return match
  }

  return undefined
}

function latestSessionEndTime(sessions = []) {
  return sessions.reduce((latest, session) => {
    const end = session?.end_time ? new Date(session.end_time).getTime() : null
    if (!Number.isFinite(end)) return latest
    return !latest || end > latest ? end : latest
  }, null)
}

function getEventEndTime(event) {
  const latestSessionEnd = latestSessionEndTime(event?.sessions || [])
  return latestSessionEnd || (event?.end_time ? new Date(event.end_time).getTime() : null)
}

function ticketTotal(ticketType) {
  return Math.max(0, Number(ticketType.quantity || 0))
}

function ticketAvailable(ticketType) {
  if (ticketType.available_quantity === null || ticketType.available_quantity === undefined) {
    return ticketTotal(ticketType)
  }
  return Math.max(0, Number(ticketType.available_quantity || 0))
}

function isSoldOut(ticketType) {
  return ticketAvailable(ticketType) <= 0
}


export function EventDetailPage() {
  const { isEnglish, t } = useLanguage()
  const toast = useToast()
  const { eventId } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [isOverviewOverflowing, setIsOverviewOverflowing] = useState(true)
  const overviewContentRef = useRef(null)
  const overviewCardRef = useRef(null)
  const bookingPanelRef = useRef(null)
  const bookingButtonRef = useRef(null)
  const [expandedSessionId, setExpandedSessionId] = useState(null)
  const [selectedSessionId, setSelectedSessionId] = useState(null)
  const [bookingError, setBookingError] = useState('')
  const [currentTime, setCurrentTime] = useState(() => Date.now())

  const eventQuery = useQuery({
    queryKey: ['event-detail', eventId],
    queryFn: () => fetchEventDetail(eventId, { includeDescription: false }),
    placeholderData: () => findCachedEventPreview(queryClient, eventId, location.state?.eventPreview),
    staleTime: 30 * 1000,
    refetchInterval: 30_000,
  })

  const descriptionQuery = useQuery({
    queryKey: ['event-description', eventId],
    queryFn: () => fetchEventDescription(eventId),
    enabled: Boolean(eventId),
    staleTime: 5 * 60 * 1000,
  })

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  const favoriteMutation = useMutation({
    mutationFn: (event) => toggleFavorite(event.id),
    onMutate: (event) => {
      const isFavorited = !event.is_favorited
      const snapshots = optimisticallySetFavorite(queryClient, event, isFavorited)
      toast.success(isFavorited ? '\u0110\u00e3 l\u01b0u s\u1ef1 ki\u1ec7n v\u00e0o y\u00eau th\u00edch.' : '\u0110\u00e3 b\u1ecf s\u1ef1 ki\u1ec7n kh\u1ecfi y\u00eau th\u00edch.')
      return { snapshots }
    },
    onSuccess: (data, event) => {
      if (data && typeof data.is_favorited === 'boolean') {
        optimisticallySetFavorite(queryClient, event, data.is_favorited)
      }
    },
    onError: (err, _event, context) => {
      restoreFavoriteSnapshots(queryClient, context?.snapshots)
      toast.error(getApiMessage(err, 'Kh\u00f4ng th\u1ec3 c\u1eadp nh\u1eadt y\u00eau th\u00edch. Vui l\u00f2ng th\u1eed l\u1ea1i.'))
    },
    onSettled: () => refreshFavoriteQueries(queryClient),
  })

  const requireLogin = () => {
    if (getAuthToken()) return false
    toast.error(isEnglish ? 'Please sign in to continue.' : 'Vui lòng đăng nhập để tiếp tục.')
    navigate(`/login?redirect=${encodeURIComponent(location.pathname + location.search)}`)
    return true
  }

  const handleFavorite = () => {
    if (requireLogin()) return
    favoriteMutation.mutate(eventQuery.data)
  }

  const event = eventQuery.data
  const ticketsBySession = useMemo(() => {
    const map = new Map()
      ; (event?.ticket_types || []).forEach((ticketType) => {
        const key = String(ticketType.event_session_id)
        const items = map.get(key) || []
        items.push(ticketType)
        map.set(key, items)
      })
    return map
  }, [event?.ticket_types])

  const selectedSession = useMemo(() => {
    if (!event || !selectedSessionId) return null
    return (event.sessions || []).find((session) => String(session.id) === String(selectedSessionId)) || null
  }, [event, selectedSessionId])

  const selectedSessionTickets = useMemo(() => {
    if (!selectedSessionId) return []
    return ticketsBySession.get(String(selectedSessionId)) || []
  }, [selectedSessionId, ticketsBySession])

  const activeEventBlocks = (Array.isArray(event?.sales_blocks) ? event.sales_blocks : []).filter(
    (b) =>
      !b.released_at &&
      !(b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) &&
      !(b.metadata?.scope === 'SEATS') &&
      !(b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids))
  )
  const pausedSessionIds = useMemo(() => {
    const blocks = Array.isArray(event?.sales_blocks) ? event.sales_blocks : []
    const set = new Set()
    blocks.forEach((b) => {
      if (!b.released_at && b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids)) {
        b.metadata.session_ids.forEach((sid) => set.add(String(sid)))
      }
    })
    ;(event?.sessions || []).forEach((s) => {
      if (s?.status === 'POSTPONED') set.add(String(s.id))
    })
    return set
  }, [event?.sales_blocks, event?.sessions])
  const isPaused = Boolean(
    (event?.is_paused && activeEventBlocks.length > 0) ||
    (event?.sales_status === 'PAUSED' && activeEventBlocks.length > 0) ||
    activeEventBlocks.length > 0
  )
  const SYSTEM_REASON_CODES = ['ORGANIZER_PAUSE', 'HIDE', 'SUSPENDED', 'ADMIN_PAUSE', 'REFUND_OVERDUE', 'CANCELLATION_REQUESTED', 'CANCELLING']
  const rawPauseReason = event?.pause_note || event?.pause_reason
  const pauseReasonText = rawPauseReason && !SYSTEM_REASON_CODES.includes(String(rawPauseReason).trim())
    ? String(rawPauseReason).trim()
    : null

  const isHiddenByOrganizer = Boolean(
    event?.display_state === 'HIDDEN_BY_ORGANIZER' ||
    event?.status === 'HIDDEN'
  )
  const isCancelled = event?.status === 'CANCELLED'
  const isSuspended = event?.display_state === 'SUSPENDED_BY_ADMIN'
  const isEnded = event?.status === 'COMPLETED' || event?.sales_status === 'ENDED' || isPastTime(getEventEndTime(event), currentTime)

  const selectSession = (sessionId) => {
    if (requireLogin()) return
    const session = event?.sessions?.find((item) => String(item.id) === String(sessionId))
    if (isPastTime(session?.end_time || getEventEndTime(event), currentTime)) {
      setBookingError(isEnglish ? 'This event or showtime has expired and cannot be booked.' : 'Sự kiện hoặc suất diễn đã hết hạn, không thể mua vé.')
      return
    }
    if (isPaused || pausedSessionIds.has(String(sessionId))) {
      setBookingError(isEnglish ? 'Ticket sales for this session are currently paused. Please check back later!' : 'Phiên này đang tạm dừng bán vé (hoặc đang dời lịch). Quý khách vui lòng chọn phiên khác hoặc quay lại sau!')
      return
    }
    if (isCancelled || isSuspended || isEnded) {
      setBookingError(isEnglish ? 'This event is currently unavailable for booking.' : 'Sự kiện hiện không thể đặt vé.')
      return
    }
    const isDeselecting = String(selectedSessionId) === String(sessionId)
    setBookingError('')
    setSelectedSessionId(isDeselecting ? null : sessionId)

    if (!isDeselecting) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const panelEl = bookingPanelRef.current
          const buttonEl = bookingButtonRef.current
          if (!panelEl) return
          const panelRect = panelEl.getBoundingClientRect()
          const buttonRect = buttonEl?.getBoundingClientRect()
          const headerOffset = 104
          const isFullyVisible =
            panelRect.top >= headerOffset &&
            (!buttonRect || buttonRect.bottom <= window.innerHeight - 16)

          if (!isFullyVisible) {
            let targetTop = window.scrollY + panelRect.top - headerOffset
            if (buttonRect) {
              const buttonOffsetInPanel = buttonRect.bottom - panelRect.top
              const maxPanelHeight = window.innerHeight - headerOffset - 24
              if (buttonOffsetInPanel > maxPanelHeight) {
                targetTop = window.scrollY + buttonRect.bottom - window.innerHeight + 24
              }
            }
            window.scrollTo({
              top: Math.max(0, targetTop),
              behavior: 'smooth',
            })
          }
        })
      })
    }
  }

  const activeDraft = readBookingDraft(event?.id)
  const [activeServerHold, setActiveServerHold] = useState(null)
  const [holdCountdown, setHoldCountdown] = useState(0)

  const activeHoldContextRef = useRef({ event: null, isPaused: false, selectedSessionId: null, selectedSessionTickets: [] })
  useEffect(() => {
    activeHoldContextRef.current = { event, isPaused, selectedSessionId, selectedSessionTickets }
  }, [event, isPaused, selectedSessionId, selectedSessionTickets])

  useEffect(() => {
    let isMounted = true
    const checkServerHold = async () => {
      const token = getAuthToken()
      const currentEvent = activeHoldContextRef.current.event
      if (!token || !currentEvent?.id) return
      try {
        const res = await fetchActiveHold(currentEvent.id)
        if (!isMounted) return
        if (res?.hasActiveHold && res.hold) {
          const {
            event: latestEvent,
            isPaused: latestPaused,
            selectedSessionId: currentSelectedSessionId,
            selectedSessionTickets: latestSessionTickets,
          } = activeHoldContextRef.current
          setActiveServerHold(res.hold)
          setHoldCountdown(res.hold.remainingSeconds || 0)
          if (res.hold.eventSessionId && !currentSelectedSessionId) {
            setSelectedSessionId(res.hold.eventSessionId)
          }
          const latestFirstVenue = latestEvent?.venues?.[0]
          // Sync server hold with local draft so ActiveHoldFloatingBar is guaranteed to display
          const currentDraft = readBookingDraft(latestEvent.id)
          const matchedSession = latestEvent.sessions?.find((s) => String(s.id) === String(res.hold.eventSessionId)) || latestEvent.sessions?.[0]
          const restoredCart = {
            ...(currentDraft || {}),
            eventId: latestEvent.id,
            eventTitle: latestEvent.title,
            eventSlug: latestEvent.slug,
            eventStartTime: latestEvent.start_time,
            eventEndTime: latestEvent.end_time,
            salesStatus: latestEvent.sales_status,
            sales_status: latestEvent.sales_status,
            isPaused: latestPaused,
            is_paused: latestPaused,
            venueSummary: latestEvent.venue?.summary || venueSummary(latestFirstVenue),
            selectedSession: matchedSession,
            availableTicketTypes: latestSessionTickets,
            seatingRules: latestEvent.seating_rules || {},
            additionalTerms: latestEvent.additional_terms || '',
            refundPolicy: latestEvent.refund_policy || null,
            requireAttendeeInfo: Boolean(latestEvent.require_attendee_info),
            items: res.hold.items || currentDraft?.items || [],
            selectedSeatIds: res.hold.selectedSeatIds || currentDraft?.selectedSeatIds || [],
            holdId: res.hold.id,
            holdExpiresAt: res.hold.expiresAt,
            hold_expires_at: res.hold.expiresAt,
            orderId: res.hold.orderId || currentDraft?.orderId || null,
            currentStep: res.hold.orderId ? 4 : (res.hold.selectedSeatIds?.length > 0 || res.hold.items?.length > 0) ? 2 : 1,
          }
          saveBookingDraft(restoredCart)
        } else {
          setActiveServerHold(null)
        }
      } catch {
        // Not authenticated or network error
      }
    }
    checkServerHold()
    return () => { isMounted = false }
  }, [event?.id])

  useEffect(() => {
    if (!activeServerHold?.expiresAt) return
    const timer = setInterval(() => {
      const left = secondsLeft(activeServerHold.expiresAt)
      setHoldCountdown(left)
      if (left <= 0) {
        setActiveServerHold(null)
        clearBookingDraft(event?.id)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [activeServerHold?.expiresAt, event?.id])

  useEffect(() => {
    const handleDraftCleared = (e) => {
      if (!e.detail?.eventId || String(e.detail.eventId) === String(event?.id)) {
        setActiveServerHold(null)
        setHoldCountdown(0)
      }
    }
    window.addEventListener('eventhub-booking-draft-cleared', handleDraftCleared)
    return () => window.removeEventListener('eventhub-booking-draft-cleared', handleDraftCleared)
  }, [event?.id])

  const isHoldingForThisEvent = Boolean(
    (activeServerHold && holdCountdown > 0) ||
    (hasActiveSeatHold(activeDraft) && event && String(activeDraft?.eventId) === String(event.id))
  )

  useEffect(() => {
    if (isHoldingForThisEvent && activeDraft?.selectedSession?.id && !selectedSessionId) {
      setSelectedSessionId(activeDraft.selectedSession.id)
    }
  }, [isHoldingForThisEvent, activeDraft?.selectedSession?.id, selectedSessionId])

  const handleBook = () => {
    if (requireLogin()) return
    if (isPaused) {
      setBookingError(isEnglish ? 'Ticket sales are currently paused. The organizer is not accepting new bookings at this time!' : 'Sự kiện đang tạm dừng bán vé. Ban tổ chức hiện không nhận thêm đơn đặt vé mới!')
      return
    }
    if (isCancelled || isSuspended || isEnded) {
      setBookingError(isEnglish ? 'This event is currently unavailable for booking.' : 'Sự kiện hiện không khả dụng để đặt vé.')
      return
    }
    if (!selectedSession) return
    if (isPastTime(selectedSession?.end_time || getEventEndTime(event), currentTime)) {
      setBookingError(isEnglish ? 'This event or showtime has expired and cannot be booked.' : 'Sự kiện hoặc suất diễn đã hết hạn, không thể mua vé.')
      return
    }
    setBookingError('')

    const baseCart = {
      eventId: event.id,
      eventTitle: event.title,
      eventSlug: event.slug,
      eventStartTime: event.start_time,
      eventEndTime: event.end_time,
      salesStatus: event.sales_status,
      sales_status: event.sales_status,
      isPaused: isPaused,
      is_paused: isPaused,
      pauseReason: pauseReasonText,
      pause_reason: pauseReasonText,
      pauseNote: pauseReasonText,
      pause_note: pauseReasonText,
      venueSummary: event.venue?.summary || venueSummary(firstVenue),
      selectedSession,
      availableTicketTypes: selectedSessionTickets,
      seatingRules: event.seating_rules || {},
      additionalTerms: event.additional_terms || '',
      refundPolicy: event.refund_policy || null,
      policyFileUrl: event.refund_policy?.policy_file_url || null,
      policyFileName: event.refund_policy?.policy_file_name || null,
      policyFileSize: event.refund_policy?.policy_file_size || null,
      requireAttendeeInfo: Boolean(event.require_attendee_info),
      items: [],
    }

    const hasMatchingHold = Boolean(
      isHoldingForThisEvent &&
      String(activeDraft?.selectedSession?.id) === String(selectedSession.id)
    )

    if (hasMatchingHold) {
      const cartToPass = { ...baseCart, ...activeDraft }
      const targetPath = getResumeBookingPath(cartToPass)
      navigate(targetPath, {
        state: {
          cart: cartToPass,
        },
      })
      return
    }

    // Check if Virtual Waiting Room is enabled for this event
    const isWaitingRoomEnabled = Boolean(event.waiting_room_config?.enabled)
    const existingBookingToken =
      sessionStorage.getItem('eventhub_booking_token') ||
      localStorage.getItem('eventhub_booking_token')

    if (isWaitingRoomEnabled && !existingBookingToken) {
      navigate(`/events/${event.id}/queue`, {
        state: {
          cart: baseCart,
        },
      })
      return
    }

    navigate('/booking/seats', {
      state: {
        cart: baseCart,
      },
    })
  }

  const rawOverview =
    descriptionQuery.data?.description ||
    event?.description ||
    descriptionQuery.data?.short_description ||
    event?.short_description ||
    (isEnglish ? 'Detailed information will be updated soon.' : 'Thông tin chi tiết đang được cập nhật.')
  const isOverviewLoading = descriptionQuery.isLoading && !descriptionQuery.data && !event?.description
  const overview = useMemo(() => formatOverviewHtml(rawOverview, isEnglish), [rawOverview, isEnglish])
  const sanitizedOverview = useMemo(() => sanitizeHtml(overview), [overview])

  useEffect(() => {
    const el = overviewContentRef.current
    if (!el) return

    const checkOverflow = () => {
      setIsOverviewOverflowing(el.scrollHeight > 190)
    }

    checkOverflow()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(checkOverflow)
      observer.observe(el)
      return () => observer.disconnect()
    }
  }, [sanitizedOverview])

  if (eventQuery.isLoading && !event) {
    return (
      <div className="overflow-x-hidden animate-pulse">
        <div className="min-h-[420px] sm:min-h-[520px] bg-slate-900/70 border-b border-white/5 flex items-end">
          <div className="mx-auto w-full max-w-7xl px-4 pb-12 sm:px-6 lg:px-8 space-y-4">
            <div className="h-6 w-28 rounded-full bg-white/10" />
            <div className="h-10 w-3/4 max-w-2xl rounded-xl bg-white/10" />
            <div className="h-5 w-1/2 max-w-xl rounded-lg bg-white/10" />
          </div>
        </div>
        <div className="mx-auto grid w-full max-w-7xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)] lg:px-8">
          <div className="space-y-8">
            <div className="h-56 rounded-[24px] border border-white/5 bg-slate-900/50" />
            <div className="h-64 rounded-[24px] border border-white/5 bg-slate-900/50" />
          </div>
          <div className="h-72 rounded-[24px] border border-white/5 bg-slate-900/50" />
        </div>
      </div>
    )
  }

  if (eventQuery.isError || !event) {
    return (
      <div className="pt-24 pb-12">
        <StatePanel message={isEnglish ? 'Could not find this public event.' : 'Không tìm thấy sự kiện công khai này.'} tone="error" />
      </div>
    )
  }

  const heroImage = event.banner_url || event.thumbnail_url
  const firstVenue = event.venues?.[0]
  const eventEndTime = getEventEndTime(event)
  const eventExpired = isPastTime(eventEndTime, currentTime)
  const selectedSessionExpired = selectedSession ? isPastTime(selectedSession.end_time || eventEndTime, currentTime) : false

  const handleToggleOverview = () => {
    setOverviewOpen((prev) => {
      const next = !prev
      if (!next && overviewCardRef.current) {
        const rect = overviewCardRef.current.getBoundingClientRect()
        if (rect.top < 0) {
          overviewCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      }
      return next
    })
  }

  return (
    <div className="overflow-x-hidden">
      <section className="relative min-h-[500px] sm:min-h-[560px] lg:h-[660px] xl:h-[700px] overflow-hidden flex items-end">
        {/* Ảnh banner: sắc nét hoàn toàn từ đỉnh xuống thân, chỉ mờ dần ở chân ảnh */}
        {heroImage && (
          <img
            src={heroImage}
            alt={event.title}
            decoding="async"
            fetchPriority="high"
            className="absolute inset-0 h-full w-full object-cover object-center"
            style={{
              WebkitMaskImage: 'linear-gradient(to bottom, black 0%, black 60%, rgba(0,0,0,0.6) 80%, transparent 100%)',
              maskImage: 'linear-gradient(to bottom, black 0%, black 60%, rgba(0,0,0,0.6) 80%, transparent 100%)',
            }}
          />
        )}

        {/* Lớp làm mờ mờ CHỈ ở chân banner để hòa mềm mại với nền */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-36 sm:h-48 backdrop-blur-[6px]"
          style={{
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 50%, black 100%)',
            maskImage: 'linear-gradient(to bottom, transparent 0%, black 50%, black 100%)',
          }}
        />

        {/* Lớp chuyển màu gradient chỉ ở chân banner để làm nổi bật thông tin và hòa nền */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-72 sm:h-96 bg-gradient-to-t from-[#030712] via-[#030712]/70 via-45% to-transparent" />

        {/* Ánh sáng dạ quang xanh primary nhẹ ở đáy */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-[radial-gradient(ellipse_at_bottom,_var(--color-primary)_0%,_transparent_70%)] opacity-20 mix-blend-screen" />

        <div className="relative z-10 mx-auto flex h-full w-full max-w-7xl items-end px-4 pt-28 pb-12 sm:px-6 sm:pb-14 lg:px-8 lg:pb-16">
          <div className="min-w-0 max-w-4xl">
            {event.category?.name && (
              <span
                className="inline-flex items-center rounded-full border border-[#C99A47]/70 bg-black/60 px-3.5 py-1 text-xs font-bold uppercase backdrop-blur-md shadow-[0_0_14px_rgba(201,154,71,0.5)]"
                style={{ color: '#E6C17A' }}
              >
                {getCategoryName(event.category, isEnglish)}
              </span>
            )}
            <h1 className="mt-2.5 break-words font-display text-3xl font-black leading-tight text-white sm:mt-3 sm:text-4xl lg:text-5xl drop-shadow-xl">
              {isEnglish ? translateEventTitle(event.title, true) : event.title}
            </h1>
            {event.short_description && (
              <p className="mt-2 max-w-3xl break-words text-sm leading-relaxed text-slate-200/90 sm:mt-2.5 sm:text-base drop-shadow-md">
                {isEnglish ? (translatePhrase(event.short_description, 'en') || event.short_description) : event.short_description}
              </p>
            )}
            <div className="mt-3.5 flex max-w-full flex-wrap items-center gap-x-5 gap-y-2 text-xs sm:mt-4 sm:text-sm text-slate-200">
              <Info icon={UserCircle} text={`${isEnglish ? 'Organizer:' : 'Ban tổ chức:'} ${formatOrganizerName(event.organizer?.full_name || 'EventHub', isEnglish)}`} />
              <Info icon={Calendar} text={`${formatDateTime(event.start_time, isEnglish)} - ${formatDateTime(event.end_time, isEnglish)}`} />
              <Info icon={MapPin} text={venueSummary(event.venue, isEnglish) || venueSummary(firstVenue, isEnglish)} />
            </div>
          </div>
        </div>
      </section>

      {/* Prominent Announcement Banner for Suspended Event */}
      {!isCancelled && isSuspended && (
        <div className="relative z-10 mx-auto w-full max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
          <div className="relative overflow-hidden rounded-[24px] border border-red-500/40 bg-gradient-to-r from-red-950/70 via-red-900/40 to-slate-900/80 p-6 sm:p-7 shadow-[0_8px_32px_rgba(239,68,68,0.2)] backdrop-blur-md">
            <div className="flex items-start gap-4">
              <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-red-500/20 text-red-400 border border-red-500/30">
                <AlertTriangle className="size-6" />
              </div>
              <div className="min-w-0 flex-1">
                <span className="rounded-full bg-red-500/20 px-3 py-0.5 text-xs font-black uppercase tracking-wider text-red-300 border border-red-500/30">
                  {isEnglish ? 'Moderation Warning' : 'Cảnh báo kiểm duyệt'}
                </span>
                <h3 className="mt-2 font-display text-xl sm:text-2xl font-black text-white">
                  {isEnglish ? 'Event Suspended' : 'Sự kiện tạm dừng hoạt động'}
                </h3>
                <p className="mt-2 text-sm sm:text-base leading-relaxed text-red-100/90">
                  {isEnglish ? 'The event is temporarily suspended by platform administration.' : 'Sự kiện đang tạm thời bị đình chỉ bởi Ban quản trị nền tảng.'}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="relative z-10 mx-auto grid w-full max-w-7xl gap-10 px-4 pt-12 pb-16 sm:pt-16 sm:pb-20 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)] lg:px-8">
        <section className="min-w-0 space-y-10">
          {/* Tổng quan Bento Card */}
          <article
            ref={overviewCardRef}
            className="glass-panel min-w-0 overflow-hidden rounded-[24px] border-primary/20 p-6 sm:p-7 shadow-[0_8px_32px_0_rgba(6,182,212,0.1)] relative"
          >
            <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,_var(--color-primary)_0%,_transparent_60%)] opacity-10" />
            <div>
              <h2 className="font-display text-2xl font-black text-white drop-shadow-md">
                {isEnglish ? 'Overview' : 'Tổng quan'}
              </h2>
            </div>
            <div className="mt-4 block w-full min-w-0 text-left ql-bubble relative">
              <div
                className={cn(
                  'relative transition-all duration-300 ease-in-out',
                  !overviewOpen && isOverviewOverflowing
                    ? 'max-h-[190px] sm:max-h-[220px] overflow-hidden'
                    : 'max-h-none overflow-visible',
                )}
                style={
                  !overviewOpen && isOverviewOverflowing
                    ? {
                      WebkitMaskImage: 'linear-gradient(to bottom, black 0%, black 45%, transparent 100%)',
                      maskImage: 'linear-gradient(to bottom, black 0%, black 45%, transparent 100%)',
                    }
                    : undefined
                }
              >
                <div
                  ref={overviewContentRef}
                  className="block max-w-full text-sm sm:text-base leading-relaxed text-slate-300 font-normal ql-editor ql-content description-html p-0 !max-h-none [&_*]:max-w-full [&_table]:block [&_table]:overflow-x-auto [word-break:normal] [overflow-wrap:break-word] hyphens-none"
                >
                  {isOverviewLoading ? (
                    <div className="space-y-3 py-2 animate-pulse" aria-busy="true">
                      <div className="h-4 w-3/4 rounded bg-white/10" />
                      <div className="h-4 w-full rounded bg-white/10" />
                      <div className="h-4 w-5/6 rounded bg-white/10" />
                      <div className="h-36 w-full rounded-xl bg-white/5" />
                    </div>
                  ) : (
                    <div dangerouslySetInnerHTML={{ __html: sanitizedOverview }} />
                  )}
                </div>

                {/* Lớp phủ mờ mờ ở chân nội dung ngay phía trên mũi tên */}
                {!overviewOpen && isOverviewOverflowing && (
                  <div
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[var(--color-panel)] via-[var(--color-panel)]/80 to-transparent"
                    aria-hidden="true"
                  />
                )}
              </div>

              {isOverviewOverflowing && (
                <button
                  type="button"
                  onClick={handleToggleOverview}
                  className={cn(
                    'w-full grid place-items-center text-white/80 transition hover:text-primary outline-none cursor-pointer py-1',
                    !overviewOpen ? '-mt-7 relative z-10' : 'mt-4',
                  )}
                  aria-expanded={overviewOpen}
                  title={overviewOpen ? (isEnglish ? 'Collapse content' : 'Thu gọn nội dung') : (isEnglish ? 'View full content' : 'Xem thêm toàn bộ nội dung')}
                >
                  {overviewOpen ? (
                    <ChevronUp className="size-6 transition-transform hover:-translate-y-0.5" />
                  ) : (
                    <ChevronDown className="size-6 transition-transform hover:translate-y-0.5" />
                  )}
                </button>
              )}
            </div>
          </article>

          {/* Lịch diễn Bento Card */}
          <section id="booking-section" className="glass-panel min-w-0 overflow-hidden rounded-[24px] border-primary/20 shadow-[0_8px_32px_0_rgba(6,182,212,0.1)] relative">
            <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_bottom_left,_var(--color-primary)_0%,_transparent_60%)] opacity-10" />
            <div className="flex items-center justify-between border-b border-white/5 bg-white/5 px-4 sm:px-8 py-4 sm:py-5">
              <h2 className="font-display text-xl sm:text-2xl font-black text-white drop-shadow-md">
                {isEnglish ? 'Showtimes' : 'Lịch diễn'}
              </h2>
            </div>

            <div className="space-y-4 p-4 sm:p-8">
              {event.sessions?.length ? (
                event.sessions.map((session) => {
                  const tickets = ticketsBySession.get(String(session.id)) || []
                  const sessionExpired = isPastTime(session.end_time || eventEndTime, currentTime)
                  const selected = String(selectedSessionId) === String(session.id)
                  const expanded = expandedSessionId === session.id

                  return (
                    <div
                      key={session.id}
                      className={cn(
                        'rounded-[16px] bg-slate-900/50 border border-white/5 transition-all',
                        selected && 'ring-2 ring-primary bg-primary/5',
                      )}
                    >
                      {/* Header row: expand toggle + info + select button */}
                      <div className="flex w-full items-start gap-3 px-1 py-3">
                        {/* Nút mũi tên expand — chỉ xổ/thu thông tin vé */}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSessionId((cur) => (cur === session.id ? null : session.id))
                          }
                          className="mt-1 shrink-0 text-white transition hover:text-primary"
                          aria-label={expanded ? (isEnglish ? 'Collapse' : 'Thu gọn') : (isEnglish ? 'View ticket details' : 'Xem thông tin vé')}
                        >
                          <ChevronDown
                            className={cn('size-5 transition', expanded && 'rotate-180')}
                          />
                        </button>

                        {/* Thông tin suất diễn */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm font-semibold text-white">
                              {formatTime(session.start_time, isEnglish)} - {formatTime(session.end_time, isEnglish)}
                            </p>
                          </div>
                          <p className="font-bold text-primary">
                            {formatShortDate(session.start_time, isEnglish)}
                          </p>
                          <p className="mt-1 break-words text-sm text-muted">
                            {formatSessionName(session.session_name, isEnglish) || venueSummary(session.venue, isEnglish)}
                          </p>
                        </div>

                        {/* Nút Chọn — chỉ chọn suất diễn cho booking */}
                        {(() => {
                          const sessionPaused = isPaused || pausedSessionIds.has(String(session.id))
                          return (
                            <button
                              type="button"
                              onClick={() => selectSession(session.id)}
                              disabled={sessionExpired || sessionPaused || isCancelled || isSuspended || isEnded}
                              className={cn(
                                'shrink-0 rounded-full px-5 py-2.5 text-sm font-bold transition-all',
                                sessionExpired && 'cursor-not-allowed bg-slate-800 text-slate-500 border border-slate-700',
                                sessionPaused && 'cursor-not-allowed bg-amber-950/40 text-amber-300/80 border border-amber-500/30',
                                (isCancelled || isSuspended || isEnded) && 'cursor-not-allowed bg-slate-800 text-slate-500 border border-slate-700',
                                !sessionExpired && !sessionPaused && !isCancelled && !isSuspended && !isEnded && selected && 'shadow-[0_0_16px_rgba(201,154,71,0.5)] scale-[1.03]',
                                !sessionExpired && !sessionPaused && !isCancelled && !isSuspended && !isEnded && !selected && 'bg-white/10 text-white hover:bg-white/20 border border-white/10 hover:border-white/30',
                              )}
                              style={!sessionExpired && !sessionPaused && !isCancelled && !isSuspended && !isEnded && selected ? { background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' } : {}}
                            >
                              {sessionExpired
                                ? (isEnglish ? 'Expired' : 'Đã hết hạn')
                                : session.status === 'POSTPONED' || pausedSessionIds.has(String(session.id))
                                  ? (isEnglish ? 'Rescheduling' : 'Đang dời lịch')
                                  : sessionPaused
                                    ? (isEnglish ? 'Paused' : 'Tạm dừng bán')
                                    : selected
                                      ? (isEnglish ? 'Selected' : 'Đã chọn')
                                      : (isEnglish ? 'Select' : 'Chọn')}
                            </button>
                          )
                        })()}
                      </div>

                      {/* Danh sách vé (chỉ hiện khi expanded) */}
                      {expanded && (
                        <div className="pb-5 pt-2 px-5">
                          <h3 className="mb-4 font-bold text-slate-300">{isEnglish ? 'Ticket Information' : 'Thông tin vé'}</h3>
                          <div className="space-y-3">
                            {tickets.length ? (
                              tickets.map((ticketType) => {
                                const isSpecificPaused = Array.isArray(event?.sales_blocks) && event.sales_blocks.some(
                                  (b) => !b.released_at && b.metadata?.scope === 'SPECIFIC' && String(b.metadata?.ticket_type_id) === String(ticketType.id)
                                )
                                const isTicketPaused = isPaused || isSpecificPaused || pausedSessionIds.has(String(session.id))
                                const soldOut = isSoldOut(ticketType)
                                const saleOpen = !sessionExpired && !isTicketPaused && isSaleOpen(ticketType, currentTime) && !soldOut
                                const totalQuantity = ticketTotal(ticketType)
                                const availableQuantity = ticketAvailable(ticketType)
                                return (
                                  <div
                                    key={ticketType.id}
                                    className={cn(
                                      'grid min-h-20 w-full gap-4 rounded-xl border px-5 py-4 text-left md:grid-cols-[minmax(0,1fr)_170px]',
                                      isTicketPaused && 'border-amber-500/20 bg-amber-950/20 text-slate-300',
                                      !isTicketPaused && saleOpen && 'border-primary/30 bg-primary/5 text-white',
                                      !isTicketPaused && !saleOpen && !soldOut && 'border-white/10 bg-white/5 text-slate-400',
                                      !isTicketPaused && soldOut && 'border-rose-500/30 bg-rose-500/5 text-rose-200',
                                    )}
                                  >
                                    <div className="max-w-3xl min-w-0">
                                      <p className={cn('font-bold text-lg', saleOpen ? 'text-primary drop-shadow-sm' : 'text-inherit')}>
                                        {isEnglish ? translateTicketName(ticketType.name, true) : ticketType.name}
                                      </p>
                                      {ticketType.description && (
                                        <p className={cn('mt-1 max-w-2xl whitespace-pre-line text-sm leading-6', saleOpen ? 'text-slate-300' : 'text-inherit')}>
                                          {isEnglish ? (translatePhrase(ticketType.description, 'en') || ticketType.description) : ticketType.description}
                                        </p>
                                      )}
                                    </div>
                                    <div className="self-start text-right">
                                      <p className={cn('font-display text-xl font-bold', saleOpen ? 'text-white' : 'text-inherit')}>
                                        {formatPrice(ticketType.price, isEnglish)}
                                      </p>
                                      <span className={cn('mt-2 inline-flex rounded-full px-3 py-1 text-xs font-bold', isTicketPaused ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : saleOpen ? 'bg-primary/20 text-primary border border-primary/30' : soldOut ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'bg-white/10 text-slate-400 border border-white/10')}>
                                        {isTicketPaused ? (isEnglish ? 'Sales Paused' : 'Tạm dừng bán vé') : (isEnglish ? `${availableQuantity}/${totalQuantity} left` : `Còn ${availableQuantity}/${totalQuantity}`)}
                                      </span>
                                      {!saleOpen && !isPaused && (
                                        <span className={cn('mt-2 inline-flex rounded-full px-3 py-1 text-xs font-bold ml-2', soldOut ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : sessionExpired ? 'bg-slate-700/50 text-slate-400' : 'bg-white/10 text-slate-400')}>
                                          {soldOut ? (isEnglish ? 'Sold out' : 'Hết vé') : sessionExpired ? (isEnglish ? 'Expired' : 'Đã hết hạn') : (isEnglish ? 'Not open for sale' : 'Vé chưa mở bán')}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )
                              })
                            ) : (
                              <StatePanel message={isEnglish ? 'Tickets are being updated.' : 'Vé đang được cập nhật.'} compact />
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })
              ) : eventQuery.isPlaceholderData ? (
                <div className="space-y-3 animate-pulse">
                  <div className="h-20 rounded-[16px] bg-slate-900/50 border border-white/5" />
                  <div className="h-20 rounded-[16px] bg-slate-900/50 border border-white/5" />
                </div>
              ) : (
                <StatePanel message={isEnglish ? 'Showtimes are being updated.' : 'Lịch diễn đang được cập nhật.'} compact />
              )}
            </div>
          </section>

          <section>
            <h2 className="mb-6 font-display text-2xl font-black text-white drop-shadow-md">
              {isEnglish ? 'Location & Venues' : 'Địa điểm'}
            </h2>
            <div className="space-y-6">
              {event.venues?.length ? (
                event.venues.map((venue) => {
                  const mapUrl = getGoogleMapUrl(venue)

                  return (
                    <div key={venue.id} className="glass-panel overflow-hidden rounded-[24px] border-primary/20 shadow-[0_8px_32px_0_rgba(6,182,212,0.1)] relative">
                      <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_bottom_right,_var(--color-primary)_0%,_transparent_60%)] opacity-10" />
                      {mapUrl ? (
                        <iframe
                          title={isEnglish ? `Map of ${venue.name}` : `Bản đồ ${venue.name}`}
                          src={mapUrl}
                          className="h-80 w-full border-0 md:h-[420px]"
                          loading="lazy"
                          referrerPolicy="no-referrer-when-downgrade"
                          allowFullScreen
                        />
                      ) : (
                        <div className="grid h-64 place-items-center border-b border-white/5 bg-slate-900/50 text-slate-400">
                          {isEnglish ? 'No map coordinates for this venue yet.' : 'Chưa có tọa độ bản đồ cho địa điểm này.'}
                        </div>
                      )}
                      <div className="p-8 border-t border-white/5">
                        <h3 className="font-display text-xl font-bold text-white">{isEnglish ? (translatePhrase(venue.name, 'en') || venue.name) : venue.name}</h3>
                        <p className="mt-2 text-sm text-slate-300">{venueSummary(venue, isEnglish)}</p>
                        {venue.description && <p className="mt-4 text-sm text-slate-400">{isEnglish ? (translatePhrase(venue.description, 'en') || venue.description) : venue.description}</p>}
                      </div>
                    </div>
                  )
                })
              ) : eventQuery.isPlaceholderData ? (
                <div className="h-64 rounded-[24px] border border-white/5 bg-slate-900/50 animate-pulse" />
              ) : (
                <StatePanel message={isEnglish ? 'Venue is being updated.' : 'Địa điểm đang được cập nhật.'} compact />
              )}
            </div>
          </section>



          {/* Chính sách & Điều khoản tham dự */}
          {event.additional_terms && (
            <section>
              <h2 className="mb-6 font-display text-2xl font-black text-white drop-shadow-md">
                {isEnglish ? 'Policy & Terms of Attendance' : 'Chính sách & Điều khoản tham dự'}
              </h2>
              <div className="glass-panel relative overflow-hidden rounded-[24px] border border-white/10 p-6 md:p-8">
                <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-300">
                  {event.additional_terms}
                </div>
              </div>
            </section>
          )}
        </section>

        <aside
          ref={bookingPanelRef}
          className="glass-panel min-w-0 h-fit rounded-[20px] sm:rounded-[24px] p-5 sm:p-8 lg:sticky lg:top-28 border-primary/20 shadow-[0_8px_32px_0_rgba(6,182,212,0.15)] relative overflow-hidden"
        >
          <div className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_-20%,_var(--color-primary)_0%,_transparent_60%)] opacity-20" />
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-black text-white drop-shadow-md">
                {isEnglish ? 'Event Tickets' : 'Vé sự kiện'}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleFavorite}
                disabled={favoriteMutation.isPending}
                className={cn(
                  'grid size-10 place-items-center rounded-full border transition-all duration-200 outline-none cursor-pointer',
                  event.is_favorited
                    ? 'border-red-500/60 bg-red-500/20 text-red-500 shadow-[0_0_15px_rgba(239,68,68,0.35)]'
                    : 'border-white/15 bg-white/5 text-slate-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400',
                )}
                title={event.is_favorited ? (isEnglish ? 'Remove from favorites' : 'Bỏ yêu thích sự kiện') : (isEnglish ? 'Save to favorites' : 'Lưu vào danh sách yêu thích')}
                aria-label={event.is_favorited ? (isEnglish ? 'Remove from favorites' : 'Bỏ yêu thích') : (isEnglish ? 'Favorite' : 'Yêu thích')}
              >
                <Heart
                  className={cn(
                    'size-5 transition-transform duration-200 active:scale-90',
                    event.is_favorited && 'fill-current drop-shadow-[0_0_8px_rgba(239,68,68,0.6)]',
                  )}
                />
              </button>
            </div>
          </div>

          <div className="mt-6 space-y-4">
            {selectedSession ? (
              <>
                <div className="rounded-2xl border border-primary/20 bg-primary/5 p-5 shadow-inner">
                  <p className="text-[10px] font-black uppercase tracking-widest text-primary">
                    {isEnglish ? 'Selected Showtime' : 'Suất diễn đã chọn'}
                  </p>
                  <h3 className="mt-2 font-bold text-white text-lg">
                    {formatShortDate(selectedSession.start_time, isEnglish)}
                  </h3>
                  <p className="mt-1 text-sm text-slate-300">
                    {formatTime(selectedSession.start_time, isEnglish)} - {formatTime(selectedSession.end_time, isEnglish)}
                  </p>
                  <p className="mt-2 text-sm text-slate-400">
                    {formatSessionName(selectedSession.session_name, isEnglish) || venueSummary(selectedSession.venue, isEnglish)}
                  </p>
                </div>
                <p className="mt-4 text-sm italic text-slate-400 text-center">
                  {isEnglish ? 'Quantity & seats will be selected in the next step' : 'Số lượng & chỗ ngồi sẽ chọn ở bước kế tiếp'}
                </p>
              </>
            ) : (
              <StatePanel message={isEnglish ? 'Please select a showtime to continue' : 'Vui lòng chọn suất diễn ở bên để tiếp tục'} compact />
            )}
          </div>

          <div className="mt-8 border-t border-white/10 pt-8">
            {/* Warning note inside booking panel */}
            {isCancelled && (
              <div className="mb-5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200 flex items-start gap-2.5">
                <XCircle className="size-4 shrink-0 text-rose-400 mt-0.5" />
                <span className="leading-relaxed">
                  <strong>{isEnglish ? 'Event Cancelled:' : 'Sự kiện đã bị hủy:'}</strong> {isEnglish ? 'Tickets cannot be purchased for this event.' : 'Không thể mua vé cho sự kiện này.'}
                </span>
              </div>
            )}
            {isEnded && !isCancelled && (
              <p className="mb-5 text-center text-xs text-slate-400 italic leading-relaxed">
                <strong>{isEnglish ? 'Ended:' : 'Đã kết thúc:'}</strong> {isEnglish ? 'The event has concluded and ticket sales are closed.' : 'Sự kiện đã diễn ra và đã đóng cổng bán vé.'}
              </p>
            )}

            {bookingError && (
              <p className="mb-6 rounded-xl border border-error/30 bg-error/10 p-4 text-sm text-error">
                {bookingError}
              </p>
            )}
            <button
              ref={bookingButtonRef}
              type="button"
              onClick={handleBook}
              disabled={isCancelled || isSuspended || isEnded || selectedSessionExpired || !selectedSession}
              className={cn(
                'w-full py-4 text-lg font-bold rounded-full transition-all select-none',
                (isCancelled || isSuspended || isEnded)
                  ? 'bg-slate-800 text-slate-400 border border-white/10 cursor-not-allowed opacity-60'
                  : 'hover:brightness-110 hover:shadow-[0_0_28px_rgba(201,154,71,0.7)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer'
              )}
              style={
                (isCancelled || isSuspended || isEnded)
                  ? undefined
                  : { background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }
              }
            >
              {isHiddenByOrganizer
                ? (isEnglish ? 'Event Hidden' : 'Sự kiện đang tạm ẩn')
                : isCancelled
                  ? (isEnglish ? 'Event Cancelled' : 'Sự kiện đã bị hủy')
                  : isSuspended
                    ? (isEnglish ? 'Event Suspended' : 'Sự kiện bị đình chỉ')
                    : isEnded
                      ? (isEnglish ? 'Event Ended' : 'Sự kiện đã kết thúc')
                      : selectedSessionExpired
                        ? (isEnglish ? 'Showtime Expired' : 'Suất diễn đã hết hạn')
                        : (!selectedSession && eventExpired)
                          ? (isEnglish ? 'Expired' : 'Đã hết hạn')
                          : (isHoldingForThisEvent && String(activeDraft?.selectedSession?.id) === String(selectedSession?.id))
                            ? (isEnglish ? 'Continue Booking (Holding Seats)' : 'Tiếp tục đặt vé (Đang giữ ghế)')
                            : selectedSession
                              ? (isEnglish ? 'Book Now' : 'Đặt vé ngay')
                              : (isEnglish ? 'Select showtime to book tickets' : 'Chọn suất diễn để đặt vé')}
            </button>
          </div>
        </aside>
      </div>

      {/* ── Sticky Mobile Booking Bar (visible on < lg) ── */}
      <div className="fixed bottom-16 inset-x-0 z-30 flex items-center justify-between border-t border-white/10 bg-[#081126]/95 px-4 py-3 backdrop-blur-xl lg:hidden shadow-[0_-4px_20px_rgba(0,0,0,0.5)]">
        <div className="min-w-0 flex-1 pr-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 truncate">
            {selectedSession ? formatShortDate(selectedSession.start_time, isEnglish) : (isEnglish ? 'Price from' : 'Giá vé từ')}
          </p>
          <p className="text-base font-extrabold text-[#E6C17A] truncate">
            {selectedSessionTickets.length > 0
              ? formatPrice(Math.min(...selectedSessionTickets.map(t => Number(t.price || 0))), isEnglish)
              : formatPrice(event.min_price || event.price_range?.min || 0, isEnglish)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (selectedSession) {
              handleBook()
            } else {
              const el = document.getElementById('booking-section')
              if (el) el.scrollIntoView({ behavior: 'smooth' })
            }
          }}
          disabled={isCancelled || isSuspended || isEnded || selectedSessionExpired}
          className="rounded-full px-5 py-2.5 text-sm font-extrabold shadow-md transition-all active:scale-95 disabled:opacity-50"
          style={
            (isCancelled || isSuspended || isEnded)
              ? { background: '#1e293b', color: '#94a3b8' }
              : { background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }
          }
        >
          {isCancelled
            ? (isEnglish ? 'Cancelled' : 'Đã hủy')
            : isEnded
              ? (isEnglish ? 'Ended' : 'Đã kết thúc')
              : selectedSession
                ? (isEnglish ? 'Book Now' : 'Đặt vé ngay')
                : (isEnglish ? 'Select showtime' : 'Chọn suất diễn')}
        </button>
      </div>
    </div>
  )
}

function Info({ icon: Icon, text }) {
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5">
      <Icon className="size-4 shrink-0 text-primary" />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  )
}

function StatePanel({ message, tone = 'default', compact = false }) {
  return (
    <div className={`${compact ? 'p-5' : 'mx-auto my-16 max-w-3xl p-10'} rounded-[16px] border text-center ${tone === 'error' ? 'border-error/30 bg-error/10 text-error shadow-[0_0_20px_rgba(239,68,68,0.15)]' : 'border-white/5 bg-slate-900/50 text-slate-400 backdrop-blur-sm'}`}>
      {message}
    </div>
  )
}

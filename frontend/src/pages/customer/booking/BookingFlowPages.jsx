import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Tag,
  Ticket,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { cancelOrder, checkoutOrder, fetchOrderStatus } from '@/services/orders.js'
import { checkTicketAvailability, fetchEventDetail, fetchSessionSeats, holdSeats, releaseSeatHolds, fetchActiveHold, cancelActiveHold } from '@/services/events.js'
import { waitingRoomService } from '@/services/waitingRoom.js'
import { TurnstileWidget } from '@/components/TurnstileWidget.jsx'
import { getProfile, syncSavedPhoneAfterPurchase } from '@/services/user.service.js'
import promotionService from '@/services/promotions.js'
import { getApiMessage } from '@/lib/messages.js'
import { QRCodeImage } from '@/components/QRCodeImage.jsx'
import { useToast } from '@/providers/ToastProvider.jsx'
import { cn } from '@/lib/utils.js'
import { generateRefundPolicyLines } from '@/utils/refundPolicy.js'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { translatePhrase } from '@/i18n/phraseDictionary.js'
import { cleanAndFormatVenue, translateTicketName } from '@/i18n/eventTranslations.js'
import {
  clearBookingDraft,
  formatCountdown,
  getResumeBookingPath,
  hasActiveSeatHold,
  readBookingDraft,
  saveBookingDraft,
  secondsLeft,
} from '@/utils/bookingDraft.js'

function formatPrice(value, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  const number = Number(value)
  if (!Number.isFinite(number) || number === 0) return isEnglish ? 'Free' : 'Miễn phí'
  return `${number.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} ${isEnglish ? 'VND' : '₫'}`
}

function formatSelectedTotal(value, selectedCount, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  if (Number(selectedCount || 0) <= 0) {
    return isEnglish ? '0 VND' : '0đ'
  }
  return formatPrice(value, isEnglish)
}

function formatFileSize(bytes) {
  const size = Number(bytes)
  if (!size || isNaN(size)) return ''
  const kb = size / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

function ticketAvailability(ticketType) {
  const total = Math.max(0, Number(ticketType?.quantity ?? 0))
  const available = Math.min(
    total,
    Math.max(0, Number(ticketType?.available_quantity ?? total)),
  )
  return { available, total }
}

function formatPauseReasonSuffix(reason, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  if (!reason) return ''
  const str = String(reason).trim()
  const SYSTEM_CODES = ['ORGANIZER_PAUSE', 'HIDE', 'SUSPENDED', 'ADMIN_PAUSE', 'REFUND_OVERDUE', 'CANCELLATION_REQUESTED', 'CANCELLING']
  if (!str || SYSTEM_CODES.includes(str)) return ''
  return isEnglish ? ` (Reason: ${str})` : ` (Lý do: ${str})`
}

function formatDateTime(value, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  if (!value) return isEnglish ? 'Updating' : 'Chưa cập nhật'
  try {
    const d = new Date(value)
    if (isNaN(d.getTime())) return isEnglish ? 'Updating' : 'Chưa cập nhật'
    return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d)
  } catch {
    return isEnglish ? 'Updating' : 'Chưa cập nhật'
  }
}

function paymentQrImageSrc(qrCode) {
  if (!qrCode) return ''
  if (/^(https?:|data:image\/)/i.test(qrCode)) return qrCode
  return `https://api.qrserver.com/v1/create-qr-code/?size=224x224&data=${encodeURIComponent(qrCode)}`
}

function requiresAttendeeInfo(cart) {
  return Boolean(cart?.requireAttendeeInfo ?? cart?.require_attendee_info)
}

function availabilityPayloadFromCart(cart) {
  return {
    event_id: cart.eventId,
    items: (cart.items || []).filter((item) => Number(item.quantity || 0) > 0).map((item) => ({
      ticket_type_id: item.ticketType.id,
      quantity: item.quantity,
      session_seat_ids: item.sessionSeatIds || [],
    })),
  }
}

function cartTotal(cart) {
  return (cart?.items || []).reduce(
    (sum, item) => sum + Number(item.ticketType.price || 0) * Number(item.quantity || 0),
    0,
  )
}

function promoDiscount(cart) {
  const promo = cart?.promo
  const subtotal = cartTotal(cart)
  if (!promo || subtotal <= 0 || subtotal < Number(promo.min_order_value || 0)) return 0

  let cappedDiscount =
    promo.discount_type === 'PERCENTAGE'
      ? Math.round((subtotal * Number(promo.discount_value || 0)) / 100)
      : Number(promo.discount_value || 0)

  if (
    promo.discount_type === 'PERCENTAGE' &&
    promo.max_discount !== null &&
    promo.max_discount !== undefined
  ) {
    cappedDiscount = Math.min(cappedDiscount, Number(promo.max_discount))
  }

  return Math.min(Math.max(0, cappedDiscount), subtotal)
}

function payableTotal(cart) {
  return Math.max(0, cartTotal(cart) - promoDiscount(cart))
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function seatMapMetrics(seats, seatMap) {
  const layout = buildSeatLayout(seats, seatMap)
  if (layout) return layout
  return null
}

const SEAT_WIDTH = 28
const SEAT_HEIGHT = 28
const SEAT_X_GAP = 8
const SEAT_LAYOUT_PADDING = 20
const SAME_ROW_MESSAGE = 'C\u00e1c gh\u1ebf trong c\u00f9ng m\u1ed9t \u0111\u01a1n ph\u1ea3i thu\u1ed9c c\u00f9ng m\u1ed9t h\u00e0ng.'
const ADJACENT_SEATS_MESSAGE = 'Vui l\u00f2ng ch\u1ecdn c\u00e1c gh\u1ebf li\u1ec1n k\u1ec1 nhau.'
const AISLE_SEATS_MESSAGE = 'C\u00e1c gh\u1ebf \u0111\u00e3 ch\u1ecdn b\u1ecb ng\u0103n c\u00e1ch b\u1edfi l\u1ed1i \u0111i.'
const LONELY_SEAT_MESSAGE = 'L\u1ef1a ch\u1ecdn n\u00e0y s\u1ebd \u0111\u1ec3 l\u1ea1i m\u1ed9t gh\u1ebf tr\u1ed1ng \u0111\u01a1n l\u1ebb. Vui l\u00f2ng ch\u1ecdn c\u1ea3 hai gh\u1ebf ho\u1eb7c ch\u1ecdn v\u1ecb tr\u00ed kh\u00e1c.'
function seatId(seat) {
  return String(seat?.session_seat_id || seat?.id || '')
}

function seatNumberValue(seat) {
  const parsed = Number.parseInt(String(seat?.seat_number || '').match(/\d+/)?.[0] || '', 10)
  if (Number.isFinite(parsed)) return parsed
  const x = Number(seat?.x_position)
  return Number.isFinite(x) ? x : 0
}

function rowLabel(seat) {
  return String(seat?.row_label || '')
}

function getSeatDisplayName(seat) {
  if (seat?.row_label != null && seat?.seat_number != null && seat?.seat_number !== '') {
    return `${seat.row_label}${seat.seat_number}`
  }
  if (seat?.label && seat?.label !== seat?.row_label) {
    return String(seat.label)
  }
  return String(seat?.label || seat?.row_label || '?')
}

function isSeatAvailable(seat) {
  return !seat?.is_disabled && seat?.status === 'AVAILABLE'
}

function normalizeSeatingRules(raw) {
  return {
    require_adjacent_seats: Boolean(raw?.require_adjacent_seats),
    require_same_row: Boolean(raw?.require_same_row),
    disallow_single_seat_left: Boolean(raw?.disallow_single_seat_left),
    max_tickets_per_order: Number.isInteger(Number(raw?.max_tickets_per_order)) && Number(raw?.max_tickets_per_order) > 0
      ? Number(raw?.max_tickets_per_order)
      : 10,
  }
}

function isLightColor(color) {
  if (!color || typeof color !== 'string') return false
  const clean = color.replace('#', '').trim().toLowerCase()
  if (['fff', 'ffffff', 'white', 'f8fafc', 'f1f5f9', 'e2e8f0', 'cbd5e1'].includes(clean)) return true
  if (clean.length < 3) return false
  let r, g, b
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16)
    g = parseInt(clean[1] + clean[1], 16)
    b = parseInt(clean[2] + clean[2], 16)
  } else {
    r = parseInt(clean.substring(0, 2), 16)
    g = parseInt(clean.substring(2, 4), 16)
    b = parseInt(clean.substring(4, 6), 16)
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false
  const yiq = (r * 299 + g * 587 + b * 114) / 1000
  return yiq >= 140
}

function resolveDarkCanvasBg(canvasBg) {
  if (!canvasBg || isLightColor(canvasBg)) {
    return '#0F172A'
  }
  return canvasBg
}

function buildSeatLayout(seats, seatMap) {
  const positioned = (seats || []).filter((seat) => Number.isFinite(Number(seat.x_position)) && Number.isFinite(Number(seat.y_position)))
  if (!positioned.length) return null

  const config = seatMap?.config || {}
  const auxiliaryElements = Array.isArray(config.auxiliaryElements) ? config.auxiliaryElements : []
  const standingAreas = Array.isArray(config.standingAreas) ? config.standingAreas : []
  const stagePosition = config.stagePosition || seatMap?.stage_position
  const stage = stagePosition && stagePosition !== 'HIDDEN' ? {
    position: stagePosition,
    label: config.stageLabel || (typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'STAGE' : 'SÂN KHẤU'),
    x: Number(config.stageX ?? seatMap?.custom_stage_x ?? 0),
    y: Number(config.stageY ?? seatMap?.custom_stage_y ?? 0),
    w: Number(config.stageWidth ?? seatMap?.custom_stage_width ?? 900),
    h: Number(config.stageHeight ?? seatMap?.custom_stage_height ?? 52),
    rotation: Number(config.stageRotation || 0),
    color: config.stageColor || '#3B82F6',
    shape: config.stageShape || 'RECTANGLE',
  } : null
  const allX = positioned.flatMap((seat) => [Number(seat.x_position), Number(seat.x_position) + SEAT_WIDTH])
  const allY = positioned.flatMap((seat) => [Number(seat.y_position), Number(seat.y_position) + SEAT_HEIGHT])
  if (stage) {
    allX.push(stage.x, stage.x + stage.w)
    allY.push(stage.y, stage.y + stage.h)
  }
  auxiliaryElements.forEach((element) => {
    allX.push(Number(element.x), Number(element.x) + Number(element.w))
    allY.push(Number(element.y), Number(element.y) + Number(element.h))
  })
  standingAreas.forEach((area) => {
    allX.push(Number(area.x), Number(area.x) + Number(area.w))
    allY.push(Number(area.y), Number(area.y) + Number(area.h))
  })
  const minX = Math.min(...allX)
  const minY = Math.min(...allY)
  const maxX = Math.max(...allX)
  const maxY = Math.max(...allY)
  const positions = new Map()

  positioned.forEach((seat) => {
    positions.set(seatId(seat), {
      left: Number(seat.x_position) - minX + SEAT_LAYOUT_PADDING,
      top: Number(seat.y_position) - minY + SEAT_LAYOUT_PADDING,
    })
  })

  return {
    positions,
    width: Math.max(320, maxX - minX + SEAT_LAYOUT_PADDING * 2),
    height: Math.max(220, maxY - minY + SEAT_LAYOUT_PADDING * 2),
    stage: stage ? { ...stage, x: stage.x - minX + SEAT_LAYOUT_PADDING, y: stage.y - minY + SEAT_LAYOUT_PADDING } : null,
    auxiliaryElements: auxiliaryElements.map((element) => ({
      ...element,
      x: Number(element.x) - minX + SEAT_LAYOUT_PADDING,
      y: Number(element.y) - minY + SEAT_LAYOUT_PADDING,
      w: Number(element.w),
      h: Number(element.h),
      rotation: Number(element.rotation || 0),
    })),
    standingAreas: standingAreas.map((area) => ({
      ...area,
      x: Number(area.x) - minX + SEAT_LAYOUT_PADDING,
      y: Number(area.y) - minY + SEAT_LAYOUT_PADDING,
      w: Number(area.w),
      h: Number(area.h),
      rotation: Number(area.rotation || 0),
    })),
    canvasBg: resolveDarkCanvasBg(config.canvasBg || config.canvas_theme || seatMap?.canvas_bg),
  }
}

function sortedPhysicalSeats(seats) {
  return [...seats].sort((a, b) => {
    const left = Number(a.x_position)
    const right = Number(b.x_position)
    if (Number.isFinite(left) && Number.isFinite(right)) return left - right
    return seatNumberValue(a) - seatNumberValue(b)
  })
}

function physicalPosition(seat) {
  const x = Number(seat?.x_position)
  return Number.isFinite(x) ? x : seatNumberValue(seat)
}

function normalSeatGap(rowSeats) {
  const sorted = sortedPhysicalSeats(rowSeats)
  const gaps = sorted.slice(1).map((seat, index) => physicalPosition(seat) - physicalPosition(sorted[index])).filter((gap) => gap > 0).sort((a, b) => a - b)
  return gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : null
}

function physicalNeighborInfo(left, right, rowSeats) {
  if (!left || !right || rowLabel(left) !== rowLabel(right)) return { adjacent: false, aisle: false }
  const leftBlock = left.block_id || left.blockId
  const rightBlock = right.block_id || right.blockId
  if (leftBlock && rightBlock && String(leftBlock) !== String(rightBlock)) return { adjacent: false, aisle: true }

  const explicitRight = left.right_neighbor_id || left.rightNeighborId
  const explicitLeft = right.left_neighbor_id || right.leftNeighborId
  if (explicitRight || explicitLeft) {
    const linked = (!explicitRight || [seatId(right), String(right.seat_id || '')].includes(String(explicitRight))) &&
      (!explicitLeft || [seatId(left), String(left.seat_id || '')].includes(String(explicitLeft)))
    return { adjacent: linked, aisle: !linked }
  }

  const sorted = sortedPhysicalSeats(rowSeats)
  const leftIndex = sorted.findIndex((seat) => seatId(seat) === seatId(left))
  const rightIndex = sorted.findIndex((seat) => seatId(seat) === seatId(right))
  if (leftIndex < 0 || rightIndex !== leftIndex + 1) return { adjacent: false, aisle: false }
  const standardGap = normalSeatGap(rowSeats)
  const gap = physicalPosition(right) - physicalPosition(left)
  const aisle = standardGap !== null && gap > standardGap * 1.6
  return { adjacent: !aisle, aisle }
}

function physicalSegments(rowSeats) {
  const sorted = sortedPhysicalSeats(rowSeats)
  const segments = []
  let current = []
  sorted.forEach((seat, index) => {
    if (index > 0 && !physicalNeighborInfo(sorted[index - 1], seat, sorted).adjacent) {
      if (current.length) segments.push(current)
      current = []
    }
    current.push(seat)
  })
  if (current.length) segments.push(current)
  return segments
}

function singletonSeatIds(rowSeats, selectedIds = new Set()) {
  const singletons = new Set()
  physicalSegments(rowSeats).forEach((segment) => {
    let run = []
    const flush = () => {
      if (run.length === 1) singletons.add(seatId(run[0]))
      run = []
    }
    segment.forEach((seat) => {
      if (isSeatAvailable(seat) && !selectedIds.has(seatId(seat))) run.push(seat)
      else flush()
    })
    flush()
  })
  return singletons
}

function validateSeatSelection({ rules: rawRules, selectedSeatIds, seats }) {
  const rules = normalizeSeatingRules(rawRules)
  const selectedIds = new Set((selectedSeatIds || []).map(String))
  const selected = (seats || []).filter((seat) => selectedIds.has(seatId(seat)))
  if (!selected.length) return []

  const selectedRows = new Set(selected.map(rowLabel))
  if ((rules.require_same_row || rules.require_adjacent_seats) && selectedRows.size > 1) return [SAME_ROW_MESSAGE]

  if (rules.require_adjacent_seats && selected.length >= 2) {
    const rowSeats = (seats || []).filter((seat) => rowLabel(seat) === rowLabel(selected[0]))
    const sorted = sortedPhysicalSeats(selected)
    for (let index = 1; index < sorted.length; index += 1) {
      const relation = physicalNeighborInfo(sorted[index - 1], sorted[index], rowSeats)
      if (!relation.adjacent) return [relation.aisle ? AISLE_SEATS_MESSAGE : ADJACENT_SEATS_MESSAGE]
    }
  }

  if (rules.disallow_single_seat_left) {
    const affectedRows = new Set(selected.map(rowLabel))
    for (const affectedRow of affectedRows) {
      const rowSeats = (seats || []).filter((seat) => rowLabel(seat) === affectedRow)
      const before = singletonSeatIds(rowSeats)
      const after = singletonSeatIds(rowSeats, selectedIds)
      if ([...after].some((id) => !before.has(id))) return [LONELY_SEAT_MESSAGE]
    }
  }

  return []
}
function normalizeCart(cart) {
  return cart || null
}

function initialCartFromLocation(location) {
  const locationCart = normalizeCart(location.state?.cart)
  const targetEventId = locationCart?.eventId
  const draftCart = readBookingDraft(targetEventId)
  let restoredCart = null

  if (locationCart) {
    restoredCart = (draftCart && String(draftCart.eventId) === String(locationCart.eventId))
      ? { ...draftCart, ...locationCart }
      : locationCart
  } else {
    restoredCart = readBookingDraft()
  }

  if (restoredCart) {
    const isSameEventDraft = Boolean(draftCart && String(draftCart.eventId) === String(restoredCart.eventId))
    const expiresAt =
      restoredCart.holdExpiresAt ||
      restoredCart.hold_expires_at ||
      (isSameEventDraft ? (draftCart?.holdExpiresAt || draftCart?.hold_expires_at) : null)

    if (expiresAt) {
      if (secondsLeft(expiresAt) <= 0) {
        restoredCart.holdExpiresAt = null
        restoredCart.hold_expires_at = null
        restoredCart.selectedSeatIds = []
        restoredCart.items = []
        clearBookingDraft(restoredCart.eventId)
      } else {
        restoredCart.holdExpiresAt = expiresAt
        restoredCart.hold_expires_at = expiresAt
        saveBookingDraft(restoredCart)
      }
    } else {
      restoredCart.holdExpiresAt = null
      restoredCart.hold_expires_at = null
    }

    // Guard: If entering seats step (step 1) or if cart is 0đ, clear any stale orderId and payment path
    if (locationCart?.currentStep === 1 || restoredCart.currentStep === 1 || payableTotal(restoredCart) === 0) {
      restoredCart.orderId = null
      if (restoredCart.currentPath?.includes('/booking/payment')) {
        restoredCart.currentPath = payableTotal(restoredCart) === 0 ? '/booking/review' : '/booking/seats'
      }
    }
  }

  return restoredCart
}
const TICKET_COLOR_PALETTE = [
  '#38bdf8',
  '#f97316',
  '#a855f7',
  '#22c55e',
  '#eab308',
  '#ef4444',
  '#14b8a6',
  '#ec4899',
]

function fallbackTicketTypeColor(ticketType) {
  const identity = String(ticketType?.id || ticketType?.name || 'ticket')
  const hash = [...identity].reduce(
    (result, character) => ((result * 31) + character.charCodeAt(0)) >>> 0,
    0,
  )
  return TICKET_COLOR_PALETTE[hash % TICKET_COLOR_PALETTE.length]
}

function ticketTypeColor(ticketType, colorByTicketTypeId) {
  return (
    colorByTicketTypeId?.get(String(ticketType?.id)) ||
    ticketType?.color ||
    ticketType?.zone?.color ||
    ticketType?.seat_type?.color ||
    fallbackTicketTypeColor(ticketType)
  )
}

function normalizeZoneLabel(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/khu\s*vực|zone|vùng|hạng/gi, '')
    .replace(/[^a-z0-9\u00c0-\u024f]+/gi, ' ')
    .trim()
}

function resolveSeatTicketType(seat, ticketTypes) {
  if (!seat || !Array.isArray(ticketTypes) || ticketTypes.length === 0) return null
  const mappedTicketTypeIds = seat.ticket_type_ids || []
  if (mappedTicketTypeIds.length > 0) {
    const byMappedId = ticketTypes.find((type) =>
      mappedTicketTypeIds.some((id) => String(id) === String(type.id)),
    )
    if (byMappedId) return byMappedId
  }

  const seatedTypes = ticketTypes.filter((type) => type.is_seated !== false)
  const pool = seatedTypes.length > 0 ? seatedTypes : ticketTypes

  const seatZoneId = seat.zone?.id || seat.zone_id
  if (seatZoneId) {
    const byZoneId = pool.find(
      (type) =>
        (type.zone_id && String(type.zone_id) === String(seatZoneId)) ||
        (Array.isArray(type.zone_ids) && type.zone_ids.some((id) => String(id) === String(seatZoneId))),
    )
    if (byZoneId) return byZoneId
  }

  const seatZoneName = (seat.zone?.name || seat.seat_type?.name || '').trim().toLowerCase()
  if (seatZoneName) {
    const byExactName = pool.find(
      (type) => (type.name || '').trim().toLowerCase() === seatZoneName,
    )
    if (byExactName) return byExactName

    const normSeatZone = normalizeZoneLabel(seatZoneName)
    if (normSeatZone) {
      const byNormName = pool.find((type) => {
        const normType = normalizeZoneLabel(type.name)
        return normType && (normType === normSeatZone || normSeatZone.includes(normType) || normType.includes(normSeatZone))
      })
      if (byNormName) return byNormName
    }
  }

  return pool[0] || ticketTypes[0]
}

export function BookingTicketsPage() {
  return <NavigateBackToEvents />
}

export function BookingSeatsPage() {
  const { isEnglish, t } = useLanguage()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const [cart, setCart] = useState(() => initialCartFromLocation(location))
  const [captchaPromptOpen, setCaptchaPromptOpen] = useState(false)
  const [captchaResetKey, setCaptchaResetKey] = useState(0)
  const [captchaToken, setCaptchaToken] = useState(null)
  const [captchaSiteKey, setCaptchaSiteKey] = useState(null)
  const [captchaErrorMsg, setCaptchaErrorMsg] = useState('')
  const captchaDelayTimerRef = useRef(null)

  useEffect(() => {
    return () => {
      if (captchaDelayTimerRef.current) {
        clearTimeout(captchaDelayTimerRef.current)
      }
    }
  }, [])

  // Keep Waiting Room Active Lease alive via heartbeat while user is in seat selection
  useEffect(() => {
    const eventId = cart?.eventId
    if (!eventId) return
    const bookingToken =
      cart?.bookingToken ||
      sessionStorage.getItem('eventhub_booking_token') ||
      localStorage.getItem('eventhub_booking_token')
    const queueSessionId =
      sessionStorage.getItem(`eventhub_queue_session_${eventId}`) ||
      localStorage.getItem(`eventhub_queue_session_${eventId}`)
    if (!bookingToken && !queueSessionId) return

    const sendHeartbeat = () => {
      waitingRoomService.heartbeat(eventId, queueSessionId, bookingToken).catch(() => {})
    }
    sendHeartbeat()
    const timer = setInterval(sendHeartbeat, 45_000)
    return () => clearInterval(timer)
  }, [cart?.eventId, cart?.bookingToken])

  useEffect(() => {
    const updated = initialCartFromLocation(location)
    if (updated) {
      setCart(updated)
    }
  }, [location.key, location.state])

  const seatMapViewportRef = useRef(null)
  const session = cart?.selectedSession || cart?.items?.[0]?.session

  const { data: eventDetail } = useQuery({
    queryKey: ['booking-seats-event-detail', cart?.eventId],
    queryFn: () => fetchEventDetail(cart.eventId),
    enabled: Boolean(cart?.eventId),
    refetchInterval: 10_000,
  })

  const activeEventBlocks = (Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []).filter(
    (b) =>
      !b.released_at &&
      !(b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) &&
      !(b.metadata?.scope === 'SEATS') &&
      !(b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids))
  )
  const isSessionReschedulePaused = Boolean(
    (cart?.selectedSession || cart?.items?.[0]?.session)?.status === 'POSTPONED' ||
    (Array.isArray(eventDetail?.sales_blocks) &&
      eventDetail.sales_blocks.some(
        (b) =>
          !b.released_at &&
          b.metadata?.scope === 'SESSIONS' &&
          Array.isArray(b.metadata?.session_ids) &&
          (cart?.selectedSession?.id || cart?.items?.[0]?.session?.id) &&
          b.metadata.session_ids.map(String).includes(String(cart?.selectedSession?.id || cart?.items?.[0]?.session?.id))
      ))
  )
  const isPaused = Boolean(
    (eventDetail?.is_paused && activeEventBlocks.length > 0) ||
    (eventDetail?.sales_status === 'PAUSED' && activeEventBlocks.length > 0) ||
    cart?.is_paused ||
    cart?.sales_status === 'PAUSED' ||
    activeEventBlocks.length > 0 ||
    isSessionReschedulePaused
  )

  const pausedTicketTypeIds = useMemo(() => {
    const blocks = Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []
    return new Set(
      blocks
        .filter((b) => !b.released_at && (b.metadata?.scope === 'SPECIFIC' || b.metadata?.ticket_type_id) && b.metadata?.ticket_type_id)
        .map((b) => String(b.metadata.ticket_type_id))
    )
  }, [eventDetail?.sales_blocks])

  const allAvailableTickets = (cart?.availableTicketTypes && cart.availableTicketTypes.length > 0)
    ? cart.availableTicketTypes
    : (eventDetail?.ticket_types || [])

  const ticketTypes = allAvailableTickets.filter((ticketType) =>
    session ? (!ticketType.event_session_id || String(ticketType.event_session_id) === String(session.id)) : true,
  )
  const [selectedSeatIds, setSelectedSeatIds] = useState(
    cart?.selectedSeatIds || cart?.items?.flatMap((item) => item.sessionSeatIds || []) || [],
  )
  const [checkingAvailability, setCheckingAvailability] = useState(false)
  const [seatZoom, setSeatZoom] = useState(1)
  const [invalidSeatId, setInvalidSeatId] = useState(null)
  const [standingTicketType, setStandingTicketType] = useState(null)
  const [standingArea, setStandingArea] = useState(null)
  const [resettingSelection, setResettingSelection] = useState(false)
  const [buyerProfile, setBuyerProfile] = useState(null)

  useEffect(() => {
    getProfile()
      .then((profile) => setBuyerProfile(profile))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (location.state?.cart) {
      const nextCart = location.state.cart
      setCart(nextCart)
      setSelectedSeatIds(nextCart.selectedSeatIds || [])
    }
  }, [location.state])

  useEffect(() => {
    let isMounted = true
    const syncHoldWithServer = async () => {
      if (!cart?.eventId) return
      try {
        const res = await fetchActiveHold(cart.eventId)
        if (isMounted && res?.hasActiveHold && res.hold) {
          const hold = res.hold
          if (hold.remainingSeconds > 0) {
            setCart((prev) => {
              const currentSeats = prev?.selectedSeatIds || []
              const serverSeats = hold.selectedSeatIds || []
              const hasDiff = currentSeats.length === 0 && serverSeats.length > 0
              const updated = {
                ...prev,
                holdId: hold.id,
                holdExpiresAt: hold.expiresAt,
                hold_expires_at: hold.expiresAt,
                orderId: hold.orderId || prev?.orderId || null,
                selectedSeatIds: hasDiff ? serverSeats : currentSeats,
                items: (prev?.items?.length > 0) ? prev.items : (hold.items || []),
              }
              saveBookingDraft(updated)
              return updated
            })
            if (hold.selectedSeatIds?.length > 0) {
              setSelectedSeatIds((prevSeats) => (prevSeats.length === 0 ? hold.selectedSeatIds : prevSeats))
            }
          }
        }
      } catch (_) {}
    }
    syncHoldWithServer()
    return () => { isMounted = false }
  }, [cart?.eventId])

  useEffect(() => {
    if (cart?.holdExpiresAt && secondsLeft(cart.holdExpiresAt) <= 0) {
      setCart((prev) => ({
        ...prev,
        selectedSeatIds: [],
        items: [],
        holdId: null,
        holdExpiresAt: null,
        hold_expires_at: null,
      }))
      setSelectedSeatIds([])
      clearBookingDraft()
    }
  }, [cart?.holdExpiresAt])

  const seatsQuery = useQuery({
    queryKey: ['session-seats', session?.id],
    queryFn: () => fetchSessionSeats(session.id),
    enabled: Boolean(session),
  })

  const seatData = seatsQuery.data?.seats || []
  const hasSeatMap = Boolean(seatData.length > 0)

  useEffect(() => {
    if (seatsQuery.isError && hasSeatMap) {
      toast.error(getApiMessage(seatsQuery.error, 'Không thể tải sơ đồ ghế. Vui lòng thử lại.'))
    }
  }, [seatsQuery.error, seatsQuery.isError, hasSeatMap, toast])

  const fitSeatMapToViewport = useCallback(() => {
    if (!seatMapViewportRef.current) return
    const layout = seatMapMetrics(seatsQuery.data?.seats || [], seatsQuery.data?.seat_map)
    const cols = Number(seatsQuery.data?.seat_map?.cols_count || 8)
    const estimatedSeatMapWidth = layout?.width || cols * (SEAT_WIDTH + SEAT_X_GAP) + SEAT_LAYOUT_PADDING * 2
    const viewportWidth = seatMapViewportRef.current.clientWidth
    const nextZoom = clamp((viewportWidth - 8) / estimatedSeatMapWidth, 0.35, 1)
    setSeatZoom(Number(nextZoom.toFixed(2)))
  }, [seatsQuery.data?.seat_map, seatsQuery.data?.seats])

  useEffect(() => {
    if (!seatsQuery.data?.seats?.length) return
    fitSeatMapToViewport()
    window.addEventListener('resize', fitSeatMapToViewport)
    return () => window.removeEventListener('resize', fitSeatMapToViewport)
  }, [fitSeatMapToViewport, seatsQuery.data?.seats?.length])

  const seatingRules = cart?.seatingRules || cart?.seating_rules || {}
  const colorByTicketTypeId = useMemo(() => {
    const colors = new Map()
      ; (seatData || []).forEach((seat) => {
        const color = seat.zone?.color || seat.seat_type?.color
        if (!color) return
        const seatZoneId = seat.zone_id || seat.zone?.id
          ; (seat.ticket_type_ids || []).forEach((id) => {
            if (!colors.has(String(id))) colors.set(String(id), color)
          })
          ; (ticketTypes || []).forEach((ticketType) => {
            if (ticketType.zone_id && seatZoneId && String(ticketType.zone_id) === String(seatZoneId)) {
              colors.set(String(ticketType.id), color)
            }
          })
        if ((seat.ticket_type_ids || []).length === 0) {
          const resolvedType = resolveSeatTicketType(seat, ticketTypes)
          if (resolvedType && !colors.has(String(resolvedType.id))) {
            colors.set(String(resolvedType.id), color)
          }
        }
      })
    const standingAreas = seatsQuery.data?.seat_map?.config?.standingAreas || []
      ; (ticketTypes || []).forEach((ticketType) => {
        if (ticketType.is_seated !== false) return
        const area = standingAreas.find(
          (item) => item.name?.trim().toLowerCase() === ticketType.name?.trim().toLowerCase(),
        )
        if (area?.color) colors.set(String(ticketType.id), area.color)
      })
    return colors
  }, [seatData, seatsQuery.data?.seat_map?.config?.standingAreas, ticketTypes])

  const selectableTicketTypes = hasSeatMap
    ? ticketTypes.filter((ticketType) => ticketType.is_seated === false)
    : ticketTypes

  const mappedSeatTicketTypeIds = useMemo(() => {
    const ids = new Set()
      ; (seatData || []).forEach((seat) => {
        ; (seat.ticket_type_ids || []).forEach((id) => ids.add(String(id)))
      })
    return ids
  }, [seatData])

  const buildDisplayItems = (seatIds) => {
    if (!seatData.length) return []
    const seatsById = new Map(
      seatData.flatMap((seat) => [
        [seatId(seat), seat],
        [seat.session_seat_id, seat],
        [seat.id, seat],
      ].filter(([k]) => Boolean(k)))
    )
    const groups = {}
    seatIds.forEach((seatId) => {
      const seat = seatsById.get(seatId)
      if (!seat) return
      const ticketType = resolveSeatTicketType(seat, ticketTypes)

      if (ticketType) {
        if (!groups[ticketType.id]) {
          groups[ticketType.id] = {
            ticketType: {
              ...ticketType,
              is_seated: true,
              color: seat.zone?.color || seat.seat_type?.color || ticketTypeColor(ticketType, colorByTicketTypeId),
            },
            sessionSeatIds: [],
            seatLabels: [],
          }
        }
        groups[ticketType.id].sessionSeatIds.push(seatId)
        const displayName = getSeatDisplayName(seat)
        groups[ticketType.id].seatLabels.push(displayName)
        groups[ticketType.id].seatLabels.sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
        )
      }
    })

    return Object.values(groups).map((group) => ({
      ticketType: group.ticketType,
      quantity: group.sessionSeatIds.length,
      sessionSeatIds: group.sessionSeatIds,
      seatLabels: group.seatLabels,
      session,
    }))
  }

  const seatedItems = hasSeatMap ? buildDisplayItems(selectedSeatIds) : []
  const unseatedItems = (cart?.items || []).filter(
    (item) =>
      (!item.sessionSeatIds || item.sessionSeatIds.length === 0) &&
      (!hasSeatMap || item.ticketType?.is_seated === false) &&
      Number(item.quantity || 0) > 0,
  )
  const displayItems = [...seatedItems, ...unseatedItems]
  const summaryTicketTypes = useMemo(() => {
    if (!hasSeatMap) return ticketTypes
    const seatedTierPool = ticketTypes.filter(
      (tt) => tt.is_seated === true || mappedSeatTicketTypeIds.has(String(tt.id)),
    )
    const standingAreaNames = new Set(
      (seatsQuery.data?.seat_map?.config?.standingAreas || [])
        .map((a) => a?.name?.trim().toLowerCase())
        .filter(Boolean),
    )
    const validStandingTiers = selectableTicketTypes.filter(
      (tt) =>
        standingAreaNames.has(tt.name?.trim().toLowerCase()) ||
        unseatedItems.some((ui) => String(ui.ticketType?.id) === String(tt.id)),
    )
    const combined = [...seatedTierPool, ...validStandingTiers]
    if (combined.length > 0) return combined
    return selectableTicketTypes.length > 0 ? selectableTicketTypes : ticketTypes
  }, [hasSeatMap, ticketTypes, mappedSeatTicketTypeIds, seatsQuery.data?.seat_map?.config?.standingAreas, selectableTicketTypes, unseatedItems])

  const displayTicketTypes = summaryTicketTypes.map((ticketType) => ({
    ...ticketType,
    color: ticketTypeColor(ticketType, colorByTicketTypeId),
  }))
  const seatRuleIssue = useMemo(() => {
    if (!hasSeatMap) return ''
    return validateSeatSelection({
      rules: seatingRules,
      selectedSeatIds,
      seats: seatData,
    })[0] || ''
  }, [hasSeatMap, seatData, seatingRules, selectedSeatIds])

  const eventRequireAttendeeInfo = Boolean(
    eventDetail?.require_attendee_info ??
    cart?.requireAttendeeInfo ??
    cart?.require_attendee_info
  )

  const displayCart = useMemo(() => {
    if (!cart) return null
    return {
      ...cart,
      selectedSession: session,
      selectedSeatIds: hasSeatMap ? selectedSeatIds : [],
      availableTicketTypes: displayTicketTypes,
      items: displayItems,
      hasSeatMap,
      requireAttendeeInfo: eventRequireAttendeeInfo,
      require_attendee_info: eventRequireAttendeeInfo,
    }
  }, [
    cart,
    session,
    hasSeatMap,
    selectedSeatIds,
    displayTicketTypes,
    displayItems,
    eventRequireAttendeeInfo,
  ])

  useEffect(() => {
    if (!displayCart || !session) return
    const cartWithStep = {
      ...displayCart,
      currentStep: 1,
      currentPath: '/booking/seats',
    }
    saveBookingDraft(cartWithStep, 'booking-flow')
  }, [displayCart, session])

  const effectiveBuyer = useMemo(() => ({
    name: (displayCart?.buyer?.name || buyerProfile?.full_name || '').trim(),
    email: (displayCart?.buyer?.email || buyerProfile?.email || '').trim(),
    phone: (displayCart?.buyer?.phone || buyerProfile?.phone || '').trim(),
  }), [displayCart?.buyer, buyerProfile])

  const attendeeSlots = useMemo(() => expandAttendeeSlots(displayCart), [displayCart])
  const collectAttendees = requiresAttendeeInfo(displayCart)
  const prefilledList = displayCart?.prefilledAttendees || []

  const canFastForward = useMemo(() => {
    const isBuyerValid = Boolean(
      effectiveBuyer.name &&
      effectiveBuyer.email &&
      isEmail(effectiveBuyer.email) &&
      effectiveBuyer.phone
    )
    if (!isBuyerValid) return false
    if (!collectAttendees) return true

    if (prefilledList.length < attendeeSlots.length || attendeeSlots.length === 0) return false
    return attendeeSlots.every((slot, idx) => {
      const existing = displayCart?.attendees?.[slot.id]
      const p = existing || prefilledList[idx]
      return p?.name?.trim() && p?.email?.trim() && isEmail(p.email)
    })
  }, [effectiveBuyer, collectAttendees, prefilledList, attendeeSlots, displayCart?.attendees])

  if (!cart || !session) return <NavigateBackToEvents />

  const continueFlow = async (overrideCaptchaToken = null) => {
    const holdExpiresAtRaw = cart?.holdExpiresAt || cart?.hold_expires_at
    if (holdExpiresAtRaw && secondsLeft(holdExpiresAtRaw) <= 0) {
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
      return
    }

    if (isPaused) {
      toast.error('Sự kiện đang tạm dừng bán vé. Hiện tại không thể tiếp tục đặt vé.')
      return
    }
    const nextCart = { ...displayCart }
    if (seatRuleIssue) {
      toast.error(seatRuleIssue)
      return
    }
    setCheckingAvailability(true)
    try {
      // Reuse existing holdIdempotencyKey if retrying current selection; create once per logical action
      const idempotencyKey =
        nextCart.holdIdempotencyKey ||
        `hold-${nextCart.eventId}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`}`
      nextCart.holdIdempotencyKey = idempotencyKey

      const captchaToUse = typeof overrideCaptchaToken === 'string' ? overrideCaptchaToken : (nextCart._captchaToken || null)
      const hold = await holdSeats(availabilityPayloadFromCart(nextCart), idempotencyKey, captchaToUse)
      setCaptchaPromptOpen(false)
      setCaptchaToken(null)
      setCaptchaErrorMsg('')
      const holdExpiresAt = hold.hold_expires_at || new Date(Date.now() + 15 * 60 * 1000).toISOString()
      const heldCart = {
        ...nextCart,
        hasSeatMap,
        holdIdempotencyKey: idempotencyKey,
        holdId: hold.hold_id || nextCart.holdId || null,
        holdExpiresAt,
        hold_expires_at: holdExpiresAt,
      }

      const cleanAttendees = {}
      attendeeSlots.forEach((slot, idx) => {
        const existing = heldCart.attendees?.[slot.id]
        if (collectAttendees) {
          if (idx === 0) {
            const p = existing || prefilledList[0]
            const name = (p?.name || effectiveBuyer.name || '').trim()
            const email = (p?.email || effectiveBuyer.email || '').trim()
            cleanAttendees[slot.id] = { name, email }
          } else {
            const p = existing || prefilledList[idx]
            const isCopyOfBuyer =
              p?.name === effectiveBuyer.name &&
              p?.email === effectiveBuyer.email &&
              !prefilledList[idx]
            const name = isCopyOfBuyer ? '' : (p?.name || '').trim()
            const email = isCopyOfBuyer ? '' : (p?.email || '').trim()
            cleanAttendees[slot.id] = { name, email }
          }
        } else {
          const p = existing || prefilledList[idx] || (prefilledList.length === 1 ? prefilledList[0] : null)
          const name = (p?.name || effectiveBuyer.name || '').trim()
          const email = (p?.email || effectiveBuyer.email || '').trim()
          cleanAttendees[slot.id] = { name, email }
        }
      })

      const targetStep = canFastForward ? 3 : 2
      const targetPath = canFastForward ? '/booking/review' : '/booking/attendees'
      const finalCart = {
        ...heldCart,
        buyer: effectiveBuyer,
        attendees: cleanAttendees,
        currentStep: targetStep,
        currentPath: targetPath,
      }
      saveBookingDraft(finalCart)

      navigate(targetPath, { state: { cart: finalCart } })
    } catch (err) {
      const errCode = err?.response?.data?.errorCode || err?.response?.data?.error
      const errData = err?.response?.data?.data || {}
      const errMessage = String(err?.response?.data?.message || '')
      const requireCaptcha = Boolean(errData?.requireCaptcha)
      const isCaptchaChallenge =
        err?.response?.status === 403 &&
        (errCode === 'CAPTCHA_REQUIRED' || requireCaptcha || /captcha/i.test(errMessage))

      if (isCaptchaChallenge) {
        if (errData?.turnstileSiteKey) {
          setCaptchaSiteKey(errData.turnstileSiteKey)
        }
        const submittedToken = typeof overrideCaptchaToken === 'string' && Boolean(overrideCaptchaToken)
        if (submittedToken) {
          const reasonHint =
            errData?.captchaReason === 'SITE_KEY_MISMATCH'
              ? ' (Cấu hình Site Key Cloudflare chưa khớp với máy chủ)'
              : ''
          setCaptchaErrorMsg(
            (errMessage || 'Xác thực CAPTCHA chưa hợp lệ, vui lòng thử lại.') + reasonHint
          )
        } else {
          setCaptchaErrorMsg('')
        }
        if (captchaDelayTimerRef.current) {
          clearTimeout(captchaDelayTimerRef.current)
          captchaDelayTimerRef.current = null
        }
        setCaptchaToken(null)
        setCaptchaResetKey((k) => k + 1)
        setCaptchaPromptOpen(true)
        return
      }
      toast.error(getApiMessage(err, hasSeatMap ? 'Không thể giữ ghế bạn đã chọn. Vui lòng thử lại.' : 'Không thể giữ vé bạn đã chọn. Vui lòng thử lại.'))
      if (hasSeatMap) {
        seatsQuery.refetch()
      }
    } finally {
      setCheckingAvailability(false)
    }
  }

  const resetSelection = async () => {
    setResettingSelection(true)
    try {
      if (hasActiveSeatHold(displayCart)) {
        const holdExpiresAt = displayCart.holdExpiresAt || displayCart.hold_expires_at || null
        await releaseSeatHolds({
          event_id: displayCart.eventId,
          session_seat_ids: displayCart.items.flatMap((item) => item.sessionSeatIds || []),
        })
        if (holdExpiresAt) {
          window.dispatchEvent(new CustomEvent('eventhub-booking-draft-cleared', {
            detail: {
              eventId: displayCart.eventId,
              holdExpiresAt,
              reason: 'cancelled',
            },
          }))
        }
      }

      const resetCart = {
        ...displayCart,
        selectedSeatIds: [],
        items: [],
        attendees: {},
        holdId: null,
        holdExpiresAt: null,
        hold_expires_at: null,
        promo: null,
        promoCode: '',
        hasSeatMap,
      }
      setSelectedSeatIds([])
      setStandingTicketType(null)
      setStandingArea(null)
      setCart(resetCart)
      saveBookingDraft(resetCart)
      if (hasSeatMap) {
        await seatsQuery.refetch()
      }
      toast.success('Đã xóa các vé đã chọn. Bạn có thể chọn lại ngay bây giờ.')
    } catch (err) {
      toast.error(getApiMessage(err, 'Chưa thể xóa các vé đã chọn. Vui lòng thử lại.'))
      throw err
    } finally {
      setResettingSelection(false)
    }
  }
  const maxTicketsAllowed = Number(seatingRules?.max_tickets_per_order) > 0
    ? Number(seatingRules.max_tickets_per_order)
    : 10

  const toggleSeat = (seatId) => {
    if (isPaused) {
      toast.error('Sự kiện đang tạm dừng bán vé. Không thể chọn thêm ghế.')
      return
    }
    const isDeselecting = selectedSeatIds.includes(seatId)
    if (!isDeselecting) {
      const targetSeat = (seatsQuery.data?.seats || []).find((s) => s.session_seat_id === seatId || s.id === seatId)
      if (targetSeat) {
        const ticketType = resolveSeatTicketType(targetSeat, ticketTypes)
        if (ticketType && pausedTicketTypeIds.has(String(ticketType.id))) {
          toast.warning(`Hạng vé "${ticketType.name}" đang tạm dừng bán. Vui lòng chọn ghế khác.`)
          return
        }
      }
    }
    if (!isDeselecting && selectedSeatIds.length >= maxTicketsAllowed) {
      toast.error(`Bạn chỉ được chọn tối đa ${maxTicketsAllowed} ghế trong một lần đặt.`)
      return
    }

    const nextSeatIds = isDeselecting
      ? selectedSeatIds.filter((id) => id !== seatId)
      : [...selectedSeatIds, seatId]

    const issue = validateSeatSelection({ rules: seatingRules, selectedSeatIds: nextSeatIds, seats: seatData })[0] || ''
    if (issue) {
      setInvalidSeatId(seatId)
      toast.error(issue)
      window.setTimeout(() => setInvalidSeatId((currentId) => currentId === seatId ? null : currentId), 1200)
      return
    }

    setInvalidSeatId(null)
    setSelectedSeatIds(nextSeatIds)
    setCart((current) => (current ? { ...current, orderId: null } : current))
  }

  const updateUnseatedQuantity = (ticketType, delta) => {
    if (isPaused) {
      toast.error('Sự kiện đang tạm dừng bán vé. Không thể thay đổi số lượng vé.')
      return
    }

    setCart((current) => {
      const coloredTicketType = {
        ...ticketType,
        is_seated: hasSeatMap ? Boolean(ticketType.is_seated) : false,
        color: ticketTypeColor(ticketType, colorByTicketTypeId),
      }
      const items = [...(current?.items || [])]
      const currentTotalTickets = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
      if (delta > 0 && currentTotalTickets >= maxTicketsAllowed) {
        toast.error(`Bạn chỉ được mua tối đa ${maxTicketsAllowed} vé trong một lần đặt.`)
        return current
      }

      const itemIndex = items.findIndex(
        (item) => String(item.ticketType.id) === String(ticketType.id),
      )
      const existing = itemIndex >= 0
        ? items[itemIndex]
        : { ticketType: coloredTicketType, quantity: 0, sessionSeatIds: [], seatLabels: [], session }

      const available = Math.max(0, Number(ticketType.available_quantity ?? ticketType.quantity ?? 0))
      const perOrder = Math.min(Math.max(1, Number(ticketType.max_per_order || 20)), maxTicketsAllowed)
      const maximum = available > 0 ? Math.min(available, perOrder) : perOrder
      const quantity = clamp(Number(existing.quantity || 0) + delta, 0, maximum)
      const nextItem = { ...existing, ticketType: coloredTicketType, quantity }

      if (itemIndex >= 0) items[itemIndex] = nextItem
      else if (quantity > 0) items.push(nextItem)

      return {
        ...current,
        orderId: null,
        hasSeatMap,
        items: items.filter((item) => Number(item.quantity || 0) > 0),
      }
    })
  }

  return (
    <BookingShell step={1} cart={displayCart}>
      {isPaused && (
        <div className="mb-6 rounded-2xl border border-amber-500/40 bg-gradient-to-r from-amber-950/70 via-amber-900/40 to-slate-900/80 p-5 text-amber-200 backdrop-blur-md shadow-[0_0_24px_rgba(245,158,11,0.2)]">
          <div className="flex items-start gap-3.5">
            <AlertTriangle className="size-6 text-amber-400 shrink-0 mt-0.5 animate-pulse" />
            <div className="min-w-0 flex-1">
              <h4 className="font-bold text-base text-white">Sự kiện đang tạm dừng bán vé</h4>
              <p className="mt-1 text-sm text-amber-200/90 leading-relaxed">
                Ban tổ chức hiện đang tạm thời dừng nhận các đơn đặt vé mới cho sự kiện này{formatPauseReasonSuffix(eventDetail?.pause_note || eventDetail?.pause_reason || cart?.pause_note || cart?.pause_reason)}. Mọi thao tác chọn ghế và đặt vé mới tạm thời bị vô hiệu. Quý khách vui lòng quay lại sau!
              </p>
            </div>
          </div>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start w-full max-w-full">
        <section className="space-y-4 sm:space-y-5 min-w-0 w-full max-w-full">
          {!hasSeatMap ? (
            seatsQuery.isLoading ? (
              <div className="glass-panel rounded-[24px] border border-primary/20 bg-slate-900/60 p-12 text-center shadow-xl backdrop-blur-md">
                <div className="mx-auto mb-4 size-8 animate-spin rounded-full border-2 border-[#E6C17A]/25 border-t-[#E6C17A]" />
                <p className="text-muted font-medium">Đang tải danh sách vé...</p>
              </div>
            ) : (
              <UnseatedTicketSelection
                ticketTypes={selectableTicketTypes}
                cart={displayCart}
                maxTicketsAllowed={maxTicketsAllowed}
                onUpdateQuantity={updateUnseatedQuantity}
                isPaused={isPaused}
                pausedTicketTypeIds={pausedTicketTypeIds}
                eventDetail={eventDetail}
              />
            )
          ) : (
            <Panel>
              {seatsQuery.isLoading ? (
                <p className="text-muted">{'Đang tải sơ đồ ghế...'}</p>
              ) : seatsQuery.data?.seats?.length ? (
                <>
                  <div className="mb-3 sm:mb-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-muted">
                    <Legend color="bg-primary" label={'Đang chọn'} />
                    <Legend color="bg-panel-soft" label={'Còn trống'} />
                    <Legend color="border border-amber-500/60 bg-amber-950/70" label={'Tạm dừng bán'} />
                    <Legend color="bg-slate-700" label={'Đã giữ/bán'} />
                  </div>
                  <div className="rounded-xl bg-surface/60 border border-white/10 w-full max-w-full overflow-hidden flex flex-col">
                    <div ref={seatMapViewportRef} className="min-w-0 w-full overflow-auto p-2 sm:p-4 touch-pan-x touch-pan-y no-scrollbar">
                      <SeatMapCanvas
                        seats={seatsQuery.data?.seats || []}
                        ticketTypes={ticketTypes}
                        selectedSeatIds={selectedSeatIds}
                        onToggleSeat={toggleSeat}
                        seatZoom={seatZoom}
                        colsCount={seatsQuery.data?.seat_map?.cols_count || 8}
                        seatMap={seatsQuery.data?.seat_map}
                        invalidSeatId={invalidSeatId}
                        pausedTicketTypeIds={pausedTicketTypeIds}
                        onSelectStandingArea={(area, index) => {
                          const ticketType = selectableTicketTypes.find(
                            (type) => type.name?.trim().toLowerCase() === area.name?.trim().toLowerCase(),
                          ) || selectableTicketTypes[index]
                          if (ticketType && pausedTicketTypeIds.has(String(ticketType.id))) {
                            toast.warning(`Khu vực "${ticketType.name}" đang tạm dừng bán.`)
                            return
                          }
                          if (ticketType) {
                            setStandingTicketType(ticketType)
                            setStandingArea(area)
                          }
                        }}
                      />
                    </div>

                    {/* Bottom Control Bar inside Frame - Completely separated from the seat grid */}
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 sm:py-2.5 border-t border-white/10 bg-white/[0.02]">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-muted">
                        <span>
                          Đã chọn <span className="font-bold text-primary">{selectedSeatIds.length}</span>/{maxTicketsAllowed} ghế
                        </span>
                        <span className="text-[11px] sm:text-xs text-subtle">
                          (Tối đa {maxTicketsAllowed} vé/ghế mỗi lần đặt)
                        </span>
                      </div>

                      {/* 3 Zoom buttons with blue border, no outer frame wrapper, no percentage */}
                      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSeatZoom((value) => clamp(Number((value + 0.1).toFixed(2)), 0.35, 1.6))}
                          className="grid size-7 sm:size-8 place-items-center rounded-full border border-primary bg-primary/5 text-primary hover:bg-primary hover:text-slate-950 active:scale-95 transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:border-slate-600 disabled:text-slate-600"
                          disabled={seatZoom >= 1.6}
                          title="Phóng to để xem chi tiết số ghế"
                        >
                          <Plus className="size-3.5 sm:size-4" />
                        </button>
                        <button
                          type="button"
                          onClick={fitSeatMapToViewport}
                          className="grid size-7 sm:size-8 place-items-center rounded-full border border-primary bg-primary/5 text-primary hover:bg-primary hover:text-slate-950 active:scale-95 transition cursor-pointer"
                          title="Vừa khung (xem tổng quan)"
                        >
                          <RefreshCw className="size-3 sm:size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSeatZoom((value) => clamp(Number((value - 0.1).toFixed(2)), 0.35, 1.6))}
                          className="grid size-7 sm:size-8 place-items-center rounded-full border border-primary bg-primary/5 text-primary hover:bg-primary hover:text-slate-950 active:scale-95 transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:border-slate-600 disabled:text-slate-600"
                          disabled={seatZoom <= 0.35}
                          title="Thu nhỏ"
                        >
                          <Minus className="size-3.5 sm:size-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </Panel>
          )}
          <div className="flex items-start gap-2.5 pt-1 text-xs sm:text-sm text-amber-100 [html.light_&]:text-amber-950">
            <Clock className="mt-0.5 size-4 sm:size-5 shrink-0 text-[#E6C17A] [html.light_&]:text-amber-700" />
            <p className="leading-relaxed italic">
              {isEnglish
                ? 'You have 15 minutes to complete your booking details and payment after confirming your seat or ticket type selection. After this time, unpaid tickets will be automatically released.'
                : 'Bạn có 15 phút để hoàn tất thông tin đặt vé và thanh toán kể từ khi xác nhận chọn ghế hoặc loại vé. Sau thời gian này, vé chưa được thanh toán sẽ tự động được giải phóng.'}
            </p>
          </div>
        </section>
        <OrderCard
          cart={displayCart}
          setCart={setCart}
          colorByTicketTypeId={colorByTicketTypeId}
          cta={isPaused ? 'Tạm dừng bán vé' : (canFastForward ? 'Kiểm tra & Thanh toán' : 'Tiếp tục')}
          onClick={continueFlow}
          disabled={isPaused || checkingAvailability || displayItems.length === 0 || Boolean(seatRuleIssue)}
          isPaused={isPaused}
          onReset={resetSelection}
          resetDisabled={resettingSelection || displayItems.length === 0}
        />
      </div>
      {standingTicketType && (
        <StandingQuantityModal
          ticketType={standingTicketType}
          standingArea={standingArea}
          matchingAreas={(seatsQuery.data?.seat_map?.config?.standingAreas || []).filter(
            (a) => a?.name?.trim().toLowerCase() === standingTicketType.name?.trim().toLowerCase(),
          )}
          quantity={Number((cart?.items || []).find(
            (item) => String(item.ticketType.id) === String(standingTicketType.id),
          )?.quantity || 0)}
          onDecrease={() => updateUnseatedQuantity(standingTicketType, -1)}
          onIncrease={() => updateUnseatedQuantity(standingTicketType, 1)}
          onClose={() => {
            setStandingTicketType(null)
            setStandingArea(null)
          }}
        />
      )}
      {/* Mobile Sticky Floating Action Bar for Step 1 */}
      {(() => {
        const mobileSelectedCount = displayItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
        return (
          <div className="fixed bottom-0 inset-x-0 z-40 border-t border-white/10 bg-[#081126]/95 px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.8)] backdrop-blur-xl lg:hidden">
            <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs text-slate-300">
                  <Ticket className="size-3.5 text-[#E6C17A]" />
                  <span className="truncate">
                    {mobileSelectedCount > 0
                      ? `${mobileSelectedCount} vé đã chọn`
                      : 'Chưa chọn vé'}
                  </span>
                </div>
                <p className="mt-0.5 text-base sm:text-lg font-black text-[#E6C17A] truncate">
                  {formatSelectedTotal(payableTotal(displayCart), mobileSelectedCount, isEnglish)}
                </p>
              </div>
              <button
                type="button"
                onClick={continueFlow}
                disabled={isPaused || checkingAvailability || displayItems.length === 0 || Boolean(seatRuleIssue)}
                className="btn-gold-primary inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-5 text-xs font-bold text-slate-950 shadow-[0_0_15px_rgba(201,154,71,0.4)] transition hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                style={{ background: 'linear-gradient(135deg, #C99A47, #E6C17A)' }}
              >
                {checkingAvailability ? <Loader2 className="size-4 animate-spin" /> : (canFastForward ? 'Thanh toán' : 'Tiếp tục')}
                <ChevronRight className="size-4" />
              </button>
            </div>
          </div>
        )
      })()}
      {captchaPromptOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#C99A47]/40 bg-[#0B1221] p-6 text-center shadow-2xl">
            <h3 className="text-base font-extrabold text-[#E6C17A]">Xác thực bảo mật</h3>
            <p className="mt-1.5 text-xs text-slate-300">
              Vui lòng hoàn tất xác minh Cloudflare Turnstile bên dưới để tiếp tục giữ vé.
            </p>
            <div className="mt-4">
              <TurnstileWidget
                siteKey={captchaSiteKey}
                action="hold_seats"
                resetKey={captchaResetKey}
                onVerify={(token) => {
                  setCaptchaToken(token)
                  setCaptchaErrorMsg('')
                  if (captchaDelayTimerRef.current) {
                    clearTimeout(captchaDelayTimerRef.current)
                  }
                  captchaDelayTimerRef.current = setTimeout(() => {
                    continueFlow(token)
                  }, 2000)
                }}
                onExpire={() => {
                  if (captchaDelayTimerRef.current) {
                    clearTimeout(captchaDelayTimerRef.current)
                    captchaDelayTimerRef.current = null
                  }
                  setCaptchaToken(null)
                }}
                onError={() => {
                  if (captchaDelayTimerRef.current) {
                    clearTimeout(captchaDelayTimerRef.current)
                    captchaDelayTimerRef.current = null
                  }
                  setCaptchaToken(null)
                }}
              />
            </div>
            {captchaToken && !captchaErrorMsg && (
              <p className="mt-2.5 text-xs font-semibold text-emerald-300">
                Xác thực thành công! Đang chuyển sang bước tiếp theo...
              </p>
            )}
            {captchaErrorMsg && (
              <p className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {captchaErrorMsg}
              </p>
            )}
          </div>
        </div>
      )}
    </BookingShell>
  )
}

export function BookingAttendeesPage() {
  const { isEnglish, t } = useLanguage()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const [cart, setCart] = useState(() => initialCartFromLocation(location))

  // Keep Waiting Room Active Lease alive via heartbeat while user is in seat selection
  useEffect(() => {
    const eventId = cart?.eventId
    if (!eventId) return
    const bookingToken =
      cart?.bookingToken ||
      sessionStorage.getItem('eventhub_booking_token') ||
      localStorage.getItem('eventhub_booking_token')
    const queueSessionId =
      sessionStorage.getItem(`eventhub_queue_session_${eventId}`) ||
      localStorage.getItem(`eventhub_queue_session_${eventId}`)
    if (!bookingToken && !queueSessionId) return

    const sendHeartbeat = () => {
      waitingRoomService.heartbeat(eventId, queueSessionId, bookingToken).catch(() => {})
    }
    sendHeartbeat()
    const timer = setInterval(sendHeartbeat, 45_000)
    return () => clearInterval(timer)
  }, [cart?.eventId, cart?.bookingToken])

  useEffect(() => {
    const updated = initialCartFromLocation(location)
    if (updated) {
      setCart(updated)
    }
  }, [location.key, location.state])

  useEffect(() => {
    const handleDraftUpdate = (event) => {
      if (event?.detail?.source !== 'ai-assistant') return
      const draft = readBookingDraft(cart?.eventId)
      if (draft) {
        setCart(draft)
        if (draft.buyer) {
          setBuyer((prev) => ({
            name: draft.buyer.name || prev.name,
            email: draft.buyer.email || prev.email,
            phone: draft.buyer.phone || prev.phone,
          }))
        }
        if (draft.attendees) {
          setAttendees((prev) => ({ ...prev, ...draft.attendees }))
        }
      }
    }
    window.addEventListener('eventhub-booking-draft-updated', handleDraftUpdate)
    return () => window.removeEventListener('eventhub-booking-draft-updated', handleDraftUpdate)
  }, [cart?.eventId])

  const { data: eventDetail } = useQuery({
    queryKey: ['booking-attendees-event-detail', cart?.eventId],
    queryFn: () => fetchEventDetail(cart.eventId),
    enabled: Boolean(cart?.eventId),
    refetchInterval: 10_000,
  })

  const activeEventBlocks = (Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []).filter(
    (b) =>
      !b.released_at &&
      !(b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) &&
      !(b.metadata?.scope === 'SEATS') &&
      !(b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids))
  )
  const isSessionReschedulePaused = Boolean(
    (cart?.selectedSession || cart?.items?.[0]?.session)?.status === 'POSTPONED' ||
    (Array.isArray(eventDetail?.sales_blocks) &&
      eventDetail.sales_blocks.some(
        (b) =>
          !b.released_at &&
          b.metadata?.scope === 'SESSIONS' &&
          Array.isArray(b.metadata?.session_ids) &&
          (cart?.selectedSession?.id || cart?.items?.[0]?.session?.id) &&
          b.metadata.session_ids.map(String).includes(String(cart?.selectedSession?.id || cart?.items?.[0]?.session?.id))
      ))
  )
  const isPaused = Boolean(
    (eventDetail?.is_paused && activeEventBlocks.length > 0) ||
    (eventDetail?.sales_status === 'PAUSED' && activeEventBlocks.length > 0) ||
    cart?.is_paused ||
    cart?.sales_status === 'PAUSED' ||
    activeEventBlocks.length > 0 ||
    isSessionReschedulePaused
  )

  const pausedTicketTypeIds = useMemo(() => {
    const blocks = Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []
    return new Set(
      blocks
        .filter((b) => !b.released_at && (b.metadata?.scope === 'SPECIFIC' || b.metadata?.ticket_type_id) && b.metadata?.ticket_type_id)
        .map((b) => String(b.metadata.ticket_type_id))
    )
  }, [eventDetail?.sales_blocks])

  const collectAttendees = Boolean(
    cart?.requireAttendeeInfo ??
    cart?.require_attendee_info ??
    eventDetail?.require_attendee_info
  )

  const attendeeSlots = useMemo(() => expandAttendeeSlots(cart), [cart])
  const expiredHandledRef = useRef(false)

  useEffect(() => {
    if (!cart?.items?.length && !expiredHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [cart?.items?.length, cart?.eventId, navigate, toast])

  const [buyer, setBuyer] = useState(() => ({
    name: cart?.buyer?.name || '',
    email: cart?.buyer?.email || '',
    phone: cart?.buyer?.phone || '',
  }))

  const [attendees, setAttendees] = useState(() => {
    const initial = { ...(cart?.attendees || {}) }
    const prefilled = cart?.prefilledAttendees || []
    attendeeSlots.forEach((slot, idx) => {
      if (idx === 0) {
        if (!initial[slot.id]?.name && !initial[slot.id]?.email) {
          const p = prefilled[0]
          const name = p?.name || cart?.buyer?.name || ''
          const email = p?.email || cart?.buyer?.email || ''
          if (name || email) {
            initial[slot.id] = { name, email }
          }
        }
      } else {
        const p = prefilled[idx]
        if (p?.name || p?.email) {
          if (!initial[slot.id]?.name && !initial[slot.id]?.email) {
            initial[slot.id] = { name: p.name || '', email: p.email || '' }
          }
        } else {
          const cur = initial[slot.id]
          const buyerName = cart?.buyer?.name
          const buyerEmail = cart?.buyer?.email
          if (cur && buyerName && cur.name === buyerName && cur.email === buyerEmail) {
            initial[slot.id] = { name: '', email: '' }
          }
        }
      }
    })
    return initial
  })
  useEffect(() => {
    if (!buyer.email || !buyer.name || !buyer.phone) {
      getProfile()
        .then((profile) => {
          setBuyer((prev) => ({
            name: prev.name || profile.full_name || '',
            email: prev.email || profile.email || '',
            phone: prev.phone || profile.phone || '',
          }))
        })
        .catch(() => { })
    }
  }, [])

  useEffect(() => {
    setAttendees((prev) => {
      let changed = false
      const next = { ...prev }
      const prefilled = cart?.prefilledAttendees || []
      const effectiveBuyerName = cart?.buyer?.name || buyer.name || ''
      const effectiveBuyerEmail = cart?.buyer?.email || buyer.email || ''

      attendeeSlots.forEach((slot, idx) => {
        if (idx === 0) {
          if (!next[slot.id] || (!next[slot.id].name && !next[slot.id].email)) {
            const p = prefilled[0]
            const name = p?.name || effectiveBuyerName
            const email = p?.email || effectiveBuyerEmail
            if (name || email) {
              next[slot.id] = { name, email }
              changed = true
            }
          }
        } else {
          const p = prefilled[idx]
          if (p?.name || p?.email) {
            if (!next[slot.id] || (!next[slot.id].name && !next[slot.id].email)) {
              next[slot.id] = { name: p.name || '', email: p.email || '' }
              changed = true
            }
          } else {
            const cur = next[slot.id]
            if (cur && effectiveBuyerName && cur.name === effectiveBuyerName && cur.email === effectiveBuyerEmail) {
              next[slot.id] = { name: '', email: '' }
              changed = true
            }
          }
        }
      })
      return changed ? next : prev
    })
  }, [attendeeSlots, cart?.prefilledAttendees, cart?.buyer, buyer.name, buyer.email])

  useEffect(() => {
    if (!cart?.items?.length) return
    const holdExpiresAt =
      cart.holdExpiresAt ||
      cart.hold_expires_at ||
      readBookingDraft(cart.eventId)?.holdExpiresAt ||
      new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const updatedCart = {
      ...cart,
      holdExpiresAt,
      hold_expires_at: holdExpiresAt,
      buyer,
      attendees,
      requireAttendeeInfo: collectAttendees,
      currentStep: 2,
      currentPath: '/booking/attendees',
    }
    if (!cart.holdExpiresAt) {
      setCart(updatedCart)
    }
    saveBookingDraft(updatedCart, 'booking-flow')
  }, [buyer, attendees, collectAttendees, cart])

  if (!cart?.items?.length) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
        <Loader2 className="size-8 text-[#E6C17A] animate-spin mb-3" />
        <p className="text-slate-300 text-sm">Thời gian giữ vé đã hết hạn. Đang chuyển hướng về trang chủ...</p>
      </div>
    )
  }

  const showFormError = (message) => {
    toast.error(message)
  }

  const updateAttendee = (slotId, field, value) => {
    setAttendees((current) => ({
      ...current,
      [slotId]: {
        ...current[slotId],
        [field]: value,
      },
    }))
  }

  const continueFlow = () => {
    if (isPaused) {
      toast.error('Sự kiện đang tạm dừng bán vé. Hiện tại không thể tiếp tục đặt vé.')
      return
    }
    const cleanBuyer = {
      name: buyer.name?.trim() || '',
      email: buyer.email?.trim() || '',
      phone: buyer.phone?.trim() || '',
    }

    if (!cleanBuyer.name || !cleanBuyer.email || !cleanBuyer.phone) {
      showFormError('Vui lòng nhập đầy đủ thông tin người mua.')
      return
    }

    if (!isEmail(cleanBuyer.email)) {
      showFormError('Email người mua không hợp lệ.')
      return
    }

    const cleanAttendees = {}
    if (collectAttendees) {
      const invalidSlotIndex = attendeeSlots.findIndex((slot) => {
        const attendee = attendees[slot.id] || {}
        const cleanAttendee = {
          name: attendee.name?.trim() || '',
          email: attendee.email?.trim() || '',
        }
        cleanAttendees[slot.id] = cleanAttendee
        return !cleanAttendee.name || !cleanAttendee.email || !isEmail(cleanAttendee.email)
      })

      if (invalidSlotIndex >= 0) {
        showFormError(`Vui lòng nhập đầy đủ họ tên và email hợp lệ cho vé ${invalidSlotIndex + 1}.`)
        return
      }
    }
    const nextCart = {
      ...cart,
      attendees: cleanAttendees,
      buyer: cleanBuyer,
      requireAttendeeInfo: collectAttendees,
      currentStep: 3,
      currentPath: '/booking/review',
    }
    saveBookingDraft(nextCart)
    navigate('/booking/review', { state: { cart: nextCart } })
  }

  return (
    <BookingShell step={2} cart={cart}>
      {isPaused && (
        <div className="mb-6 rounded-2xl border border-amber-500/40 bg-gradient-to-r from-amber-950/70 via-amber-900/40 to-slate-900/80 p-5 text-amber-200 backdrop-blur-md shadow-[0_0_24px_rgba(245,158,11,0.2)]">
          <div className="flex items-start gap-3.5">
            <AlertTriangle className="size-6 text-amber-400 shrink-0 mt-0.5 animate-pulse" />
            <div className="min-w-0 flex-1">
              <h4 className="font-bold text-base text-white">Sự kiện đang tạm dừng bán vé</h4>
              <p className="mt-1 text-sm text-amber-200/90 leading-relaxed">
                Ban tổ chức hiện đang tạm thời dừng nhận các đơn đặt vé mới cho sự kiện này{formatPauseReasonSuffix(eventDetail?.pause_note || eventDetail?.pause_reason || cart?.pause_note || cart?.pause_reason)}. Mọi thao tác đặt vé mới tạm thời bị vô hiệu. Quý khách vui lòng quay lại sau!
              </p>
            </div>
          </div>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start w-full max-w-full">
        <section className="space-y-3 sm:space-y-3.5">
          <Panel>
            <div className="mb-4">
              <h2 className="font-display text-xl font-bold text-white">Người mua</h2>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <Input
                label="Họ và tên"
                value={buyer.name}
                onChange={(value) => setBuyer((current) => ({ ...current, name: value }))}
                placeholder="Nguyễn Văn A"
                required
              />
              <Input
                label="Email nhận vé"
                type="email"
                value={buyer.email}
                onChange={(value) => setBuyer((current) => ({ ...current, email: value }))}
                placeholder="email@example.com"
                required
              />
              <div className="md:col-span-2">
                <Input
                  label="Số điện thoại liên hệ"
                  value={buyer.phone}
                  onChange={(value) => setBuyer((current) => ({ ...current, phone: value }))}
                  placeholder="0912345678"
                  required
                />
              </div>
            </div>
          </Panel>

          {collectAttendees && attendeeSlots.map((slot, index) => (
            <Panel key={slot.id}>
              <div className="mb-4 flex items-center justify-between gap-2 flex-wrap border-b border-white/10 pb-3">
                <h3 className="font-display text-base sm:text-lg font-bold text-white">
                  Thông tin người tham dự {index + 1}
                </h3>
                <span className="rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">
                  {slot.ticketName}
                  {slot.sessionSeatId && (slot.seatLabel ? ` - Ghế ${slot.seatLabel}` : ' - Ghế đã chọn')}
                </span>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Input
                  label="Họ và tên"
                  value={attendees[slot.id]?.name ?? ''}
                  onChange={(value) => updateAttendee(slot.id, 'name', value)}
                  placeholder="Nhập tên người tham gia"
                  required
                />
                <Input
                  label="Email"
                  type="email"
                  value={attendees[slot.id]?.email ?? ''}
                  onChange={(value) => updateAttendee(slot.id, 'email', value)}
                  placeholder="email@example.com"
                  required
                />
              </div>
            </Panel>
          ))}
        </section>
        <OrderCard
          cart={cart}
          setCart={setCart}
          cta={isPaused ? 'Tạm dừng bán vé' : 'Tiếp tục kiểm tra đơn'}
          onClick={continueFlow}
          disabled={isPaused}
          isPaused={isPaused}
          hideUnselectedTickets
        />
      </div>
    </BookingShell>
  )
}

export function BookingReviewPage() {
  const { isEnglish, t } = useLanguage()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const [cart, setCart] = useState(() => initialCartFromLocation(location))

  // Keep Waiting Room Active Lease alive via heartbeat while user is in seat selection
  useEffect(() => {
    const eventId = cart?.eventId
    if (!eventId) return
    const bookingToken =
      cart?.bookingToken ||
      sessionStorage.getItem('eventhub_booking_token') ||
      localStorage.getItem('eventhub_booking_token')
    const queueSessionId =
      sessionStorage.getItem(`eventhub_queue_session_${eventId}`) ||
      localStorage.getItem(`eventhub_queue_session_${eventId}`)
    if (!bookingToken && !queueSessionId) return

    const sendHeartbeat = () => {
      waitingRoomService.heartbeat(eventId, queueSessionId, bookingToken).catch(() => {})
    }
    sendHeartbeat()
    const timer = setInterval(sendHeartbeat, 45_000)
    return () => clearInterval(timer)
  }, [cart?.eventId, cart?.bookingToken])
  const [promoCode, setPromoCode] = useState(cart?.promoCode || '')
  const [selectedPromo, setSelectedPromo] = useState(cart?.promo || null)
  const [promoInput, setPromoInput] = useState(cart?.promoCode || '')
  const [voucherOpen, setVoucherOpen] = useState(false)
  const [checkingAvailability, setCheckingAvailability] = useState(false)
  const expiredHandledRef = useRef(false)

  useEffect(() => {
    const updated = initialCartFromLocation(location)
    if (updated) {
      setCart(updated)
      if (updated.promoCode) setPromoCode(updated.promoCode)
      if (updated.promo) setSelectedPromo(updated.promo)
    }
  }, [location.key, location.state])

  useEffect(() => {
    const handleDraftUpdate = (event) => {
      if (event?.detail?.source !== 'ai-assistant') return
      const draft = readBookingDraft(cart?.eventId)
      if (draft) {
        setCart(draft)
        if (draft.promoCode) setPromoCode(draft.promoCode)
        if (draft.promo) setSelectedPromo(draft.promo)
      }
    }
    window.addEventListener('eventhub-booking-draft-updated', handleDraftUpdate)
    return () => window.removeEventListener('eventhub-booking-draft-updated', handleDraftUpdate)
  }, [cart?.eventId])

  useEffect(() => {
    if (!cart?.eventId) return
    if (cart?.buyer?.name && cart?.buyer?.email && cart?.buyer?.phone) return
    getProfile()
      .then((profile) => {
        if (!profile) return
        setCart((prev) => {
          if (!prev) return prev
          const nextBuyer = {
            name: prev.buyer?.name || profile.full_name || '',
            email: prev.buyer?.email || profile.email || '',
            phone: prev.buyer?.phone || profile.phone || '',
          }
          if (
            nextBuyer.name === (prev.buyer?.name || '') &&
            nextBuyer.email === (prev.buyer?.email || '') &&
            nextBuyer.phone === (prev.buyer?.phone || '')
          ) {
            return prev
          }
          const nextCart = { ...prev, buyer: nextBuyer }
          saveBookingDraft(nextCart, 'booking-flow')
          return nextCart
        })
      })
      .catch(() => {})
  }, [cart?.eventId, cart?.buyer?.name, cart?.buyer?.email, cart?.buyer?.phone])

  useEffect(() => {
    if (!cart?.items?.length && !expiredHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [cart?.items?.length, cart?.eventId, navigate, toast])

  const { data: eventDetail } = useQuery({
    queryKey: ['booking-review-event-detail', cart?.eventId],
    queryFn: () => fetchEventDetail(cart.eventId),
    enabled: Boolean(cart?.eventId),
    refetchInterval: 10_000,
  })

  const activeEventBlocks = (Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []).filter(
    (b) =>
      !b.released_at &&
      !(b.metadata?.scope === 'SPECIFIC' && b.metadata?.ticket_type_id) &&
      !(b.metadata?.scope === 'SEATS') &&
      !(b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids))
  )
  const isSessionReschedulePaused = Boolean(
    (cart?.selectedSession || cart?.items?.[0]?.session)?.status === 'POSTPONED' ||
    (Array.isArray(eventDetail?.sales_blocks) &&
      eventDetail.sales_blocks.some(
        (b) =>
          !b.released_at &&
          b.metadata?.scope === 'SESSIONS' &&
          Array.isArray(b.metadata?.session_ids) &&
          (cart?.selectedSession?.id || cart?.items?.[0]?.session?.id) &&
          b.metadata.session_ids.map(String).includes(String(cart?.selectedSession?.id || cart?.items?.[0]?.session?.id))
      ))
  )
  const isPaused = Boolean(
    (eventDetail?.is_paused && activeEventBlocks.length > 0) ||
    (eventDetail?.sales_status === 'PAUSED' && activeEventBlocks.length > 0) ||
    cart?.is_paused ||
    cart?.sales_status === 'PAUSED' ||
    activeEventBlocks.length > 0 ||
    isSessionReschedulePaused
  )

  const pausedTicketTypeIds = useMemo(() => {
    const blocks = Array.isArray(eventDetail?.sales_blocks) ? eventDetail.sales_blocks : []
    return new Set(
      blocks
        .filter((b) => !b.released_at && (b.metadata?.scope === 'SPECIFIC' || b.metadata?.ticket_type_id) && b.metadata?.ticket_type_id)
        .map((b) => String(b.metadata.ticket_type_id))
    )
  }, [eventDetail?.sales_blocks])

  useEffect(() => {
    if (!cart?.items?.length) return
    const updatedCart = {
      ...cart,
      currentStep: 3,
      currentPath: '/booking/review',
    }
    saveBookingDraft(updatedCart, 'booking-flow')
  }, [cart?.eventId, cart?.items?.length])

  const promosQuery = useQuery({
    queryKey: ['available-event-promos', cart?.eventId],
    queryFn: async () => {
      const response = await promotionService.getAvailableEventPromos(cart.eventId)
      return response.data?.data || []
    },
    enabled: Boolean(cart?.eventId),
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const availablePromos = promosQuery.data || []
  const isFreeOrder = cartTotal(cart) <= 0

  useEffect(() => {
    if (isFreeOrder && (promoCode || selectedPromo || promoInput || voucherOpen)) {
      setPromoCode('')
      setSelectedPromo(null)
      setPromoInput('')
      setVoucherOpen(false)
    }
  }, [isFreeOrder, promoCode, selectedPromo, promoInput, voucherOpen])

  useEffect(() => {
    if (!isFreeOrder && promosQuery.isSuccess && promoCode) {
      const found = availablePromos.find((p) => String(p.code).trim().toUpperCase() === String(promoCode).trim().toUpperCase())
      if (found && !selectedPromo) {
        setSelectedPromo(found)
      }
    }
  }, [isFreeOrder, promosQuery.isSuccess, availablePromos, promoCode, selectedPromo])

  const handleApplyPromo = async (rawCode) => {
    if (cartTotal(cart) <= 0) {
      toast.error(isEnglish ? 'Promo codes cannot be applied to free tickets.' : 'Vé miễn phí không áp dụng mã ưu đãi.')
      return
    }
    const code = (rawCode ?? promoInput).trim().toUpperCase()
    if (!code) {
      toast.error(isEnglish ? 'Please enter a promo code.' : 'Vui lòng nhập mã khuyến mãi.')
      return
    }

    const subtotal = cartTotal(cart)
    try {
      const response = await promotionService.validateEventPromo(cart.eventId, {
        code,
        subtotal,
      })
      const found = response.data?.data
      if (!found) {
        toast.error(
          isEnglish
            ? 'Promo code is invalid or unavailable.'
            : 'Mã khuyến mãi không khả dụng hoặc không chính xác.'
        )
        return
      }

      setPromoCode(found.code)
      setSelectedPromo(found)
      setPromoInput(found.code)
      setCart((prev) => {
        if (!prev) return prev
        const updated = {
          ...prev,
          staleOrderId: prev.orderId || prev.staleOrderId || null,
          orderId: null,
          idempotencyKey: null,
          promoCode: found.code,
          promo: found,
        }
        saveBookingDraft(updated)
        return updated
      })
      toast.success(
        isEnglish
          ? `Promo code ${found.code} applied successfully!`
          : `Áp dụng mã khuyến mãi ${found.code} thành công!`
      )
    } catch (err) {
      toast.error(
        getApiMessage(
          err,
          isEnglish
            ? 'Promo code is invalid or unavailable.'
            : 'Mã khuyến mãi không khả dụng hoặc không chính xác.'
        )
      )
    }
  }

  const handleRemovePromo = () => {
    setPromoCode('')
    setSelectedPromo(null)
    setPromoInput('')
    setCart((prev) => {
      if (!prev) return prev
      const updated = {
        ...prev,
        staleOrderId: prev.orderId || prev.staleOrderId || null,
        orderId: null,
        idempotencyKey: null,
        promoCode: '',
        promo: null,
      }
      saveBookingDraft(updated)
      return updated
    })
    toast.info('Đã hủy áp dụng mã khuyến mãi.')
  }

  const termsSectionRef = useRef(null)
  const [termsError, setTermsError] = useState(false)

  const effectiveTerms = String(
    cart?.additionalTerms ||
    cart?.additional_terms ||
    eventDetail?.additional_terms ||
    ''
  ).trim()

  const effectiveRefundPolicy =
    cart?.refundPolicy ||
    cart?.refund_policy ||
    eventDetail?.refund_policy ||
    null

  const policyFileUrl =
    cart?.policyFileUrl ||
    cart?.refundPolicy?.policy_file_url ||
    effectiveRefundPolicy?.policy_file_url ||
    null

  const policyFileName =
    cart?.policyFileName ||
    cart?.refundPolicy?.policy_file_name ||
    effectiveRefundPolicy?.policy_file_name ||
    'Tài liệu chính sách sự kiện'

  const policyFileSize =
    cart?.policyFileSize ||
    cart?.refundPolicy?.policy_file_size ||
    effectiveRefundPolicy?.policy_file_size ||
    null

  const hasTerms = Boolean(effectiveTerms)
  const hasPolicyFile = Boolean(policyFileUrl)
  const hasRefundPolicy = Boolean(
    effectiveRefundPolicy &&
    (effectiveRefundPolicy.allow_refund ?? effectiveRefundPolicy.allow_refunds)
  )

  const hasPolicy = Boolean(
    hasTerms ||
    hasPolicyFile ||
    hasRefundPolicy ||
    effectiveRefundPolicy?.refund_notes?.trim()
  )

  const [termsAccepted, setTermsAccepted] = useState(() => Boolean(cart?.eventTermsAccepted))

  if (!cart?.items?.length) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
        <Loader2 className="size-8 text-[#E6C17A] animate-spin mb-3" />
        <p className="text-slate-300 text-sm">Thời gian giữ vé đã hết hạn. Đang chuyển hướng về trang chủ...</p>
      </div>
    )
  }

  const collectAttendees = requiresAttendeeInfo(cart)

  const continueFlow = async (overrideCaptchaToken = null) => {
    const holdExpiresAtRaw = cart?.holdExpiresAt || cart?.hold_expires_at
    if (holdExpiresAtRaw && secondsLeft(holdExpiresAtRaw) <= 0) {
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
      return
    }

    if (isPaused) {
      toast.error('Sự kiện đang tạm dừng bán vé. Hiện tại không thể tiếp tục thanh toán.')
      return
    }
    if (hasPolicy && !termsAccepted) {
      setTermsError(true)
      toast.warning('Vui lòng đọc và tick chọn xác nhận đồng ý với điều khoản tham dự và chính sách hoàn tiền của sự kiện trước khi tiếp tục.')
      termsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }

    const nextCart = {
      ...cart,
      promoCode: isFreeOrder ? '' : promoCode,
      promo: isFreeOrder ? null : selectedPromo,
      eventTermsAccepted: hasPolicy ? termsAccepted : true,
      additionalTerms: effectiveTerms,
      refundPolicy: effectiveRefundPolicy,
      policyFileUrl,
      policyFileName,
      policyFileSize,
    }
    setCheckingAvailability(true)
    try {
      const result = await checkTicketAvailability(availabilityPayloadFromCart(nextCart))
      if (!result.available) {
        const message = result.message || 'Vé/ghế bạn chọn không còn khả dụng. Vui lòng chọn lại.'
        toast.error(message)
        navigate('/booking/seats', { state: { cart: nextCart } })
        return
      }

      const isZeroPayable = payableTotal(nextCart) === 0
      const expectedPayable = payableTotal(nextCart)
      const cartPromoNorm = String(nextCart.promoCode || '').trim().toUpperCase()
      let orderToSupersede = nextCart.staleOrderId || null

      if (isZeroPayable) {
        if (nextCart.orderId) {
          orderToSupersede = nextCart.orderId
        }
        nextCart.orderId = null
      } else if (nextCart.orderId) {
        try {
          const status = await fetchOrderStatus(nextCart.orderId)
          const existingAmount = Number(status?.order?.total_amount ?? -1)
          const existingPromoNorm = String(status?.order?.promo_code || '').trim().toUpperCase()
          if (
            status?.order?.status === 'PENDING' &&
            status?.payment &&
            existingAmount === expectedPayable &&
            existingPromoNorm === cartPromoNorm
          ) {
            navigate(`/booking/payment?orderId=${nextCart.orderId}`, {
              state: { cart: nextCart, checkout: status },
            })
            return
          }
          if (status?.order?.status === 'PENDING') {
            orderToSupersede = nextCart.orderId
          }
          nextCart.orderId = null
          nextCart.idempotencyKey = null
        } catch (_) {
          nextCart.orderId = null
          nextCart.idempotencyKey = null
        }
      }

      if (orderToSupersede) {
        await cancelOrder(orderToSupersede).catch(() => {})
        const reholdKey = `rehold-${nextCart.eventId}-${Date.now()}`
        const reheld = await holdSeats(
          { ...availabilityPayloadFromCart(nextCart), supersede_order_id: orderToSupersede },
          reholdKey,
        ).catch(() => null)
        if (reheld?.hold_expires_at) {
          nextCart.holdId = reheld.hold_id || nextCart.holdId
          nextCart.holdExpiresAt = reheld.hold_expires_at
          nextCart.hold_expires_at = reheld.hold_expires_at
        }
        nextCart.staleOrderId = null
        nextCart.idempotencyKey = null
      }

      const idempotencyKey =
        nextCart?.idempotencyKey ||
        (typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `idemp_${Date.now()}_${Math.random().toString(36).slice(2)}`)

      const checkoutData = await checkoutOrder({
        event_id: nextCart.eventId,
        buyer_name: nextCart.buyer?.name || '',
        buyer_email: nextCart.buyer?.email || '',
        buyer_phone: nextCart.buyer?.phone || null,
        promo_code: nextCart.promoCode?.trim() || null,
        event_terms_accepted: Boolean(nextCart.eventTermsAccepted),
        attendees: buildAttendeesPayload(nextCart),
        items: nextCart.items.map((item) => ({
          ticket_type_id: item.ticketType.id,
          quantity: item.quantity,
          session_seat_ids: item.sessionSeatIds || [],
        })),
        idempotency_key: idempotencyKey,
      }, { idempotencyKey })

      if (checkoutData.is_completed || checkoutData.order?.status === 'CONFIRMED' || !checkoutData.requires_payment || isZeroPayable) {
        syncSavedPhoneAfterPurchase(queryClient, nextCart.buyer?.phone)
        toast.success(isEnglish ? 'Booking successful! Your tickets are ready.' : 'Đặt vé thành công! Vé của bạn đã sẵn sàng.')
        clearBookingDraft(nextCart.eventId)
        navigate('/my-tickets', { replace: true })
        return
      }

      toast.success('Đã tạo thanh toán PayOS. Vui lòng hoàn tất thanh toán trong thời gian giữ vé.')
      const resolvedExpiresAt = checkoutData.order?.expired_at || nextCart?.holdExpiresAt || nextCart?.hold_expires_at
      const paymentCart = {
        ...nextCart,
        orderId: checkoutData.order?.id,
        holdExpiresAt: resolvedExpiresAt,
        hold_expires_at: resolvedExpiresAt,
        currentStep: 4,
        currentPath: `/booking/payment?orderId=${checkoutData.order?.id || ''}`,
      }
      saveBookingDraft(paymentCart)
      navigate(`/booking/payment?orderId=${checkoutData.order.id}`, {
        state: { cart: paymentCart, checkout: checkoutData },
      })
    } catch (err) {
      const message = getApiMessage(err, 'Không thể tạo đơn hàng thanh toán. Vui lòng thử lại.')
      toast.error(message)
    } finally {
      setCheckingAvailability(false)
    }
  }

  return (
    <BookingShell step={3} cart={cart}>
      {isPaused && (
        <div className="mb-6 rounded-2xl border border-amber-500/40 bg-gradient-to-r from-amber-950/70 via-amber-900/40 to-slate-900/80 p-5 text-amber-200 backdrop-blur-md shadow-[0_0_24px_rgba(245,158,11,0.2)]">
          <div className="flex items-start gap-3.5">
            <AlertTriangle className="size-6 text-amber-400 shrink-0 mt-0.5 animate-pulse" />
            <div className="min-w-0 flex-1">
              <h4 className="font-bold text-base text-white">Sự kiện đang tạm dừng bán vé</h4>
              <p className="mt-1 text-sm text-amber-200/90 leading-relaxed">
                Ban tổ chức hiện đang tạm thời dừng nhận các đơn đặt vé mới cho sự kiện này{formatPauseReasonSuffix(eventDetail?.pause_note || eventDetail?.pause_reason || cart?.pause_note || cart?.pause_reason)}. Mọi thao tác đặt vé mới tạm thời bị vô hiệu. Quý khách vui lòng quay lại sau!
              </p>
            </div>
          </div>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start w-full max-w-full">
        <section className="space-y-4 sm:space-y-5 min-w-0 w-full max-w-full">
          <Panel>
            <h2 className="mb-4 font-display text-xl font-bold text-white">{isEnglish ? 'Event Information' : 'Thông tin sự kiện'}</h2>
            <div className="grid gap-3 text-sm text-muted md:grid-cols-2">
              <InfoLine label={isEnglish ? 'Event' : 'Sự kiện'} value={isEnglish ? (translatePhrase(cart.eventTitle, 'en') || cart.eventTitle) : cart.eventTitle} />
              <InfoLine label={isEnglish ? 'Date & Time' : 'Thời gian'} value={`${formatDateTime(cart.eventStartTime, isEnglish)} - ${formatDateTime(cart.eventEndTime, isEnglish)}`} />
              <InfoLine label={isEnglish ? 'Venue' : 'Địa điểm'} value={isEnglish ? (translatePhrase(cart.venueSummary, 'en') || cart.venueSummary) : (cart.venueSummary || 'Đang cập nhật')} wide />
            </div>
          </Panel>
          <Panel>
            <h2 className="mb-4 font-display text-xl font-bold text-white">{isEnglish ? 'Ticket Information' : 'Thông tin vé'}</h2>
            <div className="space-y-3">
              {cart.items.map((item) => (
                <div key={item.ticketType.id} className="rounded-md bg-panel-soft p-4">
                  <div className="flex justify-between gap-4">
                    <div>
                      <p className="font-bold text-white">{translateTicketName(item.ticketType.name, isEnglish)}</p>
                      <p className="mt-1 text-sm text-muted">{isEnglish ? 'Quantity' : 'Số lượng'}: {item.quantity}</p>
                    </div>
                    <p className="font-bold text-primary">
                      {formatPrice(Number(item.ticketType.price || 0) * item.quantity, isEnglish)}
                    </p>
                  </div>
                  {item.seatLabels?.length > 0 && (
                    <div className="mt-2 w-fit max-w-full rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs font-bold text-primary break-words leading-relaxed">
                      {isEnglish ? 'Seat: ' : 'Ghế: '}
                      <span>{item.seatLabels.join(', ')}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Panel>

          <Panel>
            <h2 className="mb-4 font-display text-xl font-bold text-white">{collectAttendees ? 'Người tham gia' : 'Người mua'}</h2>
            {collectAttendees ? (
              <div className="grid gap-3 md:grid-cols-2">
                {expandAttendeeSlots(cart).map((slot, index) => {
                  const attendeeData = resolveSlotAttendeeData(cart, slot, index)
                  const attendeeName = String(attendeeData.name || '').trim()
                  const attendeeEmail = String(attendeeData.email || '').trim()
                  return (
                    <div key={slot.id} className="rounded-md border border-border-soft bg-surface p-3">
                      <p className="text-xs font-bold uppercase text-primary">{'Vé'} {index + 1}</p>
                      <p className="mt-1 font-semibold text-white">{attendeeName || 'Chưa nhập'}</p>
                      <p className="text-sm text-muted">{attendeeEmail || 'Chưa nhập'}</p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-md border border-border-soft bg-surface p-3">
                <p className="mt-1 font-semibold text-white">{cart.buyer?.name || 'Chưa nhập'}</p>
                <p className="text-sm text-muted">{cart.buyer?.email || 'Chưa nhập'}</p>
                <p className="text-sm text-muted">{cart.buyer?.phone || 'Chưa nhập'}</p>
              </div>
            )}
          </Panel>
          {hasPolicy && (
            <Panel>
              <div>
                <h2 className="font-display text-xl font-bold text-white">
                  Điều khoản &amp; Chính sách sự kiện
                </h2>
              </div>

              <div className="mt-5 space-y-4">
                {/* 1. File chính sách đính kèm từ Organizer nếu có */}
                {policyFileUrl && (
                  <div className="rounded-xl border border-border-soft bg-surface/60 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <FileText className="size-5 shrink-0 text-cyan-400" />
                        <div className="min-w-0">
                          <p className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                            Tài liệu chính sách sự kiện
                          </p>
                          <p className="text-sm font-semibold text-white truncate max-w-[260px] sm:max-w-md" title={policyFileName}>
                            {policyFileName}
                          </p>
                          {policyFileSize && (
                            <p className="text-xs text-muted">
                              Dung lượng: {formatFileSize(policyFileSize)}
                            </p>
                          )}
                        </div>
                      </div>
                      <a
                        href={policyFileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="grid size-9 place-items-center rounded-xl text-slate-400 hover:text-cyan-400 hover:bg-white/5 transition"
                        title="Xem tài liệu"
                        aria-label="Xem tài liệu"
                      >
                        <ExternalLink className="size-4.5" />
                      </a>
                    </div>
                  </div>
                )}

                {/* 2. Điều khoản tham dự do Organizer ghi nếu có */}
                {hasTerms && (
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-300">
                      Chính sách &amp; Quy định tham dự:
                    </p>
                    <div className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border-soft bg-surface/90 p-4 text-sm leading-6 text-slate-200 shadow-inner">
                      {effectiveTerms}
                    </div>
                  </div>
                )}

                {/* 3. Chính sách hoàn vé nếu có */}
                {effectiveRefundPolicy && (
                  <div className="rounded-xl border border-border-soft bg-surface/60 p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <RefreshCw className="size-4 text-cyan-400" />
                        <p className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                          Chính sách hoàn vé
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold border ${hasRefundPolicy
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-600 bg-slate-700/50 text-slate-300'
                          }`}
                      >
                        {hasRefundPolicy ? 'Hỗ trợ hoàn vé có điều kiện' : 'Không hỗ trợ hoàn hủy vé'}
                      </span>
                    </div>

                    <div className="space-y-1.5 text-xs sm:text-sm text-slate-300">
                      {generateRefundPolicyLines(effectiveRefundPolicy)
                        .filter((line) => !line.startsWith('* Ghi chú'))
                        .map((line, idx) => (
                          <div key={idx} className="flex items-start gap-2">
                            <span
                              className={`mt-1.5 size-1.5 shrink-0 rounded-full ${hasRefundPolicy ? 'bg-cyan-400' : 'bg-slate-500'
                                }`}
                            />
                            <span className="leading-relaxed">{line.replace(/^[•*]\s*/, '')}</span>
                          </div>
                        ))}
                    </div>

                    {effectiveRefundPolicy.refund_notes && (
                      <p className="pt-1 text-xs italic text-slate-400">
                        * Lưu ý từ BTC: {effectiveRefundPolicy.refund_notes}
                      </p>
                    )}
                  </div>
                )}

                {/* 4. Checkbox bắt buộc */}
                <div ref={termsSectionRef} className="pt-2">
                  <label className="flex cursor-pointer items-start gap-3 py-1">
                    <input
                      type="checkbox"
                      checked={termsAccepted}
                      onChange={(event) => {
                        setTermsAccepted(event.target.checked)
                        if (event.target.checked) setTermsError(false)
                      }}
                      className="peer sr-only"
                    />
                    <span
                      className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded border-2 transition ${termsAccepted
                        ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm shadow-[#C99A47]/30'
                        : termsError
                          ? 'border-error bg-error/20 ring-2 ring-error/40'
                          : 'border-slate-400 hover:border-[#E6C17A]'
                        }`}
                    >
                      <Check
                        className={`size-3.5 stroke-[3] transition ${termsAccepted ? 'scale-100 opacity-100' : 'scale-0 opacity-0'
                          }`}
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-semibold leading-6 text-white select-none">
                        Tôi đã đọc và đồng ý với điều khoản tham dự và chính sách hoàn tiền của sự kiện này
                        <span className="ml-1 text-error font-bold">*</span>
                      </span>
                    </div>
                  </label>
                </div>
              </div>
            </Panel>
          )}
        </section>
        <OrderCard
          cart={{ ...cart, promoCode, promo: selectedPromo }}
          setCart={setCart}
          cta={
            isPaused
              ? 'Tạm dừng bán vé'
              : checkingAvailability
                ? (payableTotal({ ...cart, promoCode, promo: selectedPromo }) === 0 ? 'Đang hoàn tất đặt vé...' : 'Đang tạo thanh toán...')
                : payableTotal({ ...cart, promoCode, promo: selectedPromo }) === 0
                  ? 'Xác nhận đặt vé miễn phí'
                  : 'Xác nhận và thanh toán'
          }
          onClick={continueFlow}
          disabled={isPaused || checkingAvailability}
          isPaused={isPaused}
          hideUnselectedTickets
          promoProps={{
            promoCode: isFreeOrder ? '' : promoCode,
            selectedPromo: isFreeOrder ? null : selectedPromo,
            promoInput: isFreeOrder ? '' : promoInput,
            setPromoInput,
            onApply: handleApplyPromo,
            onRemove: handleRemovePromo,
            onOpenVoucher: () => {
              if (!isFreeOrder) setVoucherOpen(true)
            },
            disabled: isFreeOrder,
          }}
        />
      </div>
      {voucherOpen && !isFreeOrder && (
        <OrganizerVoucherModal
          promoCode={promoCode}
          setPromoCode={setPromoCode}
          selectedPromo={selectedPromo}
          setSelectedPromo={setSelectedPromo}
          setPromoInput={setPromoInput}
          setCart={setCart}
          cart={cart}
          onClose={() => setVoucherOpen(false)}
        />
      )}
    </BookingShell>
  )
}

export function BookingPaymentPage() {
  const { isEnglish, t } = useLanguage()
  const queryClient = useQueryClient()
  const toast = useToast()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const existingOrderId = searchParams.get('orderId')
  const [cart, setCart] = useState(() => initialCartFromLocation(location))

  // Keep Waiting Room Active Lease alive via heartbeat while user is in seat selection
  useEffect(() => {
    const eventId = cart?.eventId
    if (!eventId) return
    const bookingToken =
      cart?.bookingToken ||
      sessionStorage.getItem('eventhub_booking_token') ||
      localStorage.getItem('eventhub_booking_token')
    const queueSessionId =
      sessionStorage.getItem(`eventhub_queue_session_${eventId}`) ||
      localStorage.getItem(`eventhub_queue_session_${eventId}`)
    if (!bookingToken && !queueSessionId) return

    const sendHeartbeat = () => {
      waitingRoomService.heartbeat(eventId, queueSessionId, bookingToken).catch(() => {})
    }
    sendHeartbeat()
    const timer = setInterval(sendHeartbeat, 45_000)
    return () => clearInterval(timer)
  }, [cart?.eventId, cart?.bookingToken])

  useEffect(() => {
    const updated = initialCartFromLocation(location)
    if (updated) {
      setCart(updated)
    }
  }, [location.key, location.state])

  const [checkout, setCheckout] = useState(location.state?.checkout || null)
  const checkoutStartedRef = useRef(Boolean(location.state?.checkout || existingOrderId))
  const paymentSuccessHandledRef = useRef(false)
  const expiredHandledRef = useRef(false)
  const [tick, setTick] = useState(0)
  const orderId = existingOrderId || checkout?.order?.id

  useEffect(() => {
    const timer = window.setInterval(() => setTick((v) => v + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (cart && payableTotal(cart) === 0 && !orderId) {
      navigate('/booking/review', { replace: true, state: { cart } })
    }
  }, [cart, orderId, navigate])

  useEffect(() => {
    if (!cart?.items?.length) return
    const paymentCart = {
      ...cart,
      orderId,
      currentStep: 4,
      currentPath: orderId ? `/booking/payment?orderId=${orderId}` : '/booking/payment',
    }
    saveBookingDraft(paymentCart)
  }, [orderId, cart?.eventId, cart?.items?.length])

  const checkoutMutation = useMutation({
    mutationFn: (payload) => {
      const idempotencyKey =
        cart?.idempotencyKey ||
        (typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `idemp_${Date.now()}_${Math.random().toString(36).slice(2)}`)
      return checkoutOrder({ ...payload, idempotency_key: idempotencyKey }, { idempotencyKey })
    },
    onSuccess: (data) => {
      if (data.is_completed || data.order?.status === 'CONFIRMED' || !data.requires_payment) {
        syncSavedPhoneAfterPurchase(queryClient, cart?.buyer?.phone)
        toast.success('Đặt vé thành công! Vé của bạn đã sẵn sàng.')
        clearBookingDraft()
        navigate('/my-tickets', { replace: true })
        return
      }
      toast.success('Đã tạo thanh toán PayOS. Vui lòng hoàn tất thanh toán trong thời gian giữ vé.')
      setCheckout(data)
      const resolvedExpiresAt = data.order?.expired_at || cart?.holdExpiresAt || cart?.hold_expires_at
      const paymentCart = {
        ...cart,
        orderId: data.order?.id,
        holdExpiresAt: resolvedExpiresAt,
        hold_expires_at: resolvedExpiresAt,
        currentStep: 4,
        currentPath: `/booking/payment?orderId=${data.order?.id || ''}`,
      }
      setCart(paymentCart)
      saveBookingDraft(paymentCart)
      navigate(`/booking/payment?orderId=${data.order.id}`, { replace: true, state: { cart: paymentCart, checkout: data } })
    },
    onError: (err) => {
      const message = getApiMessage(err, 'Không thể tạo thanh toán. Vui lòng thử lại.')
      toast.error(message)
    },
  })

  const handleCancelOrder = async () => {
    if (!orderId) return
    try {
      await cancelOrder(orderId)
      clearBookingDraft(cart?.eventId || cart?.eventSlug, { reason: 'cancelled' })
      toast.success(isEnglish ? 'Booking cancelled.' : 'Đã hủy đặt vé.')
    } catch (err) {
      if (err?.response?.status === 404) {
        clearBookingDraft(cart?.eventId || cart?.eventSlug)
        return
      }
      toast.error(getApiMessage(err, isEnglish ? 'Unable to cancel booking. Please try again.' : 'Không thể hủy đặt vé. Vui lòng thử lại.'))
      throw err
    }
  }

  const statusQuery = useQuery({
    queryKey: ['order-status', orderId],
    queryFn: () => fetchOrderStatus(orderId),
    enabled: Boolean(orderId),
    initialData: checkout
      ? {
        order: checkout.order,
        payment: checkout.payment,
        items: checkout.items,
      }
      : undefined,
    refetchInterval: (query) => {
      const status = query.state.data?.order?.status
      return status === 'PENDING' ? 3000 : false
    },
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  })

  const payment = statusQuery.data?.payment || checkout?.payment
  const order = statusQuery.data?.order || checkout?.order


  useEffect(() => {
    if (statusQuery.isError) {
      toast.error(getApiMessage(statusQuery.error, 'Không thể kiểm tra trạng thái thanh toán.'))
    }
  }, [statusQuery.error, statusQuery.isError, toast])

  useEffect(() => {
    const status = order?.status
    if ((status === 'PAID' || status === 'CONFIRMED') && !paymentSuccessHandledRef.current) {
      paymentSuccessHandledRef.current = true
      syncSavedPhoneAfterPurchase(queryClient, order?.buyer_phone || cart?.buyer?.phone)
      clearBookingDraft()
      toast.success('Thanh toán thành công. Vé của bạn đã sẵn sàng!')
      navigate('/my-tickets', { replace: true })
    }
  }, [navigate, queryClient, order?.status, order?.buyer_phone, cart?.buyer?.phone, toast])

  // Handle order status expired or order countdown expired
  useEffect(() => {
    if (!order) return
    const isRescheduleCancelled =
      order.status === 'CANCELLED' && order.status_reason === 'SESSION_RESCHEDULED_DURING_CHECKOUT'
    const isOrderExpired =
      ['EXPIRED', 'CANCELLED', 'FAILED'].includes(order.status) ||
      (order.expired_at && secondsLeft(order.expired_at) <= 0)

    if (isOrderExpired && !expiredHandledRef.current && !paymentSuccessHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(order.event_id || cart?.eventId)
      toast.error(
        isRescheduleCancelled
          ? (isEnglish ? 'This session was rescheduled and paused during checkout.' : 'Phiên sự kiện vừa chuyển sang dời lịch và tạm khóa bán. Đơn đặt vé đã được hủy.')
          : 'Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.'
      )
      navigate('/', { replace: true })
    }
  }, [order?.status, order?.status_reason, order?.expired_at, order?.event_id, cart?.eventId, isEnglish, navigate, toast, tick])

  // Handle reload when hold expired and no active order
  useEffect(() => {
    if (!cart?.items?.length && !orderId && !expiredHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [cart?.items?.length, orderId, cart?.eventId, navigate, toast])

  // Handle draft hold expiration
  useEffect(() => {
    const holdExpiresAtRaw = cart?.holdExpiresAt || cart?.hold_expires_at
    if (holdExpiresAtRaw && secondsLeft(holdExpiresAtRaw) <= 0 && !expiredHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [cart?.holdExpiresAt, cart?.hold_expires_at, cart?.eventId, navigate, toast, tick])

  // Handle order query error (e.g. 404 expired / deleted order)
  useEffect(() => {
    if (statusQuery.isError && !expiredHandledRef.current) {
      expiredHandledRef.current = true
      clearBookingDraft(cart?.eventId)
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [statusQuery.isError, cart?.eventId, navigate, toast])

  useEffect(() => {
    if (!cart?.items?.length || orderId || checkoutMutation.isPending || checkoutStartedRef.current) return
    const hasPolicy = Boolean(
      cart?.additionalTerms ||
      cart?.additional_terms ||
      cart?.policyFileUrl ||
      cart?.refundPolicy?.policy_file_url ||
      (cart?.refundPolicy && (cart?.refundPolicy.allow_refund ?? cart?.refundPolicy.allow_refunds))
    )
    if (hasPolicy && !cart.eventTermsAccepted) {
      toast.warning('Vui lòng kiểm tra và đồng ý với điều khoản, chính sách hoàn tiền của sự kiện trước khi thanh toán.')
      navigate('/booking/review', { replace: true, state: { cart } })
      return
    }
    checkoutStartedRef.current = true
    checkoutMutation.mutate({
      event_id: cart.eventId,
      buyer_name: cart.buyer?.name || '',
      buyer_email: cart.buyer?.email || '',
      buyer_phone: cart.buyer?.phone || null,
      promo_code: cart.promoCode?.trim() || null,
      event_terms_accepted: Boolean(cart.eventTermsAccepted),
      attendees: buildAttendeesPayload(cart),
      items: cart.items.map((item) => ({
        ticket_type_id: item.ticketType.id,
        quantity: item.quantity,
        session_seat_ids: item.sessionSeatIds || [],
      })),
    })
  }, [cart, checkoutMutation, orderId])

  const isOrderExpired = Boolean(
    order &&
    (['EXPIRED', 'CANCELLED', 'FAILED'].includes(order.status) ||
      (order.expired_at && secondsLeft(order.expired_at) <= 0))
  )

  if ((!cart?.items?.length && !orderId) || isOrderExpired) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
        <Loader2 className="size-8 text-[#E6C17A] animate-spin mb-3" />
        <p className="text-slate-300 text-sm">Thời gian giữ vé đã hết hạn. Đang chuyển hướng về trang chủ...</p>
      </div>
    )
  }

  const effectivePaymentExpiresAt = order?.expired_at || cart?.holdExpiresAt || cart?.hold_expires_at || null
  const paymentShellCart = {
    ...cart,
    holdExpiresAt: effectivePaymentExpiresAt,
    hold_expires_at: effectivePaymentExpiresAt,
  }

  return (
    <BookingShell step={4} cart={paymentShellCart}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start w-full max-w-full">
        <section className="space-y-4 sm:space-y-5 min-w-0 w-full max-w-full">
          <Panel>
            {!payment && !checkoutMutation.isError && (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <Loader2 className="size-8 text-[#E6C17A] animate-spin mb-2" />
                <p className="text-white font-medium text-xs">Đang tải thông tin thanh toán...</p>
              </div>
            )}
            {checkoutMutation.isError && !payment && (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <AlertCircle className="size-10 text-error mb-3" />
                <p className="text-error font-bold mb-1">Không thể tạo thanh toán</p>
                <p className="text-sm text-muted mb-4 max-w-sm">{getApiMessage(checkoutMutation.error)}</p>
                <button
                  type="button"
                  onClick={() => {
                    checkoutStartedRef.current = false
                    checkoutMutation.mutate({
                      event_id: cart.eventId,
                      buyer_name: cart.buyer?.name || '',
                      buyer_email: cart.buyer?.email || '',
                      buyer_phone: cart.buyer?.phone || null,
                      promo_code: cart.promoCode?.trim() || null,
                      event_terms_accepted: Boolean(cart.eventTermsAccepted),
                      attendees: buildAttendeesPayload(cart),
                      items: cart.items.map((item) => ({
                        ticket_type_id: item.ticketType.id,
                        quantity: item.quantity,
                        session_seat_ids: item.sessionSeatIds || [],
                      })),
                    })
                  }}
                  className="btn-gold-primary px-6 py-2.5 text-sm font-bold shadow-lg"
                >
                  Thử lại
                </button>
              </div>
            )}
            {payment && (
              <div className="text-center">
                <p className="text-sm font-bold uppercase tracking-widest text-slate-400">{'Số tiền cần thanh toán'}</p>
                <p className="mt-2 font-display text-4xl font-extrabold text-white">{formatPrice(order.total_amount)}</p>

                {/* QR code container */}
                {payment.qr_code ? (
                  <div className="mx-auto mt-6 w-fit rounded-2xl bg-white p-4.5 shadow-xl border border-white/10">
                    <QRCodeImage text={payment.qr_code} alt="QR PayOS" size={224} className="size-56" />
                  </div>
                ) : (
                  <div className="mx-auto mt-6 grid size-56 place-items-center rounded-lg border border-dashed border-border-soft text-sm text-muted">
                    {isEnglish ? 'QR code will appear when PayOS responds.' : 'QR sẽ hiển thị khi PayOS trả dữ liệu.'}
                  </div>
                )}

                {/* Button mở cổng thanh toán PayOS (bo góc tròn, không khung bọc) */}
                {payment.checkout_url && (
                  <div className="mt-6 flex justify-center">
                    <a
                      href={payment.checkout_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-white/5 hover:bg-white/10 border border-white/15 px-6 py-2.5 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white hover:border-[#C99A47]/60 hover:shadow-[0_0_16px_rgba(201,154,71,0.25)] transition-all cursor-pointer"
                    >
                      <span>{isEnglish ? 'Open PayOS Payment Page' : 'Mở cổng thanh toán PayOS'}</span>
                      <ExternalLink className="size-3.5 sm:size-4 text-[#E6C17A]" />
                    </a>
                  </div>
                )}
              </div>
            )}
          </Panel>
        </section>
        <OrderCard
          cart={cart}
          setCart={setCart}
          cta={'Đang chờ thanh toán'}
          disabled
          onCancel={handleCancelOrder}
          hideUnselectedTickets
        />
      </div>
    </BookingShell>
  )
}

function BookingShell({ step, cart, children }) {
  const { isEnglish, t } = useLanguage()
  const isUnseated = cart?.hasSeatMap === false
  const labels = isEnglish
    ? [isUnseated ? 'Select Tickets' : 'Seats', 'Info', 'Review', 'Payment']
    : [isUnseated ? 'Chọn vé' : 'Ghế', 'Thông tin', 'Kiểm tra', 'Thanh toán']
  const stepPaths = {
    1: '/booking/seats',
    2: '/booking/attendees',
    3: '/booking/review',
    4: '/booking/payment',
  }
  const navigate = useNavigate()
  const toast = useToast()
  const [tick, setTick] = useState(0)
  const expiredHandledRef = useRef(false)
  const isSameEventDraft = Boolean(
    cart?.eventId &&
    String(readBookingDraft()?.eventId) === String(cart.eventId)
  )
  const draft = isSameEventDraft ? readBookingDraft(cart.eventId) : null
  const holdExpiresAtRaw =
    cart?.holdExpiresAt ||
    cart?.hold_expires_at ||
    draft?.holdExpiresAt ||
    draft?.hold_expires_at

  const hasSeatsHeld = Boolean(
    (cart?.selectedSeatIds && cart.selectedSeatIds.length > 0) ||
    (cart?.items && cart.items.some((item) => Number(item.quantity || 0) > 0)) ||
    hasActiveSeatHold(cart) ||
    (isSameEventDraft && hasActiveSeatHold(draft))
  )

  const holdExpiresAt =
    (hasSeatsHeld || step >= 2) && holdExpiresAtRaw
      ? holdExpiresAtRaw
      : null
  const remaining = secondsLeft(holdExpiresAt)
  const warnedThresholdsRef = useRef({})

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!holdExpiresAt || remaining <= 0) return
    const storageKey = `eh_hold_warn_${holdExpiresAt}`
    let stored = {}
    try {
      stored = JSON.parse(sessionStorage.getItem(storageKey) || '{}') || {}
    } catch (_) {
      stored = {}
    }
    const local = warnedThresholdsRef.current[holdExpiresAt] || {}
    const hasWarned = (key) => Boolean(local[key] || stored[key])
    const markWarned = (keys) => {
      const next = { ...local, ...stored }
      keys.forEach((k) => {
        next[k] = true
      })
      warnedThresholdsRef.current[holdExpiresAt] = next
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next))
      } catch (_) {}
    }

    if (remaining <= 30 && !hasWarned('30')) {
      markWarned(['300', '120', '30'])
      toast.error(
        isEnglish
          ? 'Only 30 seconds left! Complete payment now before your tickets are automatically released.'
          : 'Chỉ còn 30 giây! Vui lòng hoàn tất thanh toán ngay trước khi vé tự động được giải phóng.',
      )
    } else if (remaining <= 120 && !hasWarned('120')) {
      markWarned(['300', '120'])
      toast.warning(
        isEnglish
          ? 'Only 2 minutes left to hold your tickets! Please complete your details and payment soon.'
          : 'Chỉ còn 2 phút giữ vé! Vui lòng hoàn tất thông tin và thanh toán trước khi vé tự động được giải phóng.',
      )
    } else if (remaining <= 300 && !hasWarned('300')) {
      markWarned(['300'])
      toast.warning(
        isEnglish
          ? '5 minutes remaining to complete your booking details and payment.'
          : 'Còn 5 phút giữ vé để hoàn tất thông tin đặt vé và thanh toán.',
      )
    }
  }, [holdExpiresAt, remaining, toast, isEnglish])

  useEffect(() => {
    if (!holdExpiresAt) {
      expiredHandledRef.current = false
      return
    }

    const isExpired = secondsLeft(holdExpiresAt) <= 0
    if (!isExpired) {
      expiredHandledRef.current = false
      return
    }

    if (expiredHandledRef.current) return
    expiredHandledRef.current = true

    clearBookingDraft(cart?.eventId)
    toast.warning(isEnglish ? 'Ticket reservation timer (15 minutes) has expired. Please reselect your seats/tickets.' : 'Thời gian giữ vé (15 phút) đã hết. Bạn vui lòng chọn lại ghế/vé.')
    navigate('/booking/seats', {
      replace: true,
      state: {
        cart: {
          ...cart,
          selectedSeatIds: [],
          items: [],
          holdExpiresAt: null,
          hold_expires_at: null,
          currentStep: 1,
          currentPath: '/booking/seats',
        },
      },
    })
  }, [holdExpiresAt, tick, navigate, toast, cart, isEnglish])

  const goBackStep = () => {
    const previousPathByStep = {
      1: cart?.eventSlug ? `/events/${cart.eventSlug}` : cart?.eventId ? `/events/${cart.eventId}` : '/events',
      2: '/booking/seats',
      3: '/booking/attendees',
      4: '/booking/review',
    }
    const previousPath = previousPathByStep[step]

    if (previousPath) {
      const prevStep = Math.max(1, step - 1)
      const updatedCart = {
        ...cart,
        currentStep: prevStep,
        currentPath: previousPath,
      }
      saveBookingDraft(updatedCart, 'booking-flow')
      navigate(previousPath, { state: { cart: updatedCart } })
      return
    }

    window.history.back()
  }

  const stepBackLabel = isEnglish
    ? {
        1: 'Back to Event Details',
        2: isUnseated ? 'Back to Step 1: Select Tickets' : 'Back to Step 1: Select Seats',
        3: 'Back to Step 2: Information',
        4: 'Back to Step 3: Order Review',
      }[step] || 'Back to Previous Step'
    : {
        1: 'Quay lại chi tiết sự kiện',
        2: isUnseated ? 'Quay về bước 1: Chọn vé' : 'Quay về bước 1: Chọn ghế',
        3: 'Quay về bước 2: Thông tin',
        4: 'Quay về bước 3: Kiểm tra đơn',
      }[step] || 'Quay về bước trước'

  return (
    <div className="min-h-0 bg-transparent text-content pt-4 sm:pt-8 pb-20 sm:pb-12 w-full max-w-full overflow-x-hidden">
      <div className="bg-transparent">
        <div className="mx-auto max-w-5xl px-3 sm:px-6 lg:px-8 py-2 sm:py-5">
          <div className="relative flex items-center justify-between">
            {/* Đường line nối 4 bước */}
            <div className="absolute top-[16px] sm:top-[22px] left-6 sm:left-10 right-6 sm:right-10 -translate-y-1/2 h-[2px] bg-white/10 z-0 pointer-events-none">
              <div
                className="h-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] shadow-[0_0_8px_rgba(201,154,71,0.6)] transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(0, ((step - 1) / (labels.length - 1)) * 100))}%` }}
              />
            </div>

            {labels.map((label, index) => {
              const stepNum = index + 1
              const active = stepNum === step
              const done = stepNum < step
              return (
                <button
                  key={label}
                  type="button"
                  disabled={!done}
                  onClick={() => {
                    if (done && stepPaths[stepNum]) {
                      navigate(stepPaths[stepNum], { state: { cart } })
                    }
                  }}
                  className={`relative z-10 w-14 sm:w-20 flex flex-col items-center gap-1.5 sm:gap-2 transition ${done ? 'cursor-pointer group' : 'cursor-default'}`}
                >
                  <div
                    className={`grid size-8 sm:size-11 place-items-center rounded-full text-xs sm:text-sm font-bold transition-all duration-300 ${active
                      ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-slate-950 shadow-[0_0_20px_rgba(201,154,71,0.5)] scale-105 sm:scale-110'
                      : done
                        ? 'bg-[#0b132b] text-[#E6C17A] border border-[#E6C17A]/40 group-hover:scale-105 group-hover:bg-[#C99A47]/20 group-hover:border-[#E6C17A]'
                        : 'bg-[#0b132b] text-slate-500 border border-white/10'
                      }`}
                  >
                    {done ? <Check className="size-4 sm:size-5 text-[#E6C17A]" /> : stepNum}
                  </div>
                  <span
                    className={`text-[10px] sm:text-sm font-bold transition-colors whitespace-nowrap ${active
                      ? 'text-white drop-shadow-md'
                      : done
                        ? 'text-[#E6C17A] group-hover:text-[#F3D8A5]'
                        : 'text-slate-500'
                      }`}
                  >
                    {label}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8 py-2 sm:py-8">
        <div className="mb-2.5 sm:mb-6">
          <button
            type="button"
            onClick={goBackStep}
            className="inline-flex items-center gap-2 px-2 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-bold text-slate-300 backdrop-blur-md transition hover:border-primary/40 hover:text-primary"
          >
            <ArrowLeft className="size-4 text-primary shrink-0" />
            <span>{stepBackLabel}</span>
          </button>
        </div>
        {cart?.eventTitle && (
          <div className="mb-3.5 sm:mb-8 space-y-3 rounded-xl sm:rounded-2xl border border-primary/25 bg-slate-900/70 p-3 sm:p-5 shadow-xl backdrop-blur-md">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
              <div className="min-w-0 flex-1">
                <span className="text-[10px] font-black uppercase tracking-widest text-primary">
                  {isEnglish ? 'Booking for Event' : 'Sự kiện đang đặt vé'}
                </span>
                <h2 className="mt-1 font-display text-lg sm:text-2xl font-black text-white drop-shadow-sm line-clamp-2">
                  {isEnglish ? (translatePhrase(cart.eventTitle, 'en') || cart.eventTitle) : cart.eventTitle}
                </h2>
              </div>
              {holdExpiresAt && secondsLeft(holdExpiresAt) > 0 && (
                <div
                  className={`flex shrink-0 items-center gap-2 self-start sm:self-auto rounded-xl border px-3 py-1 sm:px-3.5 sm:py-1.5 font-mono text-base sm:text-xl font-black transition-colors ${
                    remaining <= 30
                      ? 'border-rose-500/80 bg-rose-500/20 text-rose-200 shadow-[0_0_16px_rgba(244,63,94,0.35)] animate-pulse'
                      : remaining <= 120
                        ? 'border-orange-400/70 bg-orange-500/20 text-orange-200 shadow-[0_0_14px_rgba(251,146,60,0.3)]'
                        : remaining <= 300
                          ? 'border-amber-400/60 bg-amber-500/15 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.25)]'
                          : 'border-white/20 bg-white/5 text-white shadow-[0_0_12px_rgba(255,255,255,0.1)]'
                  }`}
                >
                  <Clock className="size-4 sm:size-5 shrink-0 animate-pulse" />
                  <span>{formatCountdown(remaining)}</span>
                </div>
              )}
            </div>
            {holdExpiresAt && remaining > 0 && remaining <= 300 && (
              <div
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs sm:text-sm font-semibold ${
                  remaining <= 30
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                    : remaining <= 120
                      ? 'border-orange-400/45 bg-orange-500/15 text-orange-200'
                      : 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                }`}
              >
                <AlertTriangle className="size-4 shrink-0" />
                <span>
                  {remaining <= 30
                    ? (isEnglish
                        ? 'Less than 30 seconds left! Please complete payment now before your tickets are released.'
                        : 'Còn dưới 30 giây! Vui lòng hoàn tất thanh toán ngay trước khi vé tự động được giải phóng.')
                    : remaining <= 120
                      ? (isEnglish
                          ? 'Less than 2 minutes left to hold your tickets! Please complete payment soon.'
                          : 'Chỉ còn dưới 2 phút giữ vé! Vui lòng hoàn tất thanh toán sớm.')
                      : (isEnglish
                          ? 'Less than 5 minutes left to complete your booking and payment.'
                          : 'Còn dưới 5 phút giữ vé để hoàn tất đặt vé và thanh toán.')}
                </span>
              </div>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  )
}

function OrderCard({
  cart,
  cta,
  onClick,
  disabled,
  onCancel,
  onReset,
  resetDisabled = false,
  colorByTicketTypeId,
  hideUnselectedTickets = false,
  promoProps,
  isPaused = false,
}) {
  const { isEnglish, t } = useLanguage()
  const toast = useToast()
  const [cancelOpen, setCancelOpen] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)

  const selectedItems = (cart?.items || []).filter((item) => Number(item?.quantity || 0) > 0)
  const hasSeatMap =
    cart?.hasSeatMap !== undefined
      ? Boolean(cart.hasSeatMap)
      : Boolean((cart?.selectedSeatIds?.length > 0) || selectedItems.some((item) => item.seatLabels?.length > 0))
  const visibleTicketTypes = (cart?.availableTicketTypes || []).filter((ticketType) => {
    if (!hideUnselectedTickets) return true
    const item = selectedItems.find((i) => String(i.ticketType?.id) === String(ticketType.id))
    return Number(item?.quantity || 0) > 0
  })

  const itemsToRender = (hideUnselectedTickets || visibleTicketTypes.length === 0) && selectedItems.length > 0
    ? selectedItems.map((item) => ({
      id: item.ticketType?.id || item.sessionSeatIds?.[0] || String(Math.random()),
      name: translateTicketName(item.ticketType?.name, isEnglish) || (item.ticketType?.name || (isEnglish ? 'Ticket' : 'Vé')),
      price: Number(item.ticketType?.price || 0),
      qty: Number(item.quantity || 0),
      color: ticketTypeColor(item.ticketType, colorByTicketTypeId),
      seatLabels: item.seatLabels || [],
      ticketType: item.ticketType,
    }))
    : (() => {
      const rows = visibleTicketTypes.map((ticketType) => {
        const item = selectedItems.find((i) => String(i.ticketType?.id) === String(ticketType.id))
        const qty = Number(item?.quantity || 0)
        return {
          id: ticketType.id,
          name: translateTicketName(ticketType.name, isEnglish) || (ticketType.name || (isEnglish ? 'Ticket' : 'Vé')),
          price: Number(ticketType.price || 0),
          qty,
          color: ticketTypeColor(ticketType, colorByTicketTypeId),
          seatLabels: item?.seatLabels || [],
          ticketType,
        }
      })
      const renderedIds = new Set(rows.map((r) => String(r.id)))
      selectedItems.forEach((item) => {
        const tid = item.ticketType?.id
        if (!tid || renderedIds.has(String(tid))) return
        renderedIds.add(String(tid))
        rows.push({
          id: tid,
          name: translateTicketName(item.ticketType?.name, isEnglish) || (item.ticketType?.name || (isEnglish ? 'Ticket' : 'Vé')),
          price: Number(item.ticketType?.price || 0),
          qty: Number(item.quantity || 0),
          color: ticketTypeColor(item.ticketType, colorByTicketTypeId),
          seatLabels: item.seatLabels || [],
          ticketType: item.ticketType,
        })
      })
      return rows
    })()

  return (
    <aside className="glass-panel relative overflow-hidden h-fit rounded-2xl sm:rounded-[24px] border-primary/20 shadow-[0_8px_32px_0_rgba(6,182,212,0.15)] p-4 sm:p-6 lg:sticky lg:top-32">
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top,_var(--color-primary)_0%,_transparent_60%)] opacity-10" />
      <div className="mb-4 sm:mb-5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1">
        <h2 className="font-display text-base sm:text-lg font-black tracking-tight text-white">{isEnglish ? 'Booking Information' : 'Thông tin đặt vé'}</h2>
        <button
          type="button"
          onClick={() => onReset ? setResetOpen(true) : setCancelOpen(true)}
          disabled={Boolean(onReset) && resetDisabled}
          className="text-xs font-bold text-[#E6C17A] hover:text-[#F3D8A5] transition whitespace-nowrap shrink-0 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          {isEnglish ? 'Reselect Tickets' : 'Chọn lại vé'}
        </button>
      </div>
      <div className="space-y-3 border-y border-border-soft py-4">
        {itemsToRender.map((ticket) => {
          const qty = ticket.qty

          return (
            <div key={ticket.id} className="text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2">
                  {hasSeatMap && (
                    <span
                      className="mt-1 size-3 shrink-0 rounded-sm border border-white/20"
                      style={{ backgroundColor: ticket.color }}
                    />
                  )}
                  <div className="min-w-0">
                    <p className={qty > 0 ? 'font-semibold text-white' : 'font-semibold text-slate-400'}>{ticket.name}</p>
                    {qty > 0 ? (
                      <p className="text-white font-medium text-xs sm:text-sm">
                        {formatPrice(ticket.price, isEnglish)} {'\u00d7'} {String(qty).padStart(2, '0')}
                      </p>
                    ) : (
                      <p className="text-slate-500">{formatPrice(ticket.price, isEnglish)} {isEnglish ? '/ ticket' : '/ vé'}</p>
                    )}
                  </div>
                </div>
                <p className={qty > 0 ? 'font-bold text-white shrink-0' : 'font-bold text-slate-500 shrink-0'}>
                  {qty > 0 ? formatPrice(ticket.price * qty, isEnglish) : '-'}
                </p>
              </div>
              {ticket.seatLabels?.length > 0 && (
                <div className="mt-2 w-fit max-w-full rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs font-bold text-primary break-words leading-relaxed">
                  {isEnglish ? 'Seat: ' : 'Ghế: '}
                  <span>{ticket.seatLabels.join(', ')}</span>
                </div>
              )}
            </div>
          )
        })}
        {itemsToRender.length === 0 && (
          <p className="py-2 text-center text-sm italic text-muted">{isEnglish ? 'No tickets selected yet' : 'Chưa có vé nào được chọn'}</p>
        )}
      </div>

      {promoProps ? (() => {
        const isPromoDisabled = Boolean(promoProps.disabled) || cartTotal(cart) <= 0
        return (
        <div className="mt-4 space-y-2.5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm sm:text-base font-bold text-white">
              {isEnglish ? 'Promo Code' : 'Mã ưu đãi'}
            </span>
            {promoProps.onOpenVoucher && (
              <button
                type="button"
                onClick={promoProps.onOpenVoucher}
                disabled={isPromoDisabled}
                className="text-xs sm:text-sm font-bold text-white hover:text-slate-200 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-white"
              >
                {isEnglish ? 'Select Voucher' : 'Chọn voucher'}
              </button>
            )}
          </div>
          {promoProps.promoCode && !isPromoDisabled ? (
            <div className="flex items-center justify-between rounded-lg border border-[#E6C17A]/70 bg-[#C99A47]/15 p-2.5 text-xs backdrop-blur-sm">
              <div className="min-w-0">
                <span className="font-mono font-bold text-[#E6C17A]">{promoProps.promoCode}</span>
              </div>
              <button
                type="button"
                onClick={promoProps.onRemove}
                aria-label={isEnglish ? 'Remove promo code' : 'Bỏ mã khuyến mãi'}
                className="ml-2 shrink-0 rounded-full p-0.5 text-slate-300 transition hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex gap-2">
              <input
                type="text"
                disabled={isPromoDisabled}
                value={isPromoDisabled ? '' : (promoProps.promoInput || '')}
                onChange={(e) => promoProps.setPromoInput(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isPromoDisabled) {
                    e.preventDefault()
                    promoProps.onApply(promoProps.promoInput)
                  }
                }}
                placeholder={
                  isPromoDisabled
                    ? (isEnglish ? 'Unavailable for free tickets' : 'Không áp dụng cho vé miễn phí')
                    : (isEnglish ? 'Enter code...' : 'Nhập mã...')
                }
                className="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-950/60 px-3 font-mono text-xs text-white uppercase outline-none focus:border-primary disabled:opacity-45 disabled:cursor-not-allowed"
              />
              <button
                type="button"
                onClick={() => promoProps.onApply(promoProps.promoInput)}
                disabled={isPromoDisabled || !promoProps.promoInput?.trim()}
                className="rounded-lg border border-[#E6C17A]/70 bg-[#C99A47]/15 px-3.5 text-xs font-bold text-[#E6C17A] backdrop-blur-sm transition hover:bg-[#C99A47]/25 disabled:opacity-40 disabled:cursor-not-allowed shrink-0 cursor-pointer"
              >
                {isEnglish ? 'Apply' : 'Áp dụng'}
              </button>
            </div>
          )}
        </div>
        )
      })() : cart?.promoCode ? (
        <div className="mt-4 rounded-md border border-[#E6C17A]/70 bg-[#C99A47]/15 p-3 text-sm font-semibold text-[#E6C17A] backdrop-blur-sm">
          {isEnglish ? 'Promo Code' : 'Mã khuyến mãi'}: {cart.promoCode}
        </div>
      ) : null}

      {(() => {
        const totalSelectedCount = (cart?.items || []).reduce((sum, item) => sum + Number(item?.quantity || 0), 0)
        const discountValue = promoDiscount(cart)
        return (
          <>
            <Line
              label={isEnglish ? `Total ${totalSelectedCount} tickets` : `Tổng cộng ${totalSelectedCount} vé`}
              value={formatSelectedTotal(cartTotal(cart), totalSelectedCount, isEnglish)}
              large={discountValue <= 0}
            />
            {discountValue > 0 && (
              <Line label={isEnglish ? 'Discount' : 'Giảm giá'} value={`-${formatPrice(discountValue, isEnglish)}`} tone="discount" />
            )}
            {discountValue > 0 && (
              <Line label={isEnglish ? 'Total Payment' : 'Tổng thanh toán'} value={formatSelectedTotal(payableTotal(cart), totalSelectedCount, isEnglish)} large />
            )}
          </>
        )
      })()}
      {isPaused && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="size-4 shrink-0 text-amber-400 mt-0.5" />
          <span>{isEnglish ? 'Ticket sales currently paused. You cannot proceed to book tickets.' : 'Sự kiện đang tạm dừng bán vé. Quý khách không thể tiếp tục đặt vé.'}</span>
        </div>
      )}

      <div className="mt-8 space-y-3">
        <button
          type="button"
          onClick={onClick}
          disabled={disabled || isPaused}
          className={cn(
            'w-full py-3.5 sm:py-4 text-base sm:text-lg tracking-wide rounded-full font-bold select-none transition-all',
            isPaused
              ? 'bg-amber-950/40 text-amber-300/80 border border-amber-500/30 cursor-not-allowed opacity-80'
              : 'btn-gold-primary cursor-pointer disabled:cursor-not-allowed disabled:opacity-50'
          )}
        >
          {isPaused ? (
            isEnglish ? 'Sales Paused' : 'Tạm dừng bán vé'
          ) : (
            <span className="flex items-center justify-center gap-2">
              {disabled && (String(cta).includes('Đang chờ') || String(cta).includes('Waiting')) && (
                <Loader2 className="size-4.5 animate-spin text-[#0D1B2A]" />
              )}
              {t(cta)}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setCancelOpen(true)}
          className="w-full rounded-full border border-white/10 bg-transparent py-2.5 text-xs font-bold text-slate-400 transition hover:border-error/40 hover:bg-error/10 hover:text-error cursor-pointer"
        >
          {isEnglish ? 'Cancel Booking' : 'Hủy đặt vé'}
        </button>
      </div>
      <p className="mt-6 flex items-center justify-center gap-2 text-xs font-medium text-slate-500">
        <ShieldCheck className="size-4" /> {isEnglish ? 'Secure payment via PayOS' : 'Thanh toán an toàn qua PayOS'}
      </p>

      {cancelOpen && (
        <CancelBookingModal
          isCancelling={isCancelling}
          onStay={() => {
            if (!isCancelling) setCancelOpen(false)
          }}
          onCancel={async () => {
            if (isCancelling) return
            setIsCancelling(true)
            try {
              if (onCancel) {
                await onCancel()
              } else {
                const eventIdentifier = cart?.eventId || cart?.eventSlug
                const hasHold = Boolean(
                  hasActiveSeatHold(cart) ||
                  cart?.holdId ||
                  cart?.holdExpiresAt ||
                  cart?.hold_expires_at
                )
                if (cart?.orderId) {
                  try {
                    await cancelOrder(cart.orderId)
                  } catch (err) {
                    if (err?.response?.status !== 404) {
                      throw err
                    }
                  }
                }
                if (eventIdentifier && hasHold) {
                  await cancelActiveHold(eventIdentifier)
                }
                toast.success(isEnglish ? 'Booking cancelled.' : 'Đã hủy đặt vé.')
              }

              setCancelOpen(false)
              clearBookingDraft(cart?.eventId || cart?.eventSlug, { reason: 'cancelled' })
              const returnPath = cart?.eventSlug
                ? `/events/${cart.eventSlug}`
                : cart?.eventId
                  ? `/events/${cart.eventId}`
                  : '/events'
              window.location.href = returnPath
            } catch (err) {
              if (!onCancel) {
                toast.error(getApiMessage(err, isEnglish ? 'Unable to cancel booking. Please try again.' : 'Không thể hủy đặt vé. Vui lòng thử lại.'))
              }
            } finally {
              setIsCancelling(false)
            }
          }}
        />
      )}
      {resetOpen && (
        <ResetSelectionModal
          onStay={() => setResetOpen(false)}
          onReset={() => {
            Promise.resolve(onReset()).then(() => setResetOpen(false)).catch(() => { })
          }}
        />
      )}
    </aside>
  )
}

function PromoSection({
  promoCode,
  selectedPromo,
  promoInput,
  setPromoInput,
  onApply,
  onRemove,
  onOpenVoucher,
  cart,
  availableCount = 0,
}) {
  const isFreeOrder = cartTotal(cart) <= 0
  const discountAmount = isFreeOrder ? 0 : promoDiscount({ ...cart, promo: selectedPromo, promoCode })

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary">
            <Tag className="size-4" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-white">Mã khuyến mãi &amp; Giảm giá</h2>
            <p className="text-xs text-muted">
              {isFreeOrder ? 'Vé miễn phí không áp dụng mã ưu đãi' : 'Nhập mã ưu đãi hoặc chọn voucher từ Ban tổ chức'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenVoucher}
          disabled={isFreeOrder}
          className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-bold text-primary hover:bg-primary/20 transition shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Ticket className="size-3.5" />
          <span>Danh sách voucher {availableCount > 0 ? `(${availableCount})` : ''}</span>
        </button>
      </div>

      {!isFreeOrder && (promoCode || selectedPromo) ? (
        <div className="rounded-xl border border-primary/40 bg-gradient-to-r from-primary/15 via-primary/5 to-transparent p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-xl bg-primary text-slate-950 font-bold shadow-md shadow-primary/20">
                <Check className="size-5 stroke-[3]" />
              </span>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="rounded-md bg-primary/20 px-2.5 py-1 font-mono text-xs font-bold text-primary border border-primary/30">
                    {promoCode}
                  </span>
                  {selectedPromo && (
                    <span className="text-sm font-semibold text-white">
                      {formatPromoTitle(selectedPromo)}
                    </span>
                  )}
                </div>
                {discountAmount > 0 ? (
                  <p className="mt-1 text-sm font-bold text-emerald-400">
                    Được giảm: -{formatPrice(discountAmount)}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-slate-400">
                    Mã đã được lưu và sẽ đối soát khi thanh toán
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onRemove}
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-bold text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 transition"
            >
              Hủy áp dụng
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <input
              type="text"
              disabled={isFreeOrder}
              value={isFreeOrder ? '' : promoInput}
              onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isFreeOrder) {
                  e.preventDefault()
                  onApply(promoInput)
                }
              }}
              placeholder={isFreeOrder ? 'Không áp dụng cho vé miễn phí' : 'Nhập mã voucher (VD: BLUE50)...'}
              className="h-11 w-full rounded-xl border border-white/10 bg-slate-950/60 px-4 font-mono text-sm text-white placeholder:text-slate-500 uppercase tracking-wider outline-none transition focus:border-primary focus:ring-1 focus:ring-primary/40 disabled:opacity-45 disabled:cursor-not-allowed"
            />
          </div>
          <button
            type="button"
            onClick={() => onApply(promoInput)}
            disabled={isFreeOrder || !promoInput.trim()}
            className="cosmic-btn-primary px-6 py-2.5 text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            Áp dụng
          </button>
        </div>
      )}
    </Panel>
  )
}

function formatDateOnly(value, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  if (!value) return isEnglish ? 'Updating' : 'Chưa cập nhật'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN').format(new Date(value))
}

function formatPromoTitle(promo, isEnglish = (typeof document !== 'undefined' && document.documentElement.lang === 'en')) {
  if (promo.discount_type === 'PERCENTAGE') {
    const cap = promo.max_discount !== null && promo.max_discount !== undefined
      ? (isEnglish ? `, max ${formatPrice(promo.max_discount, isEnglish)}` : `, tối đa ${formatPrice(promo.max_discount, isEnglish)}`)
      : ''
    return isEnglish ? `${Number(promo.discount_value || 0)}% off${cap}` : `Giảm ${Number(promo.discount_value || 0)}%${cap}`
  }
  return isEnglish ? `${formatPrice(promo.discount_value || 0, isEnglish)} off` : `Giảm ${formatPrice(promo.discount_value || 0, isEnglish)}`
}

function isPromoCurrentlyValid(promo) {
  if (!promo || promo.is_active === false) return false
  if (promo.status && promo.status !== 'Active') return false
  if (!promo.end_time) return false

  const now = Date.now()
  const startMs = promo.start_time ? new Date(promo.start_time).getTime() : null
  const endMs = new Date(promo.end_time).getTime()
  if (Number.isNaN(endMs) || now > endMs) return false
  if (startMs !== null && !Number.isNaN(startMs) && now < startMs) return false

  const limit = promo.usage_limit !== null && promo.usage_limit !== undefined ? Number(promo.usage_limit) : null
  const used = Math.max(Number(promo.used_count || 0), Number(promo.usage_count || 0))
  if (limit !== null && used >= limit) return false

  return true
}

function isPromoUsable(promo, subtotal) {
  return subtotal > 0 && subtotal >= Number(promo.min_order_value || 0)
}

function OrganizerVoucherModal({ promoCode, setPromoCode, selectedPromo, setSelectedPromo, setPromoInput, setCart, cart, onClose }) {
  const { isEnglish } = useLanguage()
  const toast = useToast()
  const subtotal = cartTotal(cart)
  const promosQuery = useQuery({
    queryKey: ['available-event-promos', cart?.eventId],
    queryFn: async () => {
      const response = await promotionService.getAvailableEventPromos(cart.eventId)
      return response.data?.data || []
    },
    enabled: Boolean(cart?.eventId),
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const organizerPromos = (promosQuery.data || []).filter(isPromoCurrentlyValid)

  const [tempSelected, setTempSelected] = useState(() => selectedPromo || null)

  useEffect(() => {
    if (selectedPromo) {
      setTempSelected(selectedPromo)
    } else if (promoCode && organizerPromos.length > 0) {
      const matched = organizerPromos.find((p) => String(p.code).toUpperCase() === String(promoCode).toUpperCase())
      if (matched) setTempSelected(matched)
    }
  }, [selectedPromo, promoCode, organizerPromos])

  const toggleSelectPromo = (promo) => {
    if (!isPromoUsable(promo, subtotal)) return
    if (tempSelected?.id === promo.id || String(tempSelected?.code).toUpperCase() === String(promo.code).toUpperCase()) {
      setTempSelected(null)
    } else {
      setTempSelected(promo)
    }
  }

  const handleApply = () => {
    if (tempSelected) {
      setPromoCode(tempSelected.code)
      setSelectedPromo(tempSelected)
      setPromoInput?.(tempSelected.code)
      setCart?.((prev) => {
        if (!prev) return prev
        const updated = {
          ...prev,
          staleOrderId: prev.orderId || prev.staleOrderId || null,
          orderId: null,
          idempotencyKey: null,
          promoCode: tempSelected.code,
          promo: tempSelected,
        }
        saveBookingDraft(updated)
        return updated
      })
      toast.success(
        isEnglish
          ? `Promo code ${tempSelected.code} applied successfully!`
          : `Áp dụng mã khuyến mãi ${tempSelected.code} thành công!`
      )
    } else {
      setPromoCode('')
      setSelectedPromo(null)
      setPromoInput?.('')
      setCart?.((prev) => {
        if (!prev) return prev
        const updated = {
          ...prev,
          staleOrderId: prev.orderId || prev.staleOrderId || null,
          orderId: null,
          idempotencyKey: null,
          promoCode: '',
          promo: null,
        }
        saveBookingDraft(updated)
        return updated
      })
    }
    onClose()
  }

  return (
    <ModalFrame>
      <div className="flex items-center justify-between border-b border-white/10 pb-4">
        <div>
          <h2 className="font-display text-xl font-extrabold text-white">Chọn voucher sự kiện</h2>
        </div>
        <button type="button" onClick={onClose} className="grid size-9 place-items-center rounded-full text-slate-400 transition hover:bg-white/10 hover:text-white cursor-pointer" aria-label="Close">
          <X className="size-5" />
        </button>
      </div>

      <h3 className="mt-5 font-display text-base font-bold text-white">Voucher khả dụng</h3>
      <div className="mt-3 space-y-3 max-h-[45vh] overflow-y-auto pr-1">
        {promosQuery.isLoading && (
          <p className="rounded-xl border border-white/10 bg-slate-950/40 py-8 text-center text-sm font-semibold text-slate-400">Đang tải voucher...</p>
        )}
        {!promosQuery.isLoading && organizerPromos.length === 0 && (
          <p className="py-6 text-center text-sm italic text-slate-400">Sự kiện này chưa có mã giảm giá công khai</p>
        )}
        {organizerPromos.map((promo) => {
          const checked = tempSelected?.id === promo.id || (tempSelected?.code && String(tempSelected.code).toUpperCase() === String(promo.code).toUpperCase())
          const usable = isPromoUsable(promo, subtotal)
          return (
            <button
              key={promo.id}
              type="button"
              disabled={!usable}
              onClick={() => toggleSelectPromo(promo)}
              className={`flex w-full items-center justify-between gap-4 rounded-xl border p-4 text-left transition ${checked
                ? 'border-[#E6C17A] bg-[#C99A47]/15 shadow-lg shadow-[#C99A47]/10'
                : 'border-white/10 bg-slate-950/50'
                } ${usable ? 'hover:border-[#E6C17A]/70 hover:bg-slate-800 cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
            >
              <div>
                <p className="font-bold text-white">{formatPromoTitle(promo)}</p>
                <p className="mt-1 text-xs text-slate-300">
                  Mã: <span className="font-mono font-bold text-[#E6C17A]">{promo.code}</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-400">Đơn tối thiểu: {formatPrice(promo.min_order_value || 0)}</p>
                {promo.discount_type === 'PERCENTAGE' && promo.max_discount !== null && promo.max_discount !== undefined && (
                  <p className="mt-0.5 text-xs text-slate-400">Giảm tối đa: {formatPrice(promo.max_discount)}</p>
                )}
                <p className="mt-1 text-xs text-[#E6C17A]">HSD: {formatDateOnly(promo.end_time)}</p>
                {!usable && <p className="mt-1.5 text-xs font-bold text-rose-400">Đơn hàng chưa đủ điều kiện áp dụng</p>}
              </div>
              <span className={`grid size-7 shrink-0 place-items-center rounded-full border-2 ${checked ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-slate-950' : 'border-white/20'}`}>
                {checked && <Check className="size-4 stroke-[3]" />}
              </span>
            </button>
          )
        })}
      </div>

      <div className="mt-5 flex justify-end border-t border-white/10 pt-4">
        <button
          type="button"
          onClick={handleApply}
          className="btn-gold-primary px-7 py-2.5 text-sm font-bold shadow-lg cursor-pointer"
        >
          Áp dụng
        </button>
      </div>
    </ModalFrame>
  )
}

function CancelBookingModal({ onStay, onCancel, isCancelling = false }) {
  const { isEnglish } = useLanguage()
  return createPortal(
    <div className="fixed inset-0 z-[100] grid place-items-center bg-black/70 p-4 backdrop-blur-sm" onMouseDown={(event) => event.target === event.currentTarget && !isCancelling && onStay()}>
      <section role="alertdialog" aria-modal="true" aria-labelledby="cancel-booking-title" className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-6 text-white shadow-[0_24px_80px_rgba(0,0,0,0.8)]">
        <div className="flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-error/15"><AlertTriangle className="size-5 text-error" /></span>
          <div>
            <h2 id="cancel-booking-title" className="font-display text-xl font-extrabold">{isEnglish ? 'Cancel booking?' : 'Hủy đơn hàng?'}</h2>
            <p className="mt-1 text-sm text-slate-400">{isEnglish ? 'Are you sure you want to proceed?' : 'Bạn có chắc chắn muốn tiếp tục?'}</p>
          </div>
        </div>
        <ul className="mt-5 space-y-2 rounded-xl border border-error/20 bg-error/5 p-4 text-sm text-slate-300">
          <li className="flex gap-2"><span className="text-error">&bull;</span><span>{isEnglish ? 'You will lose your selected seats/tickets.' : 'Bạn sẽ mất vị trí mình đã lựa chọn.'}</span></li>
          <li className="flex gap-2"><span className="text-error">&bull;</span><span>{isEnglish ? 'The pending order will be cancelled.' : 'Đơn hàng đang thanh toán có thể bị hủy.'}</span></li>
        </ul>
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button type="button" disabled={isCancelling} onClick={onStay} className="rounded-xl border border-white/10 px-5 py-2.5 font-bold text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-50 cursor-pointer">{isEnglish ? 'Stay' : 'Ở lại'}</button>
          <button type="button" disabled={isCancelling} onClick={onCancel} className="inline-flex items-center justify-center gap-2 rounded-xl bg-error px-5 py-2.5 font-bold text-white transition hover:bg-error/90 disabled:opacity-60 cursor-pointer">
            {isCancelling && <Loader2 className="size-4 animate-spin" />}
            <span>{isCancelling ? (isEnglish ? 'Cancelling...' : 'Đang hủy...') : (isEnglish ? 'Cancel Order' : 'Hủy đơn')}</span>
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}

function ResetSelectionModal({ onStay, onReset }) {
  const { isEnglish } = useLanguage()
  return createPortal(
    <div className="fixed inset-0 z-[100] grid place-items-center bg-black/70 p-4 backdrop-blur-sm" onMouseDown={(event) => event.target === event.currentTarget && onStay()}>
      <section role="alertdialog" aria-modal="true" aria-labelledby="reset-selection-title" className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-6 text-white shadow-[0_24px_80px_rgba(0,0,0,0.8)]">
        <div className="flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/15"><RefreshCw className="size-5 text-primary" /></span>
          <div>
            <h2 id="reset-selection-title" className="font-display text-xl font-extrabold">{isEnglish ? 'Reselect tickets?' : 'Bạn muốn chọn lại vé?'}</h2>
            <p className="mt-1 text-sm text-slate-400">{isEnglish ? 'Currently selected tickets will be cleared so you can reselect from scratch.' : 'Các vé bạn đang chọn sẽ được xóa để bạn chọn lại từ đầu.'}</p>
          </div>
        </div>
        <p className="mt-5 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-slate-300">
          {isEnglish ? 'Seats and ticket quantities will be cleared. You can select new tickets right away.' : 'Ghế và số lượng vé đã chọn sẽ được xóa. Bạn vẫn ở trang này và có thể chọn vé mới ngay.'}
        </p>
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button type="button" onClick={onStay} className="rounded-xl border border-white/10 px-5 py-2.5 font-bold text-slate-300 transition hover:bg-slate-800 hover:text-white">{isEnglish ? 'Keep Selection' : 'Giữ vé đã chọn'}</button>
          <button type="button" onClick={onReset} className="cosmic-btn-primary px-5 py-2.5 font-bold">{isEnglish ? 'Reselect' : 'Chọn lại từ đầu'}</button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
function ModalFrame({ children }) {
  return (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-black/80 p-4 backdrop-blur-sm">
      <section role="dialog" aria-modal="true" className="max-h-[90vh] w-full max-w-xl overflow-auto rounded-2xl border border-white/10 bg-slate-900 p-6 text-white shadow-[0_24px_80px_rgba(0,0,0,0.8)]">
        {children}
      </section>
    </div>
  )
}

function Panel({ children, unstyled = false, className = '' }) {
  return (
    <section className={unstyled ? className : `rounded-2xl border border-white/10 bg-slate-900/70 p-3.5 sm:p-6 shadow-xl backdrop-blur-md transition min-w-0 max-w-full overflow-hidden ${className}`}>
      {children}
    </section>
  )
}

function PageTitle({ title, subtitle }) {
  return (
    <div>
      <h1 className="font-display text-3xl font-bold text-white tracking-tight">{title}</h1>
      {subtitle && <p className="mt-2 text-sm text-slate-400">{subtitle}</p>}
    </div>
  )
}

function Input({ label, value, onChange, type = 'text', placeholder, required = false }) {
  return (
    <label className="block">
      <div className="mb-2 flex items-center">
        <span className="text-sm font-semibold text-slate-200">{label}</span>
        {required && <span className="ml-1 text-sm font-bold text-red-500">*</span>}
      </div>
      <input
        type={type}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-11 w-full rounded-xl border border-white/10 bg-slate-950/60 px-4 text-white placeholder:text-slate-500 outline-none transition focus:border-primary focus:ring-1 focus:ring-primary/40"
      />
    </label>
  )
}

function StandingQuantityModal({ ticketType, standingArea, matchingAreas = [], quantity, onDecrease, onIncrease, onClose }) {
  const { isEnglish } = useLanguage()
  const availability = ticketAvailability(ticketType)
  const areaCapacity = Number(standingArea?.capacity || 0)
  const zoneCount = matchingAreas.length
  const ticketName = translateTicketName(ticketType.name, isEnglish)
  const rawDescription = String(ticketType.description || '').trim()
  const isDefaultStandingDesc =
    !rawDescription ||
    rawDescription === 'Khu vực đứng, không có ghế ngồi cố định.' ||
    rawDescription === 'Standing area, no assigned seats.'

  return createPortal(
    <div className={'fixed inset-0 z-50 grid place-items-center bg-black/80 p-4 backdrop-blur-sm'} onClick={onClose}>
      <div className={'w-full max-w-md rounded-2xl border border-white/15 bg-[#0b1329] p-6 text-white shadow-[0_24px_80px_rgba(0,0,0,0.9)]'} onClick={(event) => event.stopPropagation()}>
        <div className={'flex items-start justify-between gap-4'}>
          <div>
            <p className={'text-xs font-bold uppercase tracking-wider text-[#E6C17A]'}>{isEnglish ? 'Standing Area' : 'Khu vực đứng'}</p>
            <h3 className={'mt-1 text-xl font-bold text-white'}>{ticketName}</h3>
          </div>
          <button type={'button'} onClick={onClose} className={'text-slate-400 hover:text-white cursor-pointer'}><X className={'size-5'} /></button>
        </div>
        {!isDefaultStandingDesc && (
          <p className={'mt-3 whitespace-pre-line text-sm leading-6 text-slate-300'}>{rawDescription}</p>
        )}
        {zoneCount > 1 ? (
          <>
            <p className={'mt-3 text-xs font-medium text-slate-300'}>
              {isEnglish
                ? `Selected zone capacity: ${areaCapacity} people (${zoneCount} zones in ${ticketName})`
                : `Sức chứa khu đang chọn: ${areaCapacity} người (${zoneCount} khu cùng hạng ${ticketName})`}
            </p>
            <p className={'mt-1.5 text-sm font-bold text-success'}>
              {isEnglish
                ? `Remaining across ${ticketName}: ${availability.available}/${availability.total} tickets`
                : `Còn lại toàn ${ticketName}: ${availability.available}/${availability.total} vé`}
            </p>
          </>
        ) : (
          <>
            {areaCapacity > 0 && areaCapacity !== availability.total && (
              <p className={'mt-3 text-xs font-medium text-slate-300'}>
                {isEnglish ? `Zone capacity: ${areaCapacity} people` : `Sức chứa khu này: ${areaCapacity} người`}
              </p>
            )}
            <p className={`${areaCapacity > 0 && areaCapacity !== availability.total ? 'mt-1.5' : 'mt-3'} text-sm font-bold text-success`}>
              {isEnglish ? `Remaining: ${availability.available}/${availability.total} tickets` : `Còn lại: ${availability.available}/${availability.total} vé`}
            </p>
          </>
        )}
        <div className={'mt-5 flex items-center justify-between gap-4'}>
          <p className={'text-base font-bold text-white'}>{formatPrice(ticketType.price, isEnglish)} / {isEnglish ? 'ticket' : 'vé'}</p>
          <QuantityStepper quantity={quantity} onDecrease={onDecrease} onIncrease={onIncrease} />
        </div>
        <button
          type={'button'}
          onClick={onClose}
          className={'btn-gold-primary mt-6 w-full py-3 font-bold cursor-pointer'}
        >
          {isEnglish ? 'Done' : 'Xong'}
        </button>
      </div>
    </div>,
    document.body,
  )
}

function QuantityStepper({ quantity, onDecrease, onIncrease, disabledIncrease = false, className = '' }) {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <button
        type="button"
        onClick={onDecrease}
        disabled={quantity <= 0}
        className="size-8 sm:size-9 rounded-full bg-white text-slate-800 font-bold flex items-center justify-center transition-all hover:bg-slate-200 active:scale-95 disabled:opacity-25 disabled:pointer-events-none cursor-pointer shadow-sm"
        aria-label="Giảm số lượng"
      >
        <Minus className="size-4 text-slate-700 stroke-[2.5]" />
      </button>
      <span className="min-w-6 text-center font-bold text-white text-base sm:text-lg tabular-nums select-none">
        {quantity}
      </span>
      <button
        type="button"
        onClick={onIncrease}
        disabled={disabledIncrease}
        className="size-8 sm:size-9 rounded-full bg-white text-primary font-bold flex items-center justify-center transition-all hover:bg-cyan-50 active:scale-95 disabled:opacity-25 disabled:pointer-events-none cursor-pointer shadow-sm"
        aria-label="Tăng số lượng"
      >
        <Plus className="size-4 text-primary stroke-[2.5]" />
      </button>
    </div>
  )
}

function UnseatedTicketSelection({
  ticketTypes,
  cart,
  maxTicketsAllowed,
  onUpdateQuantity,
  isPaused = false,
  pausedTicketTypeIds = new Set(),
  eventDetail = null,
}) {
  const { isEnglish } = useLanguage()
  const currentTotalTickets = (cart?.items || []).reduce(
    (sum, item) => sum + Number(item.quantity || 0),
    0,
  )

  return (
    <div className="glass-panel rounded-[24px] border border-primary/20 bg-slate-900/70 p-6 sm:p-8 shadow-[0_8px_32px_0_rgba(6,182,212,0.15)] backdrop-blur-md">
      <div className="text-center pb-5 border-b border-white/10 mb-2">
        <h2 className="font-display text-lg sm:text-xl font-bold text-[#E6C17A] tracking-wider uppercase drop-shadow-[0_0_10px_rgba(201,154,71,0.4)]">
          {isEnglish ? 'SELECT TICKETS' : 'CHỌN VÉ'}
        </h2>
      </div>

      {ticketTypes.length === 0 ? (
        <div className="py-12 text-center text-muted">
          {isEnglish ? 'No tickets available for this session.' : 'Hiện chưa có loại vé nào khả dụng cho suất diễn này.'}
        </div>
      ) : (
        <div className="divide-y divide-dashed divide-white/15">
          {ticketTypes.map((ticketType) => {
            const isSpecificPaused = Boolean(
              (pausedTicketTypeIds && pausedTicketTypeIds.has(String(ticketType.id))) ||
              (Array.isArray(eventDetail?.sales_blocks) && eventDetail.sales_blocks.some(
                (b) => !b.released_at && b.metadata?.scope === 'SPECIFIC' && String(b.metadata?.ticket_type_id) === String(ticketType.id)
              ))
            )
            const isTicketPaused = Boolean(isPaused || isSpecificPaused)
            const item = (cart?.items || []).find(
              (i) => String(i.ticketType?.id) === String(ticketType.id),
            )
            const quantity = Number(item?.quantity || 0)
            const availability = ticketAvailability(ticketType)
            const isSoldOut = availability.total > 0 && availability.available <= 0
            const perOrder = Math.min(
              Math.max(1, Number(ticketType.max_per_order || 20)),
              maxTicketsAllowed,
            )
            const maxLimit = availability.available > 0 ? Math.min(availability.available, perOrder) : perOrder
            const isMaxReached =
              quantity >= maxLimit ||
              currentTotalTickets >= maxTicketsAllowed

            return (
              <div
                key={ticketType.id}
                className="py-5 sm:py-6 flex items-center justify-between gap-4 transition-colors"
              >
                <div className="min-w-0 flex-1 pr-3">
                  <h3 className="font-display text-sm sm:text-base font-bold text-white uppercase tracking-wide truncate">
                    {translateTicketName(ticketType.name, isEnglish)}
                  </h3>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5">
                    <span className="font-bold text-primary text-sm sm:text-base">
                      {formatPrice(ticketType.price, isEnglish)}
                    </span>
                    {isTicketPaused ? (
                      <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-bold text-amber-300">
                        {isEnglish ? 'Sales Paused' : 'Tạm dừng bán'}
                      </span>
                    ) : isSoldOut ? (
                      <span className="inline-flex items-center rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-xs font-bold text-rose-300 shadow-[0_0_8px_rgba(244,63,94,0.2)]">
                        {isEnglish ? 'Sold Out' : 'Hết vé'}
                      </span>
                    ) : availability.available > 0 && availability.total > 0 ? (
                      <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-cyan-300 shadow-[0_0_6px_rgba(6,182,212,0.15)]">
                        {isEnglish ? `${availability.available} tickets left` : `Còn ${availability.available} vé`}
                      </span>
                    ) : null}
                  </div>
                </div>

                <QuantityStepper
                  quantity={quantity}
                  onDecrease={() => onUpdateQuantity(ticketType, -1)}
                  onIncrease={() => onUpdateQuantity(ticketType, 1)}
                  disabledIncrease={isTicketPaused || isSoldOut || isMaxReached}
                />
              </div>
            )
          })}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4 text-xs text-subtle">
        <p>
          {isEnglish ? 'Selected:' : 'Đã chọn:'} <span className="font-bold text-primary">{currentTotalTickets}</span>/{maxTicketsAllowed} {isEnglish ? 'tickets' : 'vé'}
        </p>
        <span>({isEnglish ? `Max ${maxTicketsAllowed} tickets per order` : `Tối đa ${maxTicketsAllowed} vé mỗi lần đặt`})</span>
      </div>
    </div>
  )
}

function UnseatedTicketRow({ ticketType, quantity, onDecrease, onIncrease }) {
  const { isEnglish } = useLanguage()
  const availability = ticketAvailability(ticketType)

  return (
    <div className={`rounded-lg border p-4 transition ${quantity > 0
      ? 'border-tertiary/70 bg-tertiary/10 shadow-[0_0_0_1px_rgba(249,115,22,0.08)]'
      : 'border-border-soft bg-surface/40 hover:border-primary/40'
      }`}>
      <div className={'flex items-start justify-between gap-4'}>
        <div>
          <p className={'font-bold text-white'}>{translateTicketName(ticketType.name, isEnglish)}</p>
          <p className={'mt-1 text-sm text-muted'}>{ticketType.description}</p>
          <p className={'mt-2 text-sm font-bold text-success'}>
            {isEnglish ? `Remaining: ${availability.available}/${availability.total} tickets` : `Còn lại: ${availability.available}/${availability.total} vé`}
          </p>
        </div>
        <p className={'font-bold text-primary'}>{formatPrice(ticketType.price, isEnglish)}</p>
      </div>
      <QuantityStepper className={'mt-4 justify-end'} quantity={quantity} onDecrease={onDecrease} onIncrease={onIncrease} />
    </div>
  )
}

function stageShapeStyle(shape) {
  if (shape === 'CIRCLE') return { borderRadius: '50%' }
  if (shape === 'SEMI_CIRCLE') return { borderRadius: '999px 999px 0 0' }
  if (shape === 'DIAMOND') return { clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }
  if (shape === 'T_STAGE') return { clipPath: 'polygon(0 0, 100% 0, 100% 45%, 70% 45%, 70% 100%, 30% 100%, 30% 45%, 0 45%)' }
  return { borderRadius: 8 }
}

function SeatMapCanvas({ seats, ticketTypes, selectedSeatIds, onToggleSeat, onSelectStandingArea, seatZoom, colsCount, seatMap, invalidSeatId, pausedTicketTypeIds }) {
  const { isEnglish } = useLanguage()
  const metrics = seatMapMetrics(seats, seatMap)
  const rawCanvasBg = metrics?.canvasBg || seatMap?.config?.canvasBg
  const canvasBg = resolveDarkCanvasBg(rawCanvasBg)
  const renderSeat = (seat, style = {}) => {
    const selected = selectedSeatIds.includes(seat.session_seat_id)
    const mappedTicketTypeIds = seat.ticket_type_ids || []
    const ticketType = resolveSeatTicketType(seat, ticketTypes)

    const isTicketTypePaused = Boolean(
      (ticketType && pausedTicketTypeIds?.has(String(ticketType.id))) ||
      (Array.isArray(mappedTicketTypeIds) && mappedTicketTypeIds.length > 0 && mappedTicketTypeIds.every((id) => pausedTicketTypeIds?.has(String(id))))
    )
    const disabled = (seat.status !== 'AVAILABLE' || isTicketTypePaused) && !selected
    const isDetailedZoom = Number(seatZoom || 1) >= 0.95
    const showSeatNumber = isDetailedZoom || selected
    const seatLabel = getSeatDisplayName(seat)
    const rowName = seat.row_label || seatLabel.replace(/\d+$/, '') || seatLabel
    const labelLen = seatLabel.length
    const fontSize = labelLen <= 2 ? '9.5px' : labelLen === 3 ? '8px' : '7px'
    const letterSpacing = labelLen >= 3 ? '-0.04em' : '-0.01em'
    const isBlocked = seat.status === 'BLOCKED'
    const tName = ticketType ? (isEnglish ? (translatePhrase(ticketType.name, 'en') || ticketType.name) : ticketType.name) : ''
    const zName = seat.zone?.name ? (isEnglish ? (translatePhrase(seat.zone.name, 'en') || seat.zone.name) : seat.zone.name) : ''
    const title = `${seatLabel}${tName ? ` · ${tName}` : ''}${zName ? ` · ${zName}` : ''}${isTicketTypePaused ? (isEnglish ? ' (Ticket tier sale paused)' : ' (Hạng vé đang tạm dừng bán)') : isBlocked ? (isEnglish ? ' (Seat temporarily blocked)' : ' (Vị trí tạm dừng bán)') : disabled ? (isEnglish ? ' (Reserved/Sold)' : ' (Đã giữ/bán)') : ''}`
    const zoneColor = seat.zone?.color || seat.seat_type?.color

    return (
      <button
        key={seat.session_seat_id}
        type="button"
        disabled={disabled}
        onClick={() => !isTicketTypePaused && onToggleSeat(seat.session_seat_id)}
        title={title}
        style={{ width: SEAT_WIDTH, height: SEAT_HEIGHT, ...style }}
        className={`group relative flex flex-col items-center justify-center rounded-[7px] border transition-all duration-150 select-none ${
          String(invalidSeatId) === String(seat.session_seat_id) ? 'ring-2 ring-error/70 ' : ''
        }${
          selected
            ? 'border-[#38bdf8] bg-gradient-to-b from-[#38bdf8] to-[#0284c7] text-[#030712] font-black shadow-[0_0_12px_rgba(56,189,248,0.5)] z-10 scale-[1.05]'
            : isTicketTypePaused
              ? 'cursor-not-allowed border-amber-900/50 bg-amber-950/30 text-amber-500/50 opacity-60'
              : isBlocked
                ? 'cursor-not-allowed border-amber-900/60 bg-amber-950/40 text-amber-500/70 opacity-60'
                : disabled
                  ? 'cursor-not-allowed border-slate-800 bg-slate-800/80 text-slate-500'
                  : 'border-white/15 bg-slate-900/90 text-slate-200 hover:border-primary hover:text-white hover:bg-slate-800 hover:scale-[1.06] hover:shadow-[0_0_8px_rgba(6,182,212,0.3)]'
        }`}
      >
        {showSeatNumber ? (
          <span
            className="font-bold leading-none select-none text-center pointer-events-none"
            style={{
              fontSize,
              letterSpacing,
              transform: !selected && !disabled && zoneColor ? 'translateY(-1px)' : 'none',
            }}
          >
            {seatLabel}
          </span>
        ) : (
          <>
            <span
              className="font-bold leading-none select-none text-center pointer-events-none group-hover:hidden"
              style={{
                fontSize: '10px',
                transform: !selected && !disabled && zoneColor ? 'translateY(-1px)' : 'none',
              }}
            >
              {rowName}
            </span>
            <span
              className="hidden font-bold leading-none select-none text-center pointer-events-none group-hover:block"
              style={{
                fontSize,
                letterSpacing,
                transform: !selected && !disabled && zoneColor ? 'translateY(-1px)' : 'none',
              }}
            >
              {seatLabel}
            </span>
          </>
        )}
        {!selected && !disabled && zoneColor && (
          <span
            className="absolute bottom-[2px] h-[2.5px] rounded-full pointer-events-none transition-opacity"
            style={{
              backgroundColor: zoneColor,
              width: '14px',
              boxShadow: `0 0 4px ${zoneColor}80`,
            }}
          />
        )}
      </button>
    )
  }

  if (!metrics) {
    return (
      <div
        className="grid w-max gap-2"
        style={{ gridTemplateColumns: `repeat(${colsCount || 8}, ${SEAT_WIDTH}px)`, gap: SEAT_X_GAP, zoom: seatZoom }}
      >
        {seats.map((seat) => renderSeat(seat))}
      </div>
    )
  }

  return (
    <div
      className="relative w-max rounded-lg border border-border-soft/40 bg-background/40"
      style={{
        width: metrics.width * seatZoom,
        height: metrics.height * seatZoom,
        backgroundColor: canvasBg,
        backgroundImage: 'radial-gradient(circle, rgba(255,255,255,0.08) 1px, transparent 1px)',
        backgroundSize: `${20 * seatZoom}px ${20 * seatZoom}px`,
      }}
    >
      <div
        className="relative origin-top-left"
        style={{ width: metrics.width, height: metrics.height, transform: `scale(${seatZoom})` }}
      >
        {metrics.stage && (
          <div
            className="absolute grid place-items-center overflow-hidden border-2 border-white/30 px-2 text-center text-xs font-extrabold text-white shadow-lg shadow-slate-950/20"
            style={{
              left: metrics.stage.x,
              top: metrics.stage.y,
              width: metrics.stage.w,
              height: metrics.stage.h,
              transform: metrics.stage.rotation ? `rotate(${metrics.stage.rotation}deg)` : undefined,
              transformOrigin: 'center',
              backgroundColor: metrics.stage.color,
              ...stageShapeStyle(metrics.stage.shape),
            }}
          >
            <span style={{ transform: metrics.stage.h > metrics.stage.w ? 'rotate(-90deg)' : undefined }}>
              {metrics.stage.label}
            </span>
          </div>
        )}
        {metrics.standingAreas.map((area, index) => {
          const isTriangle = area.shape === 'TRIANGLE'
          const tPts = isTriangle && Array.isArray(area.trianglePoints) && area.trianglePoints.length === 3
            ? area.trianglePoints
            : [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
          const clipPath = isTriangle
            ? `polygon(${tPts[0].x * 100}% ${tPts[0].y * 100}%, ${tPts[1].x * 100}% ${tPts[1].y * 100}%, ${tPts[2].x * 100}% ${tPts[2].y * 100}%)`
            : undefined

          return (
            <button
              key={area.id || index}
              type={'button'}
              title={area.name}
              aria-label={area.name}
              style={{
                position: 'absolute',
                left: area.x,
                top: area.y,
                width: area.w,
                height: area.h,
                color: '#ffffff',
                background: `color-mix(in srgb, ${area.color || '#EF4444'} 25%, transparent)`,
                borderColor: area.color || '#EF4444',
                borderStyle: isTriangle ? 'none' : 'dashed',
                clipPath,
                transform: area.rotation ? `rotate(${area.rotation}deg)` : undefined,
              }}
              className={'flex flex-col items-center justify-center rounded-xl border-2 text-xs font-extrabold text-white shadow-lg'}
              onClick={() => onSelectStandingArea?.(area, index)}
            >
              <span>{area.name}</span>
              <span className={'mt-1 text-[10px] font-semibold text-white/85'}>Sức chứa: {area.capacity || 0} người</span>
            </button>
          )
        })}
        {metrics.auxiliaryElements.map((element, index) => (
          <div
            key={element.id || `aux-${index}`}
            className="absolute grid place-items-center overflow-hidden rounded-md border border-border-soft bg-panel-soft px-2 text-center text-[11px] font-bold text-content"
            style={{
              left: element.x,
              top: element.y,
              width: element.w,
              height: element.h,
              transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
              transformOrigin: 'center',
            }}
          >
            {element.label}
          </div>
        ))}
        {seats.map((seat) => {
          const position = metrics.positions.get(seatId(seat))
          if (!position) return null
          return renderSeat(seat, {
            position: 'absolute',
            left: position.left,
            top: position.top,
            width: SEAT_WIDTH,
          })
        })}
      </div>
    </div>
  )
}
function Legend({ color, label }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      <span className={`size-3 shrink-0 rounded-sm ${color}`} />
      <span>{label}</span>
    </span>
  )
}

function InfoLine({ label, value, wide }) {
  return (
    <div className={wide ? 'md:col-span-2' : ''}>
      <p className="text-xs font-bold uppercase text-primary">{label}</p>
      <p className="mt-1 font-semibold text-white">{value}</p>
    </div>
  )
}

function Line({ label, value, large, tone }) {
  const isDiscount = tone === 'discount'
  return (
    <div className={`mt-4 flex justify-between gap-4 ${large ? 'font-display text-xl font-bold' : isDiscount ? 'text-base font-medium' : 'text-sm'}`}>
      <span className="text-white">{label}</span>
      <span className={isDiscount ? 'font-semibold text-white' : large ? 'text-primary' : 'font-semibold text-white'}>{value}</span>
    </div>
  )
}

function expandAttendeeSlots(cart) {
  const slots = []
    ; (cart?.items || []).forEach((item) => {
      const seatIds = item.sessionSeatIds || item.session_seat_ids || []
      for (let index = 0; index < item.quantity; index += 1) {
        const sessionSeatId = seatIds[index] || null
        slots.push({
          id: `${item.ticketType.id}-${sessionSeatId || index}-${slots.length}`,
          ticketTypeId: item.ticketType.id,
          sessionSeatId,
          ticketName: item.ticketType.name,
        })
      }
    })
  return slots
}

function hasAttendeeValue(entry) {
  return Boolean(entry && (String(entry.name || '').trim() || String(entry.email || '').trim()))
}

function resolveSlotAttendeeData(cart, slot, index) {
  const bySlotId = slot?.id ? cart?.attendees?.[slot.id] : null
  if (hasAttendeeValue(bySlotId)) return bySlotId

  const prefilled = cart?.prefilledAttendees?.[index]
  if (hasAttendeeValue(prefilled)) return prefilled

  if (Array.isArray(cart?.attendees) && hasAttendeeValue(cart.attendees[index])) {
    return cart.attendees[index]
  }

  if (cart?.attendees && !Array.isArray(cart.attendees)) {
    const nonEmptyEntries = []
    const seen = new Set()
    for (const val of Object.values(cart.attendees)) {
      if (!hasAttendeeValue(val)) continue
      const key = `${String(val.name || '').trim().toLowerCase()}|${String(val.email || '').trim().toLowerCase()}`
      if (!seen.has(key)) {
        seen.add(key)
        nonEmptyEntries.push(val)
      }
    }
    if (hasAttendeeValue(nonEmptyEntries[index])) {
      return nonEmptyEntries[index]
    }
  }

  if (index === 0 && (cart?.buyer?.name || cart?.buyer?.email)) {
    return {
      name: cart.buyer.name || '',
      email: cart.buyer.email || '',
    }
  }

  return {}
}

function buildAttendeesPayload(cart) {
  return expandAttendeeSlots(cart).map((slot, index) => {
    const attendee = resolveSlotAttendeeData(cart, slot, index)
    const name = (attendee?.name || (index === 0 ? cart.buyer?.name : '') || cart.buyer?.name || '').trim()
    const email = (attendee?.email || (index === 0 ? cart.buyer?.email : '') || cart.buyer?.email || '').trim()
    return {
      ticket_type_id: slot.ticketTypeId,
      session_seat_id: slot.sessionSeatId,
      name,
      email,
    }
  })
}

function NavigateBackToEvents() {
  const navigate = useNavigate()
  const toast = useToast()
  const redirectedRef = useRef(false)

  useEffect(() => {
    if (!redirectedRef.current) {
      redirectedRef.current = true
      clearBookingDraft()
      toast.error('Thời gian giữ vé (15 phút) đã hết hạn. Đơn đặt vé đã bị hủy.')
      navigate('/', { replace: true })
    }
  }, [navigate, toast])

  return (
    <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
      <Loader2 className="size-8 text-[#E6C17A] animate-spin mb-3" />
      <p className="text-slate-300 text-sm">{'Thời gian giữ vé đã hết hạn. Đang chuyển hướng về trang chủ...'}</p>
    </div>
  )
}


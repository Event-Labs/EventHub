import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { ArrowLeft, CalendarDays, CircleCheck, ExternalLink, Gift, Info, Loader2, Mail, MapPin, Minus, Phone, Plus, Printer, ReceiptText, RefreshCw, RotateCcw, Search, ShieldCheck, Ticket, UserRound, UsersRound, X } from 'lucide-react'
import { createStaffDirectBooking, fetchStaffDirectBookingEvents, fetchStaffDirectBookingStatus } from '@/services/orders.js'
import { fetchSessionSeats } from '@/services/events.js'
import { Badge, StaffPage, StaffPanel } from './StaffComponents.jsx'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { QRCodeImage } from '@/components/QRCodeImage.jsx'
import logoSrc from '@/assets/eventhub-logo.webp'
import { translatePhrase } from '@/i18n/phraseDictionary.js'
import { cleanAndFormatVenue } from '@/i18n/eventTranslations.js'

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Tiền mặt' },
  { value: 'bank_transfer', label: 'Chuyển khoản' },
]

const PAYMENT_STATUS_LABELS = {
  PENDING: 'Chờ thanh toán',
  PAID: 'Đã thanh toán',
  CANCELLED: 'Đã hủy',
  FAILED: 'Thanh toán thất bại',
  EXPIRED: 'Đã hết hạn',
  REFUNDED: 'Đã hoàn tiền',
}

const BOOKING_SOURCE_LABELS = {
  staff_direct: 'Nhân sự đặt trực tiếp',
}

function paymentStatusLabel(status) {
  return PAYMENT_STATUS_LABELS[status] || 'Chưa xác định'
}

function formatPrice(value) {
  const number = Number(value || 0)
  if (number === 0) return 'Miễn phí'
  return `${number.toLocaleString('vi-VN')} đ`
}

function formatAmount(value) {
  return `${Number(value || 0).toLocaleString('vi-VN')} đ`
}

function formatMoneyInput(value) {
  if (value === '' || value === null || value === undefined) return ''
  const digits = String(value).replace(/\D/g, '').slice(0, 12)
  if (!digits) return ''
  return Number(digits).toLocaleString('vi-VN')
}

function getCashSuggestions(total) {
  if (!total || total <= 0) return [50000, 100000, 200000, 500000]

  const suggestions = new Set()
  suggestions.add(total)

  if (total % 50000 !== 0) {
    suggestions.add(Math.ceil(total / 50000) * 50000)
  }
  if (total % 100000 !== 0) {
    suggestions.add(Math.ceil(total / 100000) * 100000)
  }

  const standardBills = [
    50000, 100000, 200000, 500000,
    1000000, 1500000, 2000000, 3000000, 5000000
  ]

  for (const bill of standardBills) {
    if (bill > total) {
      suggestions.add(bill)
      if (suggestions.size >= 4) break
    }
  }

  if (total > 5000000) {
    suggestions.add(Math.ceil((total + 500000) / 1000000) * 1000000)
    suggestions.add(Math.ceil((total + 1000000) / 1000000) * 1000000)
  }

  return Array.from(suggestions)
    .sort((a, b) => a - b)
    .slice(0, 4)
}

const getAutoLocale = () =>
  ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
   (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
    ? 'en-US'
    : 'vi-VN'

function formatDateTime(value) {
  const isEn = getAutoLocale() === 'en-US'
  if (!value) return isEn ? 'Updating' : 'Chưa cập nhật'
  return new Intl.DateTimeFormat(getAutoLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function venueLine(venue) {
  const isEn = getAutoLocale() === 'en-US'
  return cleanAndFormatVenue(venue, isEn)
}

function qrPayload(ticket) {
  return String(ticket.ticket_code || ticket.qr_code || ticket.id || '').trim().toUpperCase()
}

function qrImageSrc(ticket) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=12&ecc=L&data=${encodeURIComponent(qrPayload(ticket))}`
}

const SEAT_WIDTH = 32
const SEAT_HEIGHT = 32
const SEAT_LAYOUT_PADDING = 24
const STAGE_HEIGHT = 44
const STAGE_GAP = 24

// Trạng thái ghế và màu sắc tương ứng
const SEAT_STATUS = {
  AVAILABLE: 'AVAILABLE',
  SELECTED: 'SELECTED',
  BOOKED: 'BOOKED',
  SOLD: 'SOLD',
  HELD: 'HELD',
  RESERVED: 'RESERVED',
  BLOCKED: 'BLOCKED',
  MAINTENANCE: 'MAINTENANCE',
  DISABLED: 'DISABLED',
}

function isLightColor(hex) {
  if (!hex || typeof hex !== 'string') return false
  const clean = hex.replace('#', '').trim()
  if (clean.length < 6) return false
  const r = parseInt(clean.substring(0, 2), 16)
  const g = parseInt(clean.substring(2, 4), 16)
  const b = parseInt(clean.substring(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false
  const yiq = (r * 299 + g * 587 + b * 114) / 1000
  return yiq >= 170
}

// Trả về className cho ghế — zone color KHÔNG được xử lý ở đây,
// chỉ xử lý qua dải màu đáy (giống customer booking).
function getSeatStatusClass(status, selected, isLightCanvas = false) {
  if (selected) {
    // Đang chọn: cam
    return isLightCanvas
      ? 'cursor-pointer border-amber-500 bg-amber-500 text-white shadow-md shadow-amber-500/30'
      : 'cursor-pointer border-orange-400 bg-orange-400 text-slate-950 shadow-md shadow-orange-400/40'
  }
  if (isLightCanvas) {
    switch (status) {
      case SEAT_STATUS.AVAILABLE:
        // Nền sáng: viền slate-300, nền trắng, chữ slate-800 đậm rõ nét
        return 'cursor-pointer border-slate-300 bg-white text-slate-800 hover:border-primary hover:text-primary shadow-xs'
      case SEAT_STATUS.SOLD:
      case SEAT_STATUS.BOOKED:
        return 'cursor-not-allowed border-slate-300 bg-slate-200 text-slate-400'
      case SEAT_STATUS.HELD:
      case SEAT_STATUS.RESERVED:
        return 'cursor-not-allowed border-amber-300 bg-amber-100 text-amber-700'
      case SEAT_STATUS.BLOCKED:
      case SEAT_STATUS.DISABLED:
      case SEAT_STATUS.MAINTENANCE:
        return 'cursor-not-allowed border-slate-300 bg-slate-200/80 text-slate-400 line-through'
      default:
        return 'cursor-not-allowed border-slate-300 bg-slate-200 text-slate-400'
    }
  }
  switch (status) {
    case SEAT_STATUS.AVAILABLE:
      // Trống: giống customer — border mờ, nền panel-soft, text subtle
      return 'cursor-pointer border-border-soft bg-panel-soft text-subtle hover:border-primary hover:text-primary'
    case SEAT_STATUS.SOLD:
    case SEAT_STATUS.BOOKED:
      // Đã bán: xám tối hoàn toàn (KHÔNG giữ zone color)
      return 'cursor-not-allowed border-slate-700 bg-slate-700 text-slate-500'
    case SEAT_STATUS.HELD:
    case SEAT_STATUS.RESERVED:
      // Đang giữ / đặt trước: xám tối (KHÔNG giữ zone color)
      return 'cursor-not-allowed border-slate-700 bg-slate-700 text-slate-500'
    case SEAT_STATUS.BLOCKED:
    case SEAT_STATUS.DISABLED:
    case SEAT_STATUS.MAINTENANCE:
      // Khoá: xám tối
      return 'cursor-not-allowed border-slate-700 bg-slate-700 text-slate-500'
    default:
      return 'cursor-not-allowed border-slate-700 bg-slate-700 text-slate-500'
  }
}

function getSeatLabel(seat) {
  // Ưu tiên label đầy đủ backend đã tạo (A1, B3...)
  if (seat.label && seat.label !== seat.row_label) return seat.label
  // Ghép row_label + seat_number
  if (seat.row_label != null && seat.seat_number != null && seat.seat_number !== '') {
    return `${seat.row_label}${seat.seat_number}`
  }
  return seat.label || seat.row_label || '?'
}

// Tính width cần thiết dựa trên label dài nhất
function calcSeatWidth(seats) {
  const maxLen = Math.max(2, ...(seats || []).map((s) => getSeatLabel(s).length))
  // mỗi ký tự ~6.5px ở font-size 9-10px, padding 4px mỗi bên, min 28px
  return Math.max(28, Math.ceil(maxLen * 6.5 + 8))
}

// Tính spacing thực tế giữa các ghế từ x_position
function calcXSpacing(seats) {
  const positioned = (seats || []).filter(
    (s) => s.x_position != null && Number.isFinite(Number(s.x_position))
  )
  if (positioned.length < 2) return null
  // Nhóm theo row_label, lấy spacing trong cùng row
  const rowMap = new Map()
  for (const s of positioned) {
    const row = s.row_label || ''
    if (!rowMap.has(row)) rowMap.set(row, [])
    rowMap.get(row).push(Number(s.x_position))
  }
  const spacings = []
  for (const xs of rowMap.values()) {
    if (xs.length < 2) continue
    xs.sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i++) {
      const d = xs[i] - xs[i - 1]
      if (d > 2 && d < 120) spacings.push(d) // bỏ lối đi lớn, chỉ lấy spacing ghế
    }
  }
  if (!spacings.length) return null
  spacings.sort((a, b) => a - b)
  // Lấy median
  return spacings[Math.floor(spacings.length / 2)]
}

function isClickable(status, selected) {
  if (selected) return true
  return status === SEAT_STATUS.AVAILABLE
}

function seatId(seat) {
  return String(seat?.session_seat_id || seat?.id || '')
}

// Xây dựng layout theo tọa độ x,y thực tế
function buildXYLayout(seats, seatWidth) {
  const w = seatWidth || SEAT_WIDTH
  const positioned = (seats || []).filter(
    (seat) => seat.x_position != null && seat.y_position != null &&
      Number.isFinite(Number(seat.x_position)) && Number.isFinite(Number(seat.y_position))
  )
  if (!positioned.length) return null

  const minX = Math.min(...positioned.map((s) => Number(s.x_position)))
  const minY = Math.min(...positioned.map((s) => Number(s.y_position)))
  const maxX = Math.max(...positioned.map((s) => Number(s.x_position)))
  const maxY = Math.max(...positioned.map((s) => Number(s.y_position)))
  const positions = new Map()

  positioned.forEach((seat) => {
    positions.set(seatId(seat), {
      left: Number(seat.x_position) - minX + SEAT_LAYOUT_PADDING,
      top: Number(seat.y_position) - minY + SEAT_LAYOUT_PADDING + STAGE_HEIGHT + STAGE_GAP,
    })
  })

  return {
    positions,
    width: Math.max(360, maxX - minX + w + SEAT_LAYOUT_PADDING * 2),
    height: Math.max(240, maxY - minY + SEAT_HEIGHT + SEAT_LAYOUT_PADDING * 2 + STAGE_HEIGHT + STAGE_GAP),
  }
}

// Xây dựng layout theo row/column thực tế (khi không có x,y)
function buildRowColLayout(seats) {
  const rowMap = new Map()
  for (const seat of seats || []) {
    const row = seat.row_label || 'A'
    if (!rowMap.has(row)) rowMap.set(row, [])
    rowMap.get(row).push(seat)
  }
  const rows = []
  for (const [rowLabel, rowSeats] of rowMap.entries()) {
    rows.push({
      rowLabel,
      seats: [...rowSeats].sort((a, b) => Number(a.seat_number || 0) - Number(b.seat_number || 0)),
    })
  }
  rows.sort((a, b) => a.rowLabel.localeCompare(b.rowLabel))
  return rows
}

function stageShapeStyle(shape) {
  if (shape === 'CIRCLE') return { borderRadius: '50%' }
  if (shape === 'SEMI_CIRCLE') return { borderRadius: '999px 999px 0 0' }
  if (shape === 'DIAMOND') return { clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }
  if (shape === 'T_STAGE') return { clipPath: 'polygon(0 0, 100% 0, 100% 45%, 70% 45%, 70% 100%, 30% 100%, 30% 45%, 0 45%)' }
  return { borderRadius: 8 }
}

function buildConfiguredLayout(seats, seatMap) {
  const config = seatMap?.config || {}
  const positioned = (seats || []).filter(
    (seat) => Number.isFinite(Number(seat.x_position)) && Number.isFinite(Number(seat.y_position)),
  )
  const standingAreas = Array.isArray(config.standingAreas) ? config.standingAreas : []
  const auxiliaryElements = Array.isArray(config.auxiliaryElements) ? config.auxiliaryElements : []
  const stagePosition = config.stagePosition || seatMap?.stage_position
  const stage = stagePosition && stagePosition !== 'HIDDEN'
    ? {
      label: config.stageLabel || 'SÂN KHẤU',
      x: Number(config.stageX ?? seatMap?.custom_stage_x ?? 0),
      y: Number(config.stageY ?? seatMap?.custom_stage_y ?? 0),
      w: Number(config.stageWidth ?? seatMap?.custom_stage_width ?? 900),
      h: Number(config.stageHeight ?? seatMap?.custom_stage_height ?? 52),
      rotation: Number(config.stageRotation || 0),
      color: config.stageColor || '#3B82F6',
      shape: config.stageShape || 'RECTANGLE',
    }
    : null

  if (!positioned.length && !standingAreas.length && !auxiliaryElements.length && !stage) return null

  const allX = []
  const allY = []
  const includeBox = (x, y, w, h) => {
    const left = Number(x || 0)
    const top = Number(y || 0)
    allX.push(left, left + Number(w || 0))
    allY.push(top, top + Number(h || 0))
  }
  positioned.forEach((seat) => includeBox(seat.x_position, seat.y_position, SEAT_WIDTH, SEAT_HEIGHT))
  standingAreas.forEach((area) => includeBox(area.x, area.y, area.w, area.h))
  auxiliaryElements.forEach((element) => includeBox(element.x, element.y, element.w, element.h))
  if (stage) includeBox(stage.x, stage.y, stage.w, stage.h)

  const minX = Math.min(...allX)
  const minY = Math.min(...allY)
  const maxX = Math.max(...allX)
  const maxY = Math.max(...allY)
  const normalizeElement = (element) => ({
    ...element,
    x: Number(element.x || 0) - minX + SEAT_LAYOUT_PADDING,
    y: Number(element.y || 0) - minY + SEAT_LAYOUT_PADDING,
    w: Number(element.w || 0),
    h: Number(element.h || 0),
    rotation: Number(element.rotation || 0),
  })
  const positions = new Map()
  positioned.forEach((seat) => {
    positions.set(seatId(seat), {
      left: Number(seat.x_position) - minX + SEAT_LAYOUT_PADDING,
      top: Number(seat.y_position) - minY + SEAT_LAYOUT_PADDING,
    })
  })

  return {
    positions,
    width: Math.max(360, maxX - minX + SEAT_LAYOUT_PADDING * 2),
    height: Math.max(240, maxY - minY + SEAT_LAYOUT_PADDING * 2),
    stage: stage ? normalizeElement(stage) : null,
    standingAreas: standingAreas.map(normalizeElement),
    auxiliaryElements: auxiliaryElements.map(normalizeElement),
    canvasBg: (!config.canvasBg || isLightColor(config.canvasBg)) ? '#0F172A' : config.canvasBg,
  }
}

export function StaffDirectBookingPage() {
  const toast = useToast()
  const [searchParams] = useSearchParams()
  const directOrderId = searchParams.get('directOrderId')
  const [query, setQuery] = useState('')
  const [selectedEventId, setSelectedEventId] = useState('')
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [selectedSeatIds, setSelectedSeatIds] = useState([])
  const [buyer, setBuyer] = useState({ name: '', phone: '', email: '', note: '' })
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [cashReceived, setCashReceived] = useState('')
  const [quantities, setQuantities] = useState({})
  const [result, setResult] = useState(null)
  const [showDetail, setShowDetail] = useState(false)
  const [isReviewing, setIsReviewing] = useState(false)
  const [standingTicketType, setStandingTicketType] = useState(null)
  const [standingArea, setStandingArea] = useState(null)

  const eventsQuery = useQuery({
    queryKey: ['staff-direct-booking-events'],
    queryFn: fetchStaffDirectBookingEvents,
  })

  const returnStatusQuery = useQuery({
    queryKey: ['staff-direct-booking-return-status', directOrderId],
    queryFn: () => fetchStaffDirectBookingStatus(directOrderId),
    enabled: Boolean(directOrderId && !result),
    refetchInterval: (query) => (query.state.data?.order?.status === 'PAID' ? false : 5000),
  })

  const createMutation = useMutation({
    mutationFn: createStaffDirectBooking,
    onSuccess: (data) => {
      if (data.order.status === 'PAID' && data.confirmation_email_sent === false) {
        toast.error('Đã xuất vé nhưng chưa thể gửi email. Vui lòng kiểm tra cấu hình email.')
      } else if (data.order.status === 'PAID') {
        toast.success(`Đã xuất vé và gửi email tới ${data.order.buyer_email}.`)
      } else {
        toast.success('Đã tạo đơn. Vé sẽ được gửi qua email sau khi PayOS xác nhận thanh toán.')
      }
      setResult(data)
      setShowDetail(true)
    },
    onError: (err) => {
      toast.error(getApiMessage(err, 'Không thể tạo đơn đặt vé trực tiếp.'))
    },
  })

  const statusQuery = useQuery({
    queryKey: ['staff-direct-booking-status', result?.order?.id],
    queryFn: () => fetchStaffDirectBookingStatus(result.order.id),
    enabled: Boolean(result?.order?.id && result?.order?.status === 'PENDING'),
    refetchInterval: (query) => (query.state.data?.order?.status === 'PAID' ? false : 5000),
  })

  const displayResult = returnStatusQuery.data || statusQuery.data || result
  const activeStatusQuery = returnStatusQuery.data ? returnStatusQuery : statusQuery

  const events = useMemo(() => eventsQuery.data || [], [eventsQuery.data])
  const filteredEvents = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return events
    return events.filter((event) => event.title.toLowerCase().includes(keyword))
  }, [events, query])

  const selectedEvent = events.find((event) => event.id === selectedEventId) || null
  const selectedSession = selectedEvent?.sessions?.find((session) => String(session.id) === String(selectedSessionId)) || selectedEvent?.sessions?.[0] || null
  const currentTicketTypes = useMemo(
    () =>
      selectedSession
        ? (selectedEvent?.ticket_types || []).filter((ticketType) => String(ticketType.event_session_id) === String(selectedSession.id))
        : selectedEvent?.ticket_types || [],
    [selectedEvent, selectedSession],
  )
  const seatsQuery = useQuery({
    queryKey: ['staff-direct-session-seats', selectedSession?.id],
    queryFn: () => fetchSessionSeats(selectedSession.id),
    enabled: Boolean(selectedSession?.id),
  })
  const standingAreas = seatsQuery.data?.seat_map?.config?.standingAreas || []
  const unseatedTicketTypes = currentTicketTypes.filter((ticketType) => ticketType.is_seated === false)
  const hasInteractiveSeatMap = Boolean((seatsQuery.data?.seats || []).length || standingAreas.length)
  const selectedItems = useMemo(() => {
    if (!selectedEvent) return []
    const seats = seatsQuery.data?.seats || []
    const seatGroups = {}
    selectedSeatIds.forEach((selectedSeatId) => {
      const seat = seats.find((item) => seatId(item) === String(selectedSeatId))
      if (!seat) return
      const mappedTicketTypeIds = seat.ticket_type_ids || []
      const ticketType = mappedTicketTypeIds.length
        ? currentTicketTypes.find((type) => mappedTicketTypeIds.some((id) => String(id) === String(type.id)))
        : currentTicketTypes.find((type) => type.is_seated)
      if (!ticketType) return
      if (!seatGroups[ticketType.id]) {
        seatGroups[ticketType.id] = {
          ticketType,
          quantity: 0,
          sessionSeatIds: [],
        }
      }
      seatGroups[ticketType.id].quantity += 1
      seatGroups[ticketType.id].sessionSeatIds.push(seat.session_seat_id)
    })

    const nonSeatedItems = currentTicketTypes
      .filter((ticketType) => !ticketType.is_seated)
      .map((ticketType) => ({
        ticketType,
        quantity: Number(quantities[ticketType.id] || 0),
      }))
      .filter((item) => item.quantity > 0)

    return [...Object.values(seatGroups), ...nonSeatedItems]
  }, [currentTicketTypes, quantities, seatsQuery.data?.seats, selectedEvent, selectedSeatIds])
  const totalQuantity = selectedItems.reduce((sum, item) => sum + item.quantity, 0)
  const totalAmount = selectedItems.reduce((sum, item) => sum + item.quantity * Number(item.ticketType.price || 0), 0)
  const hasSelectedItems = selectedItems.length > 0
  const isFreeSelection = hasSelectedItems && totalAmount === 0
  const cashReceivedAmount = Number(String(cashReceived).replace(/[^\d]/g, '') || 0)
  const cashChange = Math.max(0, cashReceivedAmount - totalAmount)
  const cashIsEnough = paymentMethod !== 'cash' || totalAmount === 0 || cashReceivedAmount >= totalAmount
  const buyerEmail = buyer.email.trim().toLowerCase()
  const emailIsValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)
  const phoneIsValid = /^(0|\+84)(3|5|7|8|9)[0-9]{8}$/.test(buyer.phone.trim())
  const phoneError = buyer.phone.trim() && !phoneIsValid ? 'Số điện thoại không đúng định dạng.' : ''
  const emailError = buyer.email.trim() && !emailIsValid ? 'Email không đúng định dạng.' : ''

  const directSaleStatus = useMemo(() => {
    if (!selectedSession) return { allowed: true }
    const now = Date.now()
    if (selectedSession.direct_sale_start_time) {
      const startTime = new Date(selectedSession.direct_sale_start_time).getTime()
      if (now < startTime) {
        return {
          allowed: false,
          reason: 'NOT_STARTED',
          message: `Chưa đến thời gian cho phép bán vé trực tiếp cho suất diễn này (Mở bán: ${formatDateTime(selectedSession.direct_sale_start_time)})`,
          start: selectedSession.direct_sale_start_time,
          end: selectedSession.direct_sale_end_time,
        }
      }
    }
    if (selectedSession.direct_sale_end_time) {
      const endTime = new Date(selectedSession.direct_sale_end_time).getTime()
      if (now > endTime) {
        return {
          allowed: false,
          reason: 'ENDED',
          message: `Thời gian cho phép bán vé trực tiếp cho suất diễn này đã kết thúc (Đóng lúc: ${formatDateTime(selectedSession.direct_sale_end_time)})`,
          start: selectedSession.direct_sale_start_time,
          end: selectedSession.direct_sale_end_time,
        }
      }
    }
    if (selectedSession.direct_sale_start_time || selectedSession.direct_sale_end_time) {
      return {
        allowed: true,
        reason: 'ACTIVE',
        message: 'Đang trong khung giờ cho phép bán vé trực tiếp',
        start: selectedSession.direct_sale_start_time,
        end: selectedSession.direct_sale_end_time,
      }
    }
    return { allowed: true, reason: 'DEFAULT' }
  }, [selectedSession])

  const canReview = selectedEvent && directSaleStatus.allowed && buyer.name.trim().length >= 2 && phoneIsValid && emailIsValid && selectedItems.length > 0
  const canSubmit = canReview && cashIsEnough

  function updateQuantity(ticketType, nextValue) {
    const available = Math.max(0, Number(ticketType.available_quantity ?? ticketType.quantity ?? 0))
    const perOrder = Math.max(1, Number(ticketType.max_per_order || 20))
    const next = Math.max(0, Math.min(available, perOrder, 20, Number(nextValue || 0)))
    setQuantities((current) => ({ ...current, [ticketType.id]: next }))
  }

  function resetForm() {
    setSelectedEventId('')
    setSelectedSessionId('')
    setSelectedSeatIds([])
    setBuyer({ name: '', phone: '', email: '', note: '' })
    setPaymentMethod('cash')
    setCashReceived('')
    setQuantities({})
    setResult(null)
    setShowDetail(false)
    setIsReviewing(false)
    setStandingTicketType(null)
    createMutation.reset()
  }

  function submitBooking() {
    if (!canSubmit || createMutation.isPending) return
    createMutation.mutate({
      event_id: selectedEvent.id,
      buyer_name: buyer.name.trim(),
      buyer_phone: buyer.phone.trim(),
      buyer_email: buyerEmail,
      internal_note: buyer.note.trim() || null,
      payment_method: paymentMethod,
      items: selectedItems.map((item) => ({
        ticket_type_id: item.ticketType.id,
        quantity: item.quantity,
        session_seat_ids: item.sessionSeatIds || [],
      })),
    })
  }

  return (
    <StaffPage
      className="direct-booking-page"
      title={isReviewing ? null : 'Đặt vé Trực tiếp'}
      action={null}
    >
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 0; }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
          }
          body * { visibility: hidden !important; }
          .direct-booking-print, .direct-booking-print * { visibility: visible !important; }
          .direct-booking-print {
            position: absolute !important;
            inset: 0 auto auto 0 !important;
            width: 100% !important;
            box-sizing: border-box !important;
            padding: 10mm !important;
            background: white !important;
          }
          .direct-booking-ticket {
            break-inside: avoid !important;
            border: 1.5px solid #000 !important;
            background: #fff !important;
            color: #000 !important;
            box-shadow: none !important;
            -webkit-print-color-adjust: economy !important;
            print-color-adjust: economy !important;
          }
          .direct-booking-ticket .ticket-print-header {
            border-bottom: 1px solid #000 !important;
            background: #fff !important;
          }
          .direct-booking-ticket .ticket-print-logo {
            filter: grayscale(1) brightness(0) !important;
          }
          .direct-booking-ticket .ticket-print-status,
          .direct-booking-ticket .ticket-print-type {
            border: 1px solid #000 !important;
            background: #fff !important;
            color: #000 !important;
          }
          .direct-booking-ticket .ticket-print-banner,
          .direct-booking-ticket .ticket-print-gradient {
            display: none !important;
          }
          .direct-booking-ticket .ticket-print-hero {
            min-height: 0 !important;
            background: #fff !important;
          }
          .direct-booking-ticket .ticket-print-hero-content {
            min-height: 0 !important;
            padding: 16px 20px !important;
          }
          .direct-booking-ticket .ticket-print-title,
          .direct-booking-ticket .ticket-print-code,
          .direct-booking-ticket .ticket-print-details,
          .direct-booking-ticket .ticket-print-details * {
            color: #000 !important;
          }
          .direct-booking-ticket .ticket-print-separator {
            border-color: #000 !important;
          }
          .direct-booking-ticket .ticket-print-qr {
            border: 1px solid #000 !important;
            box-shadow: none !important;
          }
          .no-print { display: none !important; }
        }
      `}</style>

      {displayResult ? (
        <BookingResult
          result={displayResult}
          showDetail={showDetail}
          setShowDetail={setShowDetail}
          resetForm={resetForm}
          onRefresh={() => activeStatusQuery.refetch()}
          refreshing={activeStatusQuery.isFetching}
        />
      ) : isReviewing ? (
        <BookingReview
          buyer={buyer}
          selectedEvent={selectedEvent}
          selectedSession={selectedSession}
          selectedItems={selectedItems}
          totalQuantity={totalQuantity}
          totalAmount={totalAmount}
          paymentMethod={paymentMethod}
          setPaymentMethod={setPaymentMethod}
          cashReceived={cashReceived}
          setCashReceived={setCashReceived}
          cashReceivedAmount={cashReceivedAmount}
          cashChange={cashChange}
          cashIsEnough={cashIsEnough}
          canSubmit={canSubmit}
          createMutation={createMutation}
          onBack={() => {
            setIsReviewing(false)
            createMutation.reset()
          }}
          onConfirm={submitBooking}
        />
      ) : (
        <div className="mx-auto grid max-w-[1280px] gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,0.9fr)]">
          <div className="space-y-5">
            <StaffPanel className="border-sky-900/45 bg-[linear-gradient(145deg,rgba(8,20,44,0.88),rgba(10,24,53,0.72))] p-5 sm:p-6">
              <SectionTitle step="1" title="Chọn sự kiện đang mở bán" />
              <div className="mt-5">
                <div className="relative w-full">
                  <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-white/60" />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Tìm sự kiện"
                    className="h-11 w-full rounded-full border border-sky-900/60 bg-[#0d172e] pl-10 pr-4 text-sm font-normal text-white outline-none transition focus:border-[#C99A47] placeholder:text-white/50"
                  />
                </div>
              </div>
              {eventsQuery.isLoading && (
                <div className="mt-5 flex items-center gap-2 text-sm text-subtle">
                  <Loader2 className="size-4 animate-spin" />
                  Đang tải sự kiện...
                </div>
              )}
              {eventsQuery.isError && (
                <p className="mt-5 rounded-md border border-error/30 bg-error/10 px-4 py-3 text-sm font-semibold text-error">
                  Không thể tải danh sách sự kiện đang mở bán.
                </p>
              )}
              {!eventsQuery.isLoading && !eventsQuery.isError && filteredEvents.length === 0 && (
                <p className="mt-5 rounded-md border border-border-soft/40 bg-panel-soft px-4 py-3 text-sm text-subtle">
                  Chưa có sự kiện phù hợp hoặc sự kiện hiện không còn vé.
                </p>
              )}
              <div className="mt-4 grid gap-3">
                {filteredEvents.map((event) => {
                  const active = event.id === selectedEventId
                  const image = event.banner_url || event.thumbnail_url
                  return (
                    <button
                      key={event.id}
                      type="button"
                      onClick={() => {
                        setSelectedEventId(event.id)
                        setSelectedSessionId(event.sessions?.[0]?.id || '')
                        setSelectedSeatIds([])
                        setQuantities({})
                        setStandingTicketType(null)
                      }}
                      className={`flex min-h-40 items-stretch gap-4 overflow-hidden rounded-lg border p-2 text-left transition sm:gap-5 sm:p-3 ${active ? 'border-[#C99A47] bg-[#C99A47]/[0.08] shadow-[0_0_12px_rgba(201,154,71,0.25)]' : 'border-sky-900/50 bg-sky-950/25 hover:border-[#C99A47]/70'
                        }`}
                    >
                      <div className="h-32 w-40 shrink-0 overflow-hidden rounded-md bg-surface sm:h-36 sm:w-56">
                        {image ? <img src={image} alt="" className="h-full w-full object-cover" /> : <div className="h-full w-full bg-sky-950" />}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col justify-center py-2 pr-2">
                        <h3 className="line-clamp-2 break-words font-display text-lg font-black leading-6 text-content">{getAutoLocale() === 'en-US' ? (translatePhrase(event.title, 'en') || event.title) : event.title}</h3>
                        <p className="mt-3 flex items-center gap-2 text-xs text-subtle"><CalendarDays className="size-3.5" />{formatDateTime(event.start_time)}</p>
                        <p className="mt-2 flex items-center gap-2 text-xs text-subtle"><MapPin className="size-3.5 shrink-0" /><span className="truncate">{venueLine(event.venue || event.sessions?.[0]?.venue)}</span></p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Badge tone="green">Đang mở bán</Badge>
                          <Badge tone="orange">{event.ticket_types.length} loại vé</Badge>
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </StaffPanel>

            <StaffPanel className="border-sky-900/45 bg-[linear-gradient(145deg,rgba(8,20,44,0.88),rgba(10,24,53,0.72))] p-5 sm:p-6">
              <SectionTitle step="2" title="Thông tin khách hàng" />
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <Input label="Họ và tên" value={buyer.name} onChange={(value) => setBuyer((current) => ({ ...current, name: value }))} required hint="Nhập họ và tên" />
                <Input label="Số điện thoại" value={buyer.phone} onChange={(value) => setBuyer((current) => ({ ...current, phone: value }))} required hint="Nhập số điện thoại" error={phoneError} />
                <Input
                  label="Email nhận vé"
                  value={buyer.email}
                  onChange={(value) => setBuyer((current) => ({ ...current, email: value }))}
                  type="email"
                  required
                  hint="Nhập email"
                  error={emailError}
                />
                <Input label="Ghi chú" value={buyer.note} onChange={(value) => setBuyer((current) => ({ ...current, note: value }))} hint="Nhập ghi chú nếu có" />
              </div>
              <p className="mt-4 text-xs text-subtle">Thông tin này sẽ được gửi về hóa đơn cho khách hàng.</p>
            </StaffPanel>

            <StaffPanel className="border-sky-900/45 bg-[linear-gradient(145deg,rgba(8,20,44,0.88),rgba(10,24,53,0.72))] p-5 sm:p-6">
              <SectionTitle step="3" title="Chọn loại vé và số lượng" />
              {!selectedEvent ? (
                <p className="mt-4 text-sm text-subtle">Chọn sự kiện trước để xem loại vé còn bán.</p>
              ) : (
                <div className="mt-4 space-y-3">
                  {selectedEvent.sessions?.length > 1 && (
                    <label className="block">
                      <span className="text-xs font-bold uppercase tracking-wide text-white">Suất diễn</span>
                      <select
                        value={selectedSession?.id || ''}
                        onChange={(event) => {
                          setSelectedSessionId(event.target.value)
                          setSelectedSeatIds([])
                          setQuantities({})
                          setStandingTicketType(null)
                        }}
                        className="mt-2 h-11 w-full rounded-md border border-border-soft/50 bg-panel-soft px-3 text-sm font-bold text-content outline-none focus:border-primary"
                      >
                        {selectedEvent.sessions.map((session) => {
                          let label = session.session_name || formatDateTime(session.start_time)
                          if (session.direct_sale_start_time) {
                            const now = Date.now()
                            const isFuture = new Date(session.direct_sale_start_time).getTime() > now
                            const isPast = session.direct_sale_end_time && new Date(session.direct_sale_end_time).getTime() < now
                            if (isFuture) label += ' (Chưa mở bán trực tiếp)'
                            else if (isPast) label += ' (Đã hết giờ bán trực tiếp)'
                          }
                          return (
                            <option key={session.id} value={session.id}>
                              {label}
                            </option>
                          )
                        })}
                      </select>
                    </label>
                  )}

                  {!directSaleStatus.allowed ? (
                    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-amber-200 space-y-2">
                      <div className="flex items-center gap-2.5 font-bold text-amber-300 text-sm">
                        <Info className="size-5 shrink-0 text-amber-400" />
                        <span>{directSaleStatus.message}</span>
                      </div>
                      <p className="text-xs text-amber-100/80 leading-relaxed pl-7">
                        Ban tổ chức đã thiết lập giới hạn thời gian cho phép bán vé trực tiếp cho suất diễn này. Nhân sự (Staff) chỉ được phép xuất vé khi đến đúng khung giờ quy định.
                      </p>
                    </div>
                  ) : (
                    <>
                      {directSaleStatus.reason === 'ACTIVE' && (
                        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
                          <ShieldCheck className="size-4 shrink-0 text-emerald-400" />
                          <span>{directSaleStatus.message}</span>
                        </div>
                      )}

                      {hasInteractiveSeatMap && (
                        <div className="rounded-lg border border-sky-900/50 bg-sky-950/20 p-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <h3 className="font-bold text-content">Sơ đồ chọn vé</h3>
                              <p className="mt-1 text-sm text-subtle">Bấm vào ghế hoặc khu vực đứng để chọn vé cho khách.</p>
                            </div>
                            <Badge tone="blue">Đã chọn {selectedSeatIds.length} ghế</Badge>
                          </div>
                          {seatsQuery.isLoading && (
                            <div className="mt-4 flex items-center gap-2 text-sm text-subtle">
                              <Loader2 className="size-4 animate-spin" />
                              Đang tải sơ đồ ghế...
                            </div>
                          )}
                          {seatsQuery.isError && (
                            <p className="mt-4 rounded-md border border-error/30 bg-error/10 px-4 py-3 text-sm font-semibold text-error">
                              Không thể tải sơ đồ ghế.
                            </p>
                          )}
                          <div className="mt-4 overflow-auto rounded-lg border border-sky-900/50 bg-slate-950/25 p-4">
                            <SeatMapCanvas
                              seats={seatsQuery.data?.seats || []}
                              ticketTypes={currentTicketTypes}
                              selectedSeatIds={selectedSeatIds}
                              seatMap={seatsQuery.data?.seat_map}
                              onSelectStandingArea={(area, index) => {
                                const ticketType = unseatedTicketTypes.find(
                                  (type) => type.name?.trim().toLowerCase() === area.name?.trim().toLowerCase(),
                                ) || unseatedTicketTypes[index]
                                if (ticketType) {
                                  setStandingTicketType(ticketType)
                                  setStandingArea(area)
                                }
                              }}
                              onToggleSeat={(seat) => {
                                setSelectedSeatIds((current) =>
                                  current.includes(seat)
                                    ? current.filter((item) => item !== seat)
                                    : [...current, seat],
                                )
                              }}
                            />
                          </div>
                        </div>
                      )}

                  {currentTicketTypes.map((ticketType) => (
                    <div key={ticketType.id} className={`grid gap-3 rounded-lg border p-4 transition md:grid-cols-[minmax(0,1fr)_160px] md:items-center ${selectedItems.some((item) => item.ticketType.id === ticketType.id)
                      ? 'border-[#C99A47] bg-[#C99A47]/[0.08]'
                      : 'border-sky-900/50 bg-sky-950/25 hover:border-[#C99A47]/60'
                      }`}>
                      <div className="flex items-start gap-3">
                        <span className={`mt-1 grid size-5 shrink-0 place-items-center rounded-full border ${selectedItems.some((item) => item.ticketType.id === ticketType.id) ? 'border-[#C99A47] bg-[#C99A47]/20 text-[#E6C17A]' : 'border-slate-500 text-transparent'
                          }`}><span className="size-2 rounded-full bg-[#C99A47]" /></span>
                        <div>
                          <h3 className="font-bold text-content">{ticketType.name}</h3>
                          <p className="mt-1 text-sm text-subtle">
                            {formatPrice(ticketType.price)} · {ticketType.is_seated ? 'chọn ghế' : 'vé tự do'} · còn {ticketType.available_quantity} vé
                          </p>
                        </div>
                      </div>
                      {ticketType.is_seated ? (
                        <span className="rounded-lg border border-[#C99A47]/40 bg-[#C99A47]/15 px-3 py-2 text-center text-sm font-bold text-[#E6C17A]">
                          {selectedItems.find((item) => item.ticketType.id === ticketType.id)?.quantity || 0} ghế
                        </span>
                      ) : (
                        <div className="flex h-10 items-center justify-end gap-3">
                          <button
                            type="button"
                            disabled={Number(quantities[ticketType.id] || 0) <= 0}
                            onClick={() => updateQuantity(ticketType, Number(quantities[ticketType.id] || 0) - 1)}
                            className="grid size-9 place-items-center rounded-full border border-sky-700/80 bg-sky-950/60 text-white transition hover:border-[#C99A47] hover:bg-sky-900/60 disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                            aria-label="Giảm vé"
                          >
                            <Minus className="size-4" />
                          </button>
                          <span className="min-w-6 text-center text-base font-bold text-white">
                            {quantities[ticketType.id] || 0}
                          </span>
                          <button
                            type="button"
                            disabled={Number(quantities[ticketType.id] || 0) >= Math.min(Number(ticketType.available_quantity ?? 99999), Number(ticketType.max_per_order || 20), 20)}
                            onClick={() => updateQuantity(ticketType, Number(quantities[ticketType.id] || 0) + 1)}
                            className="grid size-9 place-items-center rounded-full border border-sky-700/80 bg-sky-950/60 text-white transition hover:border-[#C99A47] hover:bg-sky-900/60 disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                            aria-label="Tăng vé"
                          >
                            <Plus className="size-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                    </>
                  )}

                </div>
              )}
            </StaffPanel>
          </div>

          <aside className="xl:sticky xl:top-24 xl:self-start">
            <StaffPanel className="border-sky-900/45 bg-[linear-gradient(145deg,rgba(8,20,44,0.92),rgba(10,24,53,0.78))] p-5 sm:p-6">
              <SectionTitle step="4" title="Tóm tắt đơn đặt vé" />
              <div className="mt-6 space-y-5 text-sm">
                <div>
                  <p className="text-sm font-bold text-white">Sự kiện</p>
                  <p className="mt-2.5 font-extrabold leading-6 text-content">{selectedEvent?.title || 'Chưa chọn sự kiện'}</p>
                </div>
                <div>
                  <p className="text-sm font-bold text-white">Thời gian</p>
                  <p className="mt-2.5 font-semibold text-content">{selectedSession ? formatDateTime(selectedSession.start_time) : 'Chưa chọn suất diễn'}</p>
                </div>
                <div>
                  <p className="text-sm font-bold text-white">Khu vực</p>
                  <p className="mt-2.5 font-semibold text-content">{selectedItems[0]?.ticketType?.name || 'Chưa chọn loại vé'}</p>
                </div>
              </div>

              <div className="my-6 border-t border-sky-900/50" />
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-display text-lg font-extrabold text-content">Chi tiết vé</h3>
                <span className="rounded-lg border border-[#C99A47]/30 bg-[#C99A47]/15 px-2.5 py-1 text-xs font-bold text-[#E6C17A]">{totalQuantity} vé</span>
              </div>
              <div className="mt-4 space-y-3">
                {selectedItems.length === 0 ? <p className="text-sm text-subtle">Chưa chọn vé</p> : selectedItems.map((item) => (
                  <div key={item.ticketType.id} className="flex items-start justify-between gap-3 text-sm">
                    <span className="text-subtle">{item.ticketType.name}</span>
                    <span className="text-right font-semibold text-content">{item.quantity} x {formatPrice(item.ticketType.price)}</span>
                  </div>
                ))}
              </div>

              <div className="my-6 border-t border-sky-900/50" />
              <div className="flex items-center justify-between gap-3">
                <span className="font-extrabold text-white text-base">Tổng tiền</span>
                <span className="font-display text-2xl font-black text-[#C99A47]">{hasSelectedItems ? formatPrice(totalAmount) : '0 đ'}</span>
              </div>
              {isFreeSelection && <span className="mt-3 ml-auto block w-fit rounded-lg border border-[#C99A47]/40 bg-[#C99A47]/15 px-3 py-1 text-xs font-bold text-[#E6C17A]">Miễn phí</span>}

              <p className="mt-6 flex gap-2 rounded-lg border border-[#C99A47]/30 bg-[#C99A47]/10 px-3 py-3 text-xs leading-5 text-[#F5EBDD]">
                <Info className="mt-0.5 size-4 shrink-0 text-[#E6C17A]" />
                {isFreeSelection ? 'Vé miễn phí sẽ được gửi qua email cho khách hàng sau khi xác nhận.' : 'Chưa thu tiền và chưa xuất vé. Hãy kiểm tra lại trước khi tiếp tục.'}
              </p>
              <button
                type="button"
                onClick={() => setIsReviewing(true)}
                disabled={!canReview}
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-5 py-4 text-base font-black tracking-wide text-[#0D1B2A] shadow-lg shadow-[#C99A47]/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                Xác nhận và xem lại vé
              </button>
            </StaffPanel>
          </aside>
        </div>
      )}
      {standingTicketType && (
        <StandingQuantityModal
          ticketType={standingTicketType}
          standingArea={standingArea}
          matchingAreas={standingAreas.filter(
            (a) => a?.name?.trim().toLowerCase() === standingTicketType.name?.trim().toLowerCase(),
          )}
          quantity={Number(quantities[standingTicketType.id] || 0)}
          onDecrease={() => updateQuantity(standingTicketType, Number(quantities[standingTicketType.id] || 0) - 1)}
          onIncrease={() => updateQuantity(standingTicketType, Number(quantities[standingTicketType.id] || 0) + 1)}
          onClose={() => {
            setStandingTicketType(null)
            setStandingArea(null)
          }}
        />
      )}
    </StaffPage>
  )
}

function BookingReview({
  buyer,
  selectedEvent,
  selectedSession,
  selectedItems,
  totalQuantity,
  totalAmount,
  paymentMethod,
  setPaymentMethod,
  cashReceived,
  setCashReceived,
  cashReceivedAmount,
  cashChange,
  cashIsEnough,
  canSubmit,
  createMutation,
  onBack,
  onConfirm,
}) {
  const isFree = selectedItems.length > 0 && totalAmount === 0
  const cashSuggestions = useMemo(() => getCashSuggestions(totalAmount), [totalAmount])
  const confirmLabel = paymentMethod === 'bank_transfer'
    ? 'Tạo mã thanh toán'
    : isFree
      ? 'Xác nhận xuất vé'
      : 'Xác nhận đã thanh toán và xuất vé'

  return (
    <div className="mx-auto max-w-[1280px]">
      <button
        type="button"
        onClick={onBack}
        disabled={createMutation.isPending}
        className="no-print inline-flex items-center gap-2 text-sm font-semibold text-subtle transition hover:text-content disabled:opacity-50"
      >
        <ArrowLeft className="size-4" />
        Quay lại chỉnh sửa
      </button>

      <div className="mt-5">
        <h2 className="font-display text-3xl font-black tracking-tight text-content">Xem lại vé đã chọn</h2>
      </div>

      <div className="mt-7 grid items-start gap-7 xl:grid-cols-[minmax(0,1.65fr)_minmax(360px,1fr)]">
        <section className="overflow-hidden rounded-2xl border border-sky-900/45 bg-[linear-gradient(145deg,rgba(8,20,44,0.88),rgba(10,24,53,0.72))] shadow-[0_18px_55px_rgba(0,0,0,0.24)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-900/40 px-5 py-5 sm:px-7">
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-extrabold uppercase tracking-wide text-emerald-400">
              Đơn tạm · Chưa thanh toán
            </span>
            <span className="rounded-full border border-orange-400/35 bg-orange-400/10 px-3 py-1 text-xs font-extrabold uppercase text-orange-400">
              {totalQuantity} vé
            </span>
          </div>

          <div className="border-b border-sky-900/40 px-5 py-6 sm:px-7">
            <h3 className="font-display text-xl font-extrabold text-content">Thông tin khách hàng</h3>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <ReviewInfoCard icon={UserRound} label="Khách hàng" value={buyer.name} />
              <ReviewInfoCard icon={Mail} label="Email nhận vé" value={buyer.email} />
              <ReviewInfoCard icon={Phone} label="Số điện thoại" value={buyer.phone} />
              <ReviewInfoCard icon={CalendarDays} label="Sự kiện" value={selectedEvent?.title} />
            </div>
          </div>

          <div className="px-5 py-6 sm:px-7">
            <h3 className="font-display text-xl font-extrabold text-content">Thông tin vé</h3>
            <div className="mt-4 overflow-hidden rounded-xl border border-sky-900/45 bg-sky-950/25">
              <ReviewTicketRow label="Suất diễn" value={selectedSession?.session_name || formatDateTime(selectedSession?.start_time)} />
              {selectedItems.map((item) => (
                <ReviewTicketRow
                  key={item.ticketType.id}
                  label="Loại vé"
                  value={`${item.quantity} x ${item.ticketType.name}`}
                />
              ))}
              <div className="flex items-center justify-between gap-4 bg-sky-900/20 px-4 py-4 text-sm sm:px-5">
                <span className="font-extrabold text-white">Tổng tạm tính</span>
                <div className="flex items-center gap-3">
                  <span className="text-xl font-black text-[#C99A47]">{isFree ? '0 đ' : formatPrice(totalAmount)}</span>
                  {isFree && (
                    <span className="rounded-full border border-emerald-400/25 bg-emerald-400/15 px-3 py-1 text-xs font-bold text-emerald-300">
                      Miễn phí
                    </span>
                  )}
                </div>
              </div>
            </div>

            {buyer.note ? (
              <div className="mt-4 rounded-xl border border-sky-900/40 bg-sky-950/20 px-4 py-3 text-sm">
                <p className="text-xs font-bold uppercase tracking-wide text-subtle">Ghi chú nội bộ</p>
                <p className="mt-1 whitespace-pre-wrap text-content">{buyer.note}</p>
              </div>
            ) : null}

            {isFree && (
              <div className="mt-5 flex gap-3 rounded-xl border border-[#C99A47]/35 bg-[#C99A47]/10 px-4 py-4 text-sm text-[#F5EBDD]">
                <Info className="mt-0.5 size-5 shrink-0 text-[#E6C17A]" />
                <p>Vé miễn phí không cần thanh toán. Vui lòng kiểm tra thông tin trước khi xác nhận xuất vé.</p>
              </div>
            )}
          </div>
        </section>

        <aside className="xl:sticky xl:top-24">
          <div className="rounded-2xl bg-gradient-to-br from-[#C99A47] via-[#E6C17A]/50 to-[#C99A47]/20 p-px shadow-[0_16px_50px_rgba(201,154,71,0.18)]">
            <section className="rounded-[15px] bg-[linear-gradient(145deg,rgba(7,18,40,0.98),rgba(9,27,57,0.98))] p-5 sm:p-6">
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] font-black text-[#0D1B2A] shadow-md shadow-[#C99A47]/30">5</span>
                <h3 className="font-display text-2xl font-black text-content">Xác nhận xuất vé</h3>
              </div>

              <div className="mt-6 space-y-3">
                <ConfirmStep
                  icon={CircleCheck}
                  tone="green"
                  title="Kiểm tra thông tin"
                  description="Đảm bảo thông tin khách hàng và vé chính xác."
                  marker={<CircleCheck className="size-6 text-emerald-400" />}
                />
                <ConfirmStep
                  icon={UsersRound}
                  tone="gold"
                  title="Xác nhận xuất vé"
                  description="Vé sẽ được xuất và gửi đến email của khách."
                  marker="2"
                />
              </div>

              {isFree ? (
                <div className="mt-6 flex gap-3 rounded-xl border border-orange-400/20 bg-orange-400/[0.08] px-4 py-4">
                  <Gift className="mt-0.5 size-6 shrink-0 text-orange-400" />
                  <div>
                    <p className="font-extrabold text-content">Vé miễn phí</p>
                    <p className="mt-1 text-sm leading-6 text-subtle">Vé không mất phí. Sau khi xác nhận, vé sẽ được gửi qua email cho khách hàng.</p>
                  </div>
                </div>
              ) : (
                <div className="mt-6">
                  <p className="text-xs font-bold uppercase tracking-wider text-white">Phương thức thanh toán</p>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    {PAYMENT_METHODS.map((method) => {
                      const active = paymentMethod === method.value
                      return (
                        <button
                          key={method.value}
                          type="button"
                          disabled={createMutation.isPending}
                          onClick={() => {
                            setPaymentMethod(method.value)
                            createMutation.reset()
                          }}
                          className={`cursor-pointer rounded-full border px-4 py-2.5 text-xs sm:text-sm font-black tracking-wide transition ${active
                              ? 'border-[#C99A47] bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30'
                              : 'border-sky-900/60 bg-sky-950/40 text-slate-300 hover:border-[#C99A47]/60 hover:text-white'
                            }`}
                        >
                          {method.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {!isFree && paymentMethod === 'cash' && (
                <div className="mt-5 rounded-xl border border-sky-900/50 bg-sky-950/30 p-4">
                  <label className="block">
                    <span className="text-xs font-bold uppercase tracking-wide text-white">Số tiền khách đưa</span>
                    <div className="relative mt-2">
                      <input
                        inputMode="numeric"
                        value={cashReceived}
                        onChange={(event) => setCashReceived(formatMoneyInput(event.target.value))}
                        placeholder="Nhập số tiền"
                        className="h-11 w-full rounded-full border border-[#C99A47]/40 bg-slate-950/35 pl-4 pr-14 text-right text-sm font-extrabold text-white outline-none transition placeholder:text-slate-500 focus:border-[#C99A47]"
                      />
                      <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xs font-black tracking-wider text-[#C99A47]">
                        VNĐ
                      </span>
                    </div>
                  </label>
                  {cashSuggestions.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {cashSuggestions.map((amount) => {
                        const isSelected = cashReceivedAmount === amount
                        return (
                          <button
                            key={amount}
                            type="button"
                            onClick={() => setCashReceived(formatMoneyInput(amount))}
                            className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${isSelected
                                ? 'border-[#C99A47] bg-[#C99A47]/20 text-[#E6C17A] font-black shadow-[0_0_10px_rgba(201,154,71,0.2)]'
                                : 'border-[#C99A47]/40 bg-transparent text-slate-200 hover:border-[#C99A47] hover:bg-[#C99A47]/10 hover:text-white'
                              }`}
                          >
                            {formatAmount(amount)}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  <div className="mt-4 space-y-2 text-sm">
                    <SummaryLine label="Khách đưa" value={formatAmount(cashReceivedAmount)} />
                    <SummaryLine label="Tiền thối" value={formatAmount(cashChange)} strong />
                  </div>
                  {!cashIsEnough && <p className="mt-3 text-sm font-semibold text-warning">Số tiền khách đưa chưa đủ để thanh toán.</p>}
                </div>
              )}

              {!isFree && paymentMethod !== 'cash' && (
                <div className="mt-5 rounded-xl border border-sky-900/45 bg-sky-950/25 px-4 py-3 text-sm leading-6 text-subtle">
                  {paymentMethod === 'bank_transfer'
                    ? 'Tạo mã để khách chuyển khoản. Vé chỉ được xuất sau khi PayOS xác nhận thanh toán.'
                    : 'Chỉ xác nhận xuất vé sau khi khách đã thanh toán bằng thẻ.'}
                </div>
              )}

              {createMutation.isError && (
                <p className="mt-4 rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-semibold text-error">
                  {createMutation.error?.response?.data?.message || 'Không thể tạo đơn đặt vé trực tiếp.'}
                </p>
              )}

              <button
                type="button"
                onClick={onConfirm}
                disabled={!canSubmit || createMutation.isPending}
                className="mt-6 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-5 py-4 text-base font-black tracking-wide text-[#0D1B2A] shadow-lg shadow-[#C99A47]/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {createMutation.isPending && <Loader2 className="size-5 animate-spin" />}
                {confirmLabel}
              </button>

              <p className="mt-5 flex items-center justify-center gap-2 text-xs text-subtle">
                <ShieldCheck className="size-4" />
                Thông tin được bảo mật tuyệt đối
              </p>
            </section>
          </div>
        </aside>
      </div>
    </div>
  )
}

function ReviewInfoCard({ icon: Icon, label, value }) {
  return (
    <div className="flex min-h-24 items-center gap-4 rounded-xl border border-sky-900/45 bg-[linear-gradient(135deg,rgba(20,40,78,0.66),rgba(16,35,68,0.42))] px-4 py-4">
      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-[#C99A47]/15 text-[#E6C17A] border border-[#C99A47]/30 shadow-sm shadow-[#C99A47]/10">
        <Icon className="size-5" />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] font-extrabold uppercase tracking-wide text-subtle">{label}</p>
        <p className="mt-1 break-words text-sm font-bold leading-5 text-content">{value || 'Chưa cập nhật'}</p>
      </div>
    </div>
  )
}

function ReviewTicketRow({ label, value }) {
  return (
    <div className="flex items-start justify-between gap-5 border-b border-sky-900/40 px-4 py-3.5 text-sm last:border-0 sm:px-5">
      <span className="text-subtle">{label}</span>
      <span className="max-w-[70%] text-right font-semibold text-content">{value}</span>
    </div>
  )
}

function ConfirmStep({ icon: Icon, tone, title, description, marker }) {
  const isGreen = tone === 'green'
  return (
    <div className={`flex items-center gap-3 rounded-xl border px-3 py-3.5 ${isGreen ? 'border-emerald-500/25 bg-emerald-500/[0.07]' : 'border-[#C99A47]/30 bg-[#C99A47]/[0.05]'
      }`}>
      <span className={`grid size-11 shrink-0 place-items-center rounded-full ${isGreen ? 'bg-emerald-500/25 text-emerald-300' : 'bg-[#C99A47]/15 text-[#E6C17A] border border-[#C99A47]/30'
        }`}>
        <Icon className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-extrabold text-content">{title}</p>
        <p className="mt-0.5 text-xs leading-5 text-subtle">{description}</p>
      </div>
      {typeof marker === 'string' ? (
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-xs font-black text-[#0D1B2A] shadow-sm shadow-[#C99A47]/30">{marker}</span>
      ) : marker}
    </div>
  )
}

function BookingResult({ result, showDetail, setShowDetail, resetForm, onRefresh, refreshing }) {
  const quantity = result.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
  const isPendingPayos = result.order.status === 'PENDING'
  const canPrint = result.order.status === 'PAID' && result.tickets.length > 0
  return (
    <div className="space-y-5">
      <StaffPanel className="no-print">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={isPendingPayos ? 'yellow' : 'green'}>{paymentStatusLabel(result.order.status)}</Badge>
              <Badge tone="blue">{BOOKING_SOURCE_LABELS[result.order.booking_source] || 'Nguồn đặt vé khác'}</Badge>
            </div>
            <h2 className="mt-3 font-display text-2xl font-extrabold text-content">{result.order.order_code}</h2>
            <p className="mt-1 text-sm font-medium text-white">
              {result.order.buyer_name} · {result.event.title}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => window.print()}
              disabled={!canPrint}
              className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-5 py-2.5 text-sm font-black text-[#0D1B2A] shadow-md shadow-[#C99A47]/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Printer className="size-4" />
              In vé
            </button>
            {isPendingPayos && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-full border border-sky-800 bg-sky-950/40 px-5 py-2.5 text-sm font-bold text-white transition hover:border-[#C99A47] hover:text-[#C99A47]"
              >
                <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
                Kiểm tra PayOS
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowDetail((current) => !current)}
              className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-full border border-sky-800 bg-sky-950/40 px-5 py-2.5 text-sm font-bold text-white transition hover:border-[#C99A47] hover:text-[#C99A47]"
            >
              <ReceiptText className="size-4" />
              Xem chi tiết đơn đặt vé
            </button>
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-full border border-sky-800 bg-sky-950/40 px-5 py-2.5 text-sm font-bold text-white transition hover:border-[#C99A47] hover:text-[#C99A47]"
            >
              <RotateCcw className="size-4" />
              Tạo đơn đặt vé mới
            </button>
          </div>
        </div>
        {showDetail && (
          <div className="mt-5 grid gap-3 text-sm md:grid-cols-2 xl:grid-cols-4">
            <SummaryBox label="Tên khách hàng" value={result.order.buyer_name} />
            <SummaryBox label="Loại vé" value={result.items.map((item) => item.ticket_type_name).join(', ')} />
            <SummaryBox label="Số lượng" value={`${quantity} vé`} />
            <SummaryBox label="Tổng tiền" value={formatPrice(result.order.total_amount)} />
          </div>
        )}
      </StaffPanel>

      {isPendingPayos && (
        <StaffPanel className="no-print">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px] lg:items-center">
            <div>
              <h3 className="font-display text-xl font-extrabold text-content">Chờ thanh toán PayOS</h3>
              <p className="mt-2 text-sm text-subtle">
                Vé sẽ chỉ được sinh sau khi PayOS xác nhận giao dịch thành công.
              </p>
              <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
                <SummaryLine label="Mã đơn đặt vé" value={result.order.order_code} />
                <SummaryLine label="Số tiền" value={formatPrice(result.payment.amount || result.order.total_amount)} strong />
                <SummaryLine label="Trạng thái" value={paymentStatusLabel(result.payment.status || result.order.status)} />
                <SummaryLine label="Khách hàng" value={result.order.buyer_name} />
              </div>
              {result.payment.checkout_url && (
                <a
                  href={result.payment.checkout_url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-5 inline-flex items-center justify-center gap-2 rounded-md bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-4 py-3 text-sm font-extrabold text-[#0D1B2A] shadow-sm hover:brightness-110"
                >
                  <ExternalLink className="size-4" />
                  Mở trang PayOS
                </a>
              )}
            </div>
            <div className="mx-auto w-fit rounded-lg bg-white p-4">
              {result.payment.qr_code ? (
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=12&data=${encodeURIComponent(result.payment.qr_code)}`}
                  alt="QR PayOS"
                  className="size-56"
                />
              ) : (
                <div className="grid size-56 place-items-center text-center text-sm font-semibold text-slate-500">
                  Đang chờ PayOS trả QR
                </div>
              )}
            </div>
          </div>
        </StaffPanel>
      )}

      {canPrint && <div className="direct-booking-print grid gap-5 xl:grid-cols-2">
        {result.tickets.map((ticket) => (
          <article key={ticket.id} className="direct-booking-ticket overflow-hidden rounded-xl border border-white/10 bg-[#101a33] text-white shadow-2xl shadow-slate-950/30">
            <div className="ticket-print-header flex items-center justify-between gap-4 border-b border-white/10 bg-[#0f172a] px-5 py-3">
              <img src={logoSrc} alt="EventHub" className="ticket-print-logo h-10 w-44 object-contain object-left" />
              <span className="ticket-print-status rounded-full bg-success/15 px-3 py-1 text-[11px] font-extrabold uppercase text-success">Hợp lệ</span>
            </div>
            <div className="ticket-print-hero relative min-h-40 overflow-hidden">
              {(ticket.event.banner_url || ticket.event.thumbnail_url) ? (
                <img src={ticket.event.banner_url || ticket.event.thumbnail_url} alt="" className="ticket-print-banner absolute inset-0 h-full w-full object-cover opacity-65" />
              ) : (
                <div className="ticket-print-banner absolute inset-0 bg-[#101a33]" />
              )}
              <div className="ticket-print-gradient absolute inset-0 bg-gradient-to-t from-[#101a33] via-[#101a33]/60 to-transparent" />
              <div className="ticket-print-hero-content relative flex min-h-40 flex-col justify-end p-5">
                <span className="ticket-print-type w-fit rounded-full bg-white/10 px-3 py-1 text-[11px] font-extrabold uppercase text-slate-200">{ticket.ticket_type.name}</span>
                <h3 className="ticket-print-title mt-3 line-clamp-2 font-display text-2xl font-black leading-tight text-white">{getAutoLocale() === 'en-US' ? (translatePhrase(ticket.event.title, 'en') || ticket.event.title) : ticket.event.title}</h3>
              </div>
            </div>
            <div className="space-y-5 p-5">
              <div className="ticket-print-details grid grid-cols-2 gap-4 text-sm">
                <PrintInfo label="Khách hàng" value={result.order.buyer_name} />
                <PrintInfo label="Email người mua" value={result.order.buyer_email} />
                <PrintInfo label="Loại vé" value={ticket.ticket_type.name} />
                <PrintInfo label="Ghế ngồi" value={ticket.seat?.label || 'Không có ghế cố định'} />
                <PrintInfo label="Thời gian" value={formatDateTime(ticket.session.start_time)} />
                <PrintInfo label="Mã đơn đặt vé" value={result.order.order_code} />
                <PrintInfo label="Địa điểm" value={venueLine(ticket.venue)} wide />
              </div>
              <div className="ticket-print-separator relative border-t border-dashed border-white/10 pt-5 text-center before:absolute before:-left-8 before:top-0 before:size-6 before:-translate-y-1/2 before:rounded-full before:bg-white after:absolute after:-right-8 after:top-0 after:size-6 after:-translate-y-1/2 after:rounded-full after:bg-white">
                <div className="ticket-print-qr mx-auto w-fit rounded-xl bg-white p-3 shadow-[0_0_38px_rgba(147,197,253,0.35)]">
                  <img src={qrImageSrc(ticket)} alt="Mã QR soát vé" className="size-40 rounded-md" />
                </div>
                <p className="ticket-print-code mt-4 font-mono text-sm font-black tracking-wide text-white">{ticket.ticket_code}</p>
              </div>
            </div>
          </article>
        ))}
      </div>}
    </div>
  )
}

function SectionTitle({ step, title }) {
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-8 place-items-center rounded-full bg-primary/15 text-sm font-extrabold text-primary">{step}</span>
      <h2 className="font-display text-lg font-extrabold text-content">{title}</h2>
    </div>
  )
}

function Input({ label, value, onChange, type = 'text', required = false, hint, error = '' }) {
  return (
    <label className="block">
      <span className="text-xs font-bold uppercase tracking-wide text-white">
        {label}{required && <span className="ml-1 font-black text-red-500">*</span>}
      </span>
      <input
        type={type}
        required={required}
        value={value}
        placeholder={hint || ''}
        onChange={(event) => onChange(event.target.value)}
        className={`mt-2 h-11 w-full rounded-lg border bg-sky-950/25 px-3 text-sm text-white outline-none transition placeholder:text-slate-400 focus:border-[#C99A47] ${error ? 'border-error/70' : 'border-sky-900/60'}`}
      />
      {error ? <span className="mt-2 block text-xs font-semibold text-error">{error}</span> : null}
    </label>
  )
}

function SummaryLine({ label, value, strong }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-subtle">{label}</span>
      <span className={`text-right ${strong ? 'font-extrabold text-primary' : 'font-bold text-content'}`}>{value}</span>
    </div>
  )
}

function SummaryBox({ label, value, icon: Icon }) {
  return (
    <div className="rounded-xl border border-sky-900/50 bg-sky-950/25 p-4">
      {Icon && <Icon className="size-4 text-primary" />}
      <p className="text-xs font-bold uppercase tracking-wide text-subtle">{label}</p>
      <p className="mt-1 line-clamp-2 font-bold text-white">{value}</p>
    </div>
  )
}

function PrintInfo({ label, value, wide }) {
  return (
    <div className={wide ? 'col-span-2' : ''}>
      <p className="text-[11px] font-bold uppercase tracking-wide text-subtle print:text-slate-500">{label}</p>
      <p className="mt-1 font-bold">{value || 'Không có'}</p>
    </div>
  )
}

function StandingQuantityModal({ ticketType, standingArea, matchingAreas = [], quantity, onDecrease, onIncrease, onClose }) {
  const availableQuantity = Math.max(0, Number(ticketType.available_quantity ?? ticketType.quantity ?? 0))
  const totalQuantity = Math.max(0, Number(ticketType.quantity ?? availableQuantity))
  const maxPerOrder = Math.max(1, Number(ticketType.max_per_order || 20))
  const maxSelectableQuantity = Math.min(availableQuantity, maxPerOrder, 20)
  const areaCapacity = Number(standingArea?.capacity || 0)
  const zoneCount = matchingAreas.length
  const rawDescription = String(ticketType.description || '').trim()
  const isDefaultStandingDesc =
    !rawDescription ||
    rawDescription === 'Khu vực đứng, không có ghế ngồi cố định.' ||
    rawDescription === 'Standing area, no assigned seats.'

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0b1329] p-6 text-white shadow-[0_24px_80px_rgba(0,0,0,0.9)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#E6C17A]">Khu vực đứng</p>
            <h3 className="mt-1 text-xl font-bold text-white">{ticketType.name}</h3>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer" aria-label="Đóng">
            <X className="size-5" />
          </button>
        </div>
        {!isDefaultStandingDesc && (
          <p className="mt-3 whitespace-pre-line text-sm leading-6 text-slate-300">{rawDescription}</p>
        )}
        {zoneCount > 1 ? (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">
              Sức chứa khu đang chọn: {areaCapacity} người ({zoneCount} khu cùng hạng {ticketType.name})
            </p>
            <p className="mt-1.5 text-sm font-bold text-success">
              Còn lại toàn {ticketType.name}: {availableQuantity}/{totalQuantity} vé
            </p>
          </>
        ) : (
          <>
            {areaCapacity > 0 && areaCapacity !== totalQuantity && (
              <p className="mt-3 text-xs font-medium text-slate-300">
                Sức chứa khu này: {areaCapacity} người
              </p>
            )}
            <p className={`${areaCapacity > 0 && areaCapacity !== totalQuantity ? 'mt-1.5' : 'mt-3'} text-sm font-bold text-success`}>
              Còn lại: {availableQuantity}/{totalQuantity} vé
            </p>
          </>
        )}
        <div className="mt-5 flex items-center justify-between gap-4">
          <p className="text-base font-bold text-white">{formatPrice(ticketType.price)} / vé</p>
          <div className="flex items-center justify-end gap-4">
            <button
              type="button"
              onClick={onDecrease}
              disabled={quantity <= 0}
              className="grid size-9 place-items-center rounded-full border border-white/20 text-white disabled:opacity-40 cursor-pointer"
            >
              <Minus className="size-4" />
            </button>
            <span className="min-w-8 text-center text-xl font-bold text-white">{quantity}</span>
            <button
              type="button"
              onClick={onIncrease}
              disabled={quantity >= maxSelectableQuantity}
              className="grid size-9 place-items-center rounded-full bg-white text-slate-950 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <Plus className="size-4" />
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-6 w-full rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] py-3 font-bold text-[#0D1B2A] shadow-lg shadow-[#C99A47]/30 transition hover:-translate-y-0.5 hover:brightness-110 cursor-pointer"
        >
          Xong
        </button>
      </div>
    </div>,
    document.body,
  )
}

// Legend: chú thích màu ghế — giống customer booking
function SeatLegend({ seats }) {
  const zones = useMemo(() => {
    const zoneMap = new Map()
    for (const seat of seats || []) {
      const color = seat.zone?.color || seat.seat_type?.color
      const name = seat.zone?.name || seat.seat_type?.name
      if (color && name && !zoneMap.has(name)) {
        zoneMap.set(name, color)
      }
    }
    return [...zoneMap.entries()]
  }, [seats])

  return (
    <div className="flex flex-wrap gap-4 text-xs font-semibold text-subtle">
      <span className="inline-flex items-center gap-2">
        <span className="size-3 rounded-sm border border-border-soft bg-panel-soft" />
        Còn trống
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="size-3 rounded-sm border border-orange-400 bg-orange-400" />
        Đang chọn
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="size-3 rounded-sm border border-slate-700 bg-slate-700" />
        Đã giữ/bán
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="size-3 rounded-sm border border-amber-500/60 bg-amber-950/70" />
        Tạm dừng bán
      </span>
      {zones.map(([name, color]) => (
        <span key={name} className="inline-flex items-center gap-2">
          <span className="size-3 rounded-sm border" style={{ borderColor: color, backgroundColor: `${color}40` }} />
          {name}
        </span>
      ))}
    </div>
  )
}

export function SeatMapCanvas({
  seats = [],
  ticketTypes = [],
  selectedSeatIds = [],
  onToggleSeat,
  onSelectStandingArea,
  seatMap,
  readOnly = false,
  centered = false,
}) {
  const viewportRef = useRef(null)
  const zoomSpacerRef = useRef(null)
  const zoomLayerRef = useRef(null)
  const zoomLabelRef = useRef(null)
  const zoomRef = useRef(1)
  const minimumZoomRef = useRef(1)
  const zoomCommitTimerRef = useRef(null)
  const scrollFrameRef = useRef(null)
  const [zoom, setZoom] = useState(1)
  const seatWidth = calcSeatWidth(seats)
  // Tính spacing thực tế trong xy layout để ghế không overlap và đủ chỗ hiện label
  const xSpacing = calcXSpacing(seats)
  // xyWidth = min(spacing - 2, seatWidth dựa trên label) để luôn hiện đủ chữ
  const xyWidth = xSpacing ? Math.min(xSpacing - 2, Math.max(seatWidth, xSpacing - 2)) : seatWidth
  const configuredLayout = buildConfiguredLayout(seats, seatMap)
  const xyLayout = configuredLayout || buildXYLayout(seats, xyWidth)
  const rows = buildRowColLayout(seats)
  const fallbackWidth = Math.max(
    360,
    ...rows.map(({ seats: rowSeats }) => 70 + rowSeats.length * (seatWidth + 6)),
  )
  const fallbackHeight = Math.max(240, 100 + rows.length * (SEAT_HEIGHT + 6))
  const contentWidth = xyLayout?.width || fallbackWidth
  const contentHeight = xyLayout?.height || fallbackHeight

  const rawCanvasBg = configuredLayout?.canvasBg || (typeof seatMap?.config === 'object' ? seatMap?.config?.canvasBg : '#0F172A')
  const canvasBg = (!rawCanvasBg || isLightColor(rawCanvasBg)) ? '#0F172A' : rawCanvasBg
  const isLightCanvas = isLightColor(canvasBg)

  function applyZoomToCanvas(nextZoom) {
    zoomRef.current = nextZoom
    if (zoomSpacerRef.current) {
      zoomSpacerRef.current.style.width = `${contentWidth * nextZoom}px`
      zoomSpacerRef.current.style.height = `${contentHeight * nextZoom}px`
    }
    if (zoomLayerRef.current) {
      zoomLayerRef.current.style.transform = `scale(${nextZoom})`
    }
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(nextZoom * 100)}%`
    }
  }

  function commitZoomAfterWheel() {
    if (zoomCommitTimerRef.current) window.clearTimeout(zoomCommitTimerRef.current)
    zoomCommitTimerRef.current = window.setTimeout(() => {
      setZoom(zoomRef.current)
      zoomCommitTimerRef.current = null
    }, 120)
  }

  function fitToViewport() {
    const viewport = viewportRef.current
    if (!viewport || !contentWidth) return
    const availableWidth = Math.max(1, viewport.clientWidth - 8)
    const availableHeight = Math.max(220, Math.min(window.innerHeight * 0.7, 680) - 8)
    const nextZoom = Math.max(0.1, Math.min(1, availableWidth / contentWidth, availableHeight / contentHeight))
    minimumZoomRef.current = nextZoom
    applyZoomToCanvas(nextZoom)
    setZoom(nextZoom)
    viewport.scrollTo({ left: 0, top: 0 })
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return undefined
    const fit = () => {
      const availableWidth = Math.max(1, viewport.clientWidth - 8)
      const availableHeight = Math.max(220, Math.min(window.innerHeight * 0.7, 680) - 8)
      const nextZoom = Math.max(0.1, Math.min(1, availableWidth / contentWidth, availableHeight / contentHeight))
      minimumZoomRef.current = nextZoom
      zoomRef.current = nextZoom
      if (zoomSpacerRef.current) {
        zoomSpacerRef.current.style.width = `${contentWidth * nextZoom}px`
        zoomSpacerRef.current.style.height = `${contentHeight * nextZoom}px`
      }
      if (zoomLayerRef.current) zoomLayerRef.current.style.transform = `scale(${nextZoom})`
      if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(nextZoom * 100)}%`
      setZoom(nextZoom)
      viewport.scrollTo({ left: 0, top: 0 })
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [contentHeight, contentWidth, seatMap?.id])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return undefined
    const handleWheelZoom = (event) => {
      event.preventDefault()
      const rect = viewport.getBoundingClientRect()
      const cursorX = event.clientX - rect.left
      const cursorY = event.clientY - rect.top
      const currentZoom = zoomRef.current
      const contentX = (viewport.scrollLeft + cursorX) / currentZoom
      const contentY = (viewport.scrollTop + cursorY) / currentZoom
      const wheelDelta = event.deltaMode === 1
        ? event.deltaY * 16
        : event.deltaMode === 2
          ? event.deltaY * viewport.clientHeight
          : event.deltaY
      const zoomFactor = Math.exp(-wheelDelta * 0.0015)
      const nextZoom = Math.max(minimumZoomRef.current, Math.min(3, currentZoom * zoomFactor))
      if (Math.abs(nextZoom - currentZoom) < 0.0001) return

      zoomRef.current = nextZoom
      if (zoomSpacerRef.current) {
        zoomSpacerRef.current.style.width = `${contentWidth * nextZoom}px`
        zoomSpacerRef.current.style.height = `${contentHeight * nextZoom}px`
      }
      if (zoomLayerRef.current) zoomLayerRef.current.style.transform = `scale(${nextZoom})`
      if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(nextZoom * 100)}%`
      commitZoomAfterWheel()
      if (scrollFrameRef.current) window.cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = window.requestAnimationFrame(() => {
        viewport.scrollLeft = contentX * nextZoom - cursorX
        viewport.scrollTop = contentY * nextZoom - cursorY
        scrollFrameRef.current = null
      })
    }
    viewport.addEventListener('wheel', handleWheelZoom, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheelZoom)
  }, [contentHeight, contentWidth])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return undefined
    let dragging = false
    let moved = false
    let startX = 0
    let startY = 0
    let startScrollLeft = 0
    let startScrollTop = 0
    let activePointerId = null

    const handlePointerDown = (event) => {
      if (event.button !== 0) return
      dragging = true
      moved = false
      activePointerId = event.pointerId
      startX = event.clientX
      startY = event.clientY
      startScrollLeft = viewport.scrollLeft
      startScrollTop = viewport.scrollTop
    }
    const handlePointerMove = (event) => {
      if (!dragging || event.pointerId !== activePointerId) return
      const deltaX = event.clientX - startX
      const deltaY = event.clientY - startY
      if (!moved && Math.hypot(deltaX, deltaY) < 4) return
      if (!moved) {
        moved = true
        // Capturing on pointerdown retargets pointerup/click to the viewport,
        // so seat and standing-area buttons never receive their click. Capture
        // only after the gesture has crossed the drag threshold.
        viewport.setPointerCapture?.(event.pointerId)
      }
      event.preventDefault()
      viewport.style.cursor = 'grabbing'
      viewport.style.userSelect = 'none'
      viewport.scrollLeft = startScrollLeft - deltaX
      viewport.scrollTop = startScrollTop - deltaY
    }
    const finishDragging = (event) => {
      if (!dragging || event.pointerId !== activePointerId) return
      dragging = false
      activePointerId = null
      if (viewport.hasPointerCapture?.(event.pointerId)) viewport.releasePointerCapture(event.pointerId)
      viewport.style.cursor = 'grab'
      viewport.style.userSelect = ''
      if (moved) {
        viewport.dataset.suppressSeatClick = 'true'
        window.setTimeout(() => {
          delete viewport.dataset.suppressSeatClick
        }, 0)
      }
    }
    const suppressClickAfterDrag = (event) => {
      if (viewport.dataset.suppressSeatClick !== 'true') return
      event.preventDefault()
      event.stopPropagation()
    }

    viewport.addEventListener('pointerdown', handlePointerDown)
    viewport.addEventListener('pointermove', handlePointerMove)
    viewport.addEventListener('pointerup', finishDragging)
    viewport.addEventListener('pointercancel', finishDragging)
    viewport.addEventListener('click', suppressClickAfterDrag, true)
    viewport.style.cursor = 'grab'
    return () => {
      viewport.removeEventListener('pointerdown', handlePointerDown)
      viewport.removeEventListener('pointermove', handlePointerMove)
      viewport.removeEventListener('pointerup', finishDragging)
      viewport.removeEventListener('pointercancel', finishDragging)
      viewport.removeEventListener('click', suppressClickAfterDrag, true)
    }
  }, [contentWidth])

  useEffect(() => () => {
    if (zoomCommitTimerRef.current) window.clearTimeout(zoomCommitTimerRef.current)
    if (scrollFrameRef.current) window.cancelAnimationFrame(scrollFrameRef.current)
  }, [])

  const renderSeat = (seat, overrideWidth, style = {}) => {
    const id = seat.session_seat_id
    const selected = selectedSeatIds.includes(id)
    const status = seat.is_disabled ? SEAT_STATUS.BLOCKED : (seat.status || SEAT_STATUS.AVAILABLE)
    const clickable = !readOnly && isClickable(status, selected)
    const label = getSeatLabel(seat)
    const zoneColor = seat.zone?.color || seat.seat_type?.color
    const w = overrideWidth || seatWidth

    const mappedTicketTypeIds = seat.ticket_type_ids || []
    const ticketType = mappedTicketTypeIds.length
      ? ticketTypes.find((type) => mappedTicketTypeIds.some((mappedId) => String(mappedId) === String(type.id)))
      : ticketTypes.find((type) => type.is_seated)

    const statusLabel = {
      AVAILABLE: 'Trống',
      SOLD: 'Đã bán',
      BOOKED: 'Đã đặt',
      HELD: 'Đang giữ',
      RESERVED: 'Đặt trước',
      BLOCKED: 'Khoá',
      MAINTENANCE: 'Bảo trì',
      DISABLED: 'Khoá',
    }[status] || status

    const tooltipText = `${label} - ${statusLabel}${ticketType ? ` (${ticketType.name})` : ''}${seat.zone?.name ? ` · ${seat.zone.name}` : ''}`

    // Zone color KHÔNG override border/text — chỉ dùng cho dải đáy (giống customer booking)
    // Ghế bán/held/blocked: xám hoàn toàn, không hiện zone

    return (
      <button
        key={id}
        type="button"
        disabled={!clickable}
        onClick={() => clickable && onToggleSeat?.(id)}
        title={tooltipText}
        style={{ width: w, height: SEAT_HEIGHT, flexShrink: 0, ...style }}
        className={`rounded-md border font-bold transition ${getSeatStatusClass(status, selected, isLightCanvas)}`}
      >
        <span
          className="block truncate px-0.5 leading-4"
          style={{ fontSize: w >= 36 ? '10px' : '9px' }}
        >
          {label}
        </span>
        {/* Dải màu zone ở đáy — CHỈ khi available và không đang chọn */}
        {!selected && status === SEAT_STATUS.AVAILABLE && zoneColor && (
          <span
            className="mx-auto block rounded-full"
            style={{ backgroundColor: zoneColor, height: 2.5, width: Math.max(4, w - 8), marginTop: 1 }}
          />
        )}
      </button>
    )
  }

  // Render theo tọa độ x,y thực tế — giữ spacing gốc của designer
  if (xyLayout) {
    return (
      <div className="space-y-3">
        <SeatLegend seats={seats} />
        <div
          className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle"
        >
          <span>Cuộn chuột để zoom · Giữ chuột trái và kéo để di chuyển sơ đồ.</span>
          <div className="flex items-center gap-2">
            <span ref={zoomLabelRef} className="min-w-12 text-center font-bold text-content">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={fitToViewport}
              className="inline-flex items-center gap-1.5 rounded-md border border-border-soft px-2.5 py-1.5 font-bold text-content hover:border-primary hover:text-primary"
              title="Hiển thị toàn bộ sơ đồ"
            >
              <RefreshCw className="size-3.5" />
              Vừa khung
            </button>
          </div>
        </div>
        <div
          ref={viewportRef}
          className="w-full overflow-auto overscroll-contain rounded-lg"
          style={{ maxHeight: 'min(70vh, 680px)', cursor: 'grab', touchAction: 'none' }}
        >
          <div
            ref={zoomSpacerRef}
            style={{
              width: xyLayout.width * zoom,
              height: xyLayout.height * zoom,
              marginInline: centered ? 'auto' : undefined,
            }}
          >
            <div
              ref={zoomLayerRef}
              className={`relative origin-top-left rounded-lg border ${
                isLightCanvas ? 'border-slate-300 shadow-sm' : 'border-border-soft/40 bg-background/40'
              }`}
              style={{
                width: xyLayout.width,
                height: xyLayout.height,
                transform: `scale(${zoom})`,
                willChange: 'transform',
                backgroundColor: configuredLayout?.canvasBg,
                backgroundImage: configuredLayout
                  ? isLightCanvas
                    ? 'radial-gradient(circle, rgba(15,23,42,0.12) 1px, transparent 1px)'
                    : 'radial-gradient(circle, rgba(255,255,255,0.08) 1px, transparent 1px)'
                  : undefined,
                backgroundSize: configuredLayout ? '20px 20px' : undefined,
              }}
            >
              {configuredLayout?.stage ? (
                <div
                  className="absolute grid place-items-center overflow-hidden px-2 text-center text-xs font-extrabold shadow-md"
                  style={{
                    left: configuredLayout.stage.x,
                    top: configuredLayout.stage.y,
                    width: configuredLayout.stage.w,
                    height: configuredLayout.stage.h,
                    transform: configuredLayout.stage.rotation ? `rotate(${configuredLayout.stage.rotation}deg)` : undefined,
                    transformOrigin: 'center',
                    backgroundColor: configuredLayout.stage.color,
                    color: isLightColor(configuredLayout.stage.color) ? '#0D1B2A' : '#FFFFFF',
                    border: isLightCanvas ? '2px solid rgba(15,23,42,0.3)' : '2px solid rgba(255,255,255,0.3)',
                    ...stageShapeStyle(configuredLayout.stage.shape),
                  }}
                >
                  <span style={{ transform: configuredLayout.stage.h > configuredLayout.stage.w ? 'rotate(-90deg)' : undefined }}>
                    {configuredLayout.stage.label}
                  </span>
                </div>
              ) : (
                <div
                  className="absolute left-1/2 top-4 -translate-x-1/2 rounded-b-2xl bg-gradient-to-r from-primary/80 via-sky-300 to-primary/80 text-center text-xs font-extrabold leading-10 text-slate-950 shadow-lg shadow-primary/20"
                  style={{ height: STAGE_HEIGHT, width: Math.min(Math.max(xyLayout.width * 0.7, 260), 600) }}
                >
                  SÂN KHẤU
                </div>
              )}
              {configuredLayout?.standingAreas.map((area, index) => {
                const areaColor = area.color || '#EF4444'
                const areaTextColor = isLightCanvas ? '#0F172A' : '#FFFFFF'
                const subTextColor = isLightCanvas ? '#334155' : 'rgba(255,255,255,0.85)'
                const bgTint = isLightCanvas
                  ? `color-mix(in srgb, ${areaColor} 20%, white)`
                  : `color-mix(in srgb, ${areaColor} 25%, transparent)`
                return (
                  <button
                    key={area.id || index}
                    type="button"
                    disabled={readOnly}
                    title={area.name}
                    aria-label={area.name}
                    onClick={() => onSelectStandingArea?.(area, index)}
                    className="absolute flex flex-col items-center justify-center rounded-xl border-2 border-dashed text-xs font-extrabold shadow-sm transition-all"
                    style={{
                      left: area.x,
                      top: area.y,
                      width: area.w,
                      height: area.h,
                      background: bgTint,
                      borderColor: areaColor,
                      color: areaTextColor,
                      transform: area.rotation ? `rotate(${area.rotation}deg)` : undefined,
                    }}
                  >
                    <span className="font-black drop-shadow-xs">{area.name}</span>
                    <span className="mt-1 text-[10px] font-bold" style={{ color: subTextColor }}>
                      Sức chứa: {area.capacity || 0} người
                    </span>
                  </button>
                )
              })}
              {configuredLayout?.auxiliaryElements.map((element, index) => {
                const isAuxLight = element.color ? isLightColor(element.color) : isLightCanvas
                const auxBg = element.color || (isLightCanvas ? '#E2E8F0' : 'var(--color-panel-soft)')
                const auxText = isLightCanvas ? (element.color && !isAuxLight ? '#FFFFFF' : '#0F172A') : '#F8FAFC'
                const auxBorder = isLightCanvas ? '1px solid rgba(15,23,42,0.25)' : '1px solid var(--color-border-soft)'
                return (
                  <div
                    key={element.id || `aux-${index}`}
                    className="absolute grid place-items-center overflow-hidden rounded-md px-2 text-center text-[11px] font-bold shadow-xs"
                    style={{
                      left: element.x,
                      top: element.y,
                      width: element.w,
                      height: element.h,
                      transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
                      backgroundColor: auxBg,
                      color: auxText,
                      border: auxBorder,
                    }}
                  >
                    {element.label || element.name}
                  </div>
                )
              })}
              {seats.map((seat) => {
                const position = xyLayout.positions.get(seatId(seat))
                if (!position) return null
                // Trong xy layout: dùng xyWidth (đã tính từ spacing thực tế)
                return renderSeat(seat, xyWidth, {
                  position: 'absolute',
                  left: position.left,
                  top: position.top,
                })
              })}
            </div>
          </div>
        </div>
      </div>
    )
  }

  // Fallback: render theo row + column thực tế, dùng dynamic seatWidth để hiện đủ label
  return (
    <div className="space-y-3">
      <SeatLegend seats={seats} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
        <span>Cuộn chuột để zoom · Giữ chuột trái và kéo để di chuyển sơ đồ.</span>
        <div className="flex items-center gap-2">
          <span ref={zoomLabelRef} className="min-w-12 text-center font-bold text-content">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={fitToViewport}
            className="inline-flex items-center gap-1.5 rounded-md border border-border-soft px-2.5 py-1.5 font-bold text-content hover:border-primary hover:text-primary"
            title="Hiển thị toàn bộ sơ đồ"
          >
            <RefreshCw className="size-3.5" />
            Vừa khung
          </button>
        </div>
      </div>
      <div
        ref={viewportRef}
        className="w-full overflow-auto overscroll-contain rounded-lg"
        style={{ maxHeight: 'min(70vh, 680px)', cursor: 'grab', touchAction: 'none' }}
      >
        <div
          ref={zoomSpacerRef}
          style={{
            width: fallbackWidth * zoom,
            height: fallbackHeight * zoom,
            marginInline: centered ? 'auto' : undefined,
          }}
        >
          <div
            ref={zoomLayerRef}
            className={`origin-top-left rounded-lg border p-4 ${
              isLightCanvas ? 'border-slate-300 bg-white shadow-sm' : 'border-border-soft/40 bg-background/40'
            }`}
            style={{
              width: fallbackWidth,
              minHeight: fallbackHeight,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
              willChange: 'transform',
            }}
          >
            {/* Sân khấu */}
            <div className="mb-6 flex justify-center">
              <div
                className="rounded-b-2xl bg-gradient-to-r from-primary/80 via-sky-300 to-primary/80 px-12 py-2 text-xs font-extrabold text-slate-950 shadow-lg shadow-primary/20"
                style={{ minWidth: 200 }}
              >
                SÂN KHẤU
              </div>
            </div>
            {/* Các dãy ghế */}
            <div className="space-y-1.5">
              {rows.map(({ rowLabel, seats: rowSeats }) => (
                <div key={rowLabel} className="flex items-center gap-2">
                  {/* Nhãn hàng */}
                  <span className={`w-6 shrink-0 text-right text-[10px] font-bold ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>{rowLabel}</span>
                  {/* Ghế trong hàng */}
                  <div className="flex gap-1.5">
                    {rowSeats.map((seat) => renderSeat(seat, seatWidth))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

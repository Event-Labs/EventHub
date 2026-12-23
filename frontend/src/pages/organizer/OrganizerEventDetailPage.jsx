import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, useCallback, useMemo } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import {
    fetchOrganizerEvent,
    fetchDemandPrediction,
    publishOrganizerEvent,
    hideOrganizerEvent,
    unhideOrganizerEvent,
    pauseSalesOrganizerEvent,
    resumeSalesOrganizerEvent,
    cancelOrganizerEvent,
    submitCancellationRequest,
    withdrawCancellationRequest,
    deleteOrganizerDraftEvent,
} from '@/services/organizerEvents.js'
import {
    fetchOrganizerRescheduleRequests,
    reopenOrganizerRescheduledSales,
} from '@/services/rescheduling.js'
import {
    fetchCheckinStats,
    fetchRevenueStats,
} from '@/services/organizerOrders.js'
import { fetchSessionSeats } from '@/services/events.js'
import { SeatMapCanvas } from '@/pages/staff/StaffDirectBookingPage.jsx'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { WaitingRoomAdminPanel } from '@/components/waiting-room/WaitingRoomAdminPanel.jsx'
import {
    OrganizerPage,
    OrganizerPanel,
    Badge,
    StatCard,
} from './OrganizerComponents.jsx'
import {
    Calendar,
    CalendarDays,
    MapPin,
    Users,
    Wallet,
    ArrowLeft,
    TrendingUp,
    TrendingDown,
    Minus,
    Sparkles,
    ChevronDown,
    ChevronUp,
    Pencil,
    RotateCcw,
    Tag,
    ShieldCheck,
    Eye,
    Armchair,
    FileText,
    FileCheck,
    Image as ImageIcon,
    ExternalLink,
    Download,
    Loader2,
    X,
} from 'lucide-react'
import { isEventEnded } from './eventStatusUtil.js'
import {
    PublishConfirmModal,
    ToggleHideConfirmModal,
    ToggleSalesConfirmModal,
    CancelOrRequestCancelModal,
    WithdrawCancelConfirmModal,
    DeleteDraftConfirmModal,
} from './OrganizerEventModals.jsx'
import { EventActionsDropdown } from './EventActionsDropdown.jsx'
import { RescheduleEventModal } from './RescheduleEventModal.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { translatePhrase } from '@/i18n/phraseDictionary.js'
import { cleanAndFormatVenue, translateEventHtmlDescription } from '@/i18n/eventTranslations.js'
import { sanitizeHtml, sanitizeUrl } from '@/lib/sanitize.js'
import '@/components/RichTextEditor.css'

const STATUS_LABELS_VI = {
    DRAFT: 'Bản nháp',
    PENDING_REVIEW: 'Chờ duyệt',
    APPROVED: 'Đã duyệt',
    PUBLISHED: 'Đã xuất bản',
    HIDDEN: 'Đã ẩn',
    CANCELLED: 'Đã hủy',
    COMPLETED: 'Đã kết thúc',
}

const STATUS_LABELS_EN = {
    DRAFT: 'Draft',
    PENDING_REVIEW: 'Pending Review',
    APPROVED: 'Approved',
    PUBLISHED: 'Published',
    HIDDEN: 'Hidden',
    CANCELLED: 'Cancelled',
    COMPLETED: 'Completed',
}

const STATUS_TONES = {
    DRAFT: 'slate',
    PENDING_REVIEW: 'amber',
    APPROVED: 'cyan',
    PUBLISHED: 'green',
    HIDDEN: 'neutral',
    CANCELLED: 'red',
    COMPLETED: 'purple',
}

function formatFileSize(bytes) {
    if (!bytes || Number.isNaN(Number(bytes))) return ''
    const b = Number(bytes)
    if (b < 1024) return `${b} B`
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
    return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

function formatShortDate(value) {
    if (!value) return ''
    try {
        const d = new Date(value)
        if (isNaN(d.getTime())) return ''
        const hours = String(d.getHours()).padStart(2, '0')
        const minutes = String(d.getMinutes()).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        const month = String(d.getMonth() + 1).padStart(2, '0')
        return `${hours}:${minutes} ${day}/${month}`
    } catch (_e) {
        return ''
    }
}

function resolvePermit(permit, idx) {
    if (!permit) return null
    if (typeof permit === 'string') {
        const cleanUrl = permit.trim()
        const fileName = cleanUrl.split('/').pop()?.split('?')[0] || `Tài liệu #${idx + 1}`
        const isPdf = cleanUrl.toLowerCase().includes('.pdf')
        const isImg = /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(cleanUrl)
        return {
            id: `doc-${idx}`,
            name: decodeURIComponent(fileName),
            url: cleanUrl,
            size: null,
            type: isPdf ? 'application/pdf' : isImg ? 'image/jpeg' : 'document',
        }
    }

    const url = permit?.url || permit?.file_url || permit?.secure_url || permit?.link || ''
    const rawName = permit?.name || permit?.file_name || permit?.filename || permit?.title
    const fileName = rawName || (url ? decodeURIComponent(url.split('/').pop()?.split('?')[0]) : `Giấy phép #${idx + 1}`)
    const type = permit?.type || permit?.mime_type || ''
    const isPdf = type.includes('pdf') || fileName.toLowerCase().endsWith('.pdf') || url.toLowerCase().includes('.pdf')
    const isImg = type.includes('image') || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(fileName) || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(url)

    return {
        id: permit?.id || `permit-${idx}`,
        name: fileName,
        url,
        size: permit?.size || permit?.file_size || null,
        type: isPdf ? 'application/pdf' : isImg ? 'image/jpeg' : (type || 'document'),
        uploaded_at: permit?.uploaded_at || null,
    }
}

function DocumentPreviewModal({ doc, onClose }) {
    const { isEnglish } = useLanguage()
    if (!doc) return null

    const safeUrl = sanitizeUrl(doc.url)
    const isImage = doc.type?.includes('image') || /\.(jpg|jpeg|png|webp|gif|svg)($|\?)/i.test(doc.url || '') || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(doc.name || '')
    const isPdf = !isImage && (doc.type?.includes('pdf') || /\.pdf($|\?)/i.test(doc.url || '') || /\.pdf$/i.test(doc.name || ''))
    const isDocx = !isImage && !isPdf && (doc.type?.includes('word') || doc.type?.includes('officedocument') || /\.(docx?)($|\?)/i.test(doc.url || '') || /\.(docx?)$/i.test(doc.name || ''))

    return (
        <div
            className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-md"
            onClick={onClose}
        >
            <div
                className="relative flex flex-col w-full max-w-5xl h-[90vh] rounded-3xl border border-white/10 bg-slate-900 shadow-2xl overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5 bg-slate-900/95 backdrop-blur-md">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#C99A47]/20 text-[#E6C17A] ring-1 ring-[#C99A47]/40">
                            {isPdf ? (
                                <FileText className="size-5" />
                            ) : isDocx ? (
                                <FileCheck className="size-5" />
                            ) : isImage ? (
                                <ImageIcon className="size-5" />
                            ) : (
                                <FileCheck className="size-5" />
                            )}
                        </div>
                        <div className="min-w-0">
                            <h3 className="truncate font-display text-sm sm:text-base font-bold text-white" title={doc.name}>
                                {doc.name}
                            </h3>
                            <div className="flex items-center gap-2 text-xs text-slate-400">
                                <span className="uppercase font-semibold text-[#E6C17A]">
                                    {isPdf
                                        ? (isEnglish ? 'PDF Document' : 'Tài liệu PDF')
                                        : isDocx
                                            ? (isEnglish ? 'Word Document (DOCX)' : 'Tài liệu Word (DOCX)')
                                            : isImage
                                                ? (isEnglish ? 'Image' : 'Hình ảnh / Scan')
                                                : (isEnglish ? 'Attachment' : 'Tài liệu đính kèm')}
                                </span>
                                {doc.size && (
                                    <>
                                        <span>•</span>
                                        <span>{formatFileSize(doc.size)}</span>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                        {safeUrl && (
                            <>
                                <a
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="grid size-9 place-items-center rounded-xl text-slate-400 hover:text-[#E6C17A] hover:bg-white/5 transition"
                                    title={isEnglish ? 'Open in new tab' : 'Mở trong tab mới'}
                                >
                                    <ExternalLink className="size-4" />
                                </a>
                                <a
                                    href={safeUrl}
                                    download={doc.name}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="grid size-9 place-items-center rounded-xl text-slate-400 hover:text-[#E6C17A] hover:bg-white/5 transition"
                                    title={isEnglish ? 'Download' : 'Tải về máy'}
                                >
                                    <Download className="size-4" />
                                </a>
                            </>
                        )}
                        <button
                            type="button"
                            onClick={onClose}
                            className="grid size-9 place-items-center rounded-xl text-slate-400 hover:text-white hover:bg-white/5 transition cursor-pointer"
                            title={isEnglish ? 'Close (Esc)' : 'Đóng (Esc)'}
                            aria-label={isEnglish ? 'Close' : 'Đóng'}
                        >
                            <X className="size-5" />
                        </button>
                    </div>
                </div>

                <div className="flex-1 bg-black/40 overflow-hidden flex flex-col p-2 sm:p-4">
                    {safeUrl ? (
                        isImage ? (
                            <div className="h-full w-full flex items-center justify-center overflow-auto p-2">
                                <img
                                    src={safeUrl}
                                    alt={doc.name}
                                    className="max-h-full max-w-full rounded-xl object-contain shadow-2xl border border-white/5"
                                />
                            </div>
                        ) : isPdf ? (
                            <iframe
                                src={`${safeUrl}#toolbar=1`}
                                className="w-full h-full rounded-2xl border border-white/10 bg-slate-950"
                                title={doc.name}
                            />
                        ) : (
                            <div className="h-full flex flex-col items-center justify-center gap-4 text-center p-6">
                                <FileCheck className="size-12 text-[#E6C17A]" />
                                <p className="text-sm text-slate-300 max-w-md">
                                    {isEnglish
                                        ? 'This document format cannot be previewed inline. Open in a new tab or download it to view.'
                                        : 'Định dạng tài liệu này không hỗ trợ xem trực tiếp. Vui lòng mở trong tab mới hoặc tải về để xem.'}
                                </p>
                                <a
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-4 py-2 text-xs font-black text-[#0D1B2A]"
                                >
                                    <ExternalLink className="size-4" />
                                    {isEnglish ? 'Open in new tab' : 'Mở trong tab mới'}
                                </a>
                            </div>
                        )
                    ) : (
                        <div className="h-full flex items-center justify-center text-sm text-slate-400">
                            {isEnglish ? 'Document URL unavailable.' : 'Không có đường dẫn tài liệu.'}
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

function DemandPredictionCard({ eventId }) {
    const { isEnglish } = useLanguage()
    const [prediction, setPrediction] = useState(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState(null)

    useEffect(() => {
        let cancelled = false
        setLoading(true)
        fetchDemandPrediction(eventId)
            .then((data) => {
                if (!cancelled) setPrediction(data)
            })
            .catch((err) => {
                if (!cancelled) setError(err)
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => { cancelled = true }
    }, [eventId])

    if (loading) {
        return (
            <OrganizerPanel>
                <div className="flex items-center gap-2 mb-3">
                    <Sparkles className="size-5 text-primary" />
                    <h3 className="font-bold text-content">{isEnglish ? 'AI Demand Prediction' : 'AI Dự báo nhu cầu'}</h3>
                </div>
                <div className="animate-pulse space-y-2">
                    <div className="h-8 w-3/4 rounded bg-panel-soft" />
                    <div className="h-4 w-1/2 rounded bg-panel-soft" />
                    <div className="h-4 w-2/3 rounded bg-panel-soft" />
                </div>
            </OrganizerPanel>
        )
    }

    if (error || !prediction || prediction.demand_label === 'UNAVAILABLE') {
        return null // Silently hide if AI service unavailable
    }

    const isHigh = prediction.demand_label === 'HIGH'
    const score = Math.round((prediction.demand_score || 0) * 100)
    const sellOutPct = Math.round((prediction.sell_out_probability || 0) * 100)

    const DemandIcon = isHigh ? TrendingUp : sellOutPct >= 40 ? Minus : TrendingDown
    const demandColor = isHigh
        ? 'text-green-400'
        : sellOutPct >= 40 ? 'text-yellow-400' : 'text-orange-400'
    const demandBg = isHigh
        ? 'bg-green-500/10 border-green-500/20'
        : sellOutPct >= 40 ? 'bg-yellow-500/10 border-yellow-500/20' : 'bg-orange-500/10 border-orange-500/20'
    const demandLabel = isHigh
        ? (isEnglish ? 'High Demand' : 'Nhu cầu cao')
        : sellOutPct >= 40
            ? (isEnglish ? 'Medium Demand' : 'Nhu cầu trung bình')
            : (isEnglish ? 'Low Demand' : 'Nhu cầu thấp')

    return (
        <OrganizerPanel>
            <div className="flex items-center gap-2 mb-4">
                <Sparkles className="size-5 text-primary" />
                <h3 className="font-bold text-content">{isEnglish ? 'AI Demand Prediction' : 'AI Dự báo nhu cầu'}</h3>
                <span className="ml-auto text-xs text-subtle">{prediction.model_version}</span>
            </div>

            {/* Demand label badge */}
            <div className={`flex items-center gap-3 rounded-xl border p-3 ${demandBg}`}>
                <DemandIcon className={`size-6 ${demandColor}`} />
                <div>
                    <p className={`font-bold ${demandColor}`}>{demandLabel}</p>
                    <p className="text-xs text-subtle">{isEnglish ? 'Forecast by EventHub AI' : 'Dự báo từ AI EventHub'}</p>
                </div>
            </div>

            {/* Metrics */}
            <div className="mt-4 grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-panel-soft p-3 text-center">
                    <p className="text-2xl font-extrabold text-content">{score}%</p>
                    <p className="text-xs text-subtle mt-1">{isEnglish ? 'Demand Score' : 'Điểm nhu cầu'}</p>
                </div>
                <div className="rounded-xl bg-panel-soft p-3 text-center">
                    <p className="text-2xl font-extrabold text-content">{sellOutPct}%</p>
                    <p className="text-xs text-subtle mt-1">{isEnglish ? 'Sell-out Probability' : 'Xác suất hết vé'}</p>
                </div>
            </div>

            {/* Progress bar */}
            <div className="mt-4">
                <div className="flex justify-between text-xs text-subtle mb-1">
                    <span>{isEnglish ? 'Sell-out Probability' : 'Xác suất hết vé'}</span>
                    <span>{sellOutPct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-panel-soft">
                    <div
                        className={`h-full rounded-full transition-all duration-700 ${isHigh ? 'bg-green-400' : sellOutPct >= 40 ? 'bg-yellow-400' : 'bg-orange-400'}`}
                        style={{ width: `${sellOutPct}%` }}
                    />
                </div>
            </div>

            <p className="mt-3 text-xs text-subtle">
                {isEnglish
                    ? '* Predictions are based on AI models trained from EventHub historical data.'
                    : '* Dự báo dựa trên mô hình AI được training từ dữ liệu lịch sử EventHub.'}
            </p>
        </OrganizerPanel>
    )
}

export function OrganizerEventDetailPage() {
  const queryClient = useQueryClient()
    const { isEnglish } = useLanguage()
    const { eventId } = useParams()
    const navigate = useNavigate()
    const toast = useToast()

    const [event, setEvent] = useState(null)
    const [loading, setLoading] = useState(true)
    const [checkinStats, setCheckinStats] = useState(null)
    const [revenueStats, setRevenueStats] = useState(null)
    const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false)
    const [ticketViewMode, setTicketViewMode] = useState('grid')
    const [selectedTicketSessionId, setSelectedTicketSessionId] = useState('ALL')
    const [selectedSeatSessionId, setSelectedSeatSessionId] = useState('')
    const [seatMapData, setSeatMapData] = useState(null)
    const [seatMapLoading, setSeatMapLoading] = useState(false)
    const [seatMapError, setSeatMapError] = useState(false)
    const [previewDoc, setPreviewDoc] = useState(null)

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && previewDoc) setPreviewDoc(null)
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [previewDoc])

    // Modal states
    const [publishTarget, setPublishTarget] = useState(null)
    const [publishLoading, setPublishLoading] = useState(false)
    const [hideTarget, setHideTarget] = useState(null)
    const [hideLoading, setHideLoading] = useState(false)
    const [salesTarget, setSalesTarget] = useState(null)
    const [rescheduleTarget, setRescheduleTarget] = useState(null)
    const [salesLoading, setSalesLoading] = useState(false)
    const [cancelTarget, setCancelTarget] = useState(null)
    const [cancelLoading, setCancelLoading] = useState(false)
    const [cancelError, setCancelError] = useState(null)
    const [withdrawTarget, setWithdrawTarget] = useState(null)
    const [withdrawLoading, setWithdrawLoading] = useState(false)
    const [deleteTarget, setDeleteTarget] = useState(null)
    const [deleteLoading, setDeleteLoading] = useState(false)
    const [rescheduleRequests, setRescheduleRequests] = useState([])
    const [reopeningRequestId, setReopeningRequestId] = useState(null)

    const loadData = useCallback(async () => {
        setLoading(true)
        try {
            const eventPromise = fetchOrganizerEvent(eventId)
            const statsPromise = Promise.all([
                fetchCheckinStats(eventId).catch(() => null),
                fetchRevenueStats({ eventId }).catch(() => null),
                fetchOrganizerRescheduleRequests(eventId).catch(() => []),
            ])

            const eventData = await eventPromise
            setEvent(eventData)
            setLoading(false)

            const [checkinData, revenueData, rescheduleReqsData] = await statsPromise
            setCheckinStats(checkinData)
            setRevenueStats(revenueData)
            setRescheduleRequests(Array.isArray(rescheduleReqsData) ? rescheduleReqsData : [])
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể tải thông tin sự kiện.'))
        } finally {
            setLoading(false)
        }
    }, [eventId, toast])

    const sanitizedDescription = useMemo(() => {
        if (!event?.description) return ''
        return sanitizeHtml(translateEventHtmlDescription(event.description, isEnglish))
    }, [event?.description, isEnglish])

    const groupedTickets = useMemo(() => {
        if (!Array.isArray(event?.ticket_types) || event.ticket_types.length === 0) return []
        const groups = []
        const rawSessions = Array.isArray(event?.sessions) ? event.sessions : []

        const sessionMap = new Map()
        rawSessions.forEach((s, idx) => {
            const sIndex = idx + 1
            const rawName = (s.session_name || s.name || '').trim()
            const hasPrefix = /^phiên\s*\d+/i.test(rawName)
            const cleanName = hasPrefix ? rawName : (rawName ? `Phiên ${sIndex}: ${rawName}` : `Phiên ${sIndex}`)
            const timeStr = formatShortDate(s.start_time)

            sessionMap.set(String(s.id), {
                id: String(s.id),
                index: sIndex,
                rawName,
                displayName: cleanName,
                timeStr,
                start_time: s.start_time,
                end_time: s.end_time,
            })
        })

        const ticketsToGroup = selectedTicketSessionId === 'ALL'
            ? event.ticket_types
            : event.ticket_types.filter((t) => String(t.event_session_id) === String(selectedTicketSessionId))

        ticketsToGroup.forEach((ticket) => {
            const name = ticket?.name?.trim() || 'Vé tiêu chuẩn'
            const price = Number(ticket?.price || 0)
            const isSeated = Boolean(ticket?.is_seated)
            const key = `${name.toLowerCase()}___${price}___${isSeated}`

            let group = groups.find((g) => g.key === key)
            if (!group) {
                group = {
                    key,
                    name,
                    price,
                    is_seated: isSeated,
                    description: ticket?.description,
                    totalQuantity: 0,
                    sessions: [],
                    uniqueQuantities: new Set(),
                }
                groups.push(group)
            }

            const sSessionId = String(ticket?.event_session_id)
            if (group.sessions.some((s) => String(s.sessionId) === sSessionId)) {
                return
            }

            const qty = Number(ticket?.quantity || 0)
            group.totalQuantity += qty
            group.uniqueQuantities.add(qty)

            const sMeta = sessionMap.get(sSessionId)
            const sessionIndex = sMeta?.index || (group.sessions.length + 1)
            group.sessions.push({
                sessionId: ticket?.event_session_id,
                sessionIndex,
                sessionName: sMeta?.displayName || `Phiên ${sessionIndex}`,
                rawSessionName: sMeta?.rawName || '',
                timeStr: sMeta?.timeStr || '',
                quantity: qty,
            })
        })

        groups.forEach((g) => {
            g.sessions.sort((a, b) => a.sessionIndex - b.sessionIndex)
        })

        return groups
    }, [event?.ticket_types, event?.sessions, selectedTicketSessionId])

    const totalTicketsCount = useMemo(() => {
        return groupedTickets.reduce((sum, g) => sum + g.totalQuantity, 0)
    }, [groupedTickets])

    const totalTicketsRevenue = useMemo(() => {
        return groupedTickets.reduce((sum, g) => sum + g.totalQuantity * g.price, 0)
    }, [groupedTickets])

    const seatedSessions = useMemo(() => {
        const list = (event?.sessions || []).filter((s) => Boolean(s.seat_map_id))
        if (list.length > 0) return list
        if (event?.ticket_types?.some((tt) => tt.is_seated)) {
            return event?.sessions || []
        }
        return []
    }, [event?.sessions, event?.ticket_types])

    const effectiveSeatSessionId = useMemo(() => {
        if (seatedSessions.some((s) => String(s.id) === String(selectedSeatSessionId))) {
            return selectedSeatSessionId
        }
        return seatedSessions[0]?.id ? String(seatedSessions[0].id) : ''
    }, [seatedSessions, selectedSeatSessionId])

    useEffect(() => {
        if (!effectiveSeatSessionId) {
            setSeatMapData(null)
            setSeatMapLoading(false)
            setSeatMapError(false)
            return
        }
        let cancelled = false
        setSeatMapLoading(true)
        setSeatMapError(false)
        fetchSessionSeats(effectiveSeatSessionId)
            .then((data) => {
                if (!cancelled) setSeatMapData(data)
            })
            .catch(() => {
                if (!cancelled) setSeatMapError(true)
            })
            .finally(() => {
                if (!cancelled) setSeatMapLoading(false)
            })
        return () => { cancelled = true }
    }, [effectiveSeatSessionId])

    const hasSeatMap = seatedSessions.length > 0 && (Boolean(seatMapData?.seats?.length) || seatMapLoading || seatMapError)

    // Action handlers
    const openPublishModal = (ev) => setPublishTarget(ev)
    const closePublishModal = () => !publishLoading && setPublishTarget(null)
    const confirmPublish = async () => {
        if (!publishTarget || publishLoading) return
        setPublishLoading(true)
        try {
            await publishOrganizerEvent(publishTarget.id)
            queryClient.removeQueries({ queryKey: ['events'], type: 'inactive' })
            queryClient.invalidateQueries({ queryKey: ['home-events'] })
            setPublishTarget(null)
            toast.success(`Đã xuất bản thành công "${publishTarget.title}".`)
            await loadData()
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể xuất bản sự kiện.'))
        } finally {
            setPublishLoading(false)
        }
    }

    const openHideModal = (ev) => setHideTarget(ev)
    const closeHideModal = () => !hideLoading && setHideTarget(null)
    const confirmToggleHide = async (payload = {}) => {
        if (!hideTarget || hideLoading) return
        setHideLoading(true)
        try {
            const isCurrentlyHidden = hideTarget.display_state === 'HIDDEN_BY_ORGANIZER'
            if (isCurrentlyHidden) {
                await unhideOrganizerEvent(hideTarget.id)
                toast.success(`Đã hiển thị lại sự kiện "${hideTarget.title}".`)
            } else {
                await hideOrganizerEvent(hideTarget.id, payload.reason || 'Tạm ẩn theo yêu cầu của ban tổ chức')
                toast.info(`Đã ẩn sự kiện "${hideTarget.title}" khỏi tìm kiếm và trang chủ.`)
            }
            setHideTarget(null)
            await loadData()
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể thay đổi trạng thái hiển thị.'))
        } finally {
            setHideLoading(false)
        }
    }

    const openSalesModal = (ev) => {
        if (ev?.sales_status === 'PAUSED' && (ev?.display_state === 'HIDDEN_BY_ORGANIZER' || ev?.status === 'HIDDEN')) {
            toast.warning('Không thể kích hoạt bán vé khi sự kiện đang bị ẩn. Vui lòng hiện lại sự kiện trước.')
            return
        }
        setSalesTarget(ev)
    }
    const closeSalesModal = () => !salesLoading && setSalesTarget(null)
    const confirmToggleSales = async (payload = {}) => {
        if (!salesTarget || salesLoading) return
        if (salesTarget.sales_status === 'PAUSED' && (salesTarget.display_state === 'HIDDEN_BY_ORGANIZER' || salesTarget.status === 'HIDDEN')) {
            toast.warning('Không thể kích hoạt bán vé khi sự kiện đang bị ẩn. Vui lòng hiện lại sự kiện trước.')
            setSalesTarget(null)
            return
        }
        setSalesLoading(true)
        try {
            if (payload.action === 'RESUME_TICKET_TYPE' && payload.ticketTypeId) {
                await resumeSalesOrganizerEvent(salesTarget.id, { ticketTypeId: payload.ticketTypeId })
                toast.success(isEnglish ? `Ticket sales resumed for tier "${payload.ticketTypeName || 'selected'}".` : `Đã mở bán lại vé cho hạng vé "${payload.ticketTypeName || 'đã chọn'}".`)
            } else if (payload.action === 'RESUME_ALL_TICKETS') {
                const ticketTypeIds = Array.isArray(payload.ticketTypeIds) && payload.ticketTypeIds.length > 0
                    ? payload.ticketTypeIds
                    : undefined
                await resumeSalesOrganizerEvent(salesTarget.id, ticketTypeIds ? { ticketTypeIds } : {})
                toast.success(isEnglish ? 'Ticket sales resumed for all selected tiers.' : 'Đã mở bán lại cho tất cả các hạng vé đã chọn.')
            } else if (payload.scope === 'SPECIFIC' && (payload.ticketTypeIds?.length || payload.ticketTypeId)) {
                const ticketTypeIds = payload.ticketTypeIds || [payload.ticketTypeId]
                await pauseSalesOrganizerEvent(salesTarget.id, {
                    scope: 'SPECIFIC',
                    ticketTypeIds,
                    ticketTypes: payload.ticketTypes,
                    ticketTypeName: payload.ticketTypeName,
                    reason: payload.reason,
                })
                const count = ticketTypeIds.length
                toast.info(count > 1
                    ? (isEnglish ? `Paused sales for ${count} selected ticket tiers.` : `Đã tạm dừng bán vé cho ${count} loại vé đã chọn.`)
                    : (isEnglish ? `Paused sales for tier "${payload.ticketTypeName || 'selected'}".` : `Đã tạm dừng bán vé cho hạng vé "${payload.ticketTypeName || 'đã chọn'}".`))
            } else if (payload.scope === 'SEATS') {
                if (payload.action === 'RESUME_SEATS') {
                    await resumeSalesOrganizerEvent(salesTarget.id, {
                        scope: 'SEATS',
                        sessionId: payload.sessionId,
                        seatIds: payload.seatIds,
                    })
                    toast.success(`Đã mở bán lại cho ${payload.seatIds?.length || 0} vị trí ghế đã chọn.`)
                } else {
                    await pauseSalesOrganizerEvent(salesTarget.id, {
                        scope: 'SEATS',
                        sessionId: payload.sessionId,
                        seatIds: payload.seatIds,
                        seatLabels: payload.seatLabels,
                        reason: payload.reason,
                    })
                    toast.info(`Đã tạm dừng bán vé cho ${payload.seatIds?.length || 0} vị trí ghế đã chọn.`)
                }
            } else if (salesTarget.sales_status === 'PAUSED' || payload.action === 'RESUME_ALL') {
                const res = await resumeSalesOrganizerEvent(salesTarget.id)
                if (res?.event?.sales_status === 'PAUSED' || (res?.remainingBlocks && res.remainingBlocks.length > 0)) {
                    toast.warning(res?.message || 'Không thể kích hoạt bán vé khi sự kiện đang bị ẩn. Vui lòng hiện lại sự kiện trước.')
                } else {
                    toast.success(`Đã mở bán lại vé cho "${salesTarget.title}".`)
                }
            } else {
                await pauseSalesOrganizerEvent(salesTarget.id, {
                    scope: 'ALL',
                    reason: payload.reason || '',
                })
                toast.info(`Đã tạm dừng bán vé cho "${salesTarget.title}".`)
            }
            setSalesTarget(null)
            await loadData()
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể thay đổi trạng thái bán vé.'))
        } finally {
            setSalesLoading(false)
        }
    }

    const openCancelModal = (ev) => {
        setCancelError(null)
        setCancelTarget(ev)
    }
    const closeCancelModal = () => !cancelLoading && setCancelTarget(null)
    const confirmCancel = async (payload) => {
        if (!cancelTarget || cancelLoading) return
        setCancelLoading(true)
        setCancelError(null)
        try {
            if (payload.is_request) {
                await submitCancellationRequest(cancelTarget.id, {
                    reason_code: payload.reason_code,
                    reason_note: payload.reason_note,
                    commitment_accepted: payload.commitment_accepted,
                })
                toast.success('Đã gửi yêu cầu hủy sự kiện tới Quản trị viên để xét duyệt.')
            } else {
                await cancelOrganizerEvent(cancelTarget.id, { reason: payload.reason })
                toast.success(`Đã hủy sự kiện "${cancelTarget.title}".`)
            }
            setCancelTarget(null)
            await loadData()
        } catch (err) {
            console.error(err)
            const msg = getApiMessage(err, 'Không thể thực hiện hủy sự kiện.')
            setCancelError(msg)
            toast.error(msg)
        } finally {
            setCancelLoading(false)
        }
    }

    const openWithdrawModal = (ev) => setWithdrawTarget(ev)
    const closeWithdrawModal = () => !withdrawLoading && setWithdrawTarget(null)
    const confirmWithdrawCancellationRequest = async () => {
        if (!withdrawTarget || withdrawLoading) return
        setWithdrawLoading(true)
        try {
            await withdrawCancellationRequest(withdrawTarget.id)
            toast.success(`Đã hoàn tác yêu cầu hủy sự kiện "${withdrawTarget.title}".`)
            setWithdrawTarget(null)
            await loadData()
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể hoàn tác yêu cầu hủy sự kiện.'))
        } finally {
            setWithdrawLoading(false)
        }
    }

    const openDeleteModal = (ev) => setDeleteTarget(ev)
    const closeDeleteModal = () => !deleteLoading && setDeleteTarget(null)
    const confirmDelete = async () => {
        if (!deleteTarget || deleteLoading) return
        setDeleteLoading(true)
        try {
            await deleteOrganizerDraftEvent(deleteTarget.id)
            setDeleteTarget(null)
            toast.success(`Đã xóa vĩnh viễn bản nháp "${deleteTarget.title}".`)
            navigate('/organizer/events')
        } catch (err) {
            console.error(err)
            toast.error(getApiMessage(err, 'Không thể xóa bản nháp sự kiện.'))
        } finally {
            setDeleteLoading(false)
        }
    }

    useEffect(() => {
        loadData()
    }, [loadData])

    if (loading) {
        return (
            <div className="flex justify-center py-16">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#E6C17A]/25 border-t-[#E6C17A]" />
            </div>
        )
    }

    if (!event) {
        return (
            <div className="py-16 text-center">
                <h2 className="text-xl font-bold">Không tìm thấy sự kiện</h2>
                <Link to="/organizer/events" className="mt-4 inline-flex items-center gap-2 text-primary hover:underline">
                    <ArrowLeft className="size-4" />
                    Quay lại danh sách
                </Link>
            </div>
        )
    }

    const getAutoLocale = () =>
        ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
         (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
            ? 'en-US'
            : 'vi-VN'

    const formatCurrency = (amount) =>
        `${new Intl.NumberFormat(getAutoLocale()).format(Number(amount) || 0)} VND`

    const formatDate = (iso) => {
        if (!iso) return '—'
        const isEn = getAutoLocale() === 'en-US'
        return new Date(iso).toLocaleDateString(getAutoLocale(), {
            day: '2-digit', month: isEn ? 'short' : '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit',
        })
    }

    const isCancelPending = event.cancel_request?.status === 'PENDING'
    const isCancelled = event.status === 'CANCELLED'
    const isSuspended = event.display_state === 'SUSPENDED_BY_ADMIN'
    const ended = isEventEnded(event) || (event.status === 'COMPLETED' && event.approval_status !== 'APPROVED')
    const isPendingReview = event.status === 'PENDING_REVIEW'
    const canEdit = !isCancelPending && !isCancelled && !isSuspended && !ended

    const firstVenue =
        event.venue ||
        event.venues?.[0] ||
        event.sessions?.find((s) => s && s.venue)?.venue ||
        (typeof event.sessions?.[0]?.venue === 'object' ? event.sessions[0].venue : null)

    const venueName =
        event.venue_name ||
        (typeof event.venue === 'string' ? event.venue : event.venue?.name) ||
        firstVenue?.name ||
        ''

    const venueAddress =
        event.address ||
        (typeof event.address_line === 'string' ? event.address_line : null) ||
        firstVenue?.address_line ||
        [firstVenue?.address_line, firstVenue?.ward, firstVenue?.district, firstVenue?.city].filter(Boolean).join(', ')

    const statusBadge = (
        <Badge tone={event.status === 'COMPLETED' && event.approval_status === 'APPROVED' ? 'green' : (STATUS_TONES[event.status] || 'gray')}>
            {event.status === 'COMPLETED' && event.approval_status === 'APPROVED' ? (isEnglish ? 'Approved' : 'Đã duyệt') : ((isEnglish ? STATUS_LABELS_EN : STATUS_LABELS_VI)[event.status] || event.status)}
        </Badge>
    )

    return (
        <OrganizerPage
            title={isEnglish ? 'Event Details' : 'Chi tiết sự kiện'}
            titleExtra={statusBadge}
            backLink="/organizer/events"
            backLabel={isEnglish ? 'Back' : 'Quay lại'}
            action={(
                <div className="flex flex-wrap items-center gap-2.5">
                    {canEdit && (
                        <Link
                            to={`/organizer/events/${event.id}/edit`}
                            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-3.5 text-xs font-black text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 transition hover:brightness-110 active:scale-95"
                        >
                            <Pencil className="size-3.5" />
                            {isEnglish ? 'Edit Event' : 'Chỉnh sửa sự kiện'}
                        </Link>
                    )}
                    {isCancelPending ? (
                        <button
                            type="button"
                            onClick={() => openWithdrawModal(event)}
                            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 text-xs font-bold text-amber-300 shadow-md transition hover:bg-amber-500/25 hover:border-amber-500/70 active:scale-95"
                            title={isEnglish ? 'Undo cancellation request' : 'Hoàn tác yêu cầu hủy sự kiện'}
                        >
                            <RotateCcw className="size-3.5" />
                            {isEnglish ? 'Undo cancellation' : 'Hoàn tác yêu cầu hủy'}
                        </button>
                    ) : (
                        <EventActionsDropdown
                            event={event}
                            variant="button"
                            label={isEnglish ? 'Actions' : 'Tác vụ'}
                            includeEdit={false}
                            onToggleHide={openHideModal}
                            onToggleSales={openSalesModal}
                            onReschedule={(ev) => setRescheduleTarget(ev)}
                            onWithdrawCancel={openWithdrawModal}
                            onCancel={openCancelModal}
                            onPublish={openPublishModal}
                            onDelete={openDeleteModal}
                        />
                    )}
                </div>
            )}
        >
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_370px] xl:grid-cols-[minmax(0,1fr)_400px]">
                {/* Left column: Event info (full details matching Admin Event Review) */}
                <div className="flex min-w-0 flex-col gap-5">
                    {!isPendingReview && event.review_note && (
                        <div className={`p-4 rounded-xl border ${event.status === 'REJECTED' ? 'bg-error/10 border-error/20 text-error' : event.status === 'HIDDEN' ? 'bg-warning/10 border-warning/20 text-warning' : 'bg-panel-soft border-border-soft text-content'}`}>
                            <h3 className="font-bold mb-1">{isEnglish ? 'Note from Administrator:' : 'Ghi chú từ quản trị viên:'}</h3>
                            <p className="text-sm whitespace-pre-wrap">{typeof event.review_note === 'string' ? event.review_note : JSON.stringify(event.review_note)}</p>
                        </div>
                    )}

                    <OrganizerPanel className="!p-0 overflow-hidden">
                        {/* Images: Thumbnail & Banner */}
                        {event.banner_url || event.thumbnail_url ? (
                            <div className="p-3 pb-0 sm:p-4 sm:pb-0">
                                <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
                                    {event.thumbnail_url && (
                                        <div className={`${event.banner_url ? 'md:col-span-4' : 'md:col-span-12'} relative group overflow-hidden rounded-[18px] border border-white/10 bg-black/40 shadow-inner`}>
                                            <div className="absolute top-3 left-3 z-10">
                                                <span className="rounded-full bg-black/65 backdrop-blur-md px-3 py-1 text-[11px] font-bold text-white border border-white/20 shadow-md">
                                                    {isEnglish ? 'Thumbnail' : 'Ảnh đại diện'}
                                                </span>
                                            </div>
                                            <img
                                                src={event.thumbnail_url}
                                                alt="Thumbnail"
                                                className="h-64 w-full object-cover transition-transform duration-300 group-hover:scale-[1.02] cursor-pointer"
                                                onClick={() => setPreviewDoc({ name: isEnglish ? 'Thumbnail' : 'Ảnh đại diện', url: event.thumbnail_url, type: 'image/jpeg' })}
                                            />
                                        </div>
                                    )}

                                    {event.banner_url && (
                                        <div className={`${event.thumbnail_url ? 'md:col-span-8' : 'md:col-span-12'} relative group overflow-hidden rounded-[18px] border border-white/10 bg-black/40 shadow-inner`}>
                                            <div className="absolute top-3 left-3 z-10">
                                                <span className="rounded-full bg-black/65 backdrop-blur-md px-3 py-1 text-[11px] font-bold text-white border border-white/20 shadow-md">
                                                    {isEnglish ? 'Banner' : 'Ảnh bìa'}
                                                </span>
                                            </div>
                                            <img
                                                src={event.banner_url}
                                                alt="Banner"
                                                className="h-64 w-full object-cover transition-transform duration-300 group-hover:scale-[1.02] cursor-pointer"
                                                onClick={() => setPreviewDoc({ name: isEnglish ? 'Banner' : 'Ảnh bìa', url: event.banner_url, type: 'image/jpeg' })}
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="relative h-48 w-full bg-panel-soft">
                                <div className="flex h-full w-full items-center justify-center bg-tertiary/15 text-primary">
                                    <CalendarDays className="size-16 opacity-30" />
                                </div>
                            </div>
                        )}

                        <div className="p-4 sm:p-5">
                            {/* Title & Short Description */}
                            <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-content">
                                {isEnglish ? (translatePhrase(event.title, 'en') || event.title) : event.title}
                            </h2>
                            {event.short_description && (
                                <p className="mt-2 text-sm sm:text-base font-medium text-subtle">
                                    {typeof event.short_description === 'string'
                                        ? (isEnglish ? (translatePhrase(event.short_description, 'en') || event.short_description) : event.short_description)
                                        : ''}
                                </p>
                            )}

                            {/* Category & Tags */}
                            {(event.category_name || (Array.isArray(event.tags) && event.tags.length > 0)) && (
                                <div className="mt-4 flex flex-wrap items-center gap-2">
                                    {event.category_name && (
                                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#C99A47]/15 border border-[#C99A47]/30 px-3 py-1 text-xs font-bold text-[#E6C17A] [html.light_&]:bg-amber-50 [html.light_&]:text-amber-900 [html.light_&]:border-amber-300">
                                            {event.category_name}
                                        </span>
                                    )}
                                    {Array.isArray(event.tags) &&
                                        event.tags.map((tag, idx) => (
                                            <span
                                                key={`${tag}-${idx}`}
                                                className="inline-flex items-center gap-1 rounded-full bg-white/5 border border-white/10 px-2.5 py-1 text-xs font-medium text-slate-300 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-700 [html.light_&]:border-slate-200"
                                            >
                                                <Tag className="size-3 text-[#C99A47]" />
                                                <span>#{tag}</span>
                                            </span>
                                        ))}
                                </div>
                            )}

                            {/* Time & Location */}
                            <div className="mt-6 flex flex-col gap-3.5">
                                <div className="flex items-start gap-3">
                                    <Calendar className="mt-0.5 size-5 shrink-0 text-[#C99A47]" />
                                    <div>
                                        <p className="text-xs font-black uppercase tracking-wider text-content">
                                            {isEnglish ? 'Time' : 'Thời gian'}
                                        </p>
                                        <p className="mt-0.5 text-sm font-semibold text-content">
                                            {isEnglish ? 'Start:' : 'Bắt đầu:'} <span className="font-normal text-subtle">{formatDate(event.start_time)}</span>
                                            {event.end_time && (
                                                <>
                                                    <span className="mx-2 text-slate-500">•</span>
                                                    {isEnglish ? 'End:' : 'Kết thúc:'} <span className="font-normal text-subtle">{formatDate(event.end_time)}</span>
                                                </>
                                            )}
                                        </p>
                                    </div>
                                </div>

                                <div className="flex items-start gap-3">
                                    <MapPin className="mt-0.5 size-5 shrink-0 text-[#C99A47]" />
                                    <div className="min-w-0 flex-1">
                                        <p className="text-xs font-black uppercase tracking-wider text-content">
                                            {isEnglish ? 'Location' : 'Địa điểm'}
                                        </p>
                                        <p className="mt-0.5 text-sm font-medium text-content leading-relaxed">
                                            {venueName
                                                ? (isEnglish ? cleanAndFormatVenue(venueName, true) : venueName)
                                                : (firstVenue ? cleanAndFormatVenue(firstVenue, isEnglish) : (isEnglish ? 'Venue to be announced' : 'Địa điểm cập nhật sau'))}
                                        </p>
                                        {venueAddress && venueAddress !== venueName && (
                                            <p className="mt-0.5 text-xs text-subtle leading-relaxed">
                                                {isEnglish ? cleanAndFormatVenue(venueAddress, true) : venueAddress}
                                            </p>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Detailed Description */}
                            <div className="mt-6 border-t border-border-soft/30 pt-6">
                                <h3 className="mb-3 text-base font-black text-content">
                                    {isEnglish ? 'Detailed Description' : 'Mô tả chi tiết'}
                                </h3>

                                {event.description ? (
                                    <>
                                        <div className="relative">
                                            <div
                                                className={`ql-editor ql-content description-html block max-w-full break-words text-sm text-content p-0 [&_*]:max-w-full [&_a]:break-words [&_a]:text-[#E6C17A] [&_a]:underline [&_table]:block [&_table]:overflow-x-auto transition-all duration-300 ${
                                                    isDescriptionExpanded
                                                        ? 'overflow-visible'
                                                        : 'max-h-56 overflow-hidden'
                                                }`}
                                                dangerouslySetInnerHTML={{ __html: sanitizedDescription }}
                                            />

                                            {!isDescriptionExpanded && event.description.length > 250 && (
                                                <div
                                                    onClick={() => setIsDescriptionExpanded(true)}
                                                    className="absolute inset-x-0 bottom-0 flex h-24 cursor-pointer items-end justify-center bg-gradient-to-t from-[var(--color-panel,#0f172a)] via-[var(--color-panel,#0f172a)]/80 to-transparent pb-1"
                                                >
                                                    <button
                                                        type="button"
                                                        aria-label="Xem thêm"
                                                        className="cursor-pointer text-[#E6C17A] hover:text-[#C99A47] transition-all hover:scale-110"
                                                    >
                                                        <ChevronDown className="size-6" />
                                                    </button>
                                                </div>
                                            )}
                                        </div>

                                        {isDescriptionExpanded && event.description.length > 250 && (
                                            <div className="mt-2 flex justify-center">
                                                <button
                                                    type="button"
                                                    onClick={() => setIsDescriptionExpanded(false)}
                                                    aria-label="Thu gọn"
                                                    className="cursor-pointer text-[#E6C17A] hover:text-[#C99A47] transition-all hover:scale-110 p-1"
                                                >
                                                    <ChevronUp className="size-6" />
                                                </button>
                                            </div>
                                        )}
                                    </>
                                ) : (
                                    <p className="text-sm italic text-subtle">{isEnglish ? 'No description.' : 'Không có mô tả.'}</p>
                                )}
                            </div>

                            {/* Extra Details: Permits, Sessions, Seat Map, Ticket Structure, Refund Policy */}
                            <div className="mt-8 space-y-6">
                                {/* Event Permits Section */}
                                {(() => {
                                    const permitsList = (Array.isArray(event.permits) && event.permits.length > 0)
                                        ? event.permits
                                        : (Array.isArray(event.refund_policy?.permit_files) && event.refund_policy.permit_files.length > 0)
                                            ? event.refund_policy.permit_files
                                            : []

                                    return (
                                        <div className="rounded-[20px] border border-white/5 bg-white/[0.02] p-4 shadow-inner space-y-3.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                            <div className="flex items-center justify-between border-b border-white/10 [html.light_&]:border-slate-200 pb-3">
                                                <div className="flex items-center gap-2">
                                                    <ShieldCheck className="size-5 text-[#C99A47]" />
                                                    <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A]">
                                                        {isEnglish ? 'Permits & Attachments' : 'Giấy phép & Tài liệu đính kèm'}
                                                    </h3>
                                                </div>
                                                {permitsList.length > 0 && (
                                                    <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 border border-amber-500/20 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-800 [html.light_&]:border-amber-200">
                                                        {permitsList.length} {isEnglish ? 'files' : 'tài liệu'}
                                                    </span>
                                                )}
                                            </div>

                                            {permitsList.length > 0 ? (
                                                <div className="flex flex-col gap-2.5">
                                                    {permitsList.map((rawPermit, idx) => {
                                                        const permit = resolvePermit(rawPermit, idx)
                                                        if (!permit) return null
                                                        return (
                                                            <div
                                                                key={permit.id || idx}
                                                                className="group flex items-center justify-between py-2.5 px-2 rounded-xl transition hover:bg-white/[0.04] [html.light_&]:hover:bg-slate-100"
                                                            >
                                                                <div className="flex items-center gap-3 overflow-hidden min-w-0 flex-1">
                                                                    <div className="min-w-0">
                                                                        <span className="truncate block text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] group-hover:text-amber-200 transition" title={permit.name}>
                                                                            {permit.name}
                                                                        </span>
                                                                        <div className="flex items-center gap-1.5 text-xs text-slate-400 [html.light_&]:text-slate-500 mt-0.5">
                                                                            <span>{permit.type.includes('pdf') ? 'PDF' : permit.type.includes('image') ? (isEnglish ? 'Image' : 'Ảnh') : (isEnglish ? 'Document' : 'Tài liệu')}</span>
                                                                            {permit.size && (
                                                                                <>
                                                                                    <span>•</span>
                                                                                    <span>{formatFileSize(permit.size)}</span>
                                                                                </>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                <div className="ml-2 flex shrink-0 items-center gap-1.5">
                                                                    {permit.url ? (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setPreviewDoc(permit)}
                                                                            className="grid size-8 place-items-center rounded-lg border border-white/10 bg-[#1c2747] text-slate-300 hover:border-amber-400/50 hover:bg-[#25335c] hover:text-amber-400 transition shadow-sm cursor-pointer"
                                                                            title={isEnglish ? 'Preview document' : 'Xem tài liệu'}
                                                                        >
                                                                            <Eye className="size-4" />
                                                                        </button>
                                                                    ) : (
                                                                        <span className="text-xs text-slate-500 italic">{isEnglish ? 'No link' : 'Không có link'}</span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            ) : (
                                                <p className="text-xs italic text-slate-500">{isEnglish ? 'No permits attached.' : 'Không có giấy phép đính kèm.'}</p>
                                            )}
                                        </div>
                                    )
                                })()}

                                {/* Event Sessions */}
                                <div className="rounded-[20px] border border-white/5 bg-white/[0.02] p-4 shadow-inner space-y-3.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                    <div className="flex items-center gap-2 border-b border-white/10 [html.light_&]:border-slate-200 pb-3">
                                        <Calendar className="size-5 text-[#C99A47]" />
                                        <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A]">
                                            {isEnglish ? 'Session Schedule' : 'Lịch trình các phiên'}
                                        </h3>
                                    </div>
                                    {event.sessions && event.sessions.length > 0 ? (
                                        <div className="space-y-3">
                                            {event.sessions.map((session, idx) => {
                                                const rawTitle = (session?.session_name || session?.name || '').trim()
                                                const prefix = isEnglish ? 'Session' : 'Phiên'
                                                const sessionTitle = rawTitle
                                                    ? (/^phiên\s*\d+/i.test(rawTitle) ? rawTitle : `${prefix} ${idx + 1}: ${rawTitle}`)
                                                    : `${prefix} ${idx + 1}`
                                                const isPostponed = session?.status === 'POSTPONED'
                                                const isSessionLocked = Array.isArray(event?.sales_blocks) && event.sales_blocks.some(
                                                    (b) => !b.released_at && b.metadata?.scope === 'SESSIONS' && Array.isArray(b.metadata?.session_ids) && b.metadata.session_ids.map(String).includes(String(session.id))
                                                )

                                                return (
                                                    <div key={session.id || idx} className="rounded-xl border border-white/5 bg-white/[0.03] p-3.5 text-slate-300 [html.light_&]:bg-white [html.light_&]:border-slate-200">
                                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                                            <div className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">{sessionTitle}</div>
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                {isPostponed && (
                                                                    <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-700 [html.light_&]:border-amber-300">
                                                                        {isEnglish ? 'Rescheduled (Postponed)' : 'Đã dời lịch (Chờ xử lý)'}
                                                                    </span>
                                                                )}
                                                                {isSessionLocked && (
                                                                    <span className="rounded-full border border-rose-400/35 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-bold text-rose-300 [html.light_&]:bg-rose-50 [html.light_&]:text-rose-700 [html.light_&]:border-rose-300">
                                                                        {isEnglish ? 'Sales Locked' : 'Đang tạm khóa bán'}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="mt-1 text-xs sm:text-[13px] font-medium text-slate-300 [html.light_&]:text-slate-600">
                                                            {formatDate(session?.start_time)} - {formatDate(session?.end_time)}
                                                        </div>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    ) : (
                                        <p className="text-xs italic text-slate-500">{isEnglish ? 'No detailed schedule yet.' : 'Chưa có lịch trình chi tiết.'}</p>
                                    )}
                                </div>

                                {rescheduleRequests.length > 0 && (
                                    <div className="rounded-[20px] border border-amber-500/25 bg-[#0f172e]/90 p-4 shadow-inner space-y-3.5 [html.light_&]:bg-amber-50/40 [html.light_&]:border-amber-200">
                                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3 [html.light_&]:border-amber-200">
                                            <div className="flex items-center gap-2">
                                                <Calendar className="size-5 text-[#C99A47]" />
                                                <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A]">
                                                    {isEnglish ? 'Reschedule Progress & Reopen Sales' : 'Theo dõi dời lịch & Mở bán lại'}
                                                </h3>
                                            </div>
                                        </div>
                                        <div className="space-y-3">
                                            {rescheduleRequests.slice(0, 3).map((req) => {
                                                const stats = req.response_stats || {}
                                                const invStats = req.inventory_stats || {}
                                                const refundStats = req.refund_stats || {}
                                                const isApproved = ['AWAITING_CUSTOMER_RESPONSE', 'PROCESSING_REFUNDS', 'COMPLETED'].includes(req.status)
                                                return (
                                                    <div key={req.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-2.5 [html.light_&]:bg-white [html.light_&]:border-slate-200">
                                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                                                <span className="font-bold text-[#E6C17A] [html.light_&]:text-amber-700">
                                                                    {req.status === 'PENDING_REVIEW' ? (isEnglish ? 'Pending Review' : 'Chờ Admin duyệt')
                                                                        : req.status === 'AWAITING_CUSTOMER_RESPONSE' ? (isEnglish ? 'Awaiting Customer Response' : 'Chờ khách hàng phản hồi')
                                                                        : req.status === 'PROCESSING_REFUNDS' ? (isEnglish ? 'Processing Refunds' : 'Đang xử lý hoàn tiền')
                                                                        : req.status === 'COMPLETED' ? (isEnglish ? 'Completed' : 'Đã hoàn tất lựa chọn')
                                                                        : (isEnglish ? 'Rejected' : 'Đã từ chối')}
                                                                </span>
                                                                {isApproved && (
                                                                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                                                        req.sales_reopened
                                                                            ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300 [html.light_&]:bg-emerald-50 [html.light_&]:text-emerald-700'
                                                                            : 'border-amber-400/35 bg-amber-500/15 text-amber-300 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-700'
                                                                    }`}>
                                                                        {req.sales_reopened
                                                                            ? (isEnglish ? 'Sales Reopened' : 'Đã mở bán lại')
                                                                            : (isEnglish ? 'Sales Locked' : 'Đang tạm khóa bán')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <span className="text-[11px] text-slate-400">{formatDate(req.created_at)}</span>
                                                        </div>

                                                        {isApproved && (
                                                            <>
                                                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                                                                    <div className="rounded-lg bg-black/25 px-2.5 py-1.5 [html.light_&]:bg-slate-50">
                                                                        <span className="text-[10px] text-slate-400 block">{isEnglish ? 'Pending' : 'Chờ phản hồi'}</span>
                                                                        <strong className="text-amber-300 [html.light_&]:text-amber-700">{stats.pending ?? 0}</strong>
                                                                    </div>
                                                                    <div className="rounded-lg bg-black/25 px-2.5 py-1.5 [html.light_&]:bg-slate-50">
                                                                        <span className="text-[10px] text-slate-400 block">{isEnglish ? 'Accepted' : 'Đã đồng ý'}</span>
                                                                        <strong className="text-sky-300 [html.light_&]:text-sky-700">{stats.accepted ?? 0}</strong>
                                                                    </div>
                                                                    <div className="rounded-lg bg-black/25 px-2.5 py-1.5 [html.light_&]:bg-slate-50">
                                                                        <span className="text-[10px] text-slate-400 block">{isEnglish ? 'Refund Req.' : 'Hoàn tiền'}</span>
                                                                        <strong className="text-purple-300 [html.light_&]:text-purple-700">{stats.refund_requested ?? 0}</strong>
                                                                    </div>
                                                                    <div className="rounded-lg bg-black/25 px-2.5 py-1.5 [html.light_&]:bg-slate-50">
                                                                        <span className="text-[10px] text-slate-400 block">{isEnglish ? 'Expired (Kept)' : 'Quá hạn (Bảo lưu)'}</span>
                                                                        <strong className="text-emerald-300 [html.light_&]:text-emerald-700">{stats.expired ?? 0}</strong>
                                                                    </div>
                                                                </div>
                                                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 [html.light_&]:text-slate-600">
                                                                    <span>
                                                                        {isEnglish ? 'Reserved Inventory:' : 'Tồn kho đang bảo lưu:'}{' '}
                                                                        <strong className="text-white [html.light_&]:text-[#0D1B2A]">{invStats.reserved_tickets ?? 0}</strong> / {invStats.total_capacity ?? 0}{' '}
                                                                        ({isEnglish ? 'freed by refund:' : 'đã giải phóng sau hoàn:'} {invStats.refunded_tickets ?? 0})
                                                                        {(refundStats.open > 0 || refundStats.failed > 0) && (
                                                                            <span className="ml-2 text-amber-300 [html.light_&]:text-amber-700">
                                                                                · {refundStats.open || 0} {isEnglish ? 'open refunds' : 'đang hoàn tiền'}, {refundStats.failed || 0} {isEnglish ? 'failed' : 'lỗi'}
                                                                            </span>
                                                                        )}
                                                                    </span>
                                                                    {req.can_reopen_sales ? (
                                                                        <button
                                                                            type="button"
                                                                            disabled={reopeningRequestId === req.id}
                                                                            onClick={async () => {
                                                                                setReopeningRequestId(req.id)
                                                                                try {
                                                                                    await reopenOrganizerRescheduledSales(event.id, req.id, {})
                                                                                    toast.success(isEnglish ? 'Sales reopened for rescheduled sessions.' : 'Đã xác nhận tồn kho và mở bán lại cho các phiên đã dời lịch.')
                                                                                    loadData()
                                                                                } catch (err) {
                                                                                    toast.error(getApiMessage(err, isEnglish ? 'Unable to reopen sales.' : 'Không thể mở bán lại lúc này.'))
                                                                                } finally {
                                                                                    setReopeningRequestId(null)
                                                                                }
                                                                            }}
                                                                            className="rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-4 py-1.5 text-xs font-bold text-[#0b1329] hover:opacity-95 disabled:opacity-50 cursor-pointer"
                                                                        >
                                                                            {reopeningRequestId === req.id
                                                                                ? (isEnglish ? 'Reopening...' : 'Đang mở bán lại...')
                                                                                : (isEnglish ? 'Reopen Sales' : 'Mở bán lại')}
                                                                        </button>
                                                                    ) : !req.sales_reopened && Array.isArray(req.reopen_block_reasons) && req.reopen_block_reasons.length > 0 ? (
                                                                        <span className="text-[11px] text-amber-300 [html.light_&]:text-amber-700">
                                                                            {req.reopen_block_reasons[0]}
                                                                        </span>
                                                                    ) : null}
                                                                </div>
                                                                {!req.sales_reopened && (
                                                                    <p className="text-[11px] text-slate-400">
                                                                        {isEnglish
                                                                            ? 'If you choose not to reopen sales, this session can still run normally for existing valid ticket holders.'
                                                                            : 'Nếu không muốn mở bán thêm vé mới, phiên sự kiện vẫn có thể tiếp tục tổ chức bình thường cho các vé hợp lệ.'}
                                                                    </p>
                                                                )}
                                                            </>
                                                        )}
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )}

                                {/* Seat Map Section - Only for seated events */}
                                {hasSeatMap && (
                                    <div className="rounded-[20px] border border-white/5 bg-white/[0.02] p-4 shadow-inner space-y-3.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 [html.light_&]:border-slate-200 pb-3">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <Armchair className="size-5 text-[#C99A47] shrink-0" />
                                                <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A]">
                                                    {isEnglish ? 'Seat Map' : 'Sơ đồ chỗ ngồi'}
                                                </h3>
                                                {seatMapData?.seats?.length > 0 && (
                                                    <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 border border-amber-500/20 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-800 [html.light_&]:border-amber-200">
                                                        {seatMapData.seats.length} {isEnglish ? 'seats' : 'ghế'}
                                                    </span>
                                                )}
                                            </div>

                                            {seatedSessions.length > 1 && (
                                                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
                                                    {seatedSessions.map((sess, sIdx) => {
                                                        const isSelected = String(sess.id) === effectiveSeatSessionId
                                                        const rawTitle = (sess.session_name || sess.name || '').trim()
                                                        const prefix = isEnglish ? 'Session' : 'Phiên'
                                                        const label = rawTitle
                                                            ? (/^phiên\s*\d+/i.test(rawTitle) ? rawTitle : `${prefix} ${sIdx + 1}: ${rawTitle}`)
                                                            : `${prefix} ${sIdx + 1}`

                                                        return (
                                                            <button
                                                                key={sess.id || sIdx}
                                                                type="button"
                                                                onClick={() => setSelectedSeatSessionId(String(sess.id))}
                                                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                                                                    isSelected
                                                                        ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm font-black'
                                                                        : 'bg-white/5 text-slate-200 border border-white/10 hover:text-white hover:bg-white/10 [html.light_&]:bg-white [html.light_&]:text-slate-800 [html.light_&]:border-slate-300'
                                                                }`}
                                                            >
                                                                {label}
                                                            </button>
                                                        )
                                                    })}
                                                </div>
                                            )}
                                        </div>

                                        {seatMapLoading ? (
                                            <div className="flex flex-col items-center justify-center py-12 gap-3 text-slate-400">
                                                <Loader2 className="size-6 animate-spin text-[#C99A47]" />
                                                <span className="text-xs">
                                                    {isEnglish ? 'Loading seat map data...' : 'Đang tải dữ liệu sơ đồ chỗ ngồi...'}
                                                </span>
                                            </div>
                                        ) : seatMapError ? (
                                            <div className="py-8 text-center text-xs text-rose-400">
                                                {isEnglish ? 'Failed to load seat map data.' : 'Không thể tải dữ liệu sơ đồ chỗ ngồi.'}
                                            </div>
                                        ) : seatMapData?.seats?.length > 0 ? (
                                            <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-950/80 p-3 shadow-inner [html.light_&]:bg-slate-900">
                                                <SeatMapCanvas
                                                    seats={seatMapData.seats}
                                                    ticketTypes={event.ticket_types || []}
                                                    selectedSeatIds={[]}
                                                    seatMap={seatMapData.seat_map}
                                                    readOnly={true}
                                                    centered={true}
                                                />
                                            </div>
                                        ) : (
                                            <p className="text-xs italic text-slate-500 py-4 text-center">
                                                {isEnglish ? 'No seat data configured for this session.' : 'Phiên này chưa có dữ liệu cấu hình ghế.'}
                                            </p>
                                        )}
                                    </div>
                                )}

                                {/* Ticket Types Structure */}
                                <div className="rounded-[20px] border border-white/5 bg-white/[0.02] p-4 shadow-inner space-y-3.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                    <div className="flex items-center justify-between gap-3 border-b border-white/10 [html.light_&]:border-slate-200 pb-3 flex-nowrap overflow-x-auto">
                                        <div className="flex items-center gap-2 shrink-0">
                                            <Tag className="size-5 text-[#C99A47] shrink-0" />
                                            <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A] whitespace-nowrap">
                                                {isEnglish ? 'Ticket Structure' : 'Cơ cấu loại vé'}
                                            </h3>
                                        </div>

                                        <div className="flex items-center gap-2.5 sm:gap-3 flex-nowrap shrink-0">
                                            {groupedTickets.length > 0 && (
                                                <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-slate-400 [html.light_&]:text-slate-600 whitespace-nowrap">
                                                    <span className="font-semibold text-slate-300 [html.light_&]:text-slate-700">
                                                        {isEnglish
                                                            ? `${groupedTickets.length} tiers`
                                                            : `${groupedTickets.length} loại vé`}
                                                    </span>
                                                    <span>•</span>
                                                    <span>
                                                        {isEnglish ? 'Total: ' : 'Tổng: '}
                                                        <strong className="text-white [html.light_&]:text-[#0D1B2A]">
                                                            {totalTicketsCount.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')}
                                                        </strong>{' '}
                                                        {isEnglish ? 'tickets' : 'vé'}
                                                    </span>
                                                    {totalTicketsRevenue > 0 && (
                                                        <>
                                                            <span>•</span>
                                                            <span>
                                                                {isEnglish ? 'Est. revenue: ' : 'Dự thu: '}
                                                                <strong className="text-emerald-400 [html.light_&]:text-emerald-700">
                                                                    {totalTicketsRevenue.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? '₫' : 'đ'}
                                                                </strong>
                                                            </span>
                                                        </>
                                                    )}
                                                </div>
                                            )}

                                            {event.sessions && event.sessions.length > 1 && (
                                                <div className="flex items-center rounded-lg border border-white/10 bg-black/40 p-0.5 [html.light_&]:bg-slate-100 [html.light_&]:border-slate-300 shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={() => setTicketViewMode('grid')}
                                                        className={`flex items-center px-2.5 py-1 rounded-md text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                                                            ticketViewMode === 'grid'
                                                                ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm'
                                                                : 'text-slate-400 hover:text-white [html.light_&]:text-slate-600 [html.light_&]:hover:text-[#0D1B2A]'
                                                        }`}
                                                    >
                                                        <span>{isEnglish ? 'Card format' : 'Dạng thẻ'}</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setTicketViewMode('table')}
                                                        className={`flex items-center px-2.5 py-1 rounded-md text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                                                            ticketViewMode === 'table'
                                                                ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm'
                                                                : 'text-slate-400 hover:text-white [html.light_&]:text-slate-600 [html.light_&]:hover:text-[#0D1B2A]'
                                                        }`}
                                                    >
                                                        <span>{isEnglish ? 'Matrix table' : 'Bảng ma trận'}</span>
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {event.sessions && event.sessions.length > 1 && (
                                        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
                                            <button
                                                type="button"
                                                onClick={() => setSelectedTicketSessionId('ALL')}
                                                className={`px-3 py-1.5 rounded-lg transition whitespace-nowrap cursor-pointer ${
                                                    selectedTicketSessionId === 'ALL'
                                                        ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm font-black'
                                                        : 'bg-white/5 text-slate-200 font-bold border border-white/10 hover:text-white hover:bg-white/10 hover:border-[#C99A47]/40 [html.light_&]:bg-white [html.light_&]:text-slate-800 [html.light_&]:border-slate-300'
                                                }`}
                                            >
                                                {isEnglish ? `All sessions (${event.sessions.length})` : `Tất cả các phiên (${event.sessions.length})`}
                                            </button>
                                            {event.sessions.map((sess, sIdx) => {
                                                const sId = String(sess.id)
                                                const isSelected = selectedTicketSessionId === sId
                                                const rawTitle = (sess.session_name || sess.name || '').trim()
                                                const time = formatShortDate(sess.start_time)
                                                const prefix = isEnglish ? 'Session' : 'Phiên'
                                                const label = rawTitle
                                                    ? (/^phiên\s*\d+/i.test(rawTitle)
                                                        ? (isEnglish ? rawTitle.replace(/^phiên\s*/i, 'Session ') : rawTitle) + (time ? ` (${time})` : '')
                                                        : `${prefix} ${sIdx + 1}: ${rawTitle}${time ? ` (${time})` : ''}`)
                                                    : `${prefix} ${sIdx + 1}${time ? ` (${time})` : ''}`

                                                return (
                                                    <button
                                                        key={sess.id || sIdx}
                                                        type="button"
                                                        onClick={() => setSelectedTicketSessionId(sId)}
                                                        className={`px-3 py-1.5 rounded-lg transition whitespace-nowrap cursor-pointer ${
                                                            isSelected
                                                                ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm font-black'
                                                                : 'bg-white/5 text-slate-200 font-bold border border-white/10 hover:text-white hover:bg-white/10 hover:border-[#C99A47]/40 [html.light_&]:bg-white [html.light_&]:text-slate-800 [html.light_&]:border-slate-300'
                                                        }`}
                                                    >
                                                        {label}
                                                    </button>
                                                )
                                            })}
                                        </div>
                                    )}

                                    {groupedTickets.length === 0 ? (
                                        <p className="text-xs italic text-slate-500">{isEnglish ? 'No ticket types created yet.' : 'Chưa tạo loại vé nào.'}</p>
                                    ) : ticketViewMode === 'table' && event.sessions && event.sessions.length > 1 ? (
                                        <div className="overflow-x-auto rounded-xl border border-white/10 bg-slate-950/60 shadow-inner [html.light_&]:bg-white [html.light_&]:border-slate-200">
                                            <table className="w-full text-left text-xs text-slate-300 border-collapse">
                                                <thead>
                                                    <tr className="border-b border-white/10 bg-white/[0.04] text-[11px] font-bold uppercase tracking-wider text-slate-400 [html.light_&]:bg-slate-100 [html.light_&]:border-slate-200 [html.light_&]:text-slate-600">
                                                        <th className="py-3 px-3.5 whitespace-nowrap">{isEnglish ? 'Ticket Tier' : 'Hạng vé'}</th>
                                                        <th className="py-3 px-3.5 text-right whitespace-nowrap">{isEnglish ? 'Price' : 'Đơn giá'}</th>
                                                        <th className="py-3 px-3.5 text-center whitespace-nowrap min-w-[100px]">{isEnglish ? 'Type' : 'Hình thức'}</th>
                                                        {event.sessions.map((sess, sIdx) => {
                                                            const time = formatShortDate(sess.start_time)
                                                            const rawTitle = (sess.session_name || sess.name || '').trim()
                                                            const prefix = isEnglish ? 'Session' : 'Phiên'
                                                            const sessionTitle = rawTitle && !/^phiên\s*\d+/i.test(rawTitle)
                                                                ? `${prefix} ${sIdx + 1}: ${rawTitle}`
                                                                : `${prefix} ${sIdx + 1}`

                                                            return (
                                                                <th key={sess.id || sIdx} className="py-3 px-3.5 text-center min-w-[130px] whitespace-nowrap">
                                                                    <div className="font-bold text-white [html.light_&]:text-[#0D1B2A]">{sessionTitle}</div>
                                                                    {time && <div className="text-[10px] font-normal text-slate-400 [html.light_&]:text-slate-500 font-mono mt-0.5">{time}</div>}
                                                                </th>
                                                            )
                                                        })}
                                                        <th className="py-3 px-3.5 text-right font-black text-white [html.light_&]:text-[#0D1B2A] whitespace-nowrap">{isEnglish ? 'Total tickets' : 'Tổng vé'}</th>
                                                        <th className="py-3 px-3.5 text-right font-black text-emerald-400 whitespace-nowrap">{isEnglish ? 'Est. revenue' : 'Dự thu'}</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-white/5 [html.light_&]:divide-slate-200 font-medium">
                                                    {groupedTickets.map((t) => {
                                                        const sessionQtyMap = new Map(t.sessions.map((s) => [String(s.sessionId), s.quantity]))
                                                        const revenue = t.totalQuantity * t.price

                                                        return (
                                                            <tr key={t.key} className="hover:bg-white/[0.02] [html.light_&]:hover:bg-slate-50 transition">
                                                                <td className="py-3 px-3.5 font-bold text-white [html.light_&]:text-[#0D1B2A] whitespace-nowrap">
                                                                    {isEnglish ? (translatePhrase(t.name, 'en') || t.name) : t.name}
                                                                </td>
                                                                <td className="py-3 px-3.5 text-right text-emerald-400 font-semibold whitespace-nowrap">
                                                                    {Number(t.price) === 0 ? (isEnglish ? 'Free' : 'Miễn phí') : `${Number(t.price).toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} ${isEnglish ? 'VND' : 'đ'}`}
                                                                </td>
                                                                <td className="py-3 px-3.5 text-center whitespace-nowrap">
                                                                    <span className={`inline-flex items-center justify-center whitespace-nowrap text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                                                                        t.is_seated
                                                                            ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                                                                            : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                                                                    }`}>
                                                                        {t.is_seated ? (isEnglish ? 'Seat' : 'Ghế ngồi') : (isEnglish ? 'Standing' : 'Vé tự do')}
                                                                    </span>
                                                                </td>
                                                                {event.sessions.map((sess, sIdx) => {
                                                                    const qty = sessionQtyMap.get(String(sess.id)) || 0
                                                                    return (
                                                                        <td key={sess.id || sIdx} className="py-3 px-3.5 text-center whitespace-nowrap">
                                                                            <span className="font-bold text-slate-200 [html.light_&]:text-slate-800">{qty.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')}</span>
                                                                            <span className="text-slate-500 text-[10px] ml-1">{isEnglish ? 'tickets' : 'vé'}</span>
                                                                        </td>
                                                                    )
                                                                })}
                                                                <td className="py-3 px-3 text-right font-bold text-white [html.light_&]:text-[#0D1B2A] whitespace-nowrap">
                                                                    {t.totalQuantity.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'tickets' : 'vé'}
                                                                </td>
                                                                <td className="py-3 px-3 text-right font-bold text-emerald-400 whitespace-nowrap">
                                                                    {revenue.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'VND' : 'đ'}
                                                                </td>
                                                            </tr>
                                                        )
                                                    })}
                                                </tbody>
                                                <tfoot>
                                                    <tr className="border-t border-white/10 bg-white/[0.04] text-xs font-black text-white [html.light_&]:bg-slate-100 [html.light_&]:border-slate-200 [html.light_&]:text-[#0D1B2A]">
                                                        <td className="py-3 px-3.5 whitespace-nowrap" colSpan={3}>
                                                            {isEnglish ? 'TOTAL' : 'TỔNG CỘNG'}
                                                        </td>
                                                        {event.sessions.map((sess, sIdx) => {
                                                            const sessTotal = (event.ticket_types || [])
                                                                .filter((tt) => String(tt.event_session_id) === String(sess.id))
                                                                .reduce((sum, tt) => sum + Number(tt.quantity || 0), 0)
                                                            return (
                                                                <td key={sess.id || sIdx} className="py-3 px-3.5 text-center text-indigo-300 [html.light_&]:text-indigo-700 whitespace-nowrap font-bold">
                                                                    {sessTotal.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'tickets' : 'vé'}
                                                                </td>
                                                            )
                                                        })}
                                                        <td className="py-3 px-3.5 text-right text-white [html.light_&]:text-[#0D1B2A] whitespace-nowrap">
                                                            {totalTicketsCount.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'tickets' : 'vé'}
                                                        </td>
                                                        <td className="py-3 px-3.5 text-right text-emerald-400 whitespace-nowrap">
                                                            {totalTicketsRevenue.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'VND' : 'đ'}
                                                        </td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    ) : (
                                        <div className="grid gap-4 sm:grid-cols-2">
                                            {groupedTickets.map((ticket) => {
                                                const isMultiSession = ticket.sessions.length > 1
                                                const isUniform = isMultiSession && ticket.uniqueQuantities.size === 1
                                                const sampleQty = ticket.sessions[0]?.quantity

                                                return (
                                                    <div
                                                        key={ticket.key}
                                                        className="flex flex-col rounded-2xl border border-white/10 bg-white/[0.02] p-4 space-y-3 transition hover:border-white/20 hover:bg-white/[0.03] shadow-sm [html.light_&]:bg-white [html.light_&]:border-slate-200"
                                                    >
                                                        <div className="flex items-start justify-between gap-2">
                                                            <div className="min-w-0 flex-1">
                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                    <h4 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] tracking-wide">
                                                                        {isEnglish ? (translatePhrase(ticket.name, 'en') || ticket.name) : ticket.name}
                                                                    </h4>
                                                                    <span
                                                                        className={`inline-flex items-center whitespace-nowrap text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                                                                            ticket.is_seated
                                                                                ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                                                                                : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                                                                        }`}
                                                                    >
                                                                        {ticket.is_seated ? (isEnglish ? 'Seat' : 'Ghế ngồi') : (isEnglish ? 'Standing' : 'Vé tự do')}
                                                                    </span>
                                                                </div>
                                                                {ticket.description && (
                                                                    <p className="text-[11px] text-slate-400 [html.light_&]:text-slate-500 italic mt-1 line-clamp-2">
                                                                        {ticket.description}
                                                                    </p>
                                                                )}
                                                            </div>
                                                            <div className="text-right shrink-0">
                                                                <span className="text-sm font-black text-emerald-400">
                                                                    {Number(ticket.price) === 0 ? (isEnglish ? 'Free' : 'Miễn phí') : `${Number(ticket.price).toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} ${isEnglish ? 'VND' : 'đ'}`}
                                                                </span>
                                                            </div>
                                                        </div>

                                                        <div className="grid grid-cols-2 gap-2 rounded-xl bg-black/40 border border-white/5 p-2.5 text-xs [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                                            <div>
                                                                <span className="text-[10px] uppercase font-bold text-white [html.light_&]:text-slate-700 tracking-wider block">
                                                                    {isEnglish ? 'Total number of tickets' : 'Tổng số lượng vé'}
                                                                </span>
                                                                <div className="font-extrabold text-white [html.light_&]:text-[#0D1B2A] text-sm mt-0.5">
                                                                    {ticket.totalQuantity.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')}{' '}
                                                                    <span className="text-xs font-normal text-slate-400 [html.light_&]:text-slate-500">{isEnglish ? 'tickets' : 'vé'}</span>
                                                                </div>
                                                            </div>
                                                            <div className="text-right">
                                                                <span className="text-[10px] uppercase font-bold text-white [html.light_&]:text-slate-700 tracking-wider block">
                                                                    {isEnglish
                                                                        ? (isMultiSession ? 'Norms / Session' : 'Sales quantity')
                                                                        : (isMultiSession ? 'Định mức / Phiên' : 'Số lượng bán')}
                                                                </span>
                                                                <div className="font-extrabold text-slate-200 [html.light_&]:text-slate-800 text-sm mt-0.5">
                                                                    {isMultiSession
                                                                        ? (isUniform
                                                                            ? `${sampleQty} ${isEnglish ? 'tickets / session' : 'vé / phiên'}`
                                                                            : `${ticket.sessions.length} ${isEnglish ? (ticket.sessions.length > 1 ? 'sessions' : 'session') : 'phiên'}`)
                                                                        : `${ticket.totalQuantity.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} ${isEnglish ? 'tickets' : 'vé'}`}
                                                                </div>
                                                            </div>
                                                        </div>

                                                        {isMultiSession && selectedTicketSessionId === 'ALL' && (
                                                            <div className="space-y-1.5 pt-1 border-t border-white/5 [html.light_&]:border-slate-200">
                                                                <div className="flex items-center justify-between text-[10px] font-bold text-white [html.light_&]:text-slate-700 uppercase tracking-wider px-1">
                                                                    <span>
                                                                        {isEnglish
                                                                            ? `Allocation by session (${ticket.sessions.length} ${ticket.sessions.length > 1 ? 'sessions' : 'session'})`
                                                                            : `Phân bổ theo phiên (${ticket.sessions.length} phiên)`}
                                                                    </span>
                                                                    <span>{isEnglish ? 'Ticket quantity' : 'Số lượng vé'}</span>
                                                                </div>
                                                                <div className="space-y-1.5">
                                                                    {ticket.sessions.map((s, sIdx) => (
                                                                        <div
                                                                            key={sIdx}
                                                                            className="flex items-center justify-between gap-2.5 rounded-lg bg-white/[0.02] border border-white/5 px-2.5 py-1.5 text-xs transition hover:bg-white/[0.05] [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200"
                                                                        >
                                                                            <div className="flex items-baseline gap-1.5 min-w-0 flex-1 flex-wrap">
                                                                                <span className="font-bold text-indigo-300 [html.light_&]:text-indigo-700 shrink-0">
                                                                                    {isEnglish ? 'Session' : 'Phiên'} {s.sessionIndex}
                                                                                </span>
                                                                                {s.rawSessionName && (
                                                                                    <span className="text-slate-200 [html.light_&]:text-slate-800 font-medium break-words">
                                                                                        • {s.rawSessionName}
                                                                                    </span>
                                                                                )}
                                                                                {s.timeStr && (
                                                                                    <span className="text-slate-400 [html.light_&]:text-slate-500 text-xs font-mono shrink-0">
                                                                                        ({s.timeStr})
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                            <div className="shrink-0 font-bold text-emerald-400 whitespace-nowrap pl-2">
                                                                                {s.quantity.toLocaleString(isEnglish ? 'en-US' : 'vi-VN')} {isEnglish ? 'tickets' : 'vé'}
                                                                            </div>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        )}

                                                        {selectedTicketSessionId !== 'ALL' && (
                                                            <div className="rounded-lg bg-indigo-500/10 border border-indigo-500/20 px-2.5 py-1.5 text-xs text-indigo-300 [html.light_&]:bg-indigo-50 [html.light_&]:border-indigo-200 [html.light_&]:text-indigo-800 flex items-center justify-between">
                                                                <span>{isEnglish ? 'Applied to session:' : 'Áp dụng cho phiên:'}</span>
                                                                <strong className="text-white [html.light_&]:text-[#0D1B2A]">
                                                                    {ticket.sessions[0]?.sessionName || (isEnglish ? 'Selected session' : 'Phiên đã chọn')}
                                                                </strong>
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    )}
                                </div>

                                {/* Refund Policy */}
                                <div className="rounded-[20px] border border-white/5 bg-white/[0.02] p-4 shadow-inner space-y-3.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                                    <div className="flex items-center gap-2 border-b border-white/10 [html.light_&]:border-slate-200 pb-3">
                                        <FileText className="size-5 text-[#C99A47]" />
                                        <h3 className="font-display text-base font-black text-white [html.light_&]:text-[#0D1B2A]">
                                            {isEnglish ? 'Event Refund Policy' : 'Chính sách hoàn tiền sự kiện'}
                                        </h3>
                                    </div>
                                    <div className="text-sm font-medium leading-relaxed text-slate-200 [html.light_&]:text-slate-800">
                                        <div className="flex items-start gap-2.5">
                                            <span className="text-[#C99A47] font-black shrink-0 text-base leading-none mt-0.5">•</span>
                                            <span>
                                                {typeof event.refund_policy === 'string'
                                                    ? event.refund_policy
                                                    : event.refund_policy?.description ||
                                                      (event.refund_policy && typeof event.refund_policy === 'object' && Object.keys(event.refund_policy).length > 0
                                                          ? (event.refund_policy.allow_refund
                                                              ? (isEnglish
                                                                  ? `Allows ticket refunds up to ${event.refund_policy.refund_before_days || 0} days before (Rate: ${event.refund_policy.refund_rate || 100}%)`
                                                                  : `Cho phép hoàn vé trước ${event.refund_policy.refund_before_days || 0} ngày (Tỷ lệ: ${event.refund_policy.refund_rate || 100}%)`)
                                                              : (isEnglish ? 'This event does not support refunds.' : 'Sự kiện không hỗ trợ hoàn tiền.'))
                                                          : (isEnglish ? 'Standard EventHub refund policy applies.' : 'Áp dụng chính sách hoàn vé tiêu chuẩn của EventHub.'))}
                                            </span>
                                        </div>
                                    </div>

                                    {event.refund_policy?.policy_file_url && (
                                        <div className="mt-2 flex items-center justify-between py-2.5 px-2 rounded-xl transition hover:bg-white/[0.04] [html.light_&]:hover:bg-slate-100">
                                            <div className="flex items-center gap-3 overflow-hidden min-w-0 flex-1">
                                                <div className="min-w-0">
                                                    <p className="truncate text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                                                        {event.refund_policy.policy_file_name || (isEnglish ? 'Attached refund policy document.pdf' : 'Tài liệu chính sách hoàn tiền đính kèm.pdf')}
                                                    </p>
                                                    {event.refund_policy.policy_file_size && (
                                                        <p className="text-xs text-slate-400 [html.light_&]:text-slate-500 mt-0.5">
                                                            {formatFileSize(event.refund_policy.policy_file_size)}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => setPreviewDoc({
                                                        name: event.refund_policy.policy_file_name || (isEnglish ? 'Attached refund policy document' : 'Tài liệu chính sách hoàn tiền đính kèm'),
                                                        url: event.refund_policy.policy_file_url,
                                                        type: 'application/pdf',
                                                        size: event.refund_policy.policy_file_size,
                                                    })}
                                                    className="grid size-8 place-items-center rounded-lg bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 hover:text-white transition cursor-pointer"
                                                    title={isEnglish ? 'Preview document' : 'Xem tài liệu'}
                                                >
                                                    <Eye className="size-4" />
                                                </button>
                                                {sanitizeUrl(event.refund_policy.policy_file_url) && (
                                                    <a
                                                        href={sanitizeUrl(event.refund_policy.policy_file_url)}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="grid size-8 place-items-center rounded-lg bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200 transition"
                                                        title={isEnglish ? 'Open in new tab' : 'Mở trong tab mới'}
                                                    >
                                                        <ExternalLink className="size-4" />
                                                    </a>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </OrganizerPanel>
                </div>

                {/* Right column: Stats + AI Demand Prediction */}
                <div className="flex flex-col gap-6">
                    <StatCard
                        icon={Wallet}
                        label={isEnglish ? 'Total Revenue' : 'Tổng doanh thu'}
                        value={formatCurrency(
                            revenueStats?.by_event?.[0]?.gross_revenue ||
                            revenueStats?.overall?.gross_revenue || 0
                        )}
                        accentColor="text-success"
                        accentBg="bg-success/15"
                    />

                    <StatCard
                        icon={Users}
                        label={isEnglish ? 'Checked In' : 'Đã check-in'}
                        value={`${checkinStats?.overall?.checked_in || 0} / ${checkinStats?.overall?.total_tickets || 0}`}
                        sub={isEnglish ? 'Attendees' : 'Khách tham dự'}
                        accentColor="text-primary"
                        accentBg="bg-primary/15"
                    />

                    {/* AI Demand Prediction */}
                    <DemandPredictionCard eventId={eventId} />

                    <WaitingRoomAdminPanel eventId={event.id} />

                    <div className="grid grid-cols-2 gap-4">
                        <Link
                            to={`/organizer/orders?eventId=${event.id}`}
                            className="flex items-center justify-center gap-2 rounded-xl border border-[#C99A47]/50 text-[#E6C17A] hover:bg-[#C99A47]/10 transition px-4 py-2 font-bold text-xs"
                        >
                            {isEnglish ? 'View Orders' : 'Xem đơn hàng'}
                        </Link>
                        <Link
                            to={`/organizer/attendees?eventId=${event.id}`}
                            className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] hover:brightness-110 transition px-4 py-2 font-bold text-xs shadow-sm"
                        >
                            {isEnglish ? 'Attendee List' : 'Danh sách khách'}
                        </Link>
                    </div>
                </div>
            </div>

            {/* Action Modals */}
            {publishTarget && (
                <PublishConfirmModal
                    event={publishTarget}
                    onConfirm={confirmPublish}
                    onClose={closePublishModal}
                    loading={publishLoading}
                />
            )}
            {hideTarget && (
                <ToggleHideConfirmModal
                    event={hideTarget}
                    onConfirm={confirmToggleHide}
                    onClose={closeHideModal}
                    loading={hideLoading}
                />
            )}
            {salesTarget && (
                <ToggleSalesConfirmModal
                    event={salesTarget}
                    onConfirm={confirmToggleSales}
                    onClose={closeSalesModal}
                    loading={salesLoading}
                />
            )}
            {cancelTarget && (
                <CancelOrRequestCancelModal
                    event={cancelTarget}
                    onConfirm={confirmCancel}
                    onClose={closeCancelModal}
                    loading={cancelLoading}
                    error={cancelError}
                />
            )}
            {withdrawTarget && (
                <WithdrawCancelConfirmModal
                    event={withdrawTarget}
                    onConfirm={confirmWithdrawCancellationRequest}
                    onClose={closeWithdrawModal}
                    loading={withdrawLoading}
                />
            )}
            {deleteTarget && (
                <DeleteDraftConfirmModal
                    event={deleteTarget}
                    onConfirm={confirmDelete}
                    onClose={closeDeleteModal}
                    loading={deleteLoading}
                />
            )}
            <DocumentPreviewModal
                doc={previewDoc}
                onClose={() => setPreviewDoc(null)}
            />
            {rescheduleTarget && (
                <RescheduleEventModal
                    event={rescheduleTarget}
                    onClose={() => setRescheduleTarget(null)}
                    onSuccess={loadData}
                />
            )}
        </OrganizerPage>
    )
}

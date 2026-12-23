import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  CheckCircle,
  CreditCard,
  User,
  Mail,
  Phone,
  FileText,
  Copy,
  Check,
  Upload,
  ExternalLink,
  ShieldCheck,
  ChevronRight,
  RefreshCw,
  QrCode,
  Info,
  ChevronLeft,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  fetchOrganizerRefundDetail,
  processOrganizerRefund,
  syncOrganizerRefundPayos,
  fetchOrganizerPaymentChannel,
} from '@/services/refunds.js'
import { uploadOrganizerDocument } from '@/services/uploads.js'
import { sanitizeUrl } from '@/lib/sanitize.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { VIETNAMESE_BANKS, resolveBankName, resolveBankBin } from '@/constants/banks.js'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { translatePhrase } from '@/i18n/phraseDictionary.js'
import { renderCosmicTitle } from '@/lib/formatTitle.jsx'
import { StatusBadge } from '@/components/StatusBadge.jsx'
import { formatRefundReason } from '@/utils/refundPolicy.js'

const getAutoLocale = () =>
  ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
   (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
    ? 'en-US'
    : 'vi-VN'

function formatDateTime(value) {
  if (!value) return 'N/A'
  return new Intl.DateTimeFormat(getAutoLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function formatCurrency(value) {
  if (value === undefined || value === null) return '0 VND'
  const isEn = getAutoLocale() === 'en-US'
  if (isEn) {
    return `${new Intl.NumberFormat('en-US').format(value)} VND`
  }
  return `${new Intl.NumberFormat('vi-VN').format(value)} VND`
}

function formatShortErrorMessage(error) {
  if (!error) return 'Vui lòng chọn phương thức "Chuyển khoản thủ công".'
  const lower = error.toLowerCase()
  if (
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('chưa sẵn sàng') ||
    lower.includes('egress') ||
    lower.includes('gateway') ||
    lower.includes('proxy')
  ) {
    return 'Không thể kết nối máy chủ/proxy Chi hộ PayOS (timeout). Vui lòng thử lại sau hoặc chọn "Chuyển khoản thủ công".'
  }
  if (lower.includes('tạm khóa') || lower.includes('frozen')) {
    return 'Kênh thanh toán/chi hộ PayOS đang tạm khóa khẩn cấp. Vui lòng mở khóa trước khi hoàn tiền tự động.'
  }
  if (lower.includes('chưa bật') || lower.includes('chưa kích hoạt') || lower.includes('601') || lower.includes('api key')) {
    return 'PayOS chưa bật dịch vụ Chi hộ hoặc khóa không hợp lệ. Vui lòng chọn "Chuyển khoản thủ công".'
  }
  if (lower.includes('ip') || lower.includes('whitelist')) {
    return 'IP chưa có trong Whitelist PayOS. Vui lòng chọn "Chuyển khoản thủ công".'
  }
  if (lower.includes('số dư') || lower.includes('balance')) {
    return 'Số dư ví PayOS không đủ. Vui lòng chọn "Chuyển khoản thủ công".'
  }
  if (lower.includes('idempotency') || lower.includes('606')) {
    return 'Trùng mã giao dịch PayOS. Vui lòng thử lại hoặc chuyển thủ công.'
  }
  if (error.length > 95) {
    return error.slice(0, 92) + '...'
  }
  return error
}



function getStatusBadge(status, disputed, isOverdue) {
  if (disputed) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-xs font-bold text-rose-300 shadow-[0_0_10px_rgba(244,63,94,0.25)]">
        <AlertCircle className="size-3.5" /> Khách khiếu nại
      </span>
    )
  }
  if (isOverdue) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/50 bg-red-500/20 px-3 py-1 text-xs font-bold text-red-300 shadow-[0_0_10px_rgba(239,68,68,0.3)] animate-pulse">
        <AlertCircle className="size-3.5" /> Quá hạn SLA
      </span>
    )
  }
  if (status === 'PENDING') {
    return <StatusBadge status={status} label="Chờ duyệt" tone="amber" />
  }
  return <StatusBadge status={status} />
}

export function OrganizerRefundDetailPage() {
  const { isEnglish } = useLanguage()
  const { refundId } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()

  // Selection & Form State
  const [decision, setDecision] = useState('APPROVE') // 'APPROVE' | 'REJECT'
  const [refundMethod, setRefundMethod] = useState('PAYOS') // 'PAYOS' | 'MANUAL_BANK_TRANSFER'
  const [manualStep, setManualStep] = useState(1) // 1: Chuyển tiền | 2: Đối soát
  const [transactionRef, setTransactionRef] = useState('')
  const [organizerNote, setOrganizerNote] = useState('')
  const [rejectReason, setRejectReason] = useState('Không đúng chính sách quy định sự kiện')
  const [isConfirmed, setIsConfirmed] = useState(false)
  const [copiedField, setCopiedField] = useState(null)

  // Payment Channel Query to check if PayOS is configured
  const paymentChannelQuery = useQuery({
    queryKey: ['organizer-payment-channel'],
    queryFn: fetchOrganizerPaymentChannel,
    staleTime: 60 * 1000,
  })
  const paymentChannel = paymentChannelQuery.data
  const isPayOSConnected = Boolean(paymentChannel?.client_id && paymentChannel?.status === 'ACTIVE')
  const isPayOSFrozen = paymentChannel?.status === 'FROZEN'

  // Proof upload state
  const [proofFile, setProofFile] = useState(null)
  const [proofPreviewUrl, setProofPreviewUrl] = useState('')
  const [isUploadingProof, setIsUploadingProof] = useState(false)

  // Fetch refund detail
  const {
    data: item,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['organizer-refund-detail', refundId],
    refetchInterval: (query) => query.state.data?.status === 'PENDING' ? 15000 : false,
    queryFn: () => fetchOrganizerRefundDetail(refundId),
    enabled: Boolean(refundId),
  })

  const isCustomerConfirmed = Boolean(
    item?.audit_trail?.some?.((a) => a.action === 'CONFIRM_REFUND_RECEIVED' || a.action === 'CUSTOMER_CONFIRMED')
  )
  const isDisputed = Boolean(item?.disputed)
  const isCustomerBankConfirmed = Boolean(
    item?.customer_confirmed_bank_at ||
    item?.audit_trail?.some?.((a) => a.action === 'CONFIRM_PAYOUT_BANK' || a.action === 'SUBMIT_PAYOUT_INFO')
  )
  const isOverdue = Boolean(
    item?.due_at &&
    new Date(item.due_at).getTime() < Date.now() &&
    ['APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'PENDING'].includes(item?.status)
  )

  // Calculation breakdown
  const defaultRefundAmount = Number(item?.refund_amount || 0)
  const originalPrice = Number(
    item?.ticket?.final_price ||
    item?.ticket?.unit_price ||
    item?.ticket?.ticket_type?.price ||
    item?.order?.subtotal ||
    defaultRefundAmount ||
    0,
  )
  const subtotal = Number(item?.order?.subtotal || 0)
  const discountAmount = Number(item?.order?.discount_amount || 0)
  const totalAmount = Number(item?.order?.total_amount || 0)

  let actualPaid = Number(item?.ticket?.final_price || 0)
  let discountPercent = 0

  if (!actualPaid || actualPaid === originalPrice) {
    if (subtotal > 0 && discountAmount > 0) {
      const ticketDiscount = Math.round((originalPrice / subtotal) * discountAmount)
      actualPaid = Math.max(0, originalPrice - ticketDiscount)
      discountPercent = Math.round((discountAmount / subtotal) * 100)
    } else if (totalAmount > 0 && totalAmount < originalPrice) {
      actualPaid = totalAmount
      discountPercent = Math.round(((originalPrice - totalAmount) / originalPrice) * 100)
    } else {
      actualPaid = originalPrice
    }
  } else if (originalPrice > actualPaid) {
    discountPercent = Math.round(((originalPrice - actualPaid) / originalPrice) * 100)
  }

  if (totalAmount > 0 && actualPaid > totalAmount) actualPaid = totalAmount
  if (actualPaid <= 0 && defaultRefundAmount > 0) actualPaid = defaultRefundAmount
  if (actualPaid < defaultRefundAmount) actualPaid = defaultRefundAmount

  const rawPolicy = item?.event?.refund_policy
  const policy = typeof rawPolicy === 'string' ? JSON.parse(rawPolicy) : (rawPolicy || {})
  const deadlineDays = policy.deadline_days !== undefined && policy.deadline_days !== null ? Number(policy.deadline_days) : null
  const feePercentage = Math.min(100, Math.max(0, Number(policy.fee_percentage || 0)))
  const refundPercentage = 100 - feePercentage
  const cancellationFee = Math.round((actualPaid * feePercentage) / 100)

  let policyText = ''
  if (policy.allow_refunds === false) {
    policyText = 'Không hỗ trợ hoàn tiền theo chính sách sự kiện'
  } else if (deadlineDays !== null && deadlineDays > 0) {
    policyText = `Hủy trước ${deadlineDays} ngày - Hoàn ${refundPercentage}% (Phí ${feePercentage > 0 ? formatCurrency(cancellationFee) : '0 đ'})`
  } else {
    policyText = `Hoàn ${refundPercentage}% (Phí ${feePercentage > 0 ? formatCurrency(cancellationFee) : '0 đ'})`
  }

  const bankInfo = item?.bank_info || (item?.bank_name ? {
    bank_name: resolveBankName(item.bank_name),
    account_number: item.bank_account_number,
    account_holder: item.bank_account_name,
  } : null)

  const bin = resolveBankBin(bankInfo?.bank_name) || resolveBankBin(item?.bank_name) || '970422'
  const transferMemo = `Hoan tien ${item?.ticket?.ticket_code || item?.order?.order_code || ''}`
  const qrUrl = bankInfo?.account_number
    ? `https://img.vietqr.io/image/${bin}-${bankInfo.account_number}-compact2.png?amount=${defaultRefundAmount}&addInfo=${encodeURIComponent(transferMemo)}&accountName=${encodeURIComponent(bankInfo.account_holder || '')}`
    : null

  const isPending = item?.status === 'PENDING'
  const isFailed = item?.status === 'FAILED'
  const isReconciling = item?.status === 'RECONCILING'
  const isApprovedOrProcessing =
    item?.status === 'APPROVED' ||
    item?.status === 'AWAITING_BANK_INFO' ||
    item?.status === 'PROCESSING' ||
    item?.status === 'REFUND_PROCESSING'
  const isPayosInProgress =
    isReconciling ||
    ((item?.status === 'PROCESSING' || item?.status === 'REFUND_PROCESSING') &&
      Boolean(item?.gateway_refund_ref || item?.execution_mode === 'PAYOS_AUTO'))
  const canProcess = isPending || isFailed || isApprovedOrProcessing

  // Copy helper
  const handleCopy = (text, fieldName, label) => {
    if (!text) return
    navigator.clipboard.writeText(String(text))
    setCopiedField(fieldName)
    toast.success(`Đã sao chép ${label}!`)
    setTimeout(() => setCopiedField(null), 2000)
  }

  // Handle file select
  const handleProofChange = (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast.error('Vui lòng chọn file ảnh hợp lệ (JPG, PNG hoặc WEBP)!')
      return
    }

    if (file.size > 5 * 1024 * 1024) {
      toast.error('Dung lượng ảnh không được vượt quá 5MB!')
      return
    }

    setProofFile(file)
    setProofPreviewUrl(URL.createObjectURL(file))
  }

  const handleRemoveProof = () => {
    setProofFile(null)
    if (proofPreviewUrl) {
      URL.revokeObjectURL(proofPreviewUrl)
      setProofPreviewUrl('')
    }
  }

  // Mutation for processing refund
  const processMutation = useMutation({
    mutationFn: (payload) => processOrganizerRefund(refundId, payload),
    onSuccess: (data) => {
      const nextStatus = data?.status
      if (nextStatus === 'PROCESSING' || nextStatus === 'REFUND_PROCESSING') {
        toast.info(data?.message || 'Đã gửi lệnh chi hộ PayOS. Đang chờ PayOS xác nhận hoàn tất.')
      } else if (nextStatus === 'REJECTED') {
        toast.success(data?.message || 'Đã từ chối yêu cầu hoàn tiền và khôi phục vé cho khách.')
      } else {
        toast.success(data?.message || 'Xử lý yêu cầu hoàn tiền thành công!')
      }
      // Update cache with actual backend status instead of assuming REFUNDED
      queryClient.setQueryData(['organizer-refund-detail', refundId], (prev) => {
        return prev ? { ...prev, ...data, status: data?.status || prev?.status } : data
      })
      queryClient.invalidateQueries({ queryKey: ['organizer-refund-detail', refundId] })
      queryClient.invalidateQueries({ queryKey: ['organizer-refunds'] })
    },
    onError: (err) => {
      const msg = err.response?.data?.message || err.message || 'Không thể xử lý yêu cầu hoàn tiền.'
      toast.error(formatShortErrorMessage(msg))
    },
  })

  const syncPayosMutation = useMutation({
    mutationFn: () => syncOrganizerRefundPayos(refundId),
    onSuccess: (data) => {
      if (data?.status === 'REFUNDED') {
        toast.success('PayOS đã xác nhận hoàn tiền thành công!')
      } else if (data?.status === 'FAILED') {
        toast.error('Giao dịch chi hộ PayOS thất bại. Bạn có thể thử lại hoặc chuyển khoản thủ công.')
      } else {
        toast.info('Lệnh chi hộ vẫn đang được PayOS xử lý.')
      }
      queryClient.invalidateQueries({ queryKey: ['organizer-refund-detail', refundId] })
      queryClient.invalidateQueries({ queryKey: ['organizer-refunds'] })
    },
    onError: (err) => {
      const msg = err.response?.data?.message || err.message || 'Không thể đồng bộ trạng thái PayOS.'
      toast.error(formatShortErrorMessage(msg))
    },
  })

  // Submit PayOS refund
  const handlePayOSSubmit = () => {
    if (!canProcess) return
    processMutation.mutate({
      action: 'APPROVE',
      refund_method: 'PAYOS',
      final_refund_amount: defaultRefundAmount,
      organizer_note: organizerNote.trim() || undefined,
    })
  }

  // Submit Manual refund
  const handleManualSubmit = async () => {
    if (!canProcess) return

    if (!transactionRef.trim()) {
      toast.error('Vui lòng nhập Mã giao dịch ngân hàng!')
      return
    }

    if (!isConfirmed) {
      toast.error('Vui lòng xác nhận bạn đã chuyển đúng số tiền hoàn cho khách hàng!')
      return
    }

    let uploadedProofUrl = ''
    if (proofFile) {
      try {
        setIsUploadingProof(true)
        const uploadRes = await uploadOrganizerDocument(proofFile, { imageOnly: true })
        uploadedProofUrl = uploadRes?.secure_url || uploadRes?.url || ''
      } catch (uploadErr) {
        setIsUploadingProof(false)
        toast.error('Không thể tải ảnh biên lai lên hệ thống: ' + (uploadErr.message || 'Lỗi tải ảnh'))
        return
      } finally {
        setIsUploadingProof(false)
      }
    }

    processMutation.mutate({
      action: 'REFUND',
      refund_method: 'MANUAL_BANK_TRANSFER',
      final_refund_amount: defaultRefundAmount,
      transaction_ref: transactionRef.trim(),
      proof_url: uploadedProofUrl || undefined,
      organizer_note: organizerNote.trim() || undefined,
    })
  }

  // Submit Rejection
  const handleRejectSubmit = () => {
    if (!canProcess) return
    const reasonText = organizerNote.trim() || rejectReason
    if (!reasonText) {
      toast.error('Vui lòng nhập lý do từ chối để gửi cho khách hàng!')
      return
    }

    processMutation.mutate({
      action: 'REJECT',
      reject_reason: rejectReason,
      organizer_note: organizerNote.trim() || rejectReason,
    })
  }

  // Loading State
  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-slate-400 [html.light_&]:text-[#536b88]">
        <RefreshCw className="size-10 animate-spin text-[#E6C17A]" />
        <p className="mt-4 text-sm font-medium">Đang tải thông tin yêu cầu hoàn tiền...</p>
      </div>
    )
  }

  // Error State / Not Found
  if (isError || !item) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center">
        <div className="rounded-full bg-red-500/10 p-4 text-red-400">
          <AlertCircle className="size-10" />
        </div>
        <h3 className="mt-4 text-lg font-bold text-white [html.light_&]:text-[#0D1B2A]">Không tìm thấy yêu cầu hoàn tiền</h3>
        <p className="mt-1 text-sm text-slate-400 [html.light_&]:text-[#536b88]">
          {error?.response?.data?.message || 'Yêu cầu không tồn tại hoặc bạn không có quyền truy cập.'}
        </p>
        <Link
          to="/organizer/refunds"
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-primary [html.light_&]:bg-[#C99A47] px-5 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-primary/90"
        >
          <ArrowLeft className="size-4" />
          Quay lại danh sách yêu cầu
        </Link>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8 text-slate-100 [html.light_&]:text-[#0D1B2A]">
      {/* ─────────────────────────────────────────────────────────────
          SECTION A: HEADER
      ───────────────────────────────────────────────────────────── */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-white/10 [html.light_&]:border-[#C99A47]/30 pb-5">
        <div className="space-y-1">
          <Link
            to="/organizer/refunds"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-white hover:text-white/80 [html.light_&]:text-[#0D1B2A] [html.light_&]:hover:text-[#536b88] transition"
          >
            <ArrowLeft className="size-3.5" />
            Quản lý hoàn tiền
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-3xl font-black tracking-tight">
              {renderCosmicTitle('Xử lý yêu cầu hoàn tiền')}
            </h1>
            <span className="font-mono text-xs font-bold text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2.5 py-0.5 rounded-lg [html.light_&]:text-amber-800 [html.light_&]:bg-amber-100/70 [html.light_&]:border-amber-300">
              #RF-{item.id.slice(0, 8).toUpperCase()}
            </span>
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          MAIN 2-COLUMN LAYOUT
      ───────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Main Processing & Workflow (8 Cols) */}
        <div className="lg:col-span-8 space-y-6">
          {/* ─────────────────────────────────────────────────────────
              SECTION C: REFUND STATUS / TIMELINE
          ───────────────────────────────────────────────────────── */}
          {item.status === 'CANCELLED' ? (
            <div className="rounded-2xl border border-white/10 bg-slate-800 p-5 text-sm text-white">
              Khách hàng đã hủy yêu cầu hoàn tiền lúc {formatDateTime(item.updated_at)}.
            </div>
          ) : (
          <div className="rounded-2xl border border-white/10 bg-[#0f172a] p-5 shadow-xl [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/95 [html.light_&]:shadow-md">
            <h2 className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#536b88] mb-4 flex items-center gap-2">
              <Clock className="size-4 text-primary [html.light_&]:text-[#C99A47]" />
              Tiến trình yêu cầu hoàn tiền
            </h2>
            <div className="relative flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 py-2">
              {/* Step 1: Requested */}
              <div className="flex items-center gap-3 z-10">
                <div className="size-8 rounded-full flex items-center justify-center font-bold text-xs bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20">
                  <Check className="size-4 stroke-[3]" />
                </div>
                <div>
                  <p className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">Khách gửi yêu cầu</p>
                  <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">{formatDateTime(item.requested_at || item.created_at)}</p>
                </div>
              </div>

              <div className="hidden sm:block flex-1 h-0.5 bg-white/10 [html.light_&]:bg-slate-200 mx-2" />

              {/* Step 2: In Review / Processing */}
              <div className="flex items-center gap-3 z-10">
                <div
                  className={`size-8 rounded-full flex items-center justify-center font-bold text-xs ${item.status === 'REFUNDED'
                    ? 'bg-emerald-500 text-slate-950'
                    : item.status === 'REJECTED'
                      ? 'bg-red-500 text-white'
                      : 'bg-primary text-slate-950 ring-4 ring-primary/20 animate-pulse [html.light_&]:bg-[#C99A47] [html.light_&]:text-[#0D1B2A] [html.light_&]:ring-[#C99A47]/30'
                    }`}
                >
                  {item.status === 'REFUNDED' ? (
                    <Check className="size-4 stroke-[3]" />
                  ) : item.status === 'REJECTED' ? (
                    <X className="size-4 stroke-[3]" />
                  ) : (
                    '2'
                  )}
                </div>
                <div>
                  <p className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {item.status === 'REJECTED'
                      ? 'Đã từ chối'
                      : item.status === 'REFUNDED'
                        ? 'Đã duyệt chi'
                        : 'BTC đang xử lý'}
                  </p>
                  <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">
                    {item.status === 'PENDING' ? 'Chờ chọn phương thức' : formatDateTime(item.reviewed_at || item.updated_at)}
                  </p>
                </div>
              </div>

              <div className="hidden sm:block flex-1 h-0.5 bg-white/10 [html.light_&]:bg-slate-200 mx-2" />

              {/* Step 3: Completed */}
              <div className="flex items-center gap-3 z-10">
                <div
                  className={`size-8 rounded-full flex items-center justify-center font-bold text-xs ${item.status === 'REFUNDED'
                    ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20'
                    : item.status === 'REJECTED'
                      ? 'bg-red-500 text-white'
                      : 'bg-white/10 text-slate-500 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-400'
                    }`}
                >
                  {item.status === 'REFUNDED' ? (
                    <Check className="size-4 stroke-[3]" />
                  ) : item.status === 'REJECTED' ? (
                    <X className="size-4 stroke-[3]" />
                  ) : (
                    '3'
                  )}
                </div>
                <div>
                  <p className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {item.status === 'REJECTED' ? 'Từ chối hoàn tiền' : 'Hoàn tiền hoàn tất'}
                  </p>
                  <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">
                    {item.status === 'REFUNDED' ? formatDateTime(item.refunded_at || item.updated_at) : 'Khách nhận tiền'}
                  </p>
                </div>
              </div>
            </div>
          </div>
          )}

          {/* ─────────────────────────────────────────────────────────
              OVERDUE SLA WARNING (Hiển thị khi quá hạn cam kết 7 ngày)
          ───────────────────────────────────────────────────────── */}
          {isOverdue && (
            <div className="rounded-2xl border-2 border-red-500/50 bg-red-500/15 p-5 shadow-xl shadow-red-500/10 [html.light_&]:border-red-400 [html.light_&]:bg-red-50 text-white [html.light_&]:text-red-950 animate-pulse">
              <div className="flex items-start gap-3.5">
                <div className="flex size-10 items-center justify-center rounded-xl bg-red-500/20 text-red-400 [html.light_&]:bg-red-100 [html.light_&]:text-red-600 shrink-0">
                  <AlertCircle className="size-6" />
                </div>
                <div className="flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-red-300 [html.light_&]:text-red-900">
                      Cảnh báo: Đã quá hạn xử lý hoàn tiền (SLA)
                    </h3>
                    <span className="rounded-lg bg-red-500/20 px-2.5 py-1 text-[11px] font-semibold text-red-300 [html.light_&]:bg-red-100 [html.light_&]:text-red-800">
                      Hạn chót: {formatDateTime(item.due_at)}
                    </span>
                  </div>
                  <p className="text-xs text-red-200/90 [html.light_&]:text-red-800 leading-relaxed">
                    Yêu cầu này đã vượt quá thời hạn cam kết xử lý hoàn tiền 7 ngày. Ban tổ chức vui lòng chuyển khoản và tải lên biên lai ngay lập tức để tránh việc tài khoản bị giới hạn quyền tạo sự kiện mới.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ─────────────────────────────────────────────────────────
              DISPUTE BANNER (Hiển thị ngay đầu trang khi có khiếu nại)
          ───────────────────────────────────────────────────────── */}
          {isDisputed && (
            <div className="rounded-2xl border-2 border-rose-500/50 bg-rose-500/15 p-5 shadow-xl shadow-rose-500/10 [html.light_&]:border-rose-400 [html.light_&]:bg-rose-50 text-white [html.light_&]:text-rose-950">
              <div className="flex items-start gap-3.5">
                <div className="flex size-10 items-center justify-center rounded-xl bg-rose-500/20 text-rose-400 [html.light_&]:bg-rose-100 [html.light_&]:text-rose-600 shrink-0">
                  <AlertCircle className="size-6" />
                </div>
                <div className="flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-rose-300 [html.light_&]:text-rose-900">
                      Khách hàng đã gửi khiếu nại
                    </h3>
                    {item.disputed_at && (
                      <span className="rounded-lg bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-300 [html.light_&]:bg-rose-100 [html.light_&]:text-rose-800">
                        Thời gian: {formatDateTime(item.disputed_at)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-rose-200/90 [html.light_&]:text-rose-800 leading-relaxed">
                    <strong>Nội dung khiếu nại:</strong> &ldquo;{item.dispute_reason || 'Khách hàng báo chưa nhận được tiền vào tài khoản ngân hàng sau khi BTC xác nhận hoàn tiền.'}&rdquo;
                  </p>
                  <p className="text-[11px] text-slate-300 [html.light_&]:text-slate-600 pt-1">
                    * Ban tổ chức vui lòng tra soát lại mã giao dịch ngân hàng, kiểm tra lại biên lai đã tải lên hoặc liên hệ khách hàng để đối chiếu. Nếu cần hoàn lại, hãy thực hiện chuyển khoản lại theo biểu mẫu bên dưới.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ─────────────────────────────────────────────────────────
              SECTION D & E: ACTIVE PROCESSING AREA (If Pending or Failed)
          ───────────────────────────────────────────────────────── */}
          {canProcess ? (
            <div className="rounded-2xl border border-white/10 bg-[#0f172a] p-5 sm:p-6 shadow-xl space-y-6 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/95 [html.light_&]:shadow-md">
              {/* ─────────────────────────────────────────────────────
                  1. DECISION SELECTOR: CHẤP NHẬN HOẶC TỪ CHỐI TRƯỚC
              ───────────────────────────────────────────────────── */}
              <div>
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 mb-3">
                  <h2 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] uppercase tracking-wider flex items-center gap-2">
                    <ShieldCheck className="size-4 text-primary [html.light_&]:text-[#C99A47]" />
                    Quyết định xử lý <span className="text-red-400">*</span>
                  </h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Option A: APPROVE */}
                  <div
                    onClick={() => setDecision('APPROVE')}
                    className={`cursor-pointer rounded-xl border p-4 transition-all flex items-start gap-3.5 ${decision === 'APPROVE'
                      ? 'border-emerald-500 bg-emerald-500/10 ring-2 ring-emerald-500 shadow-lg shadow-emerald-500/10 [html.light_&]:bg-emerald-50/80 [html.light_&]:border-emerald-500 [html.light_&]:ring-emerald-500'
                      : 'border-white/10 bg-[#141e36] hover:border-white/20 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/90 [html.light_&]:hover:border-[#C99A47] [html.light_&]:hover:bg-[#F5EBDD]/40'
                      }`}
                  >
                    <div
                      className={`mt-0.5 size-5 rounded-full border flex items-center justify-center shrink-0 ${decision === 'APPROVE'
                        ? 'border-emerald-500 bg-emerald-500 text-slate-950'
                        : 'border-slate-500 [html.light_&]:border-slate-300'
                        }`}
                    >
                      {decision === 'APPROVE' && <Check className="size-3 stroke-[3]" />}
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] flex items-center gap-2">
                        Chấp nhận hoàn tiền
                        {decision === 'APPROVE' && (
                          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-400 [html.light_&]:bg-emerald-100 [html.light_&]:text-emerald-700">
                            Đã chọn
                          </span>
                        )}
                      </h3>
                      <p className="text-xs text-slate-300 [html.light_&]:text-[#536b88] mt-1 leading-relaxed">
                        Đồng ý hoàn lại số tiền <span className="font-bold text-emerald-400 [html.light_&]:text-emerald-700">{formatCurrency(defaultRefundAmount)}</span> theo chính sách hoàn vé.
                      </p>
                    </div>
                  </div>

                  {/* Option B: REJECT */}
                  <div
                    onClick={() => { if (!isPayosInProgress) setDecision('REJECT') }}
                    className={`rounded-xl border p-4 transition-all flex items-start gap-3.5 ${isPayosInProgress ? 'opacity-50 cursor-not-allowed border-white/10 bg-[#141e36]' : 'cursor-pointer ' + (decision === 'REJECT'
                      ? 'border-red-500 bg-red-500/10 ring-2 ring-red-500 shadow-lg shadow-red-500/10 [html.light_&]:bg-red-50/80 [html.light_&]:border-red-500 [html.light_&]:ring-red-500'
                      : 'border-white/10 bg-[#141e36] hover:border-white/20 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/90 [html.light_&]:hover:border-[#C99A47] [html.light_&]:hover:bg-[#F5EBDD]/40')
                      }`}
                  >
                    <div
                      className={`mt-0.5 size-5 rounded-full border flex items-center justify-center shrink-0 ${decision === 'REJECT'
                        ? 'border-red-500 bg-red-500 text-white'
                        : 'border-slate-500 [html.light_&]:border-slate-300'
                        }`}
                    >
                      {decision === 'REJECT' && <X className="size-3 stroke-[3]" />}
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] flex items-center gap-2">
                        Từ chối yêu cầu
                        {decision === 'REJECT' && (
                          <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-400 [html.light_&]:bg-red-100 [html.light_&]:text-red-700">
                            Đã chọn
                          </span>
                        )}
                      </h3>
                      <p className="text-xs text-slate-300 [html.light_&]:text-[#536b88] mt-1 leading-relaxed">
                        Từ chối yêu cầu hoàn tiền nếu không hợp lệ và gửi thông báo lý do đến người mua.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* ─────────────────────────────────────────────────────
                  2. KHI CHỌN CHẤP NHẬN: CHỌN PHƯƠNG THỨC & FORM TƯƠNG ỨNG
              ───────────────────────────────────────────────────── */}
              {decision === 'APPROVE' && (
                <div className="space-y-6 pt-4 border-t border-white/10 [html.light_&]:border-[#C99A47]/20">
                  <div>
                    <h2 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A] uppercase tracking-wider">
                      Chọn phương thức thực hiện hoàn tiền <span className="text-red-400">*</span>
                    </h2>
                  </div>

                  {/* METHOD SELECTION CARDS */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* OPTION 1: PayOS Automatic */}
                    <div
                      onClick={() => setRefundMethod('PAYOS')}
                      className={`relative flex flex-col justify-between p-4 rounded-xl border cursor-pointer transition-all ${refundMethod === 'PAYOS'
                        ? 'border-primary bg-primary/10 shadow-lg shadow-primary/10 ring-2 ring-primary [html.light_&]:border-[#C99A47] [html.light_&]:bg-[#C99A47]/10 [html.light_&]:ring-[#C99A47]'
                        : 'border-white/10 bg-[#141e36] hover:border-white/25 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/90 [html.light_&]:hover:border-[#C99A47] [html.light_&]:hover:bg-[#F5EBDD]/40'
                        }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-bold bg-primary/20 text-primary [html.light_&]:bg-[#C99A47]/20 [html.light_&]:text-[#9a6f1e]">
                              Khuyến nghị
                            </span>
                            {paymentChannelQuery.isLoading ? null : paymentChannelQuery.isError ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/20 [html.light_&]:bg-rose-50 [html.light_&]:text-rose-700 [html.light_&]:border-rose-300">
                                <AlertCircle className="size-3" />
                                Lỗi kiểm tra
                              </span>
                            ) : isPayOSConnected ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 [html.light_&]:bg-emerald-50 [html.light_&]:text-emerald-700 [html.light_&]:border-emerald-300">
                                <span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                Đã kết nối
                              </span>
                            ) : isPayOSFrozen ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/20 [html.light_&]:bg-rose-50 [html.light_&]:text-rose-700 [html.light_&]:border-rose-300">
                                <AlertCircle className="size-3" />
                                Đang tạm khóa
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/20 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-700 [html.light_&]:border-amber-300">
                                <AlertCircle className="size-3" />
                                Chưa kết nối
                              </span>
                            )}
                          </div>
                          <div
                            className={`size-4 rounded-full border flex items-center justify-center ${refundMethod === 'PAYOS' ? 'border-primary bg-primary [html.light_&]:border-[#C99A47] [html.light_&]:bg-[#C99A47]' : 'border-slate-500 [html.light_&]:border-slate-300'
                              }`}
                          >
                            {refundMethod === 'PAYOS' && <div className="size-1.5 rounded-full bg-slate-950" />}
                          </div>
                        </div>
                        <h3 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">Cổng thanh toán PayOS</h3>
                        <p className="text-xs text-slate-300 [html.light_&]:text-[#1B365D] font-medium">Hoàn tiền tự động qua cổng thanh toán</p>
                        <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88] leading-relaxed">
                          Hệ thống tự động gửi lệnh chi hoàn tiền qua API PayOS. Không cần chuyển khoản thủ công.
                        </p>
                      </div>
                    </div>

                    {/* OPTION 2: Manual Bank Transfer */}
                    <div
                      onClick={() => { if (!isPayosInProgress) setRefundMethod('MANUAL_BANK_TRANSFER') }}
                      className={`relative flex flex-col justify-between p-4 rounded-xl border transition-all ${isPayosInProgress ? 'opacity-50 cursor-not-allowed border-white/10 bg-[#141e36]' : 'cursor-pointer ' + (refundMethod === 'MANUAL_BANK_TRANSFER'
                        ? 'border-amber-400 bg-amber-400/10 shadow-lg shadow-amber-400/10 ring-2 ring-amber-400 [html.light_&]:border-amber-500 [html.light_&]:bg-amber-50/80 [html.light_&]:ring-amber-500'
                        : 'border-white/10 bg-[#141e36] hover:border-white/25 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/90 [html.light_&]:hover:border-[#C99A47] [html.light_&]:hover:bg-[#F5EBDD]/40')
                        }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-bold bg-amber-400/20 text-amber-300 [html.light_&]:bg-amber-100 [html.light_&]:text-amber-800">
                            Thủ công (2 bước)
                          </span>
                          <div
                            className={`size-4 rounded-full border flex items-center justify-center ${refundMethod === 'MANUAL_BANK_TRANSFER' ? 'border-amber-400 bg-amber-400 [html.light_&]:border-amber-500 [html.light_&]:bg-amber-500' : 'border-slate-500 [html.light_&]:border-slate-300'
                              }`}
                          >
                            {refundMethod === 'MANUAL_BANK_TRANSFER' && <div className="size-1.5 rounded-full bg-slate-950" />}
                          </div>
                        </div>
                        <h3 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">Chuyển khoản thủ công</h3>
                        <p className="text-xs text-amber-200/90 [html.light_&]:text-amber-800 font-medium">Chuyển trực tiếp qua tài khoản ngân hàng</p>
                        <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88] leading-relaxed">
                          Quét mã VietQR hoặc chuyển khoản trực tiếp, sau đó nhập Transaction ID và tải biên lai đối soát.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* ─────────────────────────────────────────────────
                      FLOW A: PAYOS (TỰ ĐỘNG) HOẶC CẢNH BÁO CHƯA KẾT NỐI
                  ───────────────────────────────────────────────── */}
                  {refundMethod === 'PAYOS' && (
                    <div>
                      {paymentChannelQuery.isError ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 space-y-4">
                          <div className="flex items-start gap-3.5">
                            <div className="rounded-xl bg-rose-500/20 p-2.5 text-rose-400 shrink-0">
                              <AlertCircle className="size-5" />
                            </div>
                            <div className="space-y-1">
                              <h4 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                                Không thể kiểm tra trạng thái kết nối PayOS
                              </h4>
                              <p className="text-xs text-slate-300 [html.light_&]:text-[#536b88] leading-relaxed">
                                Hệ thống gặp lỗi khi tải thông tin kênh thanh toán. Vui lòng thử tải lại hoặc chuyển sang phương thức Chuyển khoản thủ công.
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/5 [html.light_&]:border-rose-200">
                            <button
                              type="button"
                              onClick={() => paymentChannelQuery.refetch()}
                              className="org-btn-primary px-5 py-2.5 text-xs shadow-lg transition cursor-pointer"
                            >
                              <RefreshCw className="size-4" />
                              Thử lại
                            </button>
                            <button
                              type="button"
                              onClick={() => setRefundMethod('MANUAL_BANK_TRANSFER')}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#16223d] px-4 py-2.5 text-xs font-semibold text-slate-200 hover:text-white hover:border-white/25 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-100 [html.light_&]:hover:text-slate-900 transition cursor-pointer"
                            >
                              Chuyển sang Chuyển khoản thủ công
                            </button>
                          </div>
                        </div>
                      ) : isPayOSFrozen ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 space-y-4">
                          <div className="flex items-start gap-3.5">
                            <div className="rounded-xl bg-rose-500/20 p-2.5 text-rose-400 shrink-0">
                              <AlertCircle className="size-5" />
                            </div>
                            <div className="space-y-1">
                              <h4 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
                                Kênh thanh toán PayOS đang tạm khóa khẩn cấp
                              </h4>
                              <p className="text-xs text-slate-300 [html.light_&]:text-[#536b88] leading-relaxed">
                                Kênh thanh toán/chi hộ của bạn đang ở trạng thái tạm khóa. Vui lòng mở khóa trong Cài đặt thanh toán hoặc chọn Chuyển khoản thủ công.
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/5 [html.light_&]:border-rose-200">
                            <button
                              type="button"
                              onClick={() => navigate('/organizer/settings/payment')}
                              className="org-btn-primary px-5 py-2.5 text-xs shadow-lg transition cursor-pointer"
                            >
                              <ExternalLink className="size-4" />
                              Mở Cài đặt thanh toán
                            </button>
                            <button
                              type="button"
                              onClick={() => setRefundMethod('MANUAL_BANK_TRANSFER')}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#16223d] px-4 py-2.5 text-xs font-semibold text-slate-200 hover:text-white hover:border-white/25 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-100 [html.light_&]:hover:text-slate-900 transition cursor-pointer"
                            >
                              Chuyển sang Chuyển khoản thủ công
                            </button>
                          </div>
                        </div>
                      ) : !isPayOSConnected && !paymentChannelQuery.isLoading ? (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 space-y-4">
                          <div className="flex items-start gap-3.5">
                            <div className="rounded-xl bg-amber-500/20 p-2.5 text-amber-400 shrink-0">
                              <AlertCircle className="size-5" />
                            </div>
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <h4 className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">Chưa kết nối Cổng thanh toán PayOS</h4>
                                <span className="rounded bg-amber-500/20 [html.light_&]:bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-300 [html.light_&]:text-amber-800">
                                  Chưa cấu hình
                                </span>
                              </div>
                              <p className="text-xs text-slate-300 [html.light_&]:text-[#536b88] leading-relaxed">
                                Tài khoản của bạn chưa được liên kết hoặc cấu hình kênh thanh toán PayOS (Client ID, API Key, Checksum Key). Để hệ thống có thể hoàn tiền tự động về tài khoản khách hàng, bạn cần thiết lập thông tin PayOS trong trang Cài đặt thanh toán.
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/5 [html.light_&]:border-amber-200">
                            <button
                              type="button"
                              onClick={() => navigate('/organizer/settings/payment')}
                              className="org-btn-primary px-5 py-2.5 text-xs shadow-lg transition"
                            >
                              <ExternalLink className="size-4" />
                              Đến Cài đặt thanh toán để thiết lập ngay
                            </button>
                            <button
                              type="button"
                              onClick={() => setRefundMethod('MANUAL_BANK_TRANSFER')}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#16223d] px-4 py-2.5 text-xs font-semibold text-slate-200 hover:text-white hover:border-white/25 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-100 [html.light_&]:hover:text-slate-900 transition"
                            >
                              Chuyển sang Chuyển khoản thủ công
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          <div>
                            <span className="text-xs font-semibold text-primary [html.light_&]:text-[#C99A47]">Phương thức xử lý</span>
                            <h4 className="text-base font-black text-white [html.light_&]:text-[#0D1B2A]">PayOS - Hoàn tiền tự động</h4>
                          </div>

                          <div className="space-y-1.5 text-xs text-slate-300 [html.light_&]:text-[#536b88]">
                            <p className="font-semibold text-white [html.light_&]:text-[#0D1B2A] flex items-center gap-1.5">
                              <Info className="size-4 text-primary [html.light_&]:text-[#C99A47]" />
                              Quy trình hoàn tiền tự động:
                            </p>
                            <p className="text-[12px] text-slate-300 [html.light_&]:text-[#536b88] leading-relaxed">
                              Hệ thống sẽ kết nối trực tiếp đến cổng PayOS của Ban tổ chức để thực hiện lệnh Chi hộ (Payout) hoàn lại đúng{' '}
                              <span className="font-bold text-emerald-400 [html.light_&]:text-emerald-700">{formatCurrency(defaultRefundAmount)}</span> về tài khoản của khách hàng.
                            </p>
                            <p className="text-[11px] italic text-amber-300/90 [html.light_&]:text-amber-800 pt-1">
                              * Lưu ý: Tài khoản PayOS của BTC cần kích hoạt dịch vụ Chi hộ và có đủ số dư ví chi. Nếu chưa kích hoạt, vui lòng chọn Chuyển khoản thủ công.
                            </p>
                          </div>

                          {/* Organizer Note */}
                          <div>
                            <label className="block text-xs font-semibold text-slate-300 [html.light_&]:text-[#0D1B2A] mb-1">
                              Ghi chú của BTC gửi khách hàng (Tùy chọn)
                            </label>
                            <textarea
                              rows={2}
                              maxLength={500}
                              value={organizerNote}
                              onChange={(e) => setOrganizerNote(e.target.value)}
                              placeholder="Ghi chú thêm gửi đến khách hàng qua email thông báo (tùy chọn)..."
                              className="w-full rounded-lg border border-white/10 bg-[#16223d] p-3 text-xs text-white placeholder-slate-500 focus:border-primary focus:outline-none [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-[#536b88] [html.light_&]:focus:border-[#C99A47]"
                            />
                          </div>

                          {/* In-progress PayOS payout alert + Sync CTA */}
                          {isPayosInProgress && (
                            <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 [html.light_&]:border-amber-300 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-900 space-y-2">
                              <p className="font-semibold flex items-center gap-1.5">
                                <Clock className="size-4 shrink-0" />
                                Lệnh chi hộ PayOS đã được gửi ({item?.gateway_refund_ref || 'Đang xử lý'}) và đang chờ cổng xác nhận hoàn tất.
                              </p>
                              <p className="text-[11px] opacity-90">
                                Vé và tồn kho chỉ được giải phóng sau khi PayOS xác nhận giao dịch thành công.
                              </p>
                            </div>
                          )}

                          {isPayosInProgress && (
                            <div className="mb-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200 [html.light_&]:border-amber-400 [html.light_&]:bg-amber-50 [html.light_&]:text-amber-900">
                              <p className="font-bold">
                                Giao dịch hoàn tiền đang được đối soát với đơn vị thanh toán. Vui lòng không thực hiện lại giao dịch để tránh phát sinh chuyển tiền trùng.
                              </p>
                              {item?.reconcile_note && (
                                <p className="mt-1 opacity-90">{item.reconcile_note}</p>
                              )}
                            </div>
                          )}

                          {/* Submit PayOS / Sync PayOS CTA */}
                          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                            {isPayosInProgress && (
                              <button
                                type="button"
                                disabled={syncPayosMutation.isPending}
                                onClick={() => syncPayosMutation.mutate()}
                                className="inline-flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-5 py-3 text-xs font-bold text-amber-200 hover:bg-amber-500/25 transition disabled:opacity-50 [html.light_&]:border-amber-400 [html.light_&]:bg-amber-100 [html.light_&]:text-amber-900"
                              >
                                <RefreshCw className={`size-4 ${syncPayosMutation.isPending ? 'animate-spin' : ''}`} />
                                {syncPayosMutation.isPending ? 'Đang kiểm tra...' : 'Đồng bộ trạng thái PayOS'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={processMutation.isPending || isPayosInProgress}
                              onClick={handlePayOSSubmit}
                              className="org-btn-primary px-6 py-3 text-xs shadow-lg transition disabled:opacity-50"
                            >
                              {processMutation.isPending ? (
                                <>
                                  <RefreshCw className="size-4 animate-spin" />
                                  Đang kết nối cổng PayOS...
                                </>
                              ) : isPayosInProgress ? (
                                'Đang đối soát / chờ PayOS xác nhận'
                              ) : (
                                'Thực hiện hoàn tiền qua PayOS'
                              )}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ─────────────────────────────────────────────────
                      FLOW B: MANUAL BANK TRANSFER (2-STEP WORKFLOW)
                  ───────────────────────────────────────────────── */}
                  {refundMethod === 'MANUAL_BANK_TRANSFER' && (
                    <div className="space-y-5">
                      {/* Stepper Navigation */}
                      <div className="flex items-center justify-between border-b border-white/10 [html.light_&]:border-[#C99A47]/20 pb-4">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setManualStep(1)}
                            className={`flex items-center gap-2 text-xs font-bold px-3 py-1.5 rounded-lg transition ${manualStep === 1
                              ? 'bg-amber-400 text-slate-950 font-black'
                              : 'bg-white/5 text-slate-300 hover:text-white [html.light_&]:bg-slate-100 [html.light_&]:text-slate-600 [html.light_&]:hover:text-slate-900'
                              }`}
                          >
                            Bước 1: Chuyển tiền
                          </button>
                          <ChevronRight className="size-4 text-slate-500 [html.light_&]:text-slate-400" />
                          <button
                            type="button"
                            onClick={() => setManualStep(2)}
                            className={`flex items-center gap-2 text-xs font-bold px-3 py-1.5 rounded-lg transition ${manualStep === 2
                              ? 'bg-amber-400 text-slate-950 font-black'
                              : 'bg-white/5 text-slate-300 hover:text-white [html.light_&]:bg-slate-100 [html.light_&]:text-slate-600 [html.light_&]:hover:text-slate-900'
                              }`}
                          >
                            Bước 2: Đối soát
                          </button>
                        </div>
                        <span className="text-xs font-bold text-amber-300 [html.light_&]:text-amber-800">
                          Bước {manualStep} / 2
                        </span>
                      </div>

                      {/* STEP 1: CHUYỂN TIỀN (VietQR & Account Info) */}
                      {manualStep === 1 && (
                        <div className="space-y-4">
                          <div>
                            <h4 className="text-sm font-black text-white [html.light_&]:text-[#0D1B2A]">Bước 1: Chuyển khoản hoàn tiền</h4>
                            <p className="text-xs text-slate-400 [html.light_&]:text-[#536b88] mt-0.5">
                              Quét mã VietQR hoặc sao chép thông tin tài khoản bên dưới để chuyển tiền đến khách hàng
                            </p>
                          </div>

                          {/* Customer Confirmation Indicator */}
                          {isCustomerBankConfirmed ? (
                            <div className="flex items-center gap-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 p-3.5 text-xs text-emerald-300 [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-300 [html.light_&]:text-emerald-800">
                              <CheckCircle2 className="size-5 shrink-0 text-emerald-400 [html.light_&]:text-emerald-600" />
                              <div className="space-y-0.5">
                                <p className="font-bold">Khách hàng đã kiểm tra & xác nhận tài khoản nhận tiền</p>
                                <p className="text-[11px] text-emerald-200/90 [html.light_&]:text-emerald-700">
                                  Thông tin tài khoản bên dưới đã được người mua vé chủ động kiểm tra và xác nhận chính xác{item.customer_confirmed_bank_at ? ` (lúc ${formatDateTime(item.customer_confirmed_bank_at)})` : ''}.
                                  {item.due_at && ` Hạn chót hoàn tiền của bạn: ${formatDateTime(item.due_at)}.`}
                                </p>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 p-3.5 text-xs text-amber-300 [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 [html.light_&]:text-amber-800">
                              <Clock className="size-5 shrink-0 text-amber-400 [html.light_&]:text-amber-600" />
                              <div className="space-y-0.5">
                                <p className="font-bold">Đang chờ khách hàng kiểm tra / xác nhận STK</p>
                                <p className="text-[11px] text-amber-200/90 [html.light_&]:text-amber-700">
                                  Thông tin STK bên dưới được tự động trích xuất từ giao dịch mua vé. Khách hàng chưa bấm xác nhận STK này. Thời hạn cam kết 7 ngày của Ban tổ chức sẽ bắt đầu kích hoạt khi khách hàng xác nhận hoặc đổi STK.
                                </p>
                              </div>
                            </div>
                          )}

                          {/* QR and Account Details */}
                          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 py-2">
                            {qrUrl && (
                              <div className="flex flex-col items-center bg-white p-4 sm:p-5 rounded-2xl shadow-xl [html.light_&]:border [html.light_&]:border-slate-200 shrink-0">
                                <img
                                  src={qrUrl}
                                  alt="VietQR Chuyển khoản hoàn tiền"
                                  className="size-60 sm:size-72 object-contain"
                                />
                                <span className="mt-2.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                                  VietQR Chuẩn NAPAS 247
                                </span>
                              </div>
                            )}

                            {/* Account Details with Copy Buttons */}
                            <div className="flex-1 space-y-3 w-full">
                              <div className="flex items-center justify-between border-b border-white/5 [html.light_&]:border-slate-200 pb-2">
                                <span className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">Ngân hàng:</span>
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">{bankInfo?.bank_name || 'N/A'}</span>
                                  {bankInfo?.bank_name && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopy(bankInfo.bank_name, 'bank_name', 'Tên ngân hàng')}
                                      className="p-1 rounded text-slate-400 hover:text-white [html.light_&]:hover:text-slate-900 hover:bg-white/10 [html.light_&]:hover:bg-slate-100 transition"
                                      title="Sao chép tên ngân hàng"
                                    >
                                      {copiedField === 'bank_name' ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between border-b border-white/5 [html.light_&]:border-slate-200 pb-2">
                                <span className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">Số tài khoản:</span>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-sm font-bold text-amber-300 [html.light_&]:text-amber-800">
                                    {bankInfo?.account_number || 'N/A'}
                                  </span>
                                  {bankInfo?.account_number && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopy(bankInfo.account_number, 'account_number', 'Số tài khoản')}
                                      className="p-1 rounded text-slate-400 hover:text-white [html.light_&]:hover:text-slate-900 hover:bg-white/10 [html.light_&]:hover:bg-slate-100 transition"
                                      title="Sao chép số tài khoản"
                                    >
                                      {copiedField === 'account_number' ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between border-b border-white/5 [html.light_&]:border-slate-200 pb-2">
                                <span className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">Chủ tài khoản:</span>
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A] uppercase">
                                    {bankInfo?.account_holder || 'N/A'}
                                  </span>
                                  {bankInfo?.account_holder && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopy(bankInfo.account_holder, 'account_holder', 'Chủ tài khoản')}
                                      className="p-1 rounded text-slate-400 hover:text-white [html.light_&]:hover:text-slate-900 hover:bg-white/10 [html.light_&]:hover:bg-slate-100 transition"
                                      title="Sao chép tên chủ tài khoản"
                                    >
                                      {copiedField === 'account_holder' ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between border-b border-white/5 [html.light_&]:border-slate-200 pb-2">
                                <span className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">Nội dung chuyển khoản:</span>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-semibold text-slate-200 [html.light_&]:text-[#1B365D]">
                                    {transferMemo}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopy(transferMemo, 'memo', 'Nội dung CK')}
                                    className="p-1 rounded text-slate-400 hover:text-white [html.light_&]:hover:text-slate-900 hover:bg-white/10 [html.light_&]:hover:bg-slate-100 transition"
                                    title="Sao chép nội dung chuyển khoản"
                                  >
                                    {copiedField === 'memo' ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                                  </button>
                                </div>
                              </div>

                              <div className="flex items-center justify-between pt-1">
                                <span className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">Số tiền:</span>
                                <span className="font-mono text-sm font-black text-emerald-400 [html.light_&]:text-emerald-700">
                                  {formatCurrency(defaultRefundAmount)}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Notice */}
                          <p className="text-xs text-amber-300/90 [html.light_&]:text-amber-800 italic">
                            * Vui lòng chuyển đúng số tài khoản và số tiền trước khi bấm xác nhận chuyển bước
                          </p>

                          {/* Step 1 Actions */}
                          <div className="flex items-center justify-end pt-2">
                            <button
                              type="button"
                              onClick={() => setManualStep(2)}
                              className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-6 py-3 text-xs font-black text-slate-950 shadow-lg shadow-amber-400/20 hover:bg-amber-300 transition"
                            >
                              Tôi đã chuyển khoản
                              <ChevronRight className="size-4" />
                            </button>
                          </div>
                        </div>
                      )}

                      {/* STEP 2: ĐỐI SOÁT (Transaction ID + Proof Upload) */}
                      {manualStep === 2 && (
                        <div className="space-y-4">
                          <div>
                            <h4 className="text-sm font-black text-white">Bước 2: Nhập thông tin đối soát</h4>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Nhập mã giao dịch ngân hàng và tải lên biên lai chuyển tiền để lưu hồ sơ đối soát
                            </p>
                          </div>

                          {/* Transaction Reference ID */}
                          <div className="space-y-1.5">
                            <label className="block text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">
                              Mã giao dịch ngân hàng <span className="text-red-400">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              value={transactionRef}
                              onChange={(e) => setTransactionRef(e.target.value)}
                              placeholder="Ví dụ: FT260910123456, MB123456789, VCB987654321..."
                              className="w-full rounded-xl border border-white/10 bg-[#121c33] p-3 font-mono text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-[#536b88] [html.light_&]:focus:border-[#C99A47]"
                            />
                            <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">
                              Mã tham chiếu giao dịch hiển thị trên ứng dụng ngân hàng của bạn sau khi chuyển khoản thành công.
                            </p>
                          </div>

                          {/* Proof of Payment File Upload */}
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <label className="block text-xs font-semibold text-slate-300 [html.light_&]:text-[#0D1B2A]">
                                Ảnh chụp biên lai chuyển khoản (Ủy nhiệm chi)
                              </label>
                              <span className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">JPG, PNG, WEBP (Tối đa 5MB)</span>
                            </div>

                            {!proofPreviewUrl ? (
                              <label className="flex flex-col items-center justify-center border-2 border-dashed border-white/15 rounded-xl p-6 cursor-pointer bg-[#121c33]/60 hover:bg-[#121c33] hover:border-amber-400/50 [html.light_&]:border-[#C99A47]/40 [html.light_&]:bg-white/80 [html.light_&]:hover:bg-[#F5EBDD]/40 transition-all group">
                                <Upload className="size-8 text-slate-400 group-hover:text-amber-400 [html.light_&]:text-[#C99A47] transition" />
                                <p className="mt-2 text-xs font-bold text-white [html.light_&]:text-[#0D1B2A]">Bấm để tải ảnh biên lai chuyển khoản</p>
                                <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88] mt-0.5">hoặc kéo thả file ảnh vào đây</p>
                                <input
                                  type="file"
                                  accept="image/jpeg,image/png,image/webp"
                                  className="hidden"
                                  onChange={handleProofChange}
                                />
                              </label>
                            ) : (
                              <div className="rounded-xl border border-white/10 bg-[#121c33] [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/95 p-3 flex items-center justify-between gap-4">
                                <div className="flex items-center gap-3">
                                  <img
                                    src={proofPreviewUrl}
                                    alt="Biên lai xem trước"
                                    className="size-16 rounded-lg object-cover border border-white/10 [html.light_&]:border-slate-200"
                                  />
                                  <div className="space-y-0.5">
                                    <p className="text-xs font-bold text-white [html.light_&]:text-[#0D1B2A] truncate max-w-xs">{proofFile?.name || 'Ảnh biên lai'}</p>
                                    <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">
                                      {proofFile ? `${(proofFile.size / 1024).toFixed(1)} KB` : 'Đã chọn'}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={handleRemoveProof}
                                  className="rounded-lg px-3 py-1.5 text-xs font-bold text-red-400 hover:bg-red-500/10 transition"
                                >
                                  Gỡ bỏ ảnh
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Organizer Note */}
                          <div className="space-y-1.5">
                            <label className="block text-xs font-semibold text-slate-300 [html.light_&]:text-[#0D1B2A]">
                              Ghi chú của BTC gửi khách hàng (Tùy chọn)
                            </label>
                            <textarea
                              rows={2}
                              maxLength={500}
                              value={organizerNote}
                              onChange={(e) => setOrganizerNote(e.target.value)}
                              placeholder="Ghi chú thêm gửi đến khách hàng..."
                              className="w-full rounded-xl border border-white/10 bg-[#141e36] p-3 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-[#536b88] [html.light_&]:focus:border-[#C99A47]"
                            />
                          </div>

                          {/* Confirmation Checkbox */}
                          <label className="flex items-start gap-3 cursor-pointer py-1 select-none">
                            <input
                              type="checkbox"
                              checked={isConfirmed}
                              onChange={(e) => setIsConfirmed(e.target.checked)}
                              className="mt-0.5 size-4 rounded border-slate-600 bg-[#1e293b] [html.light_&]:border-slate-300 [html.light_&]:bg-white text-amber-400 focus:ring-amber-400"
                            />
                            <span className="text-xs text-slate-300 [html.light_&]:text-[#1B365D] font-medium leading-relaxed">
                              Tôi xác nhận đã chuyển đúng số tiền <span className="font-bold text-emerald-400 [html.light_&]:text-emerald-700">{formatCurrency(defaultRefundAmount)}</span> đến tài khoản ngân hàng của khách hàng theo đúng quy định
                            </span>
                          </label>

                          {/* Step 2 Actions */}
                          <div className="flex items-center justify-between pt-2">
                            <button
                              type="button"
                              onClick={() => setManualStep(1)}
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white [html.light_&]:text-[#536b88] [html.light_&]:hover:text-[#0D1B2A] transition"
                            >
                              <ChevronLeft className="size-4" />
                              Quay lại Bước 1
                            </button>
                            <button
                              type="button"
                              disabled={isPayosInProgress || !transactionRef.trim() || !isConfirmed || processMutation.isPending || isUploadingProof}
                              onClick={handleManualSubmit}
                              className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-6 py-3 text-xs font-black text-slate-950 shadow-lg shadow-amber-400/20 hover:bg-amber-300 transition disabled:opacity-50"
                            >
                              {processMutation.isPending || isUploadingProof ? (
                                <>
                                  <RefreshCw className="size-4 animate-spin" />
                                  Đang lưu đối soát...
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="size-4" />
                                  Đã chuyển tiền & Xác nhận
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ─────────────────────────────────────────────────────
                  3. KHI CHỌN TỪ CHỐI: HIỆN FORM TỪ CHỐI TƯƠNG ỨNG
              ───────────────────────────────────────────────────── */}
              {decision === 'REJECT' && (
                <div className="space-y-4 pt-4 border-t border-white/10 [html.light_&]:border-slate-200">
                  <div>
                    <h4 className="text-sm font-black text-white [html.light_&]:text-[#0D1B2A]">Từ chối yêu cầu hoàn tiền</h4>
                    <p className="text-xs text-slate-400 [html.light_&]:text-[#536b88] mt-0.5">
                      Vé sẽ được hoàn trả về trạng thái hợp lệ và thông báo lý do từ chối đến email khách hàng
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-200 [html.light_&]:text-[#0D1B2A] mb-1">
                      Lý do từ chối (Bắt buộc gửi cho khách hàng) <span className="text-red-400">*</span>
                    </label>
                    <textarea
                      rows={3}
                      maxLength={500}
                      value={organizerNote}
                      onChange={(e) => setOrganizerNote(e.target.value)}
                      placeholder="Vui lòng nêu rõ lý do từ chối để khách hàng nắm rõ..."
                      className="w-full rounded-xl border border-white/10 bg-[#141e36] p-3 text-xs text-white placeholder-slate-500 focus:border-red-400 focus:outline-none [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-[#536b88]"
                    />

                    {/* Quick suggestion chips */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">Gợi ý nhanh:</span>
                      {[
                        'Không đúng chính sách quy định sự kiện',
                        'Vé đã qua sử dụng hoặc check-in',
                        'Quá thời hạn yêu cầu hoàn vé',
                        'Thông tin tài khoản nhận tiền chưa chính xác',
                      ].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setOrganizerNote(preset)}
                          className="rounded-lg border border-white/10 bg-[#141e36] px-2.5 py-1 text-[11px] text-slate-300 hover:border-red-400/40 hover:text-white [html.light_&]:border-slate-300 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-700 [html.light_&]:hover:bg-slate-200 [html.light_&]:hover:text-slate-900 transition"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-end pt-2 border-t border-white/5 [html.light_&]:border-slate-200">
                    <button
                      type="button"
                      disabled={isPayosInProgress || !organizerNote.trim() || processMutation.isPending}
                      onClick={handleRejectSubmit}
                      className="inline-flex items-center justify-center rounded-xl bg-red-500 px-6 py-3 text-xs font-black text-white hover:bg-red-400 transition disabled:opacity-50 shadow-lg shadow-red-500/20"
                    >
                      {processMutation.isPending ? (
                        <>
                          <RefreshCw className="size-4 animate-spin" />
                          Đang xử lý...
                        </>
                      ) : (
                        'Xác nhận từ chối'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* ─────────────────────────────────────────────────────────
                SECTION F: COMPLETED / AUDIT INFORMATION
            ───────────────────────────────────────────────────────── */
            <div className="rounded-2xl border border-white/10 bg-[#0f172a] p-5 sm:p-6 shadow-xl space-y-5 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/95 [html.light_&]:shadow-md">
              <div className="flex items-center justify-between border-b border-white/10 [html.light_&]:border-[#C99A47]/20 pb-4">
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-white [html.light_&]:text-[#0D1B2A] flex items-center gap-2">
                    {item.status === 'REFUNDED' ? (
                      <>
                        <CheckCircle className="size-5 text-emerald-400 [html.light_&]:text-emerald-600" />
                        Hồ sơ đối soát hoàn tiền
                      </>
                    ) : item.status === 'REJECTED' ? (
                      <>
                        <XCircle className="size-5 text-red-400 [html.light_&]:text-red-600" />
                        Hồ sơ từ chối hoàn tiền
                      </>
                    ) : (
                      <>
                        <Info className="size-5 text-primary [html.light_&]:text-[#C99A47]" />
                        Thông tin xử lý
                      </>
                    )}
                  </h3>
                  <p className="text-xs text-slate-400 [html.light_&]:text-[#536b88]">
                    {item.status === 'CANCELLED' ? 'Yêu cầu đã kết thúc trước khi duyệt.' : 'Chi tiết giao dịch và đối soát đã được lưu trữ trong hệ thống'}
                  </p>
                </div>
                {getStatusBadge(item.status, item.disputed, isOverdue)}
              </div>

              {/* Status banner for auto-closure */}
              {item.auto_closed_at && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-300 p-4 flex items-start gap-3 text-xs text-emerald-300 [html.light_&]:text-emerald-800 shadow-[0_0_15px_rgba(16,185,129,0.12)]">
                  <CheckCircle className="size-5 text-emerald-400 [html.light_&]:text-emerald-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold text-emerald-200 [html.light_&]:text-emerald-900 text-sm">
                      Yêu cầu hoàn tiền đã hoàn tất tự động
                    </p>
                    <p className="text-emerald-300/90 [html.light_&]:text-emerald-700 leading-relaxed">
                      Hệ thống đã tự động đóng hoàn tất hồ sơ sau 72 giờ không có khiếu nại từ khách hàng ({formatDateTime(item.auto_closed_at)}).
                    </p>
                  </div>
                </div>
              )}

              {/* Status banner for customer confirmation or dispute */}
              {isDisputed && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 [html.light_&]:bg-rose-50 [html.light_&]:border-rose-300 p-4 flex items-start gap-3 text-xs text-rose-300 [html.light_&]:text-rose-800 shadow-[0_0_15px_rgba(244,63,94,0.12)]">
                  <AlertCircle className="size-5 text-rose-400 [html.light_&]:text-rose-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold text-rose-200 [html.light_&]:text-rose-900 text-sm">
                      Khách hàng khiếu nại: Chưa nhận được tiền hoàn
                    </p>
                    <p className="text-rose-300/90 [html.light_&]:text-rose-700 leading-relaxed">
                      Lý do khiếu nại: <strong>{item.dispute_reason || 'Khách hàng báo chưa nhận được tiền vào tài khoản ngân hàng.'}</strong>
                    </p>
                    <p className="text-slate-400 [html.light_&]:text-slate-600 text-[11px] mt-1">
                      Thời gian khiếu nại: {formatDateTime(item.disputed_at || item.updated_at)}. Vui lòng tra soát lại mã giao dịch chuyển tiền hoặc liên hệ khách hàng để đối chiếu.
                    </p>
                  </div>
                </div>
              )}

              {isCustomerConfirmed && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-300 p-4 flex items-center gap-3 text-xs text-emerald-300 [html.light_&]:text-emerald-800">
                  <CheckCircle className="size-5 text-emerald-400 [html.light_&]:text-emerald-600 shrink-0" />
                  <div>
                    <p className="font-bold text-emerald-200 [html.light_&]:text-emerald-900">
                      Khách hàng đã bấm xác nhận đã nhận đủ tiền hoàn
                    </p>
                    <p className="text-emerald-300/80 [html.light_&]:text-emerald-700 mt-0.5">
                      Người mua vé đã xác nhận nhận tiền thành công trên trang chi tiết vé. Hồ sơ hoàn tiền đã hoàn tất mỹ mãn.
                    </p>
                  </div>
                </div>
              )}

              {item.status === 'REFUNDED' && !isCustomerConfirmed && !isDisputed && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 p-4 flex items-center gap-3 text-xs text-amber-300 [html.light_&]:text-amber-800">
                  <Clock className="size-5 text-amber-400 [html.light_&]:text-amber-600 shrink-0" />
                  <div>
                    <p className="font-bold text-amber-200 [html.light_&]:text-amber-900">
                      Đang chờ khách hàng kiểm tra tài khoản và xác nhận nhận tiền
                    </p>
                    <p className="text-amber-300/80 [html.light_&]:text-amber-700 mt-0.5">
                      Lệnh hoàn tiền đã thực hiện. Khách hàng có thể bấm &quot;Tôi đã nhận được tiền&quot; tại trang chi tiết vé của họ.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Xác nhận từ người mua:</span>
                  <div className="font-bold text-xs pt-0.5">
                    {isCustomerConfirmed ? (
                      <span className="text-emerald-400 [html.light_&]:text-emerald-600 flex items-center gap-1.5">
                        <CheckCircle className="size-4" /> Đã xác nhận nhận tiền
                      </span>
                    ) : isDisputed ? (
                      <span className="text-rose-400 [html.light_&]:text-rose-600 flex items-center gap-1.5">
                        <AlertCircle className="size-4" /> Có khiếu nại chưa nhận
                      </span>
                    ) : item.status === 'REFUNDED' ? (
                      <span className="text-amber-400 [html.light_&]:text-amber-600">
                        Chờ khách xác nhận
                      </span>
                    ) : (
                      <span className="text-slate-400 [html.light_&]:text-slate-500">Chưa hoàn tất chi tiền</span>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Phương thức hoàn tiền:</span>
                  <p className="font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {item.refund_method === 'PAYOS'
                      ? 'Cổng thanh toán PayOS (Tự động)'
                      : item.refund_method === 'MANUAL_BANK_TRANSFER'
                        ? 'Chuyển khoản thủ công'
                        : 'Chưa xác định'}
                  </p>
                </div>

                <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Số tiền hoàn:</span>
                  <p className="font-mono font-black text-white [html.light_&]:text-[#0D1B2A] text-sm">
                    {formatCurrency(item.refund_amount)}
                  </p>
                </div>

                {item.transaction_ref && (
                  <div className="sm:col-span-2 rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                    <span className="text-slate-400 [html.light_&]:text-[#536b88]">Mã giao dịch ngân hàng / đối soát:</span>
                    <p className="font-mono font-bold text-white [html.light_&]:text-[#0D1B2A] text-sm">{item.transaction_ref}</p>
                  </div>
                )}

                {item.reject_reason && (
                  <div className="sm:col-span-2 rounded-xl border border-red-500/20 bg-red-500/10 [html.light_&]:border-red-200 [html.light_&]:bg-red-50 p-3.5 space-y-1 text-red-300 [html.light_&]:text-red-700">
                    <span className="font-bold">Lý do từ chối:</span>
                    <p className="text-xs">{item.reject_reason}</p>
                  </div>
                )}

                {item.organizer_note && (
                  <div className="sm:col-span-2 rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                    <span className="text-slate-400 [html.light_&]:text-[#536b88]">Ghi chú của BTC:</span>
                    <p className="text-slate-200 [html.light_&]:text-[#1B365D]">{item.organizer_note}</p>
                  </div>
                )}

                {/* Proof of payment preview */}
                {item.proof_url && (
                  <div className="sm:col-span-2 rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-2 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                    <span className="text-slate-400 [html.light_&]:text-[#536b88] font-bold block">Biên lai chuyển khoản đối soát:</span>
                    <div className="flex items-center gap-4">
                      <a
                        href={sanitizeUrl(item.proof_url) || undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group relative block overflow-hidden rounded-xl border border-white/15 [html.light_&]:border-slate-300"
                      >
                        <img
                          src={item.proof_url}
                          alt="Biên lai hoàn tiền"
                          className="h-28 w-44 object-cover transition-transform group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                          <ExternalLink className="size-5 text-white" />
                        </div>
                      </a>
                      <div className="space-y-1">
                        <a
                          href={sanitizeUrl(item.proof_url) || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-primary [html.light_&]:text-[#C99A47] hover:underline"
                        >
                          Xem ảnh gốc kích thước đầy đủ
                          <ExternalLink className="size-3.5" />
                        </a>
                        <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">Biên lai được lưu trữ an toàn trên máy chủ Cloudinary</p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Người xử lý:</span>
                  <p className="font-bold text-white [html.light_&]:text-[#0D1B2A]">{item.processed_by?.full_name || 'Ban tổ chức'}</p>
                </div>

                <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Thời gian cập nhật:</span>
                  <p className="font-bold text-white [html.light_&]:text-[#0D1B2A]">{formatDateTime(item.refunded_at || item.reviewed_at || item.updated_at)}</p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Summary & Calculation Details (4 Cols) */}
        <div className="lg:col-span-4 space-y-6">
          {/* SECTION B: REFUND REQUEST SUMMARY */}
          <div className="rounded-2xl border border-white/10 bg-[#0f172a] p-5 shadow-xl space-y-4 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white/95 [html.light_&]:shadow-md">
            <h3 className="text-xs font-bold uppercase tracking-wider text-white [html.light_&]:text-[#1B365D] flex items-center gap-2">
              <FileText className="size-4 text-primary [html.light_&]:text-[#C99A47]" />
              Thông tin yêu cầu hoàn tiền
            </h3>

            {/* Event Info */}
            <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-2 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
              <span className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88] font-semibold uppercase tracking-wider">{isEnglish ? 'Event' : 'Sự kiện'}</span>
              <p className="font-bold text-white [html.light_&]:text-[#0D1B2A] text-sm leading-snug">{isEnglish ? (translatePhrase(item.event?.title, 'en') || item.event?.title || 'N/A') : (item.event?.title || 'N/A')}</p>
              {item.event?.start_time && (
                <p className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88]">
                  {formatDateTime(item.event.start_time)}
                </p>
              )}
            </div>

            {/* Ticket / Order Code */}
            <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-2 text-xs [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 [html.light_&]:text-[#536b88]">Mã đơn hàng:</span>
                <span className="font-mono font-bold text-white [html.light_&]:text-[#1B365D]">
                  #{item.order?.order_code || 'N/A'}
                </span>
              </div>
              {Number(item.order_ticket_count) > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Tổng số vé trong đơn:</span>
                  <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">
                    {item.order_ticket_count} vé
                  </span>
                </div>
              )}
              {item.ticket?.ticket_code && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Mã vé liên kết:</span>
                  <span className="font-mono font-bold text-white [html.light_&]:text-[#0D1B2A]">
                    {item.ticket.ticket_code}
                  </span>
                </div>
              )}
              {item.ticket?.ticket_type?.name && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 [html.light_&]:text-[#536b88]">Loại vé:</span>
                  <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">{item.ticket.ticket_type.name}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 border-t border-white/5 [html.light_&]:border-slate-200 pt-2">
                <span className="shrink-0 text-slate-400 [html.light_&]:text-[#536b88]">Hạn chót hoàn tiền:</span>
                {item.due_at ? (
                  <span className={`text-right font-semibold ${isOverdue ? 'text-red-400 font-bold' : 'text-slate-200 [html.light_&]:text-[#0D1B2A]'}`}>
                    {formatDateTime(item.due_at)} {isOverdue && '(Quá hạn)'}
                  </span>
                ) : (
                  <span className="text-right text-white [html.light_&]:text-[#0D1B2A] text-[11px] font-medium">Chưa kích hoạt (Chờ khách xác nhận STK)</span>
                )}
              </div>
            </div>

            {/* Customer Details */}
            <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-2 text-xs [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
              <span className="text-[11px] text-slate-400 [html.light_&]:text-[#536b88] font-semibold uppercase tracking-wider block">Khách hàng</span>
              <p className="font-bold text-white [html.light_&]:text-[#0D1B2A] text-sm">
                {item.customer?.full_name || item.order?.buyer_name || 'Khách hàng'}
              </p>
              <p className="text-slate-300 [html.light_&]:text-[#1B365D] flex items-center gap-1.5 truncate">
                <Mail className="size-3.5 text-slate-400 [html.light_&]:text-[#536b88] shrink-0" />
                {item.customer?.email || item.order?.buyer_email || 'N/A'}
              </p>
              {(item.customer?.phone || item.order?.buyer_phone) && (
                <p className="text-slate-300 [html.light_&]:text-[#1B365D] flex items-center gap-1.5">
                  <Phone className="size-3.5 text-slate-400 [html.light_&]:text-[#536b88] shrink-0" />
                  {item.customer?.phone || item.order?.buyer_phone}
                </p>
              )}
            </div>

            {/* Refund Reason */}
            <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-1 text-xs [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
              <span className="text-slate-400 [html.light_&]:text-[#536b88]">Lý do yêu cầu:</span>
              <p className="font-semibold text-slate-200 [html.light_&]:text-[#1B365D] break-words">{formatRefundReason(item.reason)}</p>
            </div>

            {/* Information Header / Tóm tắt tính toán */}
            <div className="rounded-xl border border-white/10 bg-[#111a2e] p-3.5 space-y-3 [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
              <div className="flex items-center justify-between border-b border-white/5 [html.light_&]:border-slate-200 pb-2 text-xs">
                <span className="text-slate-400 [html.light_&]:text-[#536b88] font-medium">Giá vé thực tế đã trả:</span>
                <div className="font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  {formatCurrency(actualPaid)}
                  {discountPercent > 0 && (
                    <span className="ml-1.5 text-[11px] font-semibold text-emerald-400 [html.light_&]:text-emerald-700">
                      (Đã giảm {discountPercent}%)
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-1 border-b border-white/5 [html.light_&]:border-slate-200 pb-2 text-xs">
                <span className="text-slate-400 [html.light_&]:text-[#536b88] font-medium">Chính sách áp dụng:</span>
                <div className="inline-flex items-center rounded-md bg-cyan-500/10 px-2 py-0.5 text-xs font-semibold text-cyan-300 border border-cyan-500/20 [html.light_&]:bg-cyan-50 [html.light_&]:text-cyan-800 [html.light_&]:border-cyan-300">
                  {policyText}
                </div>
              </div>

              <div className="flex items-center justify-between pt-0.5 text-xs">
                <span className="font-bold text-slate-300 [html.light_&]:text-[#1B365D]">Số tiền hoàn đề xuất:</span>
                <span className="text-base font-black text-emerald-400 [html.light_&]:text-emerald-700">
                  {formatCurrency(defaultRefundAmount)}
                </span>
              </div>
            </div>

            {/* Bank Receiving Info */}
            {bankInfo && (
              <div className="rounded-xl border border-white/5 bg-[#121c33] p-3.5 space-y-2 text-xs [html.light_&]:border-[#C99A47]/20 [html.light_&]:bg-[#FDFBF7] [html.light_&]:shadow-sm">
                <p className="font-bold text-white [html.light_&]:text-[#0D1B2A]">
                  Tài khoản ngân hàng nhận tiền:
                </p>
                <div className="space-y-1 text-slate-200 [html.light_&]:text-[#1B365D] pt-1">
                  <div><span className="text-slate-400 [html.light_&]:text-[#536b88]">Ngân hàng:</span> <span className="font-semibold text-white [html.light_&]:text-[#0D1B2A]">{bankInfo.bank_name || 'N/A'}</span></div>
                  <div><span className="text-slate-400 [html.light_&]:text-[#536b88]">Số tài khoản:</span> <span className="font-mono font-bold text-amber-300 [html.light_&]:text-amber-800">{bankInfo.account_number || 'N/A'}</span></div>
                  <div><span className="text-slate-400 [html.light_&]:text-[#536b88]">Chủ tài khoản:</span> <span className="font-bold text-white [html.light_&]:text-[#0D1B2A] uppercase">{bankInfo.account_holder || 'N/A'}</span></div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

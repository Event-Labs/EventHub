import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  RotateCcw,
  MapPin,
  Clock,
  AlertTriangle,
  X,
  ArrowRight,
  Armchair,
  Ticket,
} from 'lucide-react'
import { Link } from 'react-router-dom'

import {
  acceptRescheduleSchedule,
  requestRescheduleTicketRefund,
} from '@/services/rescheduling.js'
import { fetchRefundPreview } from '@/services/refunds.js'
import { fetchSessionSeats } from '@/services/events.js'
import { VIETNAMESE_BANKS, getBankDisplayName } from '@/constants/banks.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'

const RESPONSE_META = {
  PENDING: {
    vi: 'Chờ bạn xác nhận',
    en: 'Action Required',
    className: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  },
  ACCEPTED: {
    vi: 'Đã đồng ý lịch mới',
    en: 'New Schedule Accepted',
    className: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
  },
  REFUND_REQUESTED: {
    vi: 'Đã yêu cầu hoàn tiền',
    en: 'Refund Requested',
    className: 'border-violet-400/40 bg-violet-500/15 text-violet-200',
  },
  EXPIRED: {
    vi: 'Đã quá hạn phản hồi',
    en: 'Response Window Expired',
    className: 'border-rose-400/40 bg-rose-500/15 text-rose-200',
  },
}

const REASON_LABELS = {
  ORGANIZER_REASON: { vi: 'Lý do từ Ban tổ chức', en: 'Organizer reason' },
  VENUE_INCIDENT: { vi: 'Sự cố địa điểm', en: 'Venue incident' },
  WEATHER_FORCE_MAJEURE: { vi: 'Thời tiết / Bất khả kháng', en: 'Weather / Force majeure' },
  REGULATOR_REQUEST: { vi: 'Yêu cầu từ cơ quan quản lý', en: 'Regulator request' },
  REGULATORY_REQUEST: { vi: 'Yêu cầu từ cơ quan quản lý', en: 'Regulatory request' },
  OTHER: { vi: 'Lý do khác', en: 'Other' },
}

function formatDateTime(value, isEnglish = false) {
  if (!value) return 'N/A'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function formatVenueText(name, address, district, city) {
  return [name, address, district, city].filter(Boolean).join(', ')
}

export function RescheduleActionModals({
  acceptTarget,
  refundTarget,
  onCloseAccept,
  onCloseRefund,
  isEnglish,
  onSuccess,
}) {
  const toast = useToast()
  const queryClient = useQueryClient()

  const [acceptNote, setAcceptNote] = useState('')
  const [chosenSeatId, setChosenSeatId] = useState('')
  const [useCustomBank, setUseCustomBank] = useState(false)
  const [bankName, setBankName] = useState('')
  const [bankAccountNumber, setBankAccountNumber] = useState('')
  const [bankAccountName, setBankAccountName] = useState('')

  useEffect(() => {
    setUseCustomBank(false)
    setBankName('')
    setBankAccountNumber('')
    setBankAccountName('')
  }, [refundTarget?.id])

  const needsSeatChoice = Boolean(acceptTarget?.seat_change_required)

  const seatsQuery = useQuery({
    queryKey: ['session-seats-reschedule', acceptTarget?.event_session_id],
    queryFn: () => fetchSessionSeats(acceptTarget.event_session_id),
    enabled: Boolean(acceptTarget && needsSeatChoice && acceptTarget.event_session_id),
  })

  const previewQuery = useQuery({
    queryKey: ['refund-preview-reschedule', refundTarget?.ticket_id],
    queryFn: () => fetchRefundPreview(refundTarget.ticket_id),
    enabled: Boolean(refundTarget?.ticket_id),
  })

  const previewData = previewQuery.data
  const isFreeTicket = Boolean(previewData && Number(previewData.paid_amount ?? 0) <= 0)
  const originalBankInfo = previewData?.original_bank_info
  const hasOriginalBankInfo = Boolean(
    originalBankInfo?.bank_name || originalBankInfo?.account_number || originalBankInfo?.account_holder,
  )
  const requiresManualBankInput = Boolean(previewData?.requires_bank_info)
  const showBankForm =
    !isFreeTicket &&
    (useCustomBank ||
      requiresManualBankInput ||
      (!previewQuery.isLoading && !hasOriginalBankInfo))

  const availableSeats = (seatsQuery.data?.seats || seatsQuery.data || []).filter(
    (s) => String(s.status || '').toUpperCase() === 'AVAILABLE',
  )

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['my-reschedule-responses'] })
    await queryClient.invalidateQueries({ queryKey: ['my-tickets'] })
    await queryClient.invalidateQueries({ queryKey: ['ticket-detail'] })
    await queryClient.invalidateQueries({ queryKey: ['my-refunds'] })
    onSuccess?.()
  }

  const acceptMutation = useMutation({
    mutationFn: () =>
      acceptRescheduleSchedule(acceptTarget.id, {
        chosen_session_seat_id: chosenSeatId || undefined,
        note: acceptNote.trim() || undefined,
      }),
    onSuccess: async () => {
      toast.success(
        isEnglish
          ? 'Confirmed! Your ticket remains active for the new schedule.'
          : 'Đã xác nhận đồng ý lịch mới. Vé của bạn vẫn giữ nguyên hiệu lực.',
      )
      setAcceptNote('')
      setChosenSeatId('')
      onCloseAccept()
      await invalidateAll()
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Failed to confirm new schedule.' : 'Không thể xác nhận lịch mới.'))
    },
  })

  const refundMutation = useMutation({
    mutationFn: () =>
      requestRescheduleTicketRefund(refundTarget.id, {
        bank_name: showBankForm ? bankName || undefined : undefined,
        bank_account_number: showBankForm ? bankAccountNumber.trim() || undefined : undefined,
        bank_account_name: showBankForm ? bankAccountName.trim() || undefined : undefined,
      }),
    onSuccess: async () => {
      toast.success(
        isEnglish
          ? 'Refund request submitted for this ticket.'
          : 'Đã gửi yêu cầu hoàn tiền cho vé này.',
      )
      setUseCustomBank(false)
      setBankName('')
      setBankAccountNumber('')
      setBankAccountName('')
      onCloseRefund()
      await invalidateAll()
    },
    onError: (err) => {
      toast.error(getApiMessage(err, isEnglish ? 'Failed to submit refund request.' : 'Không thể gửi yêu cầu hoàn tiền.'))
    },
  })

  const handleRefundSubmit = () => {
    if (showBankForm && (!bankName || !bankAccountNumber.trim() || !bankAccountName.trim())) {
      toast.error(
        isEnglish
          ? 'Please enter bank, account number, and account holder name.'
          : 'Vui lòng nhập đầy đủ ngân hàng, số tài khoản và tên chủ tài khoản.',
      )
      return
    }
    refundMutation.mutate()
  }

  return (
    <>
      {/* Accept New Schedule Modal */}
      {acceptTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0d172e] p-6 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">
                {isEnglish ? 'Confirm New Schedule' : 'Xác nhận tham gia theo lịch mới'}
              </h3>
              <button type="button" onClick={onCloseAccept} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 rounded-xl border border-white/10 bg-[#080f23] p-4 text-xs">
              <p className="text-sm font-bold leading-snug text-white">{acceptTarget.event_title}</p>
              <div className="flex items-center gap-2 text-slate-300">
                <CalendarDays className="h-3.5 w-3.5 shrink-0 text-white" />
                <span>
                  <span className="text-slate-400">{isEnglish ? 'Session:' : 'Phiên:'}</span>{' '}
                  <strong className="text-white">{acceptTarget.session_name}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 text-slate-300">
                <Ticket className="h-3.5 w-3.5 shrink-0 text-white" />
                <span>
                  <span className="text-slate-400">{isEnglish ? 'Ticket Code:' : 'Mã vé:'}</span>{' '}
                  <span className="font-mono font-semibold text-[#E6C17A]">{acceptTarget.ticket_code}</span>
                </span>
              </div>
              <div className="flex items-center gap-2 text-emerald-300">
                <Clock className="h-3.5 w-3.5 shrink-0 text-white" />
                <span>
                  {isEnglish ? 'New time:' : 'Thời gian mới:'}{' '}
                  <strong>{formatDateTime(acceptTarget.new_start_time, isEnglish)}</strong>
                </span>
              </div>
              {acceptTarget.new_venue_name && (
                <div className="flex items-start gap-2 text-slate-300">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white" />
                  <span>
                    <span className="text-slate-400">{isEnglish ? 'Venue:' : 'Địa điểm:'}</span> {acceptTarget.new_venue_name}
                  </span>
                </div>
              )}
            </div>

            {needsSeatChoice && (
              <div className="mt-4 space-y-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-amber-200">
                  <Armchair className="h-4 w-4" />
                  {isEnglish
                    ? 'Seat layout changed — select an equivalent seat (optional)'
                    : 'Sơ đồ ghế đã thay đổi — chọn vị trí ghế mới tương đương (tùy chọn)'}
                </div>
                {seatsQuery.isLoading ? (
                  <p className="text-slate-300">{isEnglish ? 'Loading available seats...' : 'Đang tải danh sách ghế trống...'}</p>
                ) : availableSeats.length > 0 ? (
                  <select
                    value={chosenSeatId}
                    onChange={(e) => setChosenSeatId(e.target.value)}
                    className="w-full rounded-xl border border-white/15 bg-[#080f23] px-3 py-2 text-xs text-white focus:border-[#C99A47] focus:outline-none"
                  >
                    <option value="">
                      {isEnglish ? '-- Keep Organizer/system assignment --' : '-- Giữ bố trí tương đương từ Ban tổ chức --'}
                    </option>
                    {availableSeats.slice(0, 120).map((seat) => (
                      <option key={seat.id} value={seat.id}>
                        {seat.label || `${seat.row_label || ''}${seat.seat_number || ''}`}
                        {seat.section_name ? ` (${seat.section_name})` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-slate-300">
                    {acceptTarget.seat_change_reason ||
                      (isEnglish
                        ? 'No manual seats available to pick; you may confirm or request a refund.'
                        : 'Không có ghế trống để tự chọn thêm; bạn có thể xác nhận giữ vé hoặc chọn hoàn tiền.')}
                  </p>
                )}
              </div>
            )}

            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-300">
                {isEnglish ? 'Note (optional)' : 'Ghi chú (không bắt buộc)'}
              </label>
              <textarea
                rows={2}
                value={acceptNote}
                onChange={(e) => setAcceptNote(e.target.value)}
                placeholder={isEnglish ? 'Any note for organizer...' : 'Ghi chú thêm cho Ban tổ chức...'}
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#080f23] px-3 py-2 text-xs text-white focus:border-[#C99A47] focus:outline-none"
              />
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={onCloseAccept}
                className="rounded-full border border-white/15 px-5 py-2.5 text-xs font-medium text-slate-300 hover:bg-white/5 cursor-pointer"
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
              <button
                type="button"
                disabled={acceptMutation.isPending}
                onClick={() => acceptMutation.mutate()}
                className="rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-5 py-2.5 text-xs font-bold text-[#0b1329] hover:opacity-95 disabled:opacity-50 cursor-pointer"
              >
                {acceptMutation.isPending
                  ? isEnglish ? 'Confirming...' : 'Đang xác nhận...'
                  : isEnglish ? 'Confirm & Keep Ticket' : 'Xác nhận giữ vé'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Request Refund Modal */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0d172e] p-6 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">
                {isEnglish ? 'Request Refund Due to Reschedule' : 'Yêu cầu hoàn tiền do dời lịch'}
              </h3>
              <button type="button" onClick={onCloseRefund} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {isEnglish
                ? 'Only this selected ticket will be submitted for refund. Other unaffected tickets or sessions in the same order remain valid.'
                : 'Chỉ vé này được gửi yêu cầu hoàn tiền theo quy trình hoàn tiền của EventHub. Các vé khác trong cùng đơn (nếu thuộc phiên không bị ảnh hưởng) vẫn giữ nguyên hiệu lực.'}
            </p>

            <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-[#080f23] p-3.5 text-xs">
              <div className="flex items-center gap-2 text-slate-300">
                <Ticket className="h-3.5 w-3.5 shrink-0 text-white" />
                <span>
                  <span className="text-slate-400">{isEnglish ? 'Ticket Code:' : 'Mã vé:'}</span>{' '}
                  <span className="font-mono font-bold text-[#E6C17A]">{refundTarget.ticket_code}</span>
                  {refundTarget.ticket_type_name ? ` • ${refundTarget.ticket_type_name}` : ''}
                </span>
              </div>
              <div className="flex items-center gap-2 text-slate-300">
                <CalendarDays className="h-3.5 w-3.5 shrink-0 text-white" />
                <span>
                  <span className="text-slate-400">{isEnglish ? 'Session:' : 'Phiên:'}</span>{' '}
                  <strong className="text-white">{refundTarget.session_name}</strong>
                </span>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {previewQuery.isLoading ? (
                <div className="rounded-xl border border-white/10 bg-[#080f23] p-3.5 text-xs text-slate-300">
                  {isEnglish
                    ? 'Loading payment bank account information...'
                    : 'Đang tải thông tin tài khoản thanh toán lúc mua vé...'}
                </div>
              ) : isFreeTicket ? (
                <div className="rounded-xl border border-white/10 bg-[#080f23] p-3.5 text-xs text-slate-300">
                  {isEnglish
                    ? 'Free ticket — no bank transfer is required.'
                    : 'Vé miễn phí — không phát sinh chuyển khoản hoàn tiền.'}
                </div>
              ) : !showBankForm ? (
                <div className="rounded-xl border border-white/10 bg-[#080f23] p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-white">
                      {isEnglish
                        ? 'Bank account used when purchasing ticket'
                        : 'Thông tin tài khoản lúc mua vé'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setUseCustomBank(true)}
                      className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-medium text-[#E6C17A] transition hover:border-[#C99A47] hover:bg-[#C99A47]/10 cursor-pointer"
                    >
                      {isEnglish ? 'Use another account' : 'Chỉnh sửa / Đổi tài khoản'}
                    </button>
                  </div>

                  <dl className="mt-2.5 grid gap-1.5 text-xs">
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-400">{isEnglish ? 'Bank:' : 'Ngân hàng:'}</dt>
                      <dd className="text-right font-medium text-white">
                        {originalBankInfo?.bank_name || 'N/A'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-400">{isEnglish ? 'Account Number:' : 'Số tài khoản:'}</dt>
                      <dd className="text-right font-mono font-medium text-white">
                        {originalBankInfo?.account_number || 'N/A'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-400">{isEnglish ? 'Account Holder:' : 'Tên chủ tài khoản:'}</dt>
                      <dd className="text-right font-medium uppercase text-white">
                        {originalBankInfo?.account_holder || 'N/A'}
                      </dd>
                    </div>
                  </dl>

                  <p className="mt-2.5 text-[11px] text-slate-400">
                    {isEnglish
                      ? 'Please verify the refund destination above. Click edit if you want to receive the refund in a different account.'
                      : 'Vui lòng kiểm tra thông tin nhận hoàn tiền. Nếu muốn nhận qua tài khoản khác, bạn có thể chỉnh sửa lại.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-white/10 bg-[#080f23] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-white">
                      {isEnglish ? 'Receiving Bank Account' : 'Thông tin tài khoản ngân hàng nhận tiền'}
                    </p>
                    {hasOriginalBankInfo && !requiresManualBankInput && (
                      <button
                        type="button"
                        onClick={() => {
                          setUseCustomBank(false)
                          setBankName('')
                          setBankAccountNumber('')
                          setBankAccountName('')
                        }}
                        className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/5 cursor-pointer"
                      >
                        {isEnglish ? 'Use purchase account' : 'Dùng tài khoản lúc mua vé'}
                      </button>
                    )}
                  </div>

                  {requiresManualBankInput && (
                    <p className="text-[11px] text-amber-300">
                      {isEnglish
                        ? 'Your original payment method does not support automatic refund. Please enter your receiving bank details.'
                        : 'Phương thức thanh toán ban đầu qua ví trung gian không hỗ trợ hoàn tự động. Vui lòng nhập tài khoản ngân hàng nhận tiền.'}
                    </p>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      {isEnglish ? 'Bank' : 'Ngân hàng nhận tiền'} <span className="text-rose-400">*</span>
                    </label>
                    <select
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/15 bg-[#0d172e] px-3 py-2 text-xs text-white focus:border-[#C99A47] focus:outline-none"
                    >
                      <option value="">{isEnglish ? '-- Select bank --' : '-- Chọn ngân hàng --'}</option>
                      {VIETNAMESE_BANKS.map((bank) => (
                        <option key={bank.code} value={bank.shortName || bank.code}>
                          {getBankDisplayName(bank)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        {isEnglish ? 'Account Number' : 'Số tài khoản'} <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={bankAccountNumber}
                        onChange={(e) => setBankAccountNumber(e.target.value)}
                        placeholder="VD: 0123456789"
                        className="mt-1 w-full rounded-xl border border-white/15 bg-[#0d172e] px-3 py-2 text-xs text-white focus:border-[#C99A47] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        {isEnglish ? 'Account Holder Name' : 'Tên chủ tài khoản'} <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={bankAccountName}
                        onChange={(e) => setBankAccountName(e.target.value.toUpperCase())}
                        placeholder="VD: NGUYEN VAN A"
                        className="mt-1 w-full rounded-xl border border-white/15 bg-[#0d172e] px-3 py-2 text-xs uppercase text-white focus:border-[#C99A47] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={onCloseRefund}
                className="rounded-full border border-white/15 px-5 py-2.5 text-xs font-medium text-slate-300 hover:bg-white/5 cursor-pointer"
              >
                {isEnglish ? 'Close' : 'Đóng'}
              </button>
              <button
                type="button"
                disabled={refundMutation.isPending || previewQuery.isLoading}
                onClick={handleRefundSubmit}
                className="rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-5 py-2.5 text-xs font-bold text-[#0b1329] hover:opacity-95 disabled:opacity-50 cursor-pointer"
              >
                {refundMutation.isPending
                  ? isEnglish ? 'Submitting...' : 'Đang gửi...'
                  : isEnglish ? 'Confirm Refund Request' : 'Gửi yêu cầu hoàn tiền'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export function RescheduleResponsesSection({ responses = [], isEnglish = false, onChanged }) {
  const [acceptTarget, setAcceptTarget] = useState(null)
  const [refundTarget, setRefundTarget] = useState(null)

  if (!responses || responses.length === 0) return null

  const pendingCount = responses.filter((r) => r.response_status === 'PENDING').length

  return (
    <section className="mt-6 rounded-2xl border border-[#C99A47]/40 bg-gradient-to-br from-[#0f1c38] via-[#0d172e] to-[#0a1326] p-5 shadow-[0_0_30px_rgba(201,154,71,0.12)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-[#C99A47]/40 bg-[#C99A47]/15 text-[#E6C17A]">
            <CalendarClock className="size-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-bold text-white">
              {isEnglish ? 'Schedule Change Notices for Your Tickets' : 'Thông báo dời lịch sự kiện cho vé của bạn'}
            </h2>
            <p className="text-xs text-slate-300">
              {pendingCount > 0
                ? isEnglish
                  ? `You have ${pendingCount} ticket(s) waiting for your decision before the deadline.`
                  : `Bạn có ${pendingCount} vé đang chờ xác nhận đồng ý lịch mới hoặc yêu cầu hoàn tiền.`
                : isEnglish
                ? 'Your schedule change choices and refund tracking.'
                : 'Theo dõi các phản hồi dời lịch và hoàn tiền cho vé bị ảnh hưởng.'}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {responses.map((item) => {
          const meta = RESPONSE_META[item.response_status] || RESPONSE_META.PENDING
          const reason = REASON_LABELS[item.reason_code] || { vi: item.reason_code, en: item.reason_code }
          const oldVenue = formatVenueText(item.old_venue_name, item.old_venue_address, item.old_venue_district, item.old_venue_city)
          const newVenue = formatVenueText(item.new_venue_name, item.new_venue_address, item.new_venue_district, item.new_venue_city)

          return (
            <div
              key={item.id}
              className="rounded-xl border border-white/10 bg-[#080f23]/80 p-4 transition hover:border-[#C99A47]/40"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${meta.className}`}>
                      {isEnglish ? meta.en : meta.vi}
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#E6C17A]">{item.ticket_code}</span>
                    {item.seat_label && (
                      <span className="text-xs text-slate-300">
                        · {isEnglish ? 'Seat' : 'Ghế'} {item.seat_label}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1.5 text-sm sm:text-base font-bold text-white">
                    <Link to={`/tickets/${item.ticket_id}`} className="hover:text-[#E6C17A]">
                      {item.event_title}
                    </Link>
                  </h3>
                  <p className="text-xs text-slate-400">
                    {item.session_name} • {item.ticket_type_name} • {isEnglish ? 'Reason:' : 'Lý do:'}{' '}
                    {isEnglish ? reason.en : reason.vi}
                  </p>
                </div>

                {(item.response_deadline || item.response_deadline_at) && item.response_status === 'PENDING' && (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-200">
                    <Clock className="size-3.5" />
                    <span>
                      {isEnglish ? 'Respond before:' : 'Hạn phản hồi:'} {formatDateTime(item.response_deadline || item.response_deadline_at, isEnglish)}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-3 grid gap-2.5 sm:grid-cols-2 text-xs">
                <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">
                    {isEnglish ? 'Previous Schedule' : 'Lịch cũ'}
                  </p>
                  <p className="mt-1 text-slate-300 line-through decoration-rose-400/60">
                    {formatDateTime(item.old_start_time, isEnglish)}
                  </p>
                  {oldVenue && (
                    <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
                      <MapPin className="size-3 shrink-0" />
                      {oldVenue}
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/[0.06] p-3">
                  <p className="text-[11px] font-semibold uppercase text-emerald-300 flex items-center gap-1">
                    <ArrowRight className="size-3" />
                    {isEnglish ? 'New Schedule' : 'Lịch tổ chức mới'}
                  </p>
                  <p className="mt-1 font-bold text-white">
                    {formatDateTime(item.new_start_time, isEnglish)} → {formatDateTime(item.new_end_time, isEnglish)}
                  </p>
                  {(newVenue || oldVenue) && (
                    <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-200">
                      <MapPin className="size-3 shrink-0 text-emerald-300" />
                      {newVenue || oldVenue}
                    </p>
                  )}
                </div>
              </div>

              {item.seat_change_required && item.response_status === 'PENDING' && (
                <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>
                    {item.seat_change_reason ||
                      (isEnglish
                        ? 'Venue or seat layout changed. When accepting the new schedule, you can choose an equivalent seat.'
                        : 'Địa điểm / sơ đồ ghế có thay đổi. Khi xác nhận giữ vé, bạn có thể chọn lại ghế tương đương.')}
                  </span>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                <Link
                  to={`/tickets/${item.ticket_id}`}
                  className="text-xs font-semibold text-[#E6C17A] hover:underline"
                >
                  {isEnglish ? 'View ticket details →' : 'Xem chi tiết vé →'}
                </Link>

                {item.response_status === 'PENDING' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRefundTarget(item)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 cursor-pointer"
                    >
                      <RotateCcw className="size-3.5" />
                      {isEnglish ? 'Request Refund' : 'Yêu cầu hoàn tiền'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAcceptTarget(item)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-3.5 py-2 text-xs font-bold text-[#0b1329] hover:opacity-95 cursor-pointer"
                    >
                      <CheckCircle2 className="size-3.5" />
                      {isEnglish ? 'Accept New Schedule' : 'Đồng ý lịch mới'}
                    </button>
                  </div>
                )}

                {item.response_status === 'REFUND_REQUESTED' && item.refund_code && (
                  <span className="text-xs text-violet-200">
                    {isEnglish ? 'Refund:' : 'Hoàn tiền:'} <strong>{item.refund_code}</strong> ({item.refund_status})
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <RescheduleActionModals
        acceptTarget={acceptTarget}
        refundTarget={refundTarget}
        onCloseAccept={() => setAcceptTarget(null)}
        onCloseRefund={() => setRefundTarget(null)}
        isEnglish={isEnglish}
        onSuccess={onChanged}
      />
    </section>
  )
}

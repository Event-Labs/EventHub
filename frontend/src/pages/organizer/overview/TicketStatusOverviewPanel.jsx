import { useState } from 'react'
import { useLanguage } from '@/i18n/LanguageContext.jsx'

const getAutoLocale = () =>
  ((typeof document !== 'undefined' && document.documentElement.lang === 'en') ||
   (typeof localStorage !== 'undefined' && localStorage.getItem('eventhub_locale') === 'en'))
    ? 'en-US'
    : 'vi-VN'

function fmtNumber(n) {
  return Number(n || 0).toLocaleString(getAutoLocale())
}

function fmtRatePercent(rate) {
  const n = Number(rate) || 0
  if (n === 0) return '0%'
  if (n >= 10) return `${n.toFixed(1)}%`
  if (n >= 1) return `${n.toFixed(1)}%`
  if (n >= 0.1) return `${n.toFixed(2)}%`
  if (n >= 0.01) return `${n.toFixed(2)}%`
  return `${n.toFixed(3)}%`
}

export function TicketStatusOverviewPanel({
  dashboard = {},
  checkinStats = null,
}) {
  const [hoveredSegment, setHoveredSegment] = useState(null)

  const used = Number(dashboard?.checked_in_tickets ?? checkinStats?.overall?.checked_in ?? 0)
  const valid = Number(dashboard?.valid_tickets ?? checkinStats?.overall?.valid ?? 0)
  const cancelled = Number(dashboard?.cancelled_tickets ?? checkinStats?.overall?.cancelled ?? 0)

  // Denominator 1: Valid tickets (strictly excludes cancelled tickets)
  const validTickets = used + valid
  const checkinRateOfValid = validTickets > 0 ? (used / validTickets) * 100 : 0
  const notCheckedInRateOfValid = validTickets > 0 ? (valid / validTickets) * 100 : 0

  // Denominator 2: Total issued tickets (for 100% stacked bar)
  const totalIssued = used + valid + cancelled
  const barDenominator = Math.max(totalIssued, 1)

  const pctUsed = totalIssued > 0 ? (used / barDenominator) * 100 : 0
  const pctValid = totalIssued > 0 ? (valid / barDenominator) * 100 : 0
  const pctCancelled = totalIssued > 0 ? (cancelled / barDenominator) * 100 : 0

  const { isEnglish } = useLanguage()

  const ticketUnit = isEnglish ? 'tickets' : 'vé'
  const validLabel = isEnglish ? 'valid tickets' : 'vé hợp lệ'
  const issuedLabel = isEnglish ? 'of total issued' : 'tổng phát hành'

  const tooltipContent = {
    checked_in: {
      dotClass: 'bg-[#10B981]',
      pillClass:
        'border-emerald-500/40 bg-slate-950/95 text-emerald-300 [html.light_&]:bg-white [html.light_&]:border-emerald-300 [html.light_&]:text-emerald-700',
      text: `${isEnglish ? 'Checked In' : 'Đã check-in'}: ${fmtNumber(used)} ${ticketUnit} (${fmtRatePercent(checkinRateOfValid)} ${validLabel})`,
    },
    not_checked_in: {
      dotClass: 'bg-[#3B82F6]',
      pillClass:
        'border-blue-500/40 bg-slate-950/95 text-blue-300 [html.light_&]:bg-white [html.light_&]:border-blue-300 [html.light_&]:text-blue-700',
      text: `${isEnglish ? 'Not Checked In' : 'Chưa check-in'}: ${fmtNumber(valid)} ${ticketUnit} (${fmtRatePercent(notCheckedInRateOfValid)} ${validLabel})`,
    },
    cancelled: {
      dotClass: 'bg-[#F43F5E]',
      pillClass:
        'border-rose-500/40 bg-slate-950/95 text-rose-300 [html.light_&]:bg-white [html.light_&]:border-rose-300 [html.light_&]:text-rose-700',
      text: `${isEnglish ? 'Cancelled' : 'Đã hủy'}: ${fmtNumber(cancelled)} ${ticketUnit} (${fmtRatePercent(pctCancelled)} ${issuedLabel})`,
    },
  }
  const activeTooltip = hoveredSegment ? tooltipContent[hoveredSegment] : null

  const cards = [
    {
      id: 'checked_in',
      label: isEnglish ? 'Checked In' : 'Đã check-in',
      value: used,
      pctTotal: pctUsed,
      pctValid: checkinRateOfValid,
      color: '#10B981',
      dotClass: 'bg-[#10B981]',
      textClass: 'text-[#10B981]',
      labelClass: 'text-emerald-300 [html.light_&]:text-emerald-700',
      subText: `${fmtRatePercent(checkinRateOfValid)} ${isEnglish ? 'valid tickets' : 'vé hợp lệ'}`,
      boxClass:
        'border-emerald-500/30 bg-emerald-500/10 [html.light_&]:bg-emerald-50/80 [html.light_&]:border-emerald-300',
    },
    {
      id: 'not_checked_in',
      label: isEnglish ? 'Not Checked In' : 'Chưa check-in',
      value: valid,
      pctTotal: pctValid,
      pctValid: validTickets > 0 ? (valid / validTickets) * 100 : 0,
      color: '#3B82F6',
      dotClass: 'bg-[#3B82F6]',
      textClass: 'text-[#3B82F6]',
      labelClass: 'text-blue-300 [html.light_&]:text-blue-700',
      subText: `${fmtRatePercent(validTickets > 0 ? (valid / validTickets) * 100 : 0)} ${isEnglish ? 'valid tickets' : 'vé hợp lệ'}`,
      boxClass:
        'border-blue-500/30 bg-blue-500/10 [html.light_&]:bg-blue-50/80 [html.light_&]:border-blue-300',
    },
    {
      id: 'cancelled',
      label: isEnglish ? 'Cancelled' : 'Đã hủy',
      value: cancelled,
      pctTotal: pctCancelled,
      pctValid: null,
      color: '#F43F5E',
      dotClass: 'bg-[#F43F5E]',
      textClass: 'text-[#F43F5E]',
      labelClass: 'text-rose-300 [html.light_&]:text-rose-700',
      subText: `${fmtRatePercent(pctCancelled)} ${isEnglish ? 'of total issued' : 'tổng phát hành'}`,
      boxClass:
        'border-rose-500/30 bg-rose-500/10 [html.light_&]:bg-rose-50/80 [html.light_&]:border-rose-300',
    },
  ]

  return (
    <div className="rounded-2xl border border-white/5 bg-[#0e172e]/80 p-5 shadow-[0_8px_32px_rgba(0,0,0,0.2)] backdrop-blur-xl [html.light_&]:bg-white/95 [html.light_&]:border-[#C99A47]/30 [html.light_&]:shadow-lg">
      {/* ── Header ── */}
      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-bold text-white [html.light_&]:text-[#0D1B2A]">
          {isEnglish ? 'Ticket Status & Check-in' : 'Tình trạng vé & Check-in'}
        </h3>
        <span
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-black text-emerald-300 [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-300 [html.light_&]:text-emerald-700"
          title={isEnglish ? 'Check-in rate calculated on valid tickets (excluding cancelled)' : 'Tỷ lệ check-in tính trên tổng số vé hợp lệ (loại trừ vé đã hủy)'}
        >
          <span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
          {fmtRatePercent(checkinRateOfValid)} check-in
        </span>
      </div>

      {/* ── 100% Stacked Bar ── */}
      <div className="relative mb-2">
        {activeTooltip && (
          <div className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 -translate-x-1/2 whitespace-nowrap animate-in fade-in duration-150">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-bold shadow-lg ${activeTooltip.pillClass}`}
            >
              <span className={`size-2 shrink-0 rounded-full ${activeTooltip.dotClass}`} />
              <span>{activeTooltip.text}</span>
            </span>
          </div>
        )}

        <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-900/90 p-0.5 border border-white/10 [html.light_&]:bg-[#E8DCCB] [html.light_&]:border-[#C99A47]/20 shadow-inner">
          {pctUsed > 0 && (
            <div
              tabIndex={0}
              onMouseEnter={() => setHoveredSegment('checked_in')}
              onMouseLeave={() => setHoveredSegment(null)}
              onFocus={() => setHoveredSegment('checked_in')}
              onBlur={() => setHoveredSegment(null)}
              onPointerDown={() => setHoveredSegment('checked_in')}
              className="h-full bg-[#10B981] first:rounded-l-full last:rounded-r-full transition-all duration-300 cursor-pointer hover:brightness-110 focus:outline-none"
              style={{ width: `${pctUsed}%` }}
            />
          )}
          {pctValid > 0 && (
            <div
              tabIndex={0}
              onMouseEnter={() => setHoveredSegment('not_checked_in')}
              onMouseLeave={() => setHoveredSegment(null)}
              onFocus={() => setHoveredSegment('not_checked_in')}
              onBlur={() => setHoveredSegment(null)}
              onPointerDown={() => setHoveredSegment('not_checked_in')}
              className="h-full bg-[#3B82F6] first:rounded-l-full last:rounded-r-full transition-all duration-300 cursor-pointer hover:brightness-110 focus:outline-none"
              style={{ width: `${pctValid}%` }}
            />
          )}
          {pctCancelled > 0 && (
            <div
              tabIndex={0}
              onMouseEnter={() => setHoveredSegment('cancelled')}
              onMouseLeave={() => setHoveredSegment(null)}
              onFocus={() => setHoveredSegment('cancelled')}
              onBlur={() => setHoveredSegment(null)}
              onPointerDown={() => setHoveredSegment('cancelled')}
              className="h-full bg-[#F43F5E] first:rounded-l-full last:rounded-r-full transition-all duration-300 cursor-pointer hover:brightness-110 focus:outline-none"
              style={{ width: `${pctCancelled}%` }}
            />
          )}
        </div>
      </div>

      {/* ── Three Summary Metric Cards ── */}
      <div className="mt-4 grid grid-cols-3 gap-2.5 text-center">
        {cards.map((item) => (
          <div
            key={item.id}
            onMouseEnter={() => setHoveredSegment(item.id)}
            onMouseLeave={() => setHoveredSegment(null)}
            className={`flex flex-col justify-between rounded-xl border p-2.5 transition-all cursor-pointer hover:scale-[1.02] ${item.boxClass}`}
          >
            <div className="flex h-8 items-center justify-center gap-1.5 px-0.5">
              <span className={`size-1.5 shrink-0 rounded-full ${item.dotClass}`} />
              <p className={`text-[10px] font-bold uppercase tracking-tight leading-tight ${item.labelClass}`}>
                {item.label}
              </p>
            </div>
            <p className={`my-1 font-display text-xl sm:text-2xl font-black ${item.textClass}`}>
              {fmtNumber(item.value)}
            </p>
            <div className="flex min-h-[26px] items-center justify-center">
              <p className="text-[10px] font-semibold text-slate-400 [html.light_&]:text-slate-600 leading-tight">
                {item.subText}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* ── Footer Breakdown ── */}
      <div className="mt-4 space-y-1.5 border-t border-white/5 pt-3 text-xs [html.light_&]:border-slate-200">
        <div className="flex items-center justify-between">
          <span className="text-white [html.light_&]:text-[#0D1B2A]">
            {isEnglish ? 'Total issued tickets:' : 'Tổng vé đã phát hành:'}
          </span>
          <strong className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
            {fmtNumber(totalIssued)} {isEnglish ? 'tickets' : 'vé'}
          </strong>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-white [html.light_&]:text-[#0D1B2A]">
            {isEnglish ? 'Valid tickets (excluding cancelled):' : 'Vé hợp lệ (loại trừ đã hủy):'}
          </span>
          <strong className="text-sm font-bold text-white [html.light_&]:text-[#0D1B2A]">
            {fmtNumber(validTickets)} {isEnglish ? 'tickets' : 'vé'}
          </strong>
        </div>
      </div>
    </div>
  )
}


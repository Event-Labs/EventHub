import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  AlignCenterHorizontal,
  AlignCenterVertical,
  Ban,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eraser,
  Grid,
  GripVertical,
  Hand,
  Hash,
  ListOrdered,
  Loader2,
  Lock,
  Minus,
  MousePointer2,
  MoveDown,
  MoveLeft,
  MoveRight,
  MoveUp,
  Paintbrush,
  Palette,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Scissors,
  Settings,
  Shapes,
  Sparkles,
  Trash2,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { createSeatMap, generateSeatMapFromImage, getSeatMap, updateSeatMap } from '@/services/organizerSeatMaps.js'
import { fetchCurrentPlan } from '@/services/subscriptions.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { translatePhrase } from '@/i18n/phraseDictionary.js'

const SEAT_W = 28
const SEAT_H = 28
const GAP_X = 6
const GAP_Y = 8
const SNAP_X = SEAT_W + GAP_X
const SNAP_Y = SEAT_H + GAP_Y
const STAGE_OFFSET_Y = 70
const ZONE_COLORS = ['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4', '#F43F5E']

const getStageShapes = (isEnglish) => [
  { id: 'RECTANGLE', label: isEnglish ? 'Rectangle / Square' : 'Hình chữ nhật / Vuông' },
  { id: 'TRIANGLE', label: isEnglish ? 'Triangle' : 'Hình tam giác' },
  { id: 'CIRCLE', label: isEnglish ? 'Circle / Ellipse' : 'Hình tròn / Ellipse' },
  { id: 'SEMI_CIRCLE', label: isEnglish ? 'Semi-circle' : 'Hình bán nguyệt' },
  { id: 'T_STAGE', label: isEnglish ? 'T-Stage (Runway)' : 'Sân khấu chữ T (Runway)' },
  { id: 'DIAMOND', label: isEnglish ? 'Diamond' : 'Hình thoi / Kim cương' },
]

const getCanvasThemes = (isEnglish) => [
  { id: '#0F172A', label: isEnglish ? 'Navy Dark' : 'Xanh đen', color: '#0F172A' },
  { id: '#090D16', label: isEnglish ? 'Deep Black' : 'Đen tuyền', color: '#090D16' },
  { id: '#1E293B', label: isEnglish ? 'Charcoal Gray' : 'Xám than', color: '#1E293B' },
  { id: '#F8FAFC', label: isEnglish ? 'Light Canvas' : 'Nền sáng', color: '#F8FAFC', light: true },
]

const getTools = (isEnglish) => [
  { id: 'SELECT', label: isEnglish ? 'Select' : 'Chọn', icon: MousePointer2, shortcut: 'V' },
  { id: 'ADD', label: isEnglish ? 'Add Seat' : 'Vẽ ghế', icon: Plus, shortcut: 'A', freeformOnly: true },
  { id: 'PAINT', label: isEnglish ? 'Paint Zone' : 'Tô khu vực', icon: Paintbrush, shortcut: 'P' },
  { id: 'ERASE', label: isEnglish ? 'Erase' : 'Xóa', icon: Eraser, shortcut: 'E' },
  { id: 'DISABLE', label: isEnglish ? 'Disable' : 'Vô hiệu', icon: Ban, shortcut: 'D' },
]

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

function newLocalId() {
  return crypto.randomUUID()
}

function rowLabelForIndex(r) {
  if (r < 26) return String.fromCharCode(65 + r)
  return String.fromCharCode(64 + Math.floor(r / 26)) + String.fromCharCode(65 + (r % 26))
}

function RenameModal({ isOpen, title, initialValue, onSave, onClose }) {
  const { isEnglish } = useLanguage()
  const [val, setVal] = useState(initialValue || '')

  useEffect(() => {
    setVal(initialValue || '')
  }, [initialValue, isOpen])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-md rounded-2xl border-2 border-[#C99A47]/40 bg-[#0b1329] p-6 shadow-2xl shadow-black/95 ring-1 ring-white/10 space-y-4 text-white">
        <h3 className="text-base font-black text-white">{title || (isEnglish ? 'Rename' : 'Đổi tên')}</h3>
        <div>
          <label className="text-xs text-white font-bold mb-1.5 block">{isEnglish ? 'New display name:' : 'Tên hiển thị mới:'}</label>
          <input
            type="text"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && val.trim()) {
                onSave(val.trim())
              }
              if (e.key === 'Escape') onClose()
            }}
            placeholder={isEnglish ? 'Enter new name...' : 'Nhập tên mới...'}
            className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-bold text-white outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40 shadow-inner"
            autoFocus
          />
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/20 px-4 py-2 text-xs font-bold text-slate-300 hover:bg-white/10 hover:text-white transition cursor-pointer"
          >
            {isEnglish ? 'Cancel' : 'Hủy'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (val.trim()) onSave(val.trim())
            }}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black shadow-lg shadow-[#C99A47]/30 hover:opacity-95 transition cursor-pointer"
          >
            {isEnglish ? 'Save changes' : 'Lưu thay đổi'}
          </button>
        </div>
      </div>
    </div>
  )
}

function SingleSeatModal({ isOpen, seat, allSeats, isAppendOnly = false, existingSeatIds = new Set(), onSave, onClose }) {
  const { isEnglish } = useLanguage()
  const [rowLabel, setRowLabel] = useState('')
  const [seatNumber, setSeatNumber] = useState('')

  useEffect(() => {
    if (seat) {
      setRowLabel(seat.rowLabel || '')
      setSeatNumber(seat.seatNumber || '')
    }
  }, [seat, isOpen])

  if (!isOpen || !seat) return null

  const isLocked = isAppendOnly && existingSeatIds.has(String(seat.localId))

  const cleanRow = rowLabel.trim().toUpperCase()
  const cleanNum = seatNumber.trim()
  const isDuplicate = allSeats?.some(
    (s) => s.localId !== seat.localId && (s.rowLabel || '').trim().toUpperCase() === cleanRow && String(s.seatNumber || '').trim() === cleanNum
  )

  const handleSubmit = (e) => {
    e?.preventDefault()
    if (isLocked) return
    if (!cleanRow || !cleanNum) return
    onSave({
      localId: seat.localId,
      rowLabel: cleanRow,
      seatNumber: cleanNum,
    })
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-sm rounded-2xl border-2 border-[#C99A47]/50 bg-[#0b1329] p-6 shadow-2xl shadow-black/95 ring-1 ring-white/10 space-y-4 text-white">
        <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="size-9 rounded-xl bg-[#C99A47]/20 border border-[#C99A47]/40 flex items-center justify-center text-[#E6C17A]">
              <Pencil className="size-4" />
            </div>
            <div>
              <h3 className="text-base font-black text-white">
                {isEnglish ? 'Edit Seat Name' : 'Chỉnh sửa tên ghế'}
              </h3>
              <p className="text-xs text-white/80">
                {isEnglish ? `Seat code: ${seat.rowLabel}${seat.seatNumber}` : `Mã ghế: ${seat.rowLabel}${seat.seatNumber}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="size-8 flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Live Preview */}
        <div className="flex items-center justify-center py-2.5">
          <div className="flex flex-col items-center gap-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-white">
              {isEnglish ? 'Preview on Canvas' : 'Hiển thị trên sơ đồ'}
            </span>
            <div className="h-12 min-w-20 px-4 rounded-xl bg-[#162238] border-2 border-[#E6C17A] flex items-center justify-center text-lg font-black text-white shadow-xl shadow-[#C99A47]/20">
              {cleanRow || '?'}{cleanNum || '?'}
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-white font-bold mb-1.5 block">
                {isEnglish ? 'Row / Prefix:' : 'Hàng / Tiền tố:'}
              </label>
              <input
                type="text"
                value={rowLabel}
                onChange={(e) => setRowLabel(e.target.value.toUpperCase())}
                disabled={isLocked}
                placeholder="A, B, VIP..."
                className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-black text-white uppercase outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40 shadow-inner disabled:opacity-50"
                autoFocus
              />
            </div>
            <div>
              <label className="text-xs text-white font-bold mb-1.5 block">
                {isEnglish ? 'Seat Number:' : 'Số ghế:'}
              </label>
              <input
                type="text"
                value={seatNumber}
                onChange={(e) => setSeatNumber(e.target.value)}
                disabled={isLocked}
                placeholder="1, 2, 10..."
                className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-black text-white outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40 shadow-inner disabled:opacity-50"
              />
            </div>
          </div>

          {isDuplicate && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-300 text-xs font-medium">
              <AlertCircle className="size-4 shrink-0" />
              <span>{isEnglish ? 'Warning: Another seat already has this name!' : 'Cảnh báo: Đã có ghế khác mang tên này!'}</span>
            </div>
          )}

          {isLocked && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-300 text-xs font-medium">
              <Lock className="size-3.5 shrink-0" />
              <span>{isEnglish ? 'Locked in append-only mode.' : 'Ghế cũ đã phát hành vé - Không thể sửa tên.'}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/20 px-4 py-2 text-xs font-bold text-slate-300 hover:bg-white/10 hover:text-white transition cursor-pointer"
            >
              {isEnglish ? 'Cancel' : 'Hủy'}
            </button>
            <button
              type="submit"
              disabled={isLocked || !cleanRow || !cleanNum}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black shadow-lg shadow-[#C99A47]/30 hover:opacity-95 transition disabled:opacity-50 cursor-pointer"
            >
              {isEnglish ? 'Save' : 'Lưu tên ghế'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function BatchSeatRenameModal({
  isOpen,
  selectedSeats = [],
  allSeats = [],
  isAppendOnly = false,
  existingSeatIds = new Set(),
  onSave,
  onClose,
}) {
  const { isEnglish } = useLanguage()
  const [mode, setMode] = useState('SEQUENCE') // 'SEQUENCE' | 'AUTO_ROWS' | 'ROW_ONLY' | 'NUMBER_ONLY'
  const [prefix, setPrefix] = useState('A')
  const [startNumber, setStartNumber] = useState(1)
  const [step, setStep] = useState(1)
  const [direction, setDirection] = useState('LTR') // 'LTR' | 'RTL' | 'TTB' | 'BTT'

  useEffect(() => {
    if (selectedSeats.length > 0 && isOpen) {
      const first = selectedSeats[0]
      if (first.rowLabel) setPrefix(first.rowLabel)
      if (first.seatNumber && !isNaN(Number(first.seatNumber))) {
        setStartNumber(Number(first.seatNumber) || 1)
      } else {
        setStartNumber(1)
      }
    }
  }, [selectedSeats, isOpen])

  if (!isOpen || selectedSeats.length === 0) return null

  // Sort seats based on direction
  const sortedSeats = [...selectedSeats].sort((a, b) => {
    if (direction === 'LTR') return a.x - b.x || a.y - b.y
    if (direction === 'RTL') return b.x - a.x || a.y - b.y
    if (direction === 'TTB') return a.y - b.y || a.x - b.x
    if (direction === 'BTT') return b.y - a.y || a.x - b.x
    return 0
  })

  let finalPreview = []
  if (mode === 'AUTO_ROWS') {
    const tolerance = 28 * 0.7
    const sortedByY = [...sortedSeats].sort((a, b) => a.y - b.y || a.x - b.x)
    const groups = []
    for (const s of sortedByY) {
      let placed = false
      for (const g of groups) {
        if (Math.abs(g[0].y - s.y) <= tolerance) {
          g.push(s)
          placed = true
          break
        }
      }
      if (!placed) groups.push([s])
    }
    groups.sort((g1, g2) => g1[0].y - g2[0].y)

    const trimmedPrefix = prefix.trim().toUpperCase()
    const isSingleLetter = trimmedPrefix.length === 1 && trimmedPrefix >= 'A' && trimmedPrefix <= 'Z'
    const baseCode = isSingleLetter ? trimmedPrefix.charCodeAt(0) - 65 : 0

    const autoMapped = []
    groups.forEach((group, rIdx) => {
      if (direction === 'RTL') group.sort((a, b) => b.x - a.x)
      else group.sort((a, b) => a.x - b.x)

      const rowLabel = isSingleLetter ? rowLabelForIndex(baseCode + rIdx) : `${trimmedPrefix}-${rIdx + 1}`
      group.forEach((s, cIdx) => {
        const isLocked = isAppendOnly && existingSeatIds.has(String(s.localId))
        if (isLocked) {
          autoMapped.push({ ...s, isLocked: true })
        } else {
          const num = Number(startNumber) + cIdx * Number(step)
          autoMapped.push({ ...s, rowLabel, seatNumber: String(num) })
        }
      })
    })
    finalPreview = autoMapped
  } else {
    finalPreview = sortedSeats.map((seat, idx) => {
      const isLocked = isAppendOnly && existingSeatIds.has(String(seat.localId))
      if (isLocked) return { ...seat, isLocked: true }
      if (mode === 'SEQUENCE') {
        const num = Number(startNumber) + idx * Number(step)
        return { ...seat, rowLabel: prefix.trim().toUpperCase(), seatNumber: String(num) }
      }
      if (mode === 'ROW_ONLY') {
        return { ...seat, rowLabel: prefix.trim().toUpperCase() }
      }
      if (mode === 'NUMBER_ONLY') {
        const num = Number(startNumber) + idx * Number(step)
        return { ...seat, seatNumber: String(num) }
      }
      return seat
    })
  }

  const handleApply = () => {
    onSave(finalPreview)
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-2xl rounded-2xl border-2 border-[#C99A47]/50 bg-[#0b1329] p-6 shadow-2xl shadow-black/95 ring-1 ring-white/10 space-y-4 text-white max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
          <div className="flex items-center gap-2.5">
            <ListOrdered className="size-5 text-[#E6C17A] shrink-0" />
            <div>
              <h3 className="text-base font-black text-white">
                {isEnglish ? 'Batch Rename & Renumber' : 'Đổi tên & Đánh số hàng loạt'}
              </h3>
              <p className="text-xs text-white/80">
                {isEnglish ? `Applying to ${selectedSeats.length} selected seats` : `Áp dụng cho ${selectedSeats.length} ghế đang chọn`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="size-8 flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Mode Selector Radios */}
        <div className="space-y-1.5">
          <label className="text-xs text-white font-bold block">
            {isEnglish ? 'Renumbering Method:' : 'Phương thức đánh số:'}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {[
              { id: 'SEQUENCE', label: isEnglish ? '1 Row (1..N)' : 'Một hàng (1..N)' },
              { id: 'AUTO_ROWS', label: isEnglish ? 'Multi-row (A,B..)' : 'Từng hàng (A, B, C..)' },
              { id: 'ROW_ONLY', label: isEnglish ? 'Row only' : 'Chỉ đổi Hàng' },
              { id: 'NUMBER_ONLY', label: isEnglish ? 'Number only' : 'Chỉ đổi Số' },
            ].map((opt) => (
              <label
                key={opt.id}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                  mode === opt.id
                    ? 'border-[#E6C17A] bg-[#C99A47]/15 text-white'
                    : 'border-white/15 bg-[#162238] text-slate-300 hover:border-white/30 hover:text-white'
                }`}
              >
                <input
                  type="radio"
                  name="batch-rename-mode"
                  value={opt.id}
                  checked={mode === opt.id}
                  onChange={() => setMode(opt.id)}
                  className="size-4 accent-[#E6C17A] cursor-pointer shrink-0"
                />
                <span className="text-xs font-bold">{opt.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {mode !== 'NUMBER_ONLY' && (
            <div>
              <label className="text-xs text-white font-bold mb-1.5 block">
                {mode === 'AUTO_ROWS'
                  ? (isEnglish ? 'Starting Row:' : 'Hàng bắt đầu:')
                  : (isEnglish ? 'Row / Prefix:' : 'Tên Hàng / Tiền tố:')}
              </label>
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                placeholder="A, VIP..."
                className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-black text-white uppercase outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40 shadow-inner"
              />
            </div>
          )}

          {mode !== 'ROW_ONLY' && (
            <>
              <div>
                <label className="text-xs text-white font-bold mb-1.5 block">
                  {isEnglish ? 'Start Number:' : 'Số bắt đầu:'}
                </label>
                <input
                  type="number"
                  value={startNumber}
                  onChange={(e) => setStartNumber(Number(e.target.value))}
                  className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-black text-white outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40 shadow-inner"
                />
              </div>

              <div>
                <label className="text-xs text-white font-bold mb-1.5 block">
                  {isEnglish ? 'Step (Increment):' : 'Bước nhảy (+):'}
                </label>
                <select
                  value={step}
                  onChange={(e) => setStep(Number(e.target.value))}
                  className="w-full rounded-xl border border-white/20 bg-[#162238] px-3.5 py-2.5 text-sm font-black text-white outline-none focus:border-[#E6C17A] focus:ring-1 focus:ring-[#E6C17A]/40"
                >
                  <option value={1}>1 (1, 2, 3, 4...)</option>
                  <option value={2}>2 (Chẵn/Lẻ: 1, 3, 5... hoặc 2, 4, 6...)</option>
                </select>
              </div>
            </>
          )}
        </div>

        {/* Direction Selector */}
        {mode !== 'ROW_ONLY' && (
          <div className="space-y-1.5">
            <label className="text-xs text-white font-bold block">
              {isEnglish ? 'Ordering Direction:' : 'Thứ tự đánh số:'}
            </label>
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => setDirection('LTR')}
                title={isEnglish ? 'Left → Right' : 'Trái → Phải'}
                aria-label={isEnglish ? 'Left → Right' : 'Trái → Phải'}
                className={`flex items-center justify-center py-2.5 px-3 rounded-xl border transition cursor-pointer ${
                  direction === 'LTR'
                    ? 'border-[#E6C17A] bg-[#C99A47]/20 text-[#E6C17A]'
                    : 'border-white/15 bg-[#162238] text-slate-400 hover:text-white'
                }`}
              >
                <MoveRight className="size-5" />
              </button>
              <button
                type="button"
                onClick={() => setDirection('RTL')}
                title={isEnglish ? 'Right → Left' : 'Phải → Trái'}
                aria-label={isEnglish ? 'Right → Left' : 'Phải → Trái'}
                className={`flex items-center justify-center py-2.5 px-3 rounded-xl border transition cursor-pointer ${
                  direction === 'RTL'
                    ? 'border-[#E6C17A] bg-[#C99A47]/20 text-[#E6C17A]'
                    : 'border-white/15 bg-[#162238] text-slate-400 hover:text-white'
                }`}
              >
                <MoveLeft className="size-5" />
              </button>
              <button
                type="button"
                onClick={() => setDirection('TTB')}
                title={isEnglish ? 'Top → Bottom' : 'Trên → Dưới'}
                aria-label={isEnglish ? 'Top → Bottom' : 'Trên → Dưới'}
                className={`flex items-center justify-center py-2.5 px-3 rounded-xl border transition cursor-pointer ${
                  direction === 'TTB'
                    ? 'border-[#E6C17A] bg-[#C99A47]/20 text-[#E6C17A]'
                    : 'border-white/15 bg-[#162238] text-slate-400 hover:text-white'
                }`}
              >
                <MoveDown className="size-5" />
              </button>
              <button
                type="button"
                onClick={() => setDirection('BTT')}
                title={isEnglish ? 'Bottom → Top' : 'Dưới → Trên'}
                aria-label={isEnglish ? 'Bottom → Top' : 'Dưới → Trên'}
                className={`flex items-center justify-center py-2.5 px-3 rounded-xl border transition cursor-pointer ${
                  direction === 'BTT'
                    ? 'border-[#E6C17A] bg-[#C99A47]/20 text-[#E6C17A]'
                    : 'border-white/15 bg-[#162238] text-slate-400 hover:text-white'
                }`}
              >
                <MoveUp className="size-5" />
              </button>
            </div>
          </div>
        )}

        {/* Live Preview Box */}
        <div className="rounded-xl border border-white/15 bg-[#162238]/60 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-white">{isEnglish ? 'Preview result:' : 'Xem trước kết quả:'}</span>
            <span className="font-extrabold text-[#E6C17A]">
              {finalPreview.length} {isEnglish ? 'seats' : 'ghế'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-48 overflow-y-auto p-2 bg-[#0b1329] rounded-lg border border-white/15 text-xs font-mono font-bold">
            {finalPreview.map((s, idx) => (
              <span
                key={s.id || idx}
                className="px-2 py-0.5 rounded-md bg-[#162238] border border-white/20 text-white"
              >
                {s.rowLabel}{s.seatNumber}
              </span>
            ))}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-white/20 px-5 py-2.5 text-xs font-bold text-slate-300 hover:bg-white/10 hover:text-white transition cursor-pointer"
          >
            {isEnglish ? 'Cancel' : 'Hủy'}
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="flex items-center justify-center py-2.5 px-6 rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black hover:opacity-95 transition shadow-lg shadow-[#C99A47]/30 cursor-pointer"
          >
            <span>
              {isEnglish
                ? `Apply to ${selectedSeats.length} seats`
                : `Áp dụng cho ${selectedSeats.length} ghế`}
            </span>
          </button>
        </div>
      </div>
    </div>
  )
}

/** Gán row_label + seat_number duy nhất trước khi lưu (tránh UNIQUE constraint), bảo vệ ghế cũ khi ở chế độ bổ sung */
function normalizeSeatsForSave(seats, lockedSeatIds = new Set()) {
  const existingKeys = new Set()
  let allValidAndUnique = seats.length > 0
  for (const s of seats) {
    if (!s.rowLabel || s.rowLabel === 'X' || !s.seatNumber) {
      allValidAndUnique = false
      break
    }
    const k = `${s.rowLabel}|${s.seatNumber}`
    if (existingKeys.has(k)) {
      allValidAndUnique = false
      break
    }
    existingKeys.add(k)
  }
  if (allValidAndUnique) {
    return seats
  }

  // Pre-populate used keys with locked seats to guarantee their labels are 100% preserved
  const used = new Set()
  for (const s of seats) {
    if (lockedSeatIds && lockedSeatIds.has(String(s.localId))) {
      used.add(`${s.rowLabel}|${s.seatNumber}`)
    }
  }

  const sorted = [...seats].sort((a, b) => a.y - b.y || a.x - b.x)
  const rowGroups = []

  for (const seat of sorted) {
    const band = Math.round(seat.y / SNAP_Y)
    let group = rowGroups.find((g) => g.band === band)
    if (!group) {
      group = { band, items: [] }
      rowGroups.push(group)
    }
    group.items.push(seat)
  }

  rowGroups.sort((a, b) => a.band - b.band)
  const labelById = new Map()

  rowGroups.forEach((group, rowIdx) => {
    group.items.sort((a, b) => a.x - b.x)
    group.items.forEach((seat, colIdx) => {
      if (lockedSeatIds && lockedSeatIds.has(String(seat.localId))) {
        labelById.set(seat.localId, { rowLabel: seat.rowLabel, seatNumber: seat.seatNumber })
        return
      }

      let rowLabel = rowLabelForIndex(rowIdx)
      let seatNumber = String(colIdx + 1)
      let key = `${rowLabel}|${seatNumber}`
      let suffix = 2
      while (used.has(key)) {
        seatNumber = `${colIdx + 1}-${suffix}`
        suffix += 1
        key = `${rowLabel}|${seatNumber}`
      }
      used.add(key)
      labelById.set(seat.localId, { rowLabel, seatNumber })
    })
  })

  return seats.map((s) => {
    const labels = labelById.get(s.localId)
    return labels ? { ...s, rowLabel: labels.rowLabel, seatNumber: labels.seatNumber } : s
  })
}

function snapPoint(x, y, stagePos = 'TOP') {
  const startX = stagePos === 'LEFT' ? STAGE_OFFSET_Y : 0
  const startY = stagePos === 'TOP' ? STAGE_OFFSET_Y : 0
  return {
    x: Math.max(startX, Math.round((x - startX) / SNAP_X) * SNAP_X + startX),
    y: Math.max(startY, Math.round((y - startY) / SNAP_Y) * SNAP_Y + startY),
  }
}

/**
 * Tự động gióng thẳng hàng thông minh (Robust Smart Alignment):
 * 1. Khi người dùng chọn ghế cụ thể (targetIds):
 *    - Tự động gom cụm các ghế theo hàng ngang (chênh lệch Y <= 15px) và gióng thẳng hàng Y theo trung vị.
 *    - Tự động gom cụm các ghế theo cột dọc (chênh lệch X <= 15px) và gióng thẳng hàng X theo trung vị.
 *    - Hoạt động 100% tin cậy trên hàng lẻ, cột lẻ, hoặc cả khối ghế người dùng quét chọn.
 * 2. Khi người dùng bấm căn hàng toàn bộ sơ đồ (targetIds = null):
 *    - Tự động phát hiện các ghế thuộc đường cong / góc chéo (lân cận gần nhất có min(dx, dy) >= 7.5px) để BẢO VỆ NGUYÊN VẸN ĐỘ CONG.
 *    - Chỉ gióng thẳng tắp các hàng ngang và cột dọc thẳng của khán đài.
 */
function autoAlignSeatList(allSeats, targetIds = null) {
  if (!Array.isArray(allSeats) || allSeats.length < 2) return allSeats

  const isManualSelection = Boolean(targetIds && targetIds.size > 0)
  const isTarget = (id) => (!isManualSelection || targetIds.has(id))
  const targetSeats = allSeats.filter((s) => isTarget(s.localId))
  if (targetSeats.length < 2) return allSeats

  const n = targetSeats.length
  const rowSeatMap = new Map()
  const colSeatMap = new Map()

  // Helper 1D clustering
  const cluster1D = (items, keyFn, thresh) => {
    const sorted = [...items].sort((a, b) => keyFn(a) - keyFn(b))
    const groups = []
    for (const item of sorted) {
      const v = keyFn(item)
      let bestG = null
      let bestD = 1e9
      for (const g of groups) {
        const mean = g.reduce((acc, cur) => acc + keyFn(cur), 0) / g.length
        const d = Math.abs(v - mean)
        if (d <= thresh && d < bestD) {
          bestD = d
          bestG = g
        }
      }
      if (bestG) {
        bestG.push(item)
      } else {
        groups.push([item])
      }
    }
    return groups
  }

  if (isManualSelection) {
    // Chế độ người dùng chọn chủ động: Căn thẳng tắp theo cụm hàng và cụm cột
    // 1. Căn hàng ngang Y: các ghế có khoảng cách Y gần nhau (<= 14px)
    const rowGroups = cluster1D(targetSeats, (s) => s.y, 14)
    for (const group of rowGroups) {
      if (group.length >= 2) {
        const sortedY = group.map((s) => s.y).sort((a, b) => a - b)
        const medY = sortedY[Math.floor(sortedY.length / 2)]
        for (const s of group) {
          rowSeatMap.set(s.localId, medY)
        }
      }
    }

    // 2. Căn cột dọc X: các ghế có khoảng cách X gần nhau (<= 14px)
    const colGroups = cluster1D(targetSeats, (s) => s.x, 14)
    for (const group of colGroups) {
      if (group.length >= 2) {
        const sortedX = group.map((s) => s.x).sort((a, b) => a - b)
        const medX = sortedX[Math.floor(sortedX.length / 2)]
        for (const s of group) {
          colSeatMap.set(s.localId, medX)
        }
      }
    }
  } else {
    // Chế độ tự động toàn bộ sơ đồ: Bảo vệ độ cong & đường chéo
    const isCurvedOrDiagonal = new Array(n).fill(false)
    for (let i = 0; i < n; i++) {
      const s1 = targetSeats[i]
      let minD = 1e9
      let bestDx = 0
      let bestDy = 0
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        const s2 = targetSeats[j]
        const dx = Math.abs(s1.x - s2.x)
        const dy = Math.abs(s1.y - s2.y)
        const d = Math.hypot(dx, dy)
        if (d < minD) {
          minD = d
          bestDx = dx
          bestDy = dy
        }
      }
      // Ghế nằm trên góc chéo 45 độ hoặc đường cong: lân cận gần nhất có min(dx, dy) >= 7.5px
      if (minD <= 52 && Math.min(bestDx, bestDy) >= 7.5) {
        isCurvedOrDiagonal[i] = true
      }
    }

    const orthoSeats = targetSeats.filter((_, idx) => !isCurvedOrDiagonal[idx])
    if (orthoSeats.length >= 2) {
      // 1. Căn hàng ngang cho các ghế thẳng
      const rowGroups = cluster1D(orthoSeats, (s) => s.y, 10)
      for (const group of rowGroups) {
        if (group.length >= 3) {
          const sortedY = group.map((s) => s.y).sort((a, b) => a - b)
          const medY = sortedY[Math.floor(sortedY.length / 2)]
          for (const s of group) {
            rowSeatMap.set(s.localId, medY)
          }
        }
      }

      // 2. Căn cột dọc cho các ghế thẳng
      const colGroups = cluster1D(orthoSeats, (s) => s.x, 10)
      for (const group of colGroups) {
        if (group.length >= 3) {
          const sortedX = group.map((s) => s.x).sort((a, b) => a - b)
          const medX = sortedX[Math.floor(sortedX.length / 2)]
          for (const s of group) {
            colSeatMap.set(s.localId, medX)
          }
        }
      }
    }
  }

  return allSeats.map((s) => {
    if (!isTarget(s.localId)) return s
    const nextX = colSeatMap.has(s.localId) ? colSeatMap.get(s.localId) : s.x
    const nextY = rowSeatMap.has(s.localId) ? rowSeatMap.get(s.localId) : s.y
    return { ...s, x: nextX, y: nextY }
  })
}

function seatAtPoint(seats, x, y) {
  return seats.find((s) => x >= s.x && x <= s.x + SEAT_W && y >= s.y && y <= s.y + SEAT_H)
}

function seatsInRect(seats, x1, y1, x2, y2) {
  const left = Math.min(x1, x2)
  const right = Math.max(x1, x2)
  const top = Math.min(y1, y2)
  const bottom = Math.max(y1, y2)
  return seats.filter(
    (s) => s.x + SEAT_W >= left && s.x <= right && s.y + SEAT_H >= top && s.y <= bottom,
  )
}

function seatKey(x, y) {
  return `${x},${y}`
}

function getTrianglePoints(area) {
  if (Array.isArray(area?.trianglePoints) && area.trianglePoints.length === 3) {
    return area.trianglePoints
  }
  return [
    { x: 0.5, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]
}

function computeTriangleAbsolutePoints(area) {
  const { x, y, w, h } = area
  const tPts = getTrianglePoints(area)
  return tPts.map((p) => ({
    x: x + w * p.x,
    y: y + h * p.y,
  }))
}

function computeTriangleCentroid(area) {
  const pts = computeTriangleAbsolutePoints(area)
  return {
    x: (pts[0].x + pts[1].x + pts[2].x) / 3,
    y: (pts[0].y + pts[1].y + pts[2].y) / 3,
  }
}

function renderStageShapeBody(x, y, w, h, shape = 'RECTANGLE', color = 'var(--color-panel-soft)', label = 'SÂN KHẤU', position = 'TOP', isLight = false) {
  const fillColor = color || (isLight ? '#2563EB' : 'var(--color-panel-soft)')
  const strokeColor = isLight ? 'rgba(15,23,42,0.25)' : 'rgba(255,255,255,0.3)'
  const isFillLight = isLightColor(fillColor)
  const textColor = isFillLight ? '#0D1B2A' : '#FFFFFF'

  if (shape === 'TRIANGLE') {
    const points = `${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}`
    return (
      <g>
        <polygon points={points} fill={fillColor} stroke={strokeColor} strokeWidth={3} />
        <text x={x + w / 2} y={y + h * 0.65} textAnchor="middle" fill={textColor} fontSize={13} fontWeight="800" style={{ userSelect: 'none', pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
    )
  }

  if (shape === 'CIRCLE') {
    const rx = w / 2
    const ry = h / 2
    const cx = x + rx
    const cy = y + ry
    return (
      <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={fillColor} stroke={strokeColor} strokeWidth={3} />
        <ellipse cx={cx} cy={cy} rx={Math.max(2, rx - 8)} ry={Math.max(2, ry - 8)} fill="none" stroke={isFillLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.2)'} strokeWidth={1} strokeDasharray="4 4" />
        <text x={cx} y={cy + 4} textAnchor="middle" fill={textColor} fontSize={13} fontWeight="800" style={{ userSelect: 'none', pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
    )
  }

  if (shape === 'SEMI_CIRCLE') {
    const rx = w / 2
    const ry = h
    const cx = x + rx
    return (
      <g>
        <path d={`M ${x} ${y + h} A ${rx} ${ry} 0 0 1 ${x + w} ${y + h} Z`} fill={fillColor} stroke={strokeColor} strokeWidth={3} />
        <text x={cx} y={y + h / 2 + 6} textAnchor="middle" fill={textColor} fontSize={13} fontWeight="800" style={{ userSelect: 'none', pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
    )
  }

  if (shape === 'T_STAGE') {
    const topH = h * 0.45
    const stemW = w * 0.4
    const stemX = x + (w - stemW) / 2
    const d = `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + topH} L ${stemX + stemW} ${y + topH} L ${stemX + stemW} ${y + h} L ${stemX} ${y + h} L ${stemX} ${y + topH} L ${x} ${y + topH} Z`
    return (
      <g>
        <path d={d} fill={fillColor} stroke={strokeColor} strokeWidth={3} />
        <text x={x + w / 2} y={y + topH / 2 + 4} textAnchor="middle" fill={textColor} fontSize={12} fontWeight="800" style={{ userSelect: 'none', pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
    )
  }

  if (shape === 'DIAMOND') {
    const cx = x + w / 2
    const cy = y + h / 2
    const points = `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`
    return (
      <g>
        <polygon points={points} fill={fillColor} stroke={strokeColor} strokeWidth={3} />
        <text x={cx} y={cy + 4} textAnchor="middle" fill={textColor} fontSize={13} fontWeight="800" style={{ userSelect: 'none', pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
    )
  }

  // RECTANGLE
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill={fillColor} rx={Math.min(w, h) > 20 ? 12 : 4} stroke={strokeColor} strokeWidth={2} />
      {(position === 'TOP' || position === 'CUSTOM') && <rect x={x} y={y + h - 4} width={w} height={4} fill={isFillLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.3)'} />}
      {position === 'BOTTOM' && <rect x={x} y={y} width={w} height={4} fill={isFillLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.3)'} />}
      {position === 'LEFT' && <rect x={x + w - 4} y={y} width={4} height={h} fill={isFillLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.3)'} />}
      {position === 'RIGHT' && <rect x={x} y={y} width={4} height={h} fill={isFillLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.3)'} />}
      <text
        x={x + w / 2}
        y={y + h / 2 + 5}
        textAnchor="middle"
        fill={textColor}
        fontSize={13}
        fontWeight="800"
        letterSpacing="1"
        style={{ userSelect: 'none', pointerEvents: 'none' }}
        transform={position === 'LEFT' || position === 'RIGHT' || (position === 'CUSTOM' && h > w) ? `rotate(-90 ${x + w / 2} ${y + h / 2})` : undefined}
      >
        {label}
      </text>
    </g>
  )
}

function getStageBounds(stageConfig) {
  if (!stageConfig || stageConfig.position === 'HIDDEN') return null
  let x = stageConfig.x ?? 0
  let y = stageConfig.y ?? 0
  let w = stageConfig.w ?? 240
  let h = stageConfig.h ?? 60
  if (stageConfig.position === 'TOP') {
    x = 0; y = 0; w = 900; h = 52
  } else if (stageConfig.position === 'BOTTOM') {
    x = 0; y = 548; w = 900; h = 52
  } else if (stageConfig.position === 'LEFT') {
    x = 0; y = 0; w = 52; h = 600
  } else if (stageConfig.position === 'RIGHT') {
    x = 848; y = 0; w = 52; h = 600
  }
  return { x, y, w, h }
}

function rectIntersects(box, rect) {
  if (!box || !rect) return false
  return !(
    rect.x + rect.w < box.x1 ||
    rect.x > box.x2 ||
    rect.y + rect.h < box.y1 ||
    rect.y > box.y2
  )
}

function renderStandingAreaLabel({ x, y, w, h, shape = 'RECTANGLE', centroid, title, capText, isLight = false }) {
  let boxW
  let boxH
  let boxX
  let boxY

  if (shape === 'TRIANGLE' || shape === 'DIAMOND') {
    boxW = Math.max(12, w * 0.64)
    boxH = Math.max(12, h * (shape === 'TRIANGLE' ? 0.56 : 0.7))
    boxX = centroid.x - boxW / 2
    boxY = centroid.y - boxH / 2
  } else if (shape === 'CIRCLE' || shape === 'ELLIPSE') {
    boxW = Math.max(12, w * 0.78)
    boxH = Math.max(12, h * 0.76)
    boxX = centroid.x - boxW / 2
    boxY = centroid.y - boxH / 2
  } else {
    const padX = Math.min(10, Math.max(4, w * 0.08))
    const padY = Math.min(10, Math.max(4, h * 0.08))
    boxW = Math.max(12, w - padX * 2)
    boxH = Math.max(12, h - padY * 2)
    boxX = x + padX
    boxY = y + padY
  }

  const titleFontSize = Math.min(13, Math.max(9, Math.floor(Math.min(boxW / 8, boxH / 3))))
  const capFontSize = Math.min(11, Math.max(8, titleFontSize - 2))
  const showCapacity = boxH >= 36
  const titleClampLines = showCapacity ? (boxH >= 64 ? 2 : 1) : (boxH >= 40 ? 2 : 1)

  return (
    <foreignObject x={boxX} y={boxY} width={boxW} height={boxH} style={{ pointerEvents: 'none', overflow: 'hidden' }}>
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          gap: '2px',
          userSelect: 'none',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: '100%',
            color: isLight ? '#0F172A' : '#FFFFFF',
            fontSize: `${titleFontSize}px`,
            fontWeight: 700,
            lineHeight: 1.2,
            wordBreak: 'break-word',
            display: '-webkit-box',
            WebkitLineClamp: titleClampLines,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {title}
        </div>
        {showCapacity && (
          <div
            style={{
              width: '100%',
              color: isLight ? '#334155' : 'rgba(255,255,255,0.85)',
              fontSize: `${capFontSize}px`,
              fontWeight: 600,
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {capText}
          </div>
        )}
      </div>
    </foreignObject>
  )
}

function renderAuxElementBody(x, y, w, h, type = 'SCREEN', label = '', isLight = false) {
  let fillColor = isLight ? '#E0F2FE' : '#0B1E38'
  let strokeColor = '#0284C7'
  let textColor = isLight ? '#0369A1' : '#38BDF8'
  let strokeDasharray = undefined

  if (type === 'SCREEN') {
    fillColor = isLight ? '#E0F2FE' : '#0B2545'
    strokeColor = isLight ? '#0284C7' : '#38BDF8'
    textColor = isLight ? '#0369A1' : '#E0F2FE'
  } else if (type === 'AUX_STAGE') {
    fillColor = isLight ? '#FEF3C7' : '#2D2310'
    strokeColor = isLight ? '#D97706' : '#FBBF24'
    textColor = isLight ? '#92400E' : '#FDE68A'
  } else if (type === 'FOH') {
    fillColor = isLight ? '#F3E8FF' : '#251336'
    strokeColor = isLight ? '#9333EA' : '#C084FC'
    textColor = isLight ? '#6B21A8' : '#E9D5FF'
  } else if (type === 'ENTRANCE') {
    fillColor = isLight ? '#D1FAE5' : '#063025'
    strokeColor = isLight ? '#10B981' : '#34D399'
    textColor = isLight ? '#047857' : '#A7F3D0'
  } else if (type === 'TABLE') {
    fillColor = isLight ? '#FFE4E6' : '#37151B'
    strokeColor = isLight ? '#F43F5E' : '#FB7185'
    textColor = isLight ? '#9F1239' : '#FECDD3'
  } else if (type === 'OBSTACLE') {
    fillColor = isLight ? '#F1F5F9' : '#1E293B'
    strokeColor = '#64748B'
    textColor = isLight ? '#475569' : '#94A3B8'
    strokeDasharray = '4 4'
  } else {
    fillColor = isLight ? '#E2E8F0' : 'var(--color-panel-soft)'
    strokeColor = isLight ? '#94A3B8' : 'var(--color-border-soft)'
    textColor = isLight ? '#0F172A' : 'var(--color-content)'
  }

  const rx = Math.min(w, h) > 20 ? 8 : 4
  const displayLabel = label || (type === 'SCREEN' ? 'Màn hình LED' : 'Vật thể')
  const fontSize = Math.min(12, Math.max(9, Math.floor(h * 0.45)))

  return (
    <g>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill={fillColor}
        rx={rx}
        stroke={strokeColor}
        strokeWidth={2}
        strokeDasharray={strokeDasharray}
      />
      {type === 'SCREEN' && w > 40 && h > 16 && (
        <rect
          x={x + 3}
          y={y + 3}
          width={w - 6}
          height={h - 6}
          fill="none"
          stroke={isLight ? 'rgba(2, 132, 199, 0.25)' : 'rgba(56, 189, 248, 0.25)'}
          strokeWidth={1}
          rx={Math.max(2, rx - 2)}
        />
      )}
      <text
        x={x + w / 2}
        y={y + h / 2 + 4.5}
        textAnchor="middle"
        fill={textColor}
        fontSize={fontSize}
        fontWeight="800"
        style={{ userSelect: 'none', pointerEvents: 'none' }}
      >
        {displayLabel}
      </text>
    </g>
  )
}

export function SeatMapEditor({ venueId, seatMapId, onSave, onClose }) {
  const { isEnglish } = useLanguage()
  const toast = useToast()
  const [currentPlan, setCurrentPlan] = useState(null)
  const [planLoaded, setPlanLoaded] = useState(false)

  useEffect(() => {
    fetchCurrentPlan()
      .then((res) => {
        if (res?.active && res?.plan) {
          setCurrentPlan(res.plan)
        }
      })
      .catch(() => setCurrentPlan(null))
      .finally(() => setPlanLoaded(true))
  }, [])

  const isAiSeatMapLocked = planLoaded && (!currentPlan || !(currentPlan.ai_seat_map_enabled ?? currentPlan.custom_branding_enabled))

  const handleAiSeatMapClick = () => {
    if (isAiSeatMapLocked) {
      toast.error('Gói dịch vụ hiện tại không hỗ trợ tính năng Tạo sơ đồ ghế bằng AI. Vui lòng nâng cấp gói để sử dụng.')
      return
    }
    aiFileInputRef.current?.click()
  }
  const stageShapes = useMemo(() => getStageShapes(isEnglish), [isEnglish])
  const canvasThemes = useMemo(() => getCanvasThemes(isEnglish), [isEnglish])
  const tools = useMemo(() => getTools(isEnglish), [isEnglish])
  const svgRef = useRef(null)
  const paintVisited = useRef(new Set())
  const seatCounter = useRef(1)

  const [tool, setTool] = useState('SELECT')
  const [layoutType, setLayoutType] = useState('FREEFORM')
  const [activeZoneId, setActiveZoneId] = useState(null)
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 40, y: 80 })
  const [rubberBand, setRubberBand] = useState(null)
  const [isPanning, setIsPanning] = useState(false)
  const [isPainting, setIsPainting] = useState(false)
  const [panStart, setPanStart] = useState(null)
  const [gridConfig, setGridConfig] = useState({ rows: 10, cols: 20 })
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [aiGenerating, setAiGenerating] = useState(false)
  const aiFileInputRef = useRef(null)
  const [error, setError] = useState(null)
  const [mapName, setMapName] = useState('')
  const [zones, setZones] = useState([])
  const [seats, setSeats] = useState([])
  const [isAppendOnly, setIsAppendOnly] = useState(false)
  const [existingSeatIds, setExistingSeatIds] = useState(new Set())
  const [existingZoneIds, setExistingZoneIds] = useState(new Set())
  const [existingStandingAreaIds, setExistingStandingAreaIds] = useState(new Set())
  const [loading, setLoading] = useState(Boolean(seatMapId))
  const [canvasBg, setCanvasBg] = useState('#0F172A')
  const isLightCanvas = useMemo(() => isLightColor(canvasBg), [canvasBg])
  const [sidebarTab, setSidebarTab] = useState('STAGE') // STAGE | ZONES | GRID | THEMES
  const [zoneSubTab, setZoneSubTab] = useState('STANDING') // STANDING | ZONES
  const [customBlockRows, setCustomBlockRows] = useState(4)
  const [customBlockCols, setCustomBlockCols] = useState(10)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [toolbarExpandedManual, setToolbarExpandedManual] = useState(null)
  const isToolbarExpanded = toolbarExpandedManual !== null ? toolbarExpandedManual : !sidebarOpen
  const canvasContainerRef = useRef(null)
  const [canvasWidth, setCanvasWidth] = useState(1200)

  useEffect(() => {
    if (!canvasContainerRef.current) return undefined
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setCanvasWidth(entry.contentRect.width)
        }
      }
    })
    ro.observe(canvasContainerRef.current)
    return () => ro.disconnect()
  }, [])

  const canShowQuickActionLabels =
    isToolbarExpanded &&
    (selectedIds.size > 0 && !sidebarOpen ? canvasWidth >= 1350 : canvasWidth >= 1150)
  const canShowToolLabels = isToolbarExpanded && canvasWidth >= 720
  const canShowPaintText = isToolbarExpanded && canvasWidth >= 850
  const [activeSeatAction, setActiveSeatAction] = useState(null)

  useEffect(() => {
    if (selectedIds.size === 0) {
      setActiveSeatAction(null)
    }
  }, [selectedIds.size])

  const [renameModalState, setRenameModalState] = useState({ isOpen: false, title: '', initialValue: '', onSave: null })
  const [singleSeatModalSeat, setSingleSeatModalSeat] = useState(null)
  const [isBatchRenameOpen, setIsBatchRenameOpen] = useState(false)
  const [quickRowInput, setQuickRowInput] = useState('')
  const [quickStartNumber, setQuickStartNumber] = useState(1)

  const [stageConfig, setStageConfig] = useState({
    position: 'HIDDEN',
    shape: 'RECTANGLE',
    color: '#3B82F6',
    label: 'SÂN KHẤU',
    x: 250,
    y: 40,
    w: 400,
    h: 52,
    rotation: 0,
  })

  const [standingAreas, setStandingAreas] = useState([])
  const [draggingStandingId, setDraggingStandingId] = useState(null)
  const [standingDragOffset, setStandingDragOffset] = useState({ x: 0, y: 0 })

  const [isDraggingStage, setIsDraggingStage] = useState(false)
  const [stageDragOffset, setStageDragOffset] = useState({ x: 0, y: 0 })
  const [isDraggingSeats, setIsDraggingSeats] = useState(false)
  const [seatDragStartPt, setSeatDragStartPt] = useState(null)
  const [seatDragOriginals, setSeatDragOriginals] = useState({})
  const [seatDragAnchorId, setSeatDragAnchorId] = useState(null)
  const [hasDraggedSeats, setHasDraggedSeats] = useState(false)
  const [activeSnapGuides, setActiveSnapGuides] = useState({ x: null, y: null })

  const [auxElements, setAuxElements] = useState([])
  const [draggingAuxId, setDraggingAuxId] = useState(null)
  const [auxDragOffset, setAuxDragOffset] = useState({ x: 0, y: 0 })

  const [selectedShapeIds, setSelectedShapeIds] = useState(() => new Set())
  const selectedShapeId = useMemo(
    () => (selectedShapeIds.size === 1 ? Array.from(selectedShapeIds)[0] : null),
    [selectedShapeIds],
  )
  const setSelectedShapeId = useCallback((next) => {
    setSelectedShapeIds((prev) => {
      const currentSingle = prev.size === 1 ? Array.from(prev)[0] : null
      const resolved = typeof next === 'function' ? next(currentSingle) : next
      return resolved ? new Set([String(resolved)]) : new Set()
    })
  }, [])
  const [groupDragState, setGroupDragState] = useState(null)
  const [draggingHandle, setDraggingHandle] = useState(null)

  const mainContainerRef = useRef(null)
  const [toolbarPos, setToolbarPos] = useState(null)
  const toolbarRef = useRef(null)
  const [shapeInspectorPos, setShapeInspectorPos] = useState(null)
  const shapeInspectorRef = useRef(null)

  const makeDraggable = (setPos, elementRef) => (e) => {
    if (e.button !== 0) return
    if (e.target.closest('button, input, select, textarea')) return
    e.stopPropagation()

    const container = canvasContainerRef.current || mainContainerRef.current
    const el = elementRef.current
    if (!container || !el) return

    const containerRect = container.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()

    const currentLeft = elRect.left - containerRect.left
    const currentTop = elRect.top - containerRect.top

    const startMouseX = e.clientX
    const startMouseY = e.clientY

    const handleMouseMove = (moveEvent) => {
      moveEvent.preventDefault()
      const dx = moveEvent.clientX - startMouseX
      const dy = moveEvent.clientY - startMouseY

      const maxX = Math.max(10, containerRect.width - elRect.width - 10)
      const maxY = Math.max(10, containerRect.height - elRect.height - 10)

      const nextX = Math.min(Math.max(10, currentLeft + dx), maxX)
      const nextY = Math.min(Math.max(10, currentTop + dy), maxY)

      setPos({ x: nextX, y: nextY })
    }

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }

  // Auto-save and Crash Protection
  const AUTOSAVE_KEY = `eventhub_seatmap_draft_${venueId || 'v'}_${seatMapId || 'new'}`
  const [autoSaveStatus, setAutoSaveStatus] = useState('SAVED') // 'SAVED', 'SAVING', 'OFFLINE_SAVED', 'ERROR'
  const [lastSavedTime, setLastSavedTime] = useState('')
  const [recoveredDraft, setRecoveredDraft] = useState(null)
  const isInitialLoadedRef = useRef(false)
  const isSavingRef = useRef(false)

  // Undo / Redo History Stack (Step-by-step navigation)
  const undoStackRef = useRef([])
  const redoStackRef = useRef([])
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const clipboardRef = useRef(null)

  // Live mirror refs to prevent stale closures across callbacks
  const seatsRef = useRef(seats)
  seatsRef.current = seats
  const zonesRef = useRef(zones)
  zonesRef.current = zones
  const standingAreasRef = useRef(standingAreas)
  standingAreasRef.current = standingAreas
  const auxElementsRef = useRef(auxElements)
  auxElementsRef.current = auxElements
  const stageConfigRef = useRef(stageConfig)
  stageConfigRef.current = stageConfig
  const layoutTypeRef = useRef(layoutType)
  layoutTypeRef.current = layoutType
  const gridConfigRef = useRef(gridConfig)
  gridConfigRef.current = gridConfig
  const canvasBgRef = useRef(canvasBg)
  canvasBgRef.current = canvasBg
  const mapNameRef = useRef(mapName)
  mapNameRef.current = mapName

  const getSnapshot = useCallback(() => ({
    seats: JSON.parse(JSON.stringify(seatsRef.current)),
    zones: JSON.parse(JSON.stringify(zonesRef.current)),
    standingAreas: JSON.parse(JSON.stringify(standingAreasRef.current)),
    auxElements: JSON.parse(JSON.stringify(auxElementsRef.current)),
    stageConfig: JSON.parse(JSON.stringify(stageConfigRef.current)),
    layoutType: layoutTypeRef.current,
    gridConfig: JSON.parse(JSON.stringify(gridConfigRef.current)),
    canvasBg: canvasBgRef.current,
  }), [])

  const recordHistory = useCallback(() => {
    undoStackRef.current.push(getSnapshot())
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift()
    }
    // Clear redo stack on any new user change
    redoStackRef.current = []
    setCanUndo(true)
    setCanRedo(false)
  }, [getSnapshot])

  // Backward compatibility alias for saveHistory
  const saveHistory = recordHistory

  const applySnapshot = useCallback((snapshot) => {
    if (!snapshot) return
    if (snapshot.seats) setSeats(snapshot.seats)
    if (snapshot.zones) setZones(snapshot.zones)
    if (snapshot.standingAreas) setStandingAreas(snapshot.standingAreas)
    if (snapshot.auxElements) setAuxElements(snapshot.auxElements)
    if (snapshot.stageConfig) setStageConfig(snapshot.stageConfig)
    if (snapshot.layoutType) setLayoutType(snapshot.layoutType)
    if (snapshot.gridConfig) setGridConfig(snapshot.gridConfig)
    if (snapshot.canvasBg) setCanvasBg(snapshot.canvasBg)
    setSelectedIds(new Set())
    setSelectedShapeId(null)
  }, [])

  const undo = useCallback(() => {
    if (!undoStackRef.current.length) return
    // 1. Push current snapshot to redo stack
    redoStackRef.current.push(getSnapshot())
    if (redoStackRef.current.length > 50) {
      redoStackRef.current.shift()
    }

    // 2. Pop previous snapshot and restore
    const previous = undoStackRef.current.pop()
    applySnapshot(previous)

    setCanUndo(undoStackRef.current.length > 0)
    setCanRedo(true)
  }, [getSnapshot, applySnapshot])

  const redo = useCallback(() => {
    if (!redoStackRef.current.length) return
    // 1. Push current snapshot to undo stack
    undoStackRef.current.push(getSnapshot())
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift()
    }

    // 2. Pop next snapshot and restore
    const nextState = redoStackRef.current.pop()
    applySnapshot(nextState)

    setCanUndo(true)
    setCanRedo(redoStackRef.current.length > 0)
  }, [getSnapshot, applySnapshot])

  useEffect(() => {
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = originalOverflow
    }
  }, [])

  useEffect(() => {
    if (!seatMapId) {
      try {
        const savedDraftStr = localStorage.getItem(AUTOSAVE_KEY)
        if (savedDraftStr) {
          const draft = JSON.parse(savedDraftStr)
          if (draft && draft.timestamp && (Date.now() - draft.timestamp < 7 * 24 * 3600 * 1000)) {
            if ((draft.seats && draft.seats.length > 0) || (draft.standingAreas && draft.standingAreas.length > 0)) {
              setRecoveredDraft(draft)
            }
          }
        }
      } catch (e) { }

      // Khi tạo sơ đồ mới (!seatMapId), khởi tạo canvas trống hoàn toàn (không có sân khấu và không có lưới ghế sẵn)
      isInitialLoadedRef.current = true
      setAutoSaveStatus('OFFLINE_SAVED')
      return
    }

    setLoading(true)
    getSeatMap(seatMapId)
      .then((sm) => {
        setMapName(sm.name)
        const lType = sm.layout_type || 'GRID'
        setLayoutType(lType)
        const rows = sm.rows_count || 10
        const cols = sm.cols_count || 20
        setGridConfig({ rows, cols })
        setCanvasBg(sm.config?.canvasBg || '#0F172A')
        const stagePos = sm.config?.stagePosition || 'TOP'
        setStageConfig({
          position: stagePos,
          shape: sm.config?.stageShape || 'RECTANGLE',
          color: sm.config?.stageColor || '#3B82F6',
          label: sm.config?.stageLabel || 'SÂN KHẤU',
          x: sm.config?.stageX || 0,
          y: sm.config?.stageY || 0,
          w: sm.config?.stageWidth || 900,
          h: sm.config?.stageHeight || 52,
          rotation: sm.config?.stageRotation || 0,
        })
        const standingList = sm.config?.standingAreas || sm.config?.standing_areas || []
        setStandingAreas(standingList)
        setAuxElements(sm.config?.auxiliaryElements || sm.config?.auxiliary_elements || [])
        setZones((sm.zones || []).map((z) => ({ localId: z.id, name: z.name, color: z.color })))
        setIsAppendOnly(Boolean(sm.is_append_only))
        setExistingSeatIds(new Set((sm.seats || []).map((s) => String(s.id))))
        setExistingZoneIds(new Set((sm.zones || []).map((z) => String(z.id))))
        setExistingStandingAreaIds(new Set(standingList.map((a) => String(a.id))))
        let loaded = (sm.seats || []).map((s) => ({
          localId: s.id,
          rowLabel: s.row_label,
          seatNumber: s.seat_number,
          x: s.x_position,
          y: s.y_position,
          zoneLocalId: s.zone_id,
          isDisabled: s.is_disabled,
        }))
        if (loaded.length === 0 && lType === 'GRID' && rows > 0 && cols > 0) {
          const generated = []
          const startY = stagePos === 'TOP' ? STAGE_OFFSET_Y : 20
          const startX = stagePos === 'LEFT' ? STAGE_OFFSET_Y : 20
          for (let r = 0; r < rows; r += 1) {
            const rowLabel = rowLabelForIndex(r)
            for (let c = 0; c < cols; c += 1) {
              generated.push({
                localId: newLocalId(),
                rowLabel,
                seatNumber: String(c + 1),
                x: startX + c * SNAP_X,
                y: startY + r * SNAP_Y,
                zoneLocalId: null,
                isDisabled: false,
              })
            }
          }
          loaded = generated
        }
        setSeats(loaded)
        seatCounter.current = loaded.length + 1
        isInitialLoadedRef.current = true
        setAutoSaveStatus('SAVED')
        setLastSavedTime(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }))

        // Check for recovered draft from unexpected power loss or browser exit
        try {
          const savedDraftStr = localStorage.getItem(AUTOSAVE_KEY)
          if (savedDraftStr) {
            const draft = JSON.parse(savedDraftStr)
            if (draft && draft.timestamp && (Date.now() - draft.timestamp < 7 * 24 * 3600 * 1000)) {
              const hasDiff =
                (draft.seats && draft.seats.length !== loaded.length) ||
                ((draft.standingAreas?.length || 0) !== (sm.config?.standingAreas?.length || 0)) ||
                ((draft.zones?.length || 0) !== (sm.zones?.length || 0))
              if (hasDiff) {
                setRecoveredDraft(draft)
              }
            }
          }
        } catch (e) {
          console.warn('Draft check error:', e)
        }
      })
      .catch((err) => {
        console.error(err)
        const message = getApiMessage(err, 'Không thể tải dữ liệu sơ đồ ghế.')
        setError(message)
        toast.error(message)
      })
      .finally(() => setLoading(false))
  }, [seatMapId, toast, AUTOSAVE_KEY])

  // Auto-save effect: Tự động lưu nháp liên tục vào LocalStorage (phòng ngừa mất điện hoặc sự cố đột ngột)
  useEffect(() => {
    if (!isInitialLoadedRef.current || loading) return

    const localTimer = setTimeout(() => {
      try {
        const draft = {
          timestamp: Date.now(),
          venueId,
          seatMapId,
          mapName,
          layoutType,
          gridConfig,
          stageConfig,
          standingAreas,
          auxElements,
          canvasBg,
          zones,
          seats,
        }
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(draft))
        setAutoSaveStatus('SAVED')
        setLastSavedTime(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }))
      } catch (e) {
        console.warn('LocalStorage draft save error:', e)
      }
    }, 300)

    return () => {
      clearTimeout(localTimer)
    }
  }, [seats, zones, standingAreas, auxElements, stageConfig, canvasBg, layoutType, gridConfig, mapName, seatMapId, venueId, AUTOSAVE_KEY, loading])

  const stats = useMemo(() => {
    const activeSeats = seats.filter((s) => !s.isDisabled).length
    const disabledSeats = seats.length - activeSeats
    const zonedSeats = seats.filter((s) => s.zoneLocalId && !s.isDisabled).length
    const standingCapacity = standingAreas.reduce((sum, a) => sum + Number(a.capacity || 0), 0)
    const grandTotal = activeSeats + standingCapacity
    return {
      total: seats.length,
      active: activeSeats,
      disabled: disabledSeats,
      zoned: zonedSeats,
      unassigned: activeSeats - zonedSeats,
      standingCap: standingCapacity,
      totalCap: grandTotal,
    }
  }, [seats, standingAreas])


  const selectAll = useCallback(() => {
    if (seats.length > 0) {
      setSelectedIds(new Set(seats.map((s) => s.localId)))
    }
    const nextShapeIds = new Set()
    if (stageConfig.position !== 'HIDDEN') {
      nextShapeIds.add('STAGE')
    }
    standingAreas.forEach((a) => nextShapeIds.add(String(a.id)))
    auxElements.forEach((a) => nextShapeIds.add(String(a.id)))
    setSelectedShapeIds(nextShapeIds)
  }, [seats, stageConfig.position, standingAreas, auxElements])

  const copySelected = useCallback(() => {
    const selectedSeats = seats.filter((s) => selectedIds.has(s.localId))
    const selectedStanding = standingAreas.filter((a) => selectedShapeIds.has(String(a.id)))
    const selectedAux = auxElements.filter((a) => selectedShapeIds.has(String(a.id)))
    const selectedStage = selectedShapeIds.has('STAGE') && stageConfig.position !== 'HIDDEN'
      ? { ...stageConfig }
      : null

    if (selectedSeats.length === 0 && selectedStanding.length === 0 && selectedAux.length === 0 && !selectedStage) {
      return
    }

    clipboardRef.current = {
      type: 'COMPOSITE',
      seats: JSON.parse(JSON.stringify(selectedSeats)),
      standingAreas: JSON.parse(JSON.stringify(selectedStanding)),
      auxElements: JSON.parse(JSON.stringify(selectedAux)),
      stage: selectedStage ? JSON.parse(JSON.stringify(selectedStage)) : null,
    }

    const labels = []
    if (selectedSeats.length) labels.push(`${selectedSeats.length} ghế`)
    if (selectedStanding.length) labels.push(selectedStanding.length > 1 ? `${selectedStanding.length} khu đứng` : (selectedStanding[0].name || 'Khối đứng'))
    if (selectedAux.length) labels.push(selectedAux.length > 1 ? `${selectedAux.length} vật thể` : (selectedAux[0].label || 'Vật thể'))
    if (selectedStage) labels.push(selectedStage.label || 'Sân khấu')
    toast.success(`Đã sao chép: ${labels.join(', ')} (Ctrl+C)`)
  }, [selectedIds, selectedShapeIds, seats, standingAreas, auxElements, stageConfig, toast])

  const deleteCurrentSelection = useCallback(() => {
    let deletedCount = 0
    saveHistory()

    if (selectedIds.size > 0) {
      if (isAppendOnly) {
        const lockedSeats = Array.from(selectedIds).filter((id) => existingSeatIds.has(String(id)))
        const deletableSeats = Array.from(selectedIds).filter((id) => !existingSeatIds.has(String(id)))
        if (lockedSeats.length > 0) {
          toast.warning(`Không thể xóa ${lockedSeats.length} ghế cũ để bảo vệ vé đã phát hành.`)
        }
        if (deletableSeats.length > 0) {
          const deletableSet = new Set(deletableSeats)
          deletedCount += deletableSeats.length
          setSeats((prev) => prev.filter((s) => !deletableSet.has(s.localId)))
          setSelectedIds((prev) => {
            const next = new Set(prev)
            deletableSeats.forEach((id) => next.delete(id))
            return next
          })
        }
      } else {
        deletedCount += selectedIds.size
        setSeats((prev) => prev.filter((s) => !selectedIds.has(s.localId)))
        setSelectedIds(new Set())
      }
    }

    if (selectedShapeIds.size > 0) {
      const remainingShapeIds = new Set()

      if (selectedShapeIds.has('STAGE')) {
        if (isAppendOnly) {
          toast.warning('Không thể xóa sân khấu trong chế độ bổ sung.')
          remainingShapeIds.add('STAGE')
        } else {
          setStageConfig((c) => ({ ...c, position: 'HIDDEN' }))
          deletedCount += 1
        }
      }

      const standingToDelete = new Set()
      standingAreas.forEach((a) => {
        const idStr = String(a.id)
        if (!selectedShapeIds.has(idStr)) return
        if (isAppendOnly && existingStandingAreaIds.has(idStr)) {
          remainingShapeIds.add(idStr)
        } else {
          standingToDelete.add(idStr)
        }
      })
      if (isAppendOnly && standingAreas.some((a) => selectedShapeIds.has(String(a.id)) && existingStandingAreaIds.has(String(a.id)))) {
        toast.warning('Không thể xóa khu vực đứng cũ trong chế độ bổ sung.')
      }
      if (standingToDelete.size > 0) {
        setStandingAreas((prev) => prev.filter((a) => !standingToDelete.has(String(a.id))))
        deletedCount += standingToDelete.size
      }

      const auxToDelete = new Set()
      auxElements.forEach((a) => {
        const idStr = String(a.id)
        if (selectedShapeIds.has(idStr)) auxToDelete.add(idStr)
      })
      if (auxToDelete.size > 0) {
        setAuxElements((prev) => prev.filter((a) => !auxToDelete.has(String(a.id))))
        deletedCount += auxToDelete.size
      }

      setSelectedShapeIds(remainingShapeIds)
    }

    if (deletedCount > 0) {
      toast.success(`Đã xóa ${deletedCount} phần tử`)
    }
  }, [selectedIds, selectedShapeIds, standingAreas, auxElements, saveHistory, toast, isAppendOnly, existingSeatIds, existingStandingAreaIds])

  const cutSelected = useCallback(() => {
    copySelected()
    deleteCurrentSelection()
    toast.success('Đã cắt phần tử đã chọn (Ctrl+X)')
  }, [copySelected, deleteCurrentSelection, toast])

  const duplicateSelected = useCallback(() => {
    saveHistory()
    const offset = 25
    let dupCount = 0
    const newShapeSelection = new Set()

    if (selectedIds.size > 0) {
      const selectedSeats = seats.filter((s) => selectedIds.has(s.localId))
      const newSeats = selectedSeats.map((s) => ({
        ...s,
        localId: newLocalId(),
        x: s.x + offset,
        y: s.y + offset,
      }))
      setSeats((prev) => [...prev, ...newSeats])
      setSelectedIds(new Set(newSeats.map((s) => s.localId)))
      dupCount += newSeats.length
    }

    if (selectedShapeIds.size > 0) {
      const newAuxBatch = []
      const newStandingBatch = []

      if (selectedShapeIds.has('STAGE')) {
        const newAux = {
          id: `aux-${newLocalId()}`,
          type: 'AUX_STAGE',
          label: `${stageConfig.label || 'Sân khấu'} phụ`,
          x: (stageConfig.x || 300) + offset,
          y: (stageConfig.y || 80) + offset,
          w: stageConfig.w || 240,
          h: stageConfig.h || 60,
          rotation: stageConfig.rotation || 0,
        }
        newAuxBatch.push(newAux)
        newShapeSelection.add(newAux.id)
        dupCount += 1
      }

      standingAreas.forEach((itemStanding) => {
        if (!selectedShapeIds.has(String(itemStanding.id))) return
        const newStanding = {
          ...itemStanding,
          id: `std-${newLocalId()}`,
          name: `${itemStanding.name} (Bản sao)`,
          x: itemStanding.x + offset,
          y: itemStanding.y + offset,
        }
        newStandingBatch.push(newStanding)
        newShapeSelection.add(newStanding.id)
        dupCount += 1
      })

      auxElements.forEach((itemAux) => {
        if (!selectedShapeIds.has(String(itemAux.id))) return
        const newAux = {
          ...itemAux,
          id: `aux-${newLocalId()}`,
          label: `${itemAux.label} (Bản sao)`,
          x: itemAux.x + offset,
          y: itemAux.y + offset,
        }
        newAuxBatch.push(newAux)
        newShapeSelection.add(newAux.id)
        dupCount += 1
      })

      if (newStandingBatch.length > 0) {
        setStandingAreas((prev) => [...prev, ...newStandingBatch])
      }
      if (newAuxBatch.length > 0) {
        setAuxElements((prev) => [...prev, ...newAuxBatch])
      }
      if (newShapeSelection.size > 0) {
        setSelectedShapeIds(newShapeSelection)
      }
    }

    if (dupCount > 0) {
      toast.success(`Đã nhân bản ${dupCount} phần tử (Ctrl+D)`)
    }
  }, [selectedIds, selectedShapeIds, seats, standingAreas, auxElements, stageConfig, saveHistory, toast])

  const pasteCopied = useCallback(() => {
    if (!clipboardRef.current) return
    saveHistory()

    const offset = 25
    const { seats: copiedSeats = [], standingAreas: copiedStanding = [], auxElements: copiedAux = [], stage: copiedStage } = clipboardRef.current

    let pastedCount = 0

    if (copiedSeats && copiedSeats.length > 0) {
      const newPastedSeats = copiedSeats.map((s) => ({
        ...s,
        localId: newLocalId(),
        x: s.x + offset,
        y: s.y + offset,
      }))
      setSeats((prev) => [...prev, ...newPastedSeats])
      setSelectedIds(new Set(newPastedSeats.map((s) => s.localId)))
      pastedCount += newPastedSeats.length
    }

    let pastedShapeIds = new Set()

    if (copiedStanding && copiedStanding.length > 0) {
      const newPastedStanding = copiedStanding.map((a) => ({
        ...a,
        id: `std-${newLocalId()}`,
        name: `${a.name} (Bản sao)`,
        x: a.x + offset,
        y: a.y + offset,
      }))
      setStandingAreas((prev) => [...prev, ...newPastedStanding])
      newPastedStanding.forEach((a) => pastedShapeIds.add(a.id))
      pastedCount += newPastedStanding.length
    }

    if (copiedAux && copiedAux.length > 0) {
      const newPastedAux = copiedAux.map((a) => ({
        ...a,
        id: `aux-${newLocalId()}`,
        label: `${a.label} (Bản sao)`,
        x: a.x + offset,
        y: a.y + offset,
      }))
      setAuxElements((prev) => [...prev, ...newPastedAux])
      newPastedAux.forEach((a) => pastedShapeIds.add(a.id))
      pastedCount += newPastedAux.length
    }

    if (copiedStage && copiedAux.length === 0 && copiedStanding.length === 0 && copiedSeats.length === 0) {
      const newAux = {
        id: `aux-${newLocalId()}`,
        type: 'AUX_STAGE',
        label: `${copiedStage.label || 'Sân khấu'} phụ`,
        x: (copiedStage.x || 300) + offset,
        y: (copiedStage.y || 80) + offset,
        w: copiedStage.w || 240,
        h: copiedStage.h || 60,
        rotation: copiedStage.rotation || 0,
      }
      setAuxElements((prev) => [...prev, newAux])
      pastedShapeIds.add(newAux.id)
      pastedCount += 1
    }

    if (pastedShapeIds.size > 0) {
      setSelectedShapeIds(pastedShapeIds)
    }

    if (pastedCount > 0) {
      toast.success(`Đã dán ${pastedCount} phần tử (Ctrl+V)`)
    }
  }, [saveHistory, toast])

  const deleteSelected = deleteCurrentSelection

  const deleteStandingArea = useCallback((id) => {
    if (isAppendOnly && existingStandingAreaIds.has(String(id))) {
      toast.warning('Không thể xóa khu vực đứng cũ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    setStandingAreas((prev) => prev.filter((a) => String(a.id) !== String(id)))
    setSelectedShapeId((cur) => (String(cur) === String(id) ? null : cur))
  }, [saveHistory, isAppendOnly, existingStandingAreaIds, toast])

  const deleteAuxElement = useCallback((id) => {
    saveHistory()
    setAuxElements((prev) => prev.filter((a) => String(a.id) !== String(id)))
    setSelectedShapeId((cur) => (String(cur) === String(id) ? null : cur))
  }, [saveHistory])

  const moveSelection = useCallback((dx, dy) => {
    if (!dx && !dy) return

    if (selectedIds.size > 0) {
      if (isAppendOnly) {
        const hasLocked = Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))
        if (hasLocked) {
          toast.warning('Không thể di chuyển ghế cũ trong chế độ bổ sung.')
          return
        }
      }
      setSeats((prev) =>
        prev.map((s) =>
          selectedIds.has(s.localId)
            ? { ...s, x: Math.max(0, s.x + dx), y: Math.max(0, s.y + dy) }
            : s,
        ),
      )
    }

    if (selectedShapeIds.size > 0) {
      if (selectedShapeIds.has('STAGE')) {
        if (isAppendOnly) {
          toast.warning('Không thể di chuyển sân khấu trong chế độ bổ sung.')
        } else {
          setStageConfig((c) => {
            const bounds = getStageBounds(c) || { x: 300, y: 40, w: 240, h: 60 }
            return {
              ...c,
              position: 'CUSTOM',
              x: Math.max(0, bounds.x + dx),
              y: Math.max(0, bounds.y + dy),
              w: bounds.w,
              h: bounds.h,
            }
          })
        }
      }

      if (standingAreas.some((a) => selectedShapeIds.has(String(a.id)))) {
        if (isAppendOnly && standingAreas.some((a) => selectedShapeIds.has(String(a.id)) && existingStandingAreaIds.has(String(a.id)))) {
          toast.warning('Không thể di chuyển khu vực đứng cũ trong chế độ bổ sung.')
        } else {
          setStandingAreas((prev) =>
            prev.map((a) =>
              selectedShapeIds.has(String(a.id))
                ? { ...a, x: Math.max(0, a.x + dx), y: Math.max(0, a.y + dy) }
                : a,
            ),
          )
        }
      }

      if (auxElements.some((a) => selectedShapeIds.has(String(a.id)))) {
        setAuxElements((prev) =>
          prev.map((a) =>
            selectedShapeIds.has(String(a.id))
              ? { ...a, x: Math.max(0, a.x + dx), y: Math.max(0, a.y + dy) }
              : a,
          ),
        )
      }
    }
  }, [selectedIds, selectedShapeIds, standingAreas, auxElements, isAppendOnly, existingSeatIds, existingStandingAreaIds, toast])

  const addSeatBlock = useCallback((rows = 4, cols = 10) => {
    saveHistory()
    const rCount = Math.max(1, Math.min(50, Number(rows) || 1))
    const cCount = Math.max(1, Math.min(100, Number(cols) || 1))

    const gridWidth = (cCount - 1) * SNAP_X + SEAT_W
    const stageCenterX = stageConfig.position !== 'HIDDEN' && stageConfig.w
      ? (stageConfig.position === 'TOP' ? 450 : (stageConfig.x || 0) + (stageConfig.w || 0) / 2)
      : 450
    const startX = Math.max(20, Math.round(stageCenterX - gridWidth / 2))

    let defaultStartY = stageConfig.position === 'CUSTOM' ? (stageConfig.y || 40) + (stageConfig.h || 60) + 30 : 200
    if (standingAreas && standingAreas.length > 0) {
      const maxStandingBottom = Math.max(...standingAreas.map((a) => (a.y || 0) + (a.h || 0)))
      if (maxStandingBottom > defaultStartY) {
        defaultStartY = maxStandingBottom + 30
      }
    }
    const startY = defaultStartY
    const targetZone = activeZoneId || (zones[0]?.localId || null)
    const newBlockSeats = []

    for (let r = 0; r < rCount; r += 1) {
      const rowLabel = rowLabelForIndex(r)
      for (let c = 0; c < cCount; c += 1) {
        newBlockSeats.push({
          localId: newLocalId(),
          rowLabel,
          seatNumber: String(c + 1),
          x: startX + c * SNAP_X,
          y: startY + r * SNAP_Y,
          zoneLocalId: targetZone,
          isDisabled: false,
        })
      }
    }

    setSeats((prev) => [...prev, ...newBlockSeats])
    setSelectedIds(new Set(newBlockSeats.map((s) => s.localId)))
    seatCounter.current = seats.length + newBlockSeats.length + 1
    toast.success(`Đã thêm cụm ${newBlockSeats.length} ghế (${rCount} hàng × ${cCount} cột)`)
  }, [activeZoneId, zones, seats.length, stageConfig, standingAreas, saveHistory, toast])

  const renumberSeats = useCallback(() => {
    if (seats.length === 0) return
    if (isAppendOnly) {
      toast.warning('Không thể đánh lại số toàn bộ ghế trong chế độ bổ sung để bảo vệ số ghế đã phát hành.')
      return
    }
    saveHistory()
    const sorted = [...seats].sort((a, b) => a.y - b.y || a.x - b.x)
    const rowGroups = []
    const tolerance = SEAT_H * 0.7

    for (const s of sorted) {
      let placed = false
      for (const group of rowGroups) {
        if (Math.abs(group[0].y - s.y) <= tolerance) {
          group.push(s)
          placed = true
          break
        }
      }
      if (!placed) {
        rowGroups.push([s])
      }
    }

    rowGroups.sort((g1, g2) => g1[0].y - g2[0].y)
    const renumbered = []
    rowGroups.forEach((group, rIdx) => {
      group.sort((a, b) => a.x - b.x)
      const rowLabel = rowLabelForIndex(rIdx)
      group.forEach((s, cIdx) => {
        renumbered.push({
          ...s,
          rowLabel,
          seatNumber: String(cIdx + 1),
        })
      })
    })

    setSeats(renumbered)
    toast.success(`Đã tự động đánh lại số thứ tự cho toàn bộ ${renumbered.length} ghế (A1..An)!`)
  }, [seats, saveHistory, toast])

  const updateSingleSeat = useCallback(
    (seatId, { rowLabel, seatNumber }) => {
      if (isAppendOnly && existingSeatIds.has(String(seatId))) {
        toast.warning(isEnglish ? 'Cannot edit existing seats in append-only mode.' : 'Không thể chỉnh sửa ghế cũ trong chế độ bổ sung.')
        return
      }
      saveHistory()
      setSeats((prev) =>
        prev.map((s) => {
          if (s.localId !== seatId) return s
          return {
            ...s,
            rowLabel: rowLabel !== undefined ? String(rowLabel).trim().toUpperCase() : s.rowLabel,
            seatNumber: seatNumber !== undefined ? String(seatNumber).trim() : s.seatNumber,
          }
        })
      )
    },
    [saveHistory, isAppendOnly, existingSeatIds, toast, isEnglish]
  )

  const applyBatchRename = useCallback(
    (updatedSeats) => {
      saveHistory()
      const updateMap = new Map()
      updatedSeats.forEach((s) => {
        updateMap.set(s.localId, { rowLabel: s.rowLabel, seatNumber: s.seatNumber })
      })

      let skippedLocked = 0
      setSeats((prev) =>
        prev.map((s) => {
          if (!updateMap.has(s.localId)) return s
          if (isAppendOnly && existingSeatIds.has(String(s.localId))) {
            skippedLocked++
            return s
          }
          const updated = updateMap.get(s.localId)
          return {
            ...s,
            rowLabel: updated.rowLabel,
            seatNumber: updated.seatNumber,
          }
        })
      )

      if (skippedLocked > 0) {
        toast.info(
          isEnglish
            ? `Updated new seats (${skippedLocked} existing seats skipped).`
            : `Đã cập nhật các ghế mới (bỏ qua ${skippedLocked} ghế cũ để bảo vệ vé đã phát hành).`
        )
      } else {
        toast.success(
          isEnglish
            ? `Updated names and numbers for ${updatedSeats.length} seats!`
            : `Đã cập nhật tên và số thứ tự cho ${updatedSeats.length} ghế!`
        )
      }
    },
    [saveHistory, isAppendOnly, existingSeatIds, toast, isEnglish]
  )

  const quickRenumberSelectedLTR = useCallback(
    (rowPrefix, startNum = 1) => {
      if (selectedIds.size === 0) return
      const targetSeats = seats.filter((s) => selectedIds.has(s.localId))
      const sorted = [...targetSeats].sort((a, b) => a.x - b.x || a.y - b.y)
      const mapped = sorted.map((s, idx) => ({
        ...s,
        rowLabel: rowPrefix ? rowPrefix.trim().toUpperCase() : s.rowLabel,
        seatNumber: String(Number(startNum) + idx),
      }))
      applyBatchRename(mapped)
    },
    [selectedIds, seats, applyBatchRename]
  )

  const handleSeatDoubleClick = useCallback(
    (e, seat) => {
      e.stopPropagation()
      if (isAppendOnly && existingSeatIds.has(String(seat.localId))) {
        toast.warning(isEnglish ? 'Cannot rename locked seats in append-only mode.' : 'Không thể đổi tên ghế cũ trong chế độ bổ sung.')
        return
      }
      setSelectedIds(new Set([seat.localId]))
      setSingleSeatModalSeat(seat)
    },
    [isAppendOnly, existingSeatIds, toast, isEnglish]
  )

  const applyZoneToSelected = useCallback(
    (zoneId) => {
      if (!selectedIds.size) return
      saveHistory()
      setSeats((prev) =>
        prev.map((s) => {
          if (!selectedIds.has(s.localId)) return s
          if (isAppendOnly && existingSeatIds.has(String(s.localId))) return s
          return { ...s, zoneLocalId: zoneId }
        }),
      )
    },
    [selectedIds, saveHistory, isAppendOnly, existingSeatIds],
  )

  const disableSelected = useCallback(() => {
    if (!selectedIds.size) return
    saveHistory()
    setSeats((prev) =>
      prev.map((s) => {
        if (!selectedIds.has(s.localId)) return s
        if (isAppendOnly && existingSeatIds.has(String(s.localId))) return s
        return { ...s, isDisabled: true }
      }),
    )
  }, [selectedIds, saveHistory, isAppendOnly, existingSeatIds])

  const alignSelectedHorizontal = useCallback(() => {
    if (!selectedIds.size) return
    if (isAppendOnly && Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))) {
      toast.warning('Không thể căn chỉnh vị trí của ghế cũ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    const selectedSeats = seats.filter((s) => selectedIds.has(s.localId))
    if (!selectedSeats.length) return
    const sorted = [...selectedSeats].sort((a, b) => a.x - b.x)
    const targetY = sorted[0].y
    setSeats((prev) =>
      prev.map((s) => (selectedIds.has(s.localId) ? { ...s, y: targetY } : s)),
    )
    toast.success(`Đã căn thẳng hàng ngang ${selectedSeats.length} ghế`)
  }, [selectedIds, seats, saveHistory, toast, isAppendOnly, existingSeatIds])

  const alignSelectedVertical = useCallback(() => {
    if (!selectedIds.size) return
    if (isAppendOnly && Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))) {
      toast.warning('Không thể căn chỉnh vị trí của ghế cũ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    const selectedSeats = seats.filter((s) => selectedIds.has(s.localId))
    if (!selectedSeats.length) return
    const sorted = [...selectedSeats].sort((a, b) => a.y - b.y)
    const targetX = sorted[0].x
    setSeats((prev) =>
      prev.map((s) => (selectedIds.has(s.localId) ? { ...s, x: targetX } : s)),
    )
    toast.success(`Đã căn thẳng hàng dọc ${selectedSeats.length} ghế`)
  }, [selectedIds, seats, saveHistory, toast, isAppendOnly, existingSeatIds])

  const snapSelectedToGrid = useCallback(() => {
    if (!selectedIds.size) return
    if (isAppendOnly && Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))) {
      toast.warning('Không thể căn chỉnh vị trí của ghế cũ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    const selectedSeats = seats.filter((s) => selectedIds.has(s.localId))
    if (!selectedSeats.length) return
    const sorted = [...selectedSeats].sort((a, b) => a.y - b.y || a.x - b.x)
    const origin = sorted[0]
    setSeats((prev) =>
      prev.map((s) => {
        if (!selectedIds.has(s.localId)) return s
        const relX = Math.round((s.x - origin.x) / SNAP_X) * SNAP_X
        const relY = Math.round((s.y - origin.y) / SNAP_Y) * SNAP_Y
        return {
          ...s,
          x: Math.max(0, origin.x + relX),
          y: Math.max(0, origin.y + relY),
        }
      }),
    )
    toast.success(`Đã hít đều ${selectedIds.size} ghế theo lưới chuẩn của khối`)
  }, [selectedIds, seats, saveHistory, toast, isAppendOnly, existingSeatIds])

  const autoAlignSelected = useCallback(() => {
    if (!selectedIds.size) return
    if (isAppendOnly && Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))) {
      toast.warning('Không thể căn chỉnh vị trí của ghế cũ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    setSeats((prev) => {
      const next = autoAlignSeatList(prev, selectedIds)
      return next
    })
    toast.success(`Đã tự động căn thẳng hàng ${selectedIds.size} ghế theo các trục!`)
  }, [selectedIds, saveHistory, toast, isAppendOnly, existingSeatIds])

  const autoAlignAllSeats = useCallback(() => {
    if (!seats.length) return
    if (isAppendOnly) {
      toast.warning('Không thể tự động căn toàn bộ sơ đồ trong chế độ bổ sung.')
      return
    }
    saveHistory()
    setSeats((prev) => {
      const next = autoAlignSeatList(prev, null)
      return next
    })
    toast.success(`Đã tự động căn thẳng hàng toàn bộ ${seats.length} ghế!`)
  }, [seats.length, saveHistory, toast, isAppendOnly])

  useEffect(() => {
    function onKeyDown(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.target.blur()
        }
        return
      }
      const key = e.key.toLowerCase()
      const isCtrl = e.ctrlKey || e.metaKey

      if (isCtrl && (e.code === 'KeyZ' || key === 'z')) {
        e.preventDefault()
        if (e.shiftKey) {
          redo()
        } else {
          undo()
        }
        return
      }
      if (isCtrl && (e.code === 'KeyY' || key === 'y')) {
        e.preventDefault()
        redo()
        return
      }
      if (isCtrl && (e.code === 'KeyS' || key === 's')) {
        e.preventDefault()
        handleSave()
        return
      }
      if (isCtrl && (e.code === 'KeyA' || key === 'a')) {
        e.preventDefault()
        selectAll()
        return
      }
      if (isCtrl && (e.code === 'KeyC' || key === 'c')) {
        e.preventDefault()
        copySelected()
        return
      }
      if (isCtrl && (e.code === 'KeyX' || key === 'x')) {
        e.preventDefault()
        cutSelected()
        return
      }
      if (isCtrl && (e.code === 'KeyD' || key === 'd')) {
        e.preventDefault()
        duplicateSelected()
        return
      }
      if (isCtrl && (e.code === 'KeyV' || key === 'v')) {
        e.preventDefault()
        pasteCopied()
        return
      }
      if ((isCtrl && key === 'b') || key === '[') {
        e.preventDefault()
        setToolbarExpandedManual(null)
        setSidebarOpen((v) => !v)
        return
      }
      if (key === 't' && !isCtrl && !e.metaKey && !e.altKey) {
        e.preventDefault()
        setToolbarExpandedManual((prev) => {
          const current = prev !== null ? prev : !sidebarOpen
          return !current
        })
        return
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (selectedIds.size > 0 || selectedShapeIds.size > 0) {
          e.preventDefault()
          const step = e.shiftKey ? 10 : 2
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
          moveSelection(dx, dy)
          return
        }
      }

      if (e.key === 'F2' || (key === 'r' && !isCtrl && !e.altKey && !e.metaKey)) {
        if (selectedIds.size === 1) {
          e.preventDefault()
          const s = seats.find((item) => selectedIds.has(item.localId))
          if (s) {
            if (isAppendOnly && existingSeatIds.has(String(s.localId))) {
              toast.warning(isEnglish ? 'Cannot rename locked seats in append-only mode.' : 'Không thể đổi tên ghế cũ trong chế độ bổ sung.')
            } else {
              setSingleSeatModalSeat(s)
            }
          }
          return
        }
        if (selectedIds.size > 1) {
          e.preventDefault()
          setIsBatchRenameOpen(true)
          return
        }
      }

      if (key === 'delete' || key === 'backspace' || e.code === 'Delete' || e.code === 'Backspace') {
        if (selectedIds.size > 0 || selectedShapeIds.size > 0) {
          e.preventDefault()
          deleteCurrentSelection()
          return
        }
      }
      if (key === 'escape' || e.code === 'Escape') {
        setSelectedIds(new Set())
        setSelectedShapeIds(new Set())
        setRubberBand(null)
      }
      if (!isCtrl && !e.altKey) {
        const matched = tools.find((t) => t.shortcut.toLowerCase() === key)
        if (matched) {
          setTool(matched.id)
          if (matched.id === 'PAINT') {
            setSidebarTab('ZONES')
            if (!activeZoneId && zones.length > 0) setActiveZoneId(zones[0].localId)
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    selectedIds,
    selectedShapeId,
    deleteCurrentSelection,
    duplicateSelected,
    cutSelected,
    moveSelection,
    layoutType,
    undo,
    redo,
    selectAll,
    copySelected,
    pasteCopied,
    saveHistory,
    toast,
    zones,
    activeZoneId,
    handleSave,
    sidebarOpen,
    seats,
    isAppendOnly,
    existingSeatIds,
    isEnglish,
  ])

  function toSVGPoint(e) {
    const rect = svgRef.current.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left - pan.x) / zoom,
      y: (e.clientY - rect.top - pan.y) / zoom,
    }
  }

  const createSeatGrid = useCallback((rows, cols, startX, startY) => {
    const list = []
    for (let r = 0; r < rows; r += 1) {
      const rowLabel = rowLabelForIndex(r)
      for (let c = 0; c < cols; c += 1) {
        list.push({
          localId: newLocalId(),
          rowLabel,
          seatNumber: String(c + 1),
          x: startX + c * SNAP_X,
          y: startY + r * SNAP_Y,
          zoneLocalId: activeZoneId || (zones[0]?.localId || null),
          isDisabled: false,
        })
      }
    }
    return list
  }, [activeZoneId, zones])

  function generateGrid(overrideRows, overrideCols, overrideStartX, overrideStartY) {
    recordHistory()
    const rows = overrideRows !== undefined ? overrideRows : gridConfig.rows
    const cols = overrideCols !== undefined ? overrideCols : gridConfig.cols

    let defaultStartY = 40
    let defaultStartX = 180

    if (stageConfig.position !== 'HIDDEN' && stageConfig.w) {
      const stageCenterX = (stageConfig.position === 'TOP' ? 0 : (stageConfig.x || 0)) + (stageConfig.position === 'TOP' ? 900 : (stageConfig.w || 900)) / 2
      const gridWidth = (cols - 1) * SNAP_X + SEAT_W
      defaultStartX = Math.max(20, Math.round(stageCenterX - gridWidth / 2))
    }

    if (stageConfig.position === 'TOP' || stageConfig.position === 'CUSTOM') {
      const stageBottom = (stageConfig.y || 0) + (stageConfig.h || 52)
      defaultStartY = Math.max(defaultStartY, stageBottom + 30)
    } else if (stageConfig.position === 'LEFT') {
      defaultStartX = Math.max(defaultStartX, (stageConfig.x || 0) + (stageConfig.w || 200) + 30)
    }

    if (standingAreas && standingAreas.length > 0) {
      const maxStandingBottom = Math.max(...standingAreas.map((a) => (a.y || 0) + (a.h || 0)))
      if (maxStandingBottom > defaultStartY) {
        defaultStartY = maxStandingBottom + 30
      }
    }

    const startY = overrideStartY !== undefined ? overrideStartY : defaultStartY
    const startX = overrideStartX !== undefined ? overrideStartX : defaultStartX

    const newSeats = createSeatGrid(rows, cols, startX, startY)
    setSeats(newSeats)
    setSelectedIds(new Set())
    seatCounter.current = newSeats.length + 1
  }

  function addZone() {
    recordHistory()
    const newZone = {
      localId: newLocalId(),
      name: `Khu vực ${zones.length + 1}`,
      color: ZONE_COLORS[zones.length % ZONE_COLORS.length],
    }
    setZones((prev) => [...prev, newZone])
    setActiveZoneId(newZone.localId)
  }

  function deleteZone(zoneLocalId) {
    if (isAppendOnly && existingZoneIds.has(String(zoneLocalId))) {
      toast.warning('Không thể xóa khu vực đã tồn tại trong chế độ bổ sung.')
      return
    }
    recordHistory()
    setZones((prev) => prev.filter((z) => z.localId !== zoneLocalId))
    setSeats((prev) =>
      prev.map((s) => (s.zoneLocalId === zoneLocalId ? { ...s, zoneLocalId: null } : s)),
    )
    if (activeZoneId === zoneLocalId) setActiveZoneId(null)
  }

  function addStandingArea(shape = 'RECTANGLE') {
    saveHistory()
    const shapeLabel =
      shape === 'TRIANGLE'
        ? 'Khối Tam Giác'
        : shape === 'CIRCLE'
          ? 'Khối Tròn'
          : shape === 'DIAMOND'
            ? 'Khối Hình Thoi'
            : 'Vùng Đứng'
    const newArea = {
      id: `std-${newLocalId()}`,
      name: `${shapeLabel} ${standingAreas.length + 1}`,
      capacity: 100,
      color: ZONE_COLORS[standingAreas.length % ZONE_COLORS.length],
      shape: shape,
      trianglePoints: shape === 'TRIANGLE' ? [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] : undefined,
      x: 200,
      y: 200,
      w: shape === 'CIRCLE' ? 160 : 240,
      h: shape === 'CIRCLE' ? 160 : 120,
      rotation: 0,
    }
    setStandingAreas((prev) => [...prev, newArea])
    setSelectedShapeId(newArea.id)
    setSelectedIds(new Set())
    setSidebarTab('ZONES')
    setZoneSubTab('STANDING')
    toast.success(`Đã thêm ${shapeLabel}`)
  }

  function applyPreset(presetType) {
    recordHistory()
    if (presetType === 'THEATER') {
      const rows = 10
      const cols = 20
      const gridWidth = (cols - 1) * SNAP_X + SEAT_W
      const startX = Math.round(450 - gridWidth / 2)
      const startY = 100
      setStageConfig({ position: 'CUSTOM', shape: 'RECTANGLE', color: '#3B82F6', label: 'SÂN KHẤU CHÍNH', x: startX, y: 20, w: gridWidth, h: 50, rotation: 0 })
      setGridConfig({ rows, cols })
      setLayoutType('GRID')
      setStandingAreas([])
      const newSeats = createSeatGrid(rows, cols, startX, startY)
      setSeats(newSeats)
      setSelectedIds(new Set())
      setSelectedShapeId(null)
      seatCounter.current = newSeats.length + 1
      toast.success(isEnglish ? 'Applied Theater / Hall preset' : 'Đã áp dụng mẫu Nhà hát / Hội trường')
    } else if (presetType === 'T_STAGE') {
      const rows = 8
      const cols = 20
      const gridWidth = (cols - 1) * SNAP_X + SEAT_W
      const startX = Math.round(450 - gridWidth / 2)
      const stageH = 210
      const stageY = 20
      const standingY = stageY + stageH + 20
      const standingH = 90
      const startY = standingY + standingH + 25
      setStageConfig({ position: 'CUSTOM', shape: 'T_STAGE', color: '#8B5CF6', label: 'SÂN KHẤU T', x: startX, y: stageY, w: gridWidth, h: stageH, rotation: 0 })
      setLayoutType('GRID')
      setGridConfig({ rows, cols })
      setStandingAreas([
        { id: `std-${newLocalId()}`, name: isEnglish ? 'VIP Standing Pit' : 'Khu Đứng VIP (Mặt sân)', capacity: 150, color: '#EF4444', x: startX, y: standingY, w: gridWidth, h: standingH, rotation: 0 }
      ])
      const newSeats = createSeatGrid(rows, cols, startX, startY)
      setSeats(newSeats)
      setSelectedIds(new Set())
      setSelectedShapeId(null)
      seatCounter.current = newSeats.length + 1
      toast.success(isEnglish ? 'Applied Concert T-Stage preset' : 'Đã áp dụng mẫu Concert Sân khấu T')
    } else if (presetType === 'FESTIVAL') {
      const rows = 8
      const cols = 20
      const gridWidth = (cols - 1) * SNAP_X + SEAT_W
      const startX = Math.round(450 - gridWidth / 2)
      const stageH = 80
      const stageY = 20
      const standingY = stageY + stageH + 20
      const standingH = 110
      const startY = standingY + standingH + 25
      setStageConfig({ position: 'CUSTOM', shape: 'SEMI_CIRCLE', color: '#10B981', label: 'SÂN KHẤU CHÍNH', x: startX, y: stageY, w: gridWidth, h: stageH, rotation: 0 })
      setLayoutType('GRID')
      setGridConfig({ rows, cols })
      setStandingAreas([
        { id: `std-${newLocalId()}`, name: isEnglish ? 'GA Standing Pit' : 'Vùng Đứng GA (Festival)', capacity: 300, color: '#F59E0B', x: startX, y: standingY, w: gridWidth, h: standingH, rotation: 0 }
      ])
      const newSeats = createSeatGrid(rows, cols, startX, startY)
      setSeats(newSeats)
      setSelectedIds(new Set())
      setSelectedShapeId(null)
      seatCounter.current = newSeats.length + 1
      toast.success(isEnglish ? 'Applied Mixed Festival preset' : 'Đã áp dụng mẫu Festival Hỗn hợp')
    }
  }

  async function handleAiImageChange(e) {
    const file = e.target.files?.[0]
    if (e.target) e.target.value = ''
    if (!file) return
    if (isAiSeatMapLocked) {
      toast.error('Gói dịch vụ hiện tại không hỗ trợ tính năng Tạo sơ đồ ghế bằng AI. Vui lòng nâng cấp gói để sử dụng.')
      return
    }

    setAiGenerating(true)
    setError(null)
    try {
      const aiData = await generateSeatMapFromImage(file)
      if (aiData?.isValidSeatMap === false) {
        const invalidMsg =
          aiData.invalidReason ||
          'Hình ảnh tải lên không phải là sơ đồ ghế hoặc sơ đồ sân khấu hợp lệ. Vui lòng chọn ảnh sơ đồ ghế rõ nét.'
        setError(invalidMsg)
        toast.error(invalidMsg)
        return
      }
      saveHistory()

      if (aiData.layoutType) setLayoutType(aiData.layoutType)
      if (aiData.canvasBg) setCanvasBg(aiData.canvasBg)
      if (aiData.gridConfig) setGridConfig(aiData.gridConfig)
      if (aiData.stageConfig) setStageConfig(aiData.stageConfig)
      if (Array.isArray(aiData.zones)) {
        setZones(aiData.zones)
        setActiveZoneId(aiData.zones[0]?.localId || null)
      }
      if (Array.isArray(aiData.standingAreas)) {
        setStandingAreas(aiData.standingAreas)
      }
      if (Array.isArray(aiData.auxElements)) {
        setAuxElements(aiData.auxElements)
      }
      if (Array.isArray(aiData.seats)) {
        const autoAligned = autoAlignSeatList(aiData.seats)
        setSeats(autoAligned)
        seatCounter.current = autoAligned.length + 1
      }
      setSelectedIds(new Set())
      setSelectedShapeId(null)

      if (!mapName.trim()) {
        const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
        setMapName(`Sơ đồ AI - ${baseName}`)
      }

      const seatCnt = aiData.seats?.length || 0
      const zoneCnt = aiData.zones?.length || 0
      const standCnt = aiData.standingAreas?.length || 0
      const auxCnt = aiData.auxElements?.length || 0
      const auxMsg = auxCnt > 0 ? ` và ${auxCnt} vật thể sân khấu/màn hình LED` : ''
      toast.success(
        `AI đã dựng xong sơ đồ: tự động căn thẳng hàng ${seatCnt} ghế, ${zoneCnt} khu vực, ${standCnt} khối khán đài đứng${auxMsg}!`,
      )
    } catch (err) {
      console.error('[AI Seatmap Import Error]:', err)
      const message = getApiMessage(err, 'Không thể phân tích ảnh sơ đồ ghế bằng AI.')
      setError(message)
      toast.error(message)
    } finally {
      setAiGenerating(false)
    }
  }

  function handlePaintAt(pt) {
    if (tool === 'ADD' && layoutType !== 'GRID') {
      const pos = snapEnabled
        ? snapPoint(pt.x, pt.y, stageConfig.position)
        : { x: Math.round(pt.x), y: Math.round(pt.y) }
      const key = seatKey(pos.x, pos.y)
      if (paintVisited.current.has(key)) return
      paintVisited.current.add(key)

      setSeats((prev) => {
        if (prev.some((s) => seatKey(s.x, s.y) === key)) return prev
        if (prev.length >= 2000) return prev
        const num = seatCounter.current
        seatCounter.current += 1
        return [
          ...prev,
          {
            localId: newLocalId(),
            rowLabel: 'X',
            seatNumber: String(num),
            x: pos.x,
            y: pos.y,
            zoneLocalId: activeZoneId,
            isDisabled: false,
          },
        ]
      })
      return
    }

    if (tool === 'ERASE') {
      const hit = seatAtPoint(seatsRef.current, pt.x, pt.y)
      if (!hit) return
      setSeats((prev) => prev.filter((s) => s.localId !== hit.localId))
      setSelectedIds((sel) => {
        if (!sel.has(hit.localId)) return sel
        const next = new Set(sel)
        next.delete(hit.localId)
        return next
      })
      return
    }

    if (tool === 'DISABLE') {
      const hit = seatAtPoint(seatsRef.current, pt.x, pt.y)
      if (!hit) return
      setSeats((prev) =>
        prev.map((s) =>
          s.localId === hit.localId ? { ...s, isDisabled: !s.isDisabled } : s,
        ),
      )
      return
    }

    if (tool === 'PAINT' && activeZoneId) {
      const hit = seatAtPoint(seatsRef.current, pt.x, pt.y)
      if (!hit || hit.isDisabled) return
      setSeats((prev) =>
        prev.map((s) =>
          s.localId === hit.localId ? { ...s, zoneLocalId: activeZoneId } : s,
        ),
      )
    }
  }

  function handleMouseDown(e) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur()
    }
    if (e.target !== svgRef.current && e.target.tagName !== 'svg') return
    const pt = toSVGPoint(e)

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      setIsPanning(true)
      setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y })
      return
    }

    if (tool === 'ADD' || tool === 'ERASE' || tool === 'DISABLE' || tool === 'PAINT') {
      recordHistory()
      setIsPainting(true)
      paintVisited.current = new Set()
      handlePaintAt(pt)
      return
    }

    if (tool === 'SELECT') {
      if (!e.shiftKey) {
        setSelectedIds(new Set())
        setSelectedShapeIds(new Set())
      }
      setRubberBand({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y })
    }
  }

  function startGroupDrag(e) {
    const pt = toSVGPoint(e)
    const seatSnaps = {}
    if (!isAppendOnly || !Array.from(selectedIds).some((id) => existingSeatIds.has(String(id)))) {
      selectedIds.forEach((id) => {
        const found = seatsRef.current.find((s) => s.localId === id)
        if (found) seatSnaps[id] = { x: found.x, y: found.y }
      })
    }
    const stageBounds = selectedShapeIds.has('STAGE') && !isAppendOnly ? getStageBounds(stageConfig) : null
    const standingSnaps = {}
    standingAreas.forEach((a) => {
      if (selectedShapeIds.has(String(a.id)) && !(isAppendOnly && existingStandingAreaIds.has(String(a.id)))) {
        standingSnaps[String(a.id)] = { x: a.x, y: a.y }
      }
    })
    const auxSnaps = {}
    auxElements.forEach((a) => {
      if (selectedShapeIds.has(String(a.id))) {
        auxSnaps[String(a.id)] = { x: a.x, y: a.y }
      }
    })
    recordHistory()
    setGroupDragState({
      startPt: pt,
      seats: seatSnaps,
      stage: stageBounds ? { ...stageBounds } : null,
      standing: standingSnaps,
      aux: auxSnaps,
      moved: false,
    })
  }

  function handleStageMouseDown(e) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur()
    }
    if (tool === 'ERASE') {
      if (isAppendOnly) {
        toast.warning('Không thể xóa hoặc ẩn sân khấu trong chế độ bổ sung.')
        return
      }
      e.stopPropagation()
      saveHistory()
      setStageConfig((c) => ({ ...c, position: 'HIDDEN' }))
      setSelectedShapeIds((prev) => {
        const next = new Set(prev)
        next.delete('STAGE')
        return next
      })
      toast.success('Đã ẩn sân khấu')
      return
    }
    if (tool !== 'SELECT') return
    e.stopPropagation()
    if (e.shiftKey) {
      setSelectedShapeIds((prev) => {
        const next = new Set(prev)
        if (next.has('STAGE')) next.delete('STAGE')
        else next.add('STAGE')
        return next
      })
      setSidebarTab('STAGE')
      return
    }
    if (selectedShapeIds.has('STAGE') && selectedIds.size + selectedShapeIds.size > 1) {
      startGroupDrag(e)
      return
    }
    recordHistory()
    setSelectedShapeId('STAGE')
    setSelectedIds(new Set())
    setSidebarTab('STAGE')
    if (isAppendOnly) {
      setIsDraggingStage(false)
      return
    }
    setIsDraggingStage(true)
    const pt = toSVGPoint(e)

    let curX = stageConfig.x, curY = stageConfig.y, curW = stageConfig.w, curH = stageConfig.h
    if (stageConfig.position === 'TOP') { curX = 0; curY = 0; curW = 900; curH = 52 }
    else if (stageConfig.position === 'BOTTOM') { curX = 0; curY = 548; curW = 900; curH = 52 }
    else if (stageConfig.position === 'LEFT') { curX = 0; curY = 0; curW = 52; curH = 600 }
    else if (stageConfig.position === 'RIGHT') { curX = 848; curY = 0; curW = 52; curH = 600 }

    setStageDragOffset({ x: pt.x - curX, y: pt.y - curY })
    if (stageConfig.position !== 'CUSTOM') {
      setStageConfig((c) => ({ ...c, position: 'CUSTOM', x: curX, y: curY, w: curW, h: curH, rotation: c.rotation || 0 }))
    }
  }

  function handleStageDoubleClick(e) {
    e.stopPropagation()
    setRenameModalState({
      isOpen: true,
      title: 'Đổi tên Sân khấu',
      initialValue: stageConfig.label,
      onSave: (newName) => {
        setStageConfig((c) => ({ ...c, label: newName }))
        setRenameModalState({ isOpen: false })
      },
    })
  }

  function handleAuxMouseDown(e, aux) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur()
    }
    if (tool === 'ERASE') {
      e.stopPropagation()
      deleteAuxElement(aux.id)
      toast.success(`Đã xóa ${aux.label || 'vật thể'}`)
      return
    }
    if (tool !== 'SELECT') return
    e.stopPropagation()
    const auxIdStr = String(aux.id)
    if (e.shiftKey) {
      setSelectedShapeIds((prev) => {
        const next = new Set(prev)
        if (next.has(auxIdStr)) next.delete(auxIdStr)
        else next.add(auxIdStr)
        return next
      })
      setSidebarTab('STAGE')
      return
    }
    if (selectedShapeIds.has(auxIdStr) && selectedIds.size + selectedShapeIds.size > 1) {
      startGroupDrag(e)
      return
    }
    saveHistory()
    setSelectedShapeId(aux.id)
    setSelectedIds(new Set())
    setSidebarTab('STAGE')
    setDraggingAuxId(aux.id)
    const pt = toSVGPoint(e)
    setAuxDragOffset({ x: pt.x - aux.x, y: pt.y - aux.y })
  }

  function handleAuxDoubleClick(e, aux) {
    e.stopPropagation()
    setRenameModalState({
      isOpen: true,
      title: 'Đổi tên Vật thể phụ',
      initialValue: aux.label,
      onSave: (newName) => {
        saveHistory()
        setAuxElements((prev) => prev.map((a) => (a.id === aux.id ? { ...a, label: newName } : a)))
        setRenameModalState({ isOpen: false })
      },
    })
  }

  function handleStandingMouseDown(e, area) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur()
    }
    if (tool === 'ERASE') {
      if (isAppendOnly && existingStandingAreaIds.has(String(area.id))) {
        toast.warning('Không thể xóa khu vực đứng cũ trong chế độ bổ sung.')
        return
      }
      e.stopPropagation()
      deleteStandingArea(area.id)
      toast.success(`Đã xóa ${area.name || 'vùng đứng'}`)
      return
    }
    if (tool !== 'SELECT') return
    e.stopPropagation()
    const areaIdStr = String(area.id)
    if (e.shiftKey) {
      setSelectedShapeIds((prev) => {
        const next = new Set(prev)
        if (next.has(areaIdStr)) next.delete(areaIdStr)
        else next.add(areaIdStr)
        return next
      })
      setSidebarTab('ZONES')
      return
    }
    if (selectedShapeIds.has(areaIdStr) && selectedIds.size + selectedShapeIds.size > 1) {
      startGroupDrag(e)
      return
    }
    saveHistory()
    setSelectedShapeId(area.id)
    setSelectedIds(new Set())
    setSidebarTab('ZONES')
    if (isAppendOnly && existingStandingAreaIds.has(String(area.id))) {
      setDraggingStandingId(null)
      return
    }
    setDraggingStandingId(area.id)
    const pt = toSVGPoint(e)
    setStandingDragOffset({ x: pt.x - area.x, y: pt.y - area.y })
  }

  function handleStandingDoubleClick(e, area) {
    e.stopPropagation()
    setRenameModalState({
      isOpen: true,
      title: 'Đổi tên Vùng đứng',
      initialValue: area.name,
      onSave: (newName) => {
        setStandingAreas((prev) => prev.map((a) => (a.id === area.id ? { ...a, name: newName } : a)))
        setRenameModalState({ isOpen: false })
      },
    })
  }

  function handleSeatMouseDown(e, seat) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur()
    }
    e.stopPropagation()
    setSelectedShapeId(null)

    if (tool === 'ERASE') {
      if (isAppendOnly && existingSeatIds.has(String(seat.localId))) {
        toast.warning(isEnglish ? 'Cannot delete existing seats in append-only mode.' : 'Không thể xóa ghế cũ trong chế độ bổ sung.')
        return
      }
      recordHistory()
      if (selectedIds.size > 1 && selectedIds.has(seat.localId)) {
        deleteSelected()
      } else {
        setSeats((prev) => prev.filter((s) => s.localId !== seat.localId))
        setSelectedIds((prev) => {
          const next = new Set(prev)
          next.delete(seat.localId)
          return next
        })
      }
      return
    }

    if (tool === 'DISABLE') {
      if (isAppendOnly && existingSeatIds.has(String(seat.localId))) {
        toast.warning(isEnglish ? 'Cannot disable existing seats in append-only mode.' : 'Không thể vô hiệu hóa ghế cũ trong chế độ bổ sung.')
        return
      }
      recordHistory()
      if (selectedIds.size > 1 && selectedIds.has(seat.localId)) {
        disableSelected()
      } else {
        setSeats((prev) =>
          prev.map((s) =>
            s.localId === seat.localId ? { ...s, isDisabled: !s.isDisabled } : s,
          ),
        )
      }
      return
    }

    if (tool === 'PAINT') {
      if (isAppendOnly && existingSeatIds.has(String(seat.localId))) {
        toast.warning(isEnglish ? 'Cannot change zone of existing seats in append-only mode.' : 'Không thể đổi khu vực của ghế cũ trong chế độ bổ sung.')
        return
      }
      if (activeZoneId) {
        recordHistory()
        const targets =
          selectedIds.has(seat.localId) && selectedIds.size > 1 ? selectedIds : new Set([seat.localId])
        setSeats((prev) =>
          prev.map((s) =>
            targets.has(s.localId) && !s.isDisabled && (!isAppendOnly || !existingSeatIds.has(String(s.localId)))
              ? { ...s, zoneLocalId: activeZoneId }
              : s,
          ),
        )
      } else {
        toast.info('Vui lòng chọn một màu khu vực trước khi tô')
      }
      return
    }

    if (tool === 'SELECT') {
      let next = new Set(selectedIds)
      if (e.shiftKey) {
        if (next.has(seat.localId)) next.delete(seat.localId)
        else next.add(seat.localId)
        setSelectedIds(next)
      } else {
        if (next.has(seat.localId) && next.size + selectedShapeIds.size > 1 && selectedShapeIds.size > 0) {
          startGroupDrag(e)
          return
        }
        if (!next.has(seat.localId)) {
          next = new Set([seat.localId])
          setSelectedIds(next)
        }
      }

      const hasLockedSeat = isAppendOnly && Array.from(next).some((id) => existingSeatIds.has(String(id)))
      if (hasLockedSeat) {
        setIsDraggingSeats(false)
        return
      }

      recordHistory()
      setIsDraggingSeats(true)
      setSeatDragAnchorId(seat.localId)
      const pt = toSVGPoint(e)
      setSeatDragStartPt(pt)
      const origs = {}
      next.forEach((id) => {
        const found = seatsRef.current.find((s) => s.localId === id)
        if (found) origs[id] = { x: found.x, y: found.y }
      })
      setSeatDragOriginals(origs)
      setHasDraggedSeats(false)
    }
  }

  function handleMouseMove(e) {
    if (isPanning && panStart) {
      setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y })
      return
    }
    const pt = toSVGPoint(e)

    if (groupDragState) {
      const dx = Math.round(pt.x - groupDragState.startPt.x)
      const dy = Math.round(pt.y - groupDragState.startPt.y)
      if (dx !== 0 || dy !== 0) {
        if (!groupDragState.moved) {
          setGroupDragState((prev) => (prev ? { ...prev, moved: true } : null))
        }
        if (Object.keys(groupDragState.seats).length > 0) {
          setSeats((prev) =>
            prev.map((s) =>
              groupDragState.seats[s.localId]
                ? { ...s, x: Math.max(0, groupDragState.seats[s.localId].x + dx), y: Math.max(0, groupDragState.seats[s.localId].y + dy) }
                : s,
            ),
          )
        }
        if (groupDragState.stage) {
          setStageConfig((c) => ({
            ...c,
            position: 'CUSTOM',
            x: Math.max(0, groupDragState.stage.x + dx),
            y: Math.max(0, groupDragState.stage.y + dy),
            w: groupDragState.stage.w,
            h: groupDragState.stage.h,
          }))
        }
        if (Object.keys(groupDragState.standing).length > 0) {
          setStandingAreas((prev) =>
            prev.map((a) =>
              groupDragState.standing[String(a.id)]
                ? { ...a, x: Math.max(0, groupDragState.standing[String(a.id)].x + dx), y: Math.max(0, groupDragState.standing[String(a.id)].y + dy) }
                : a,
            ),
          )
        }
        if (Object.keys(groupDragState.aux).length > 0) {
          setAuxElements((prev) =>
            prev.map((a) =>
              groupDragState.aux[String(a.id)]
                ? { ...a, x: Math.max(0, groupDragState.aux[String(a.id)].x + dx), y: Math.max(0, groupDragState.aux[String(a.id)].y + dy) }
                : a,
            ),
          )
        }
      }
      return
    }

    if (draggingHandle) {
      if (draggingHandle.type === 'RESIZE') {
        const dx = pt.x - draggingHandle.startPt.x
        const dy = pt.y - draggingHandle.startPt.y
        const rad = (draggingHandle.rotation * Math.PI) / 180
        const dw = dx * Math.cos(-rad) - dy * Math.sin(-rad)
        const dh = dx * Math.sin(-rad) + dy * Math.cos(-rad)
        const newW = Math.max(30, draggingHandle.startW + Math.round(dw))
        const newH = Math.max(20, draggingHandle.startH + Math.round(dh))

        if (draggingHandle.elementId === 'STAGE') {
          setStageConfig((c) => ({ ...c, w: newW, h: newH }))
        } else if (standingAreas.some((a) => String(a.id) === String(draggingHandle.elementId))) {
          setStandingAreas((prev) => prev.map((a) => (String(a.id) === String(draggingHandle.elementId) ? { ...a, w: newW, h: newH } : a)))
        } else {
          setAuxElements((prev) => prev.map((a) => (String(a.id) === String(draggingHandle.elementId) ? { ...a, w: newW, h: newH } : a)))
        }
      } else if (draggingHandle.type === 'ROTATE') {
        const anglePt = Math.atan2(pt.y - draggingHandle.cy, pt.x - draggingHandle.cx) * (180 / Math.PI)
        const angleStart = Math.atan2(draggingHandle.startPt.y - draggingHandle.cy, draggingHandle.startPt.x - draggingHandle.cx) * (180 / Math.PI)
        const deltaAngle = anglePt - angleStart
        const newRot = Math.round(draggingHandle.startRot + deltaAngle)

        if (draggingHandle.elementId === 'STAGE') {
          setStageConfig((c) => ({ ...c, rotation: newRot }))
        } else if (standingAreas.some((a) => String(a.id) === String(draggingHandle.elementId))) {
          setStandingAreas((prev) => prev.map((a) => (String(a.id) === String(draggingHandle.elementId) ? { ...a, rotation: newRot } : a)))
        } else {
          setAuxElements((prev) => prev.map((a) => (String(a.id) === String(draggingHandle.elementId) ? { ...a, rotation: newRot } : a)))
        }
      } else if (draggingHandle.type === 'TRIANGLE_VERTEX') {
        const { elementId, vertexIndex, startPoints, startPt, areaW, areaH, rotation } = draggingHandle
        const dx = pt.x - startPt.x
        const dy = pt.y - startPt.y
        const rad = ((rotation || 0) * Math.PI) / 180
        const localDx = dx * Math.cos(-rad) - dy * Math.sin(-rad)
        const localDy = dx * Math.sin(-rad) + dy * Math.cos(-rad)

        const newRelX = Math.max(-0.2, Math.min(1.2, startPoints[vertexIndex].x + localDx / areaW))
        const newRelY = Math.max(-0.2, Math.min(1.2, startPoints[vertexIndex].y + localDy / areaH))

        const newPoints = startPoints.map((p, idx) =>
          idx === vertexIndex
            ? { x: Math.round(newRelX * 1000) / 1000, y: Math.round(newRelY * 1000) / 1000 }
            : p
        )

        if (standingAreas.some((a) => String(a.id) === String(elementId))) {
          setStandingAreas((prev) =>
            prev.map((a) => (String(a.id) === String(elementId) ? { ...a, trianglePoints: newPoints } : a))
          )
        } else {
          setAuxElements((prev) =>
            prev.map((a) => (String(a.id) === String(elementId) ? { ...a, trianglePoints: newPoints } : a))
          )
        }
      } else if (draggingHandle.type === 'TRIANGLE_EDGE') {
        const { elementId, edgeIndex, startPoints, startPt, areaW, areaH, rotation } = draggingHandle
        const dx = pt.x - startPt.x
        const dy = pt.y - startPt.y
        const rad = ((rotation || 0) * Math.PI) / 180
        const localDx = dx * Math.cos(-rad) - dy * Math.sin(-rad)
        const localDy = dx * Math.sin(-rad) + dy * Math.cos(-rad)

        let newPoints
        if (edgeIndex === 1) {
          const dRelY = localDy / areaH
          newPoints = startPoints.map((p, idx) => {
            if (idx === 1 || idx === 2) {
              return { x: p.x, y: Math.max(0, Math.min(1.5, Math.round((p.y + dRelY) * 1000) / 1000)) }
            }
            return p
          })
        } else if (edgeIndex === 0) {
          const dRelX = localDx / areaW
          const dRelY = localDy / areaH
          newPoints = startPoints.map((p, idx) => {
            if (idx === 1) {
              return {
                x: Math.max(0, Math.min(1.5, Math.round((p.x + dRelX) * 1000) / 1000)),
                y: Math.max(0, Math.min(1.5, Math.round((p.y + dRelY) * 1000) / 1000)),
              }
            }
            if (idx === 0) {
              return {
                x: Math.max(0, Math.min(1, Math.round((p.x + dRelX * 0.5) * 1000) / 1000)),
                y: p.y,
              }
            }
            return p
          })
        } else if (edgeIndex === 2) {
          const dRelX = localDx / areaW
          const dRelY = localDy / areaH
          newPoints = startPoints.map((p, idx) => {
            if (idx === 2) {
              return {
                x: Math.max(-0.5, Math.min(1, Math.round((p.x + dRelX) * 1000) / 1000)),
                y: Math.max(0, Math.min(1.5, Math.round((p.y + dRelY) * 1000) / 1000)),
              }
            }
            if (idx === 0) {
              return {
                x: Math.max(0, Math.min(1, Math.round((p.x + dRelX * 0.5) * 1000) / 1000)),
                y: p.y,
              }
            }
            return p
          })
        }

        if (newPoints) {
          if (standingAreas.some((a) => String(a.id) === String(elementId))) {
            setStandingAreas((prev) =>
              prev.map((a) => (String(a.id) === String(elementId) ? { ...a, trianglePoints: newPoints } : a))
            )
          } else {
            setAuxElements((prev) =>
              prev.map((a) => (String(a.id) === String(elementId) ? { ...a, trianglePoints: newPoints } : a))
            )
          }
        }
      }
      return
    }

    if (draggingStandingId) {
      setStandingAreas((prev) => prev.map(a =>
        a.id === draggingStandingId ? { ...a, x: Math.round(pt.x - standingDragOffset.x), y: Math.round(pt.y - standingDragOffset.y) } : a
      ))
      return
    }

    if (draggingAuxId) {
      setAuxElements((prev) => prev.map(a =>
        a.id === draggingAuxId ? { ...a, x: Math.round(pt.x - auxDragOffset.x), y: Math.round(pt.y - auxDragOffset.y) } : a
      ))
      return
    }

    if (isDraggingStage) {
      setStageConfig((c) => ({
        ...c,
        x: Math.round(pt.x - stageDragOffset.x),
        y: Math.round(pt.y - stageDragOffset.y),
      }))
      return
    }

    if (isDraggingSeats && seatDragStartPt) {
      setHasDraggedSeats(true)
      let dx = pt.x - seatDragStartPt.x
      let dy = pt.y - seatDragStartPt.y

      // Shift key lock axis: di chuyển theo 1 trục duy nhất
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) {
          dy = 0
        } else {
          dx = 0
        }
      }

      let deltaX = dx
      let deltaY = dy
      let guideX = null
      let guideY = null

      const anchorOrig = seatDragAnchorId && seatDragOriginals[seatDragAnchorId]

      if (snapEnabled && !e.altKey && anchorOrig) {
        let rawTargetX = anchorOrig.x + dx
        let rawTargetY = anchorOrig.y + dy

        // 1. Tự động hít về vị trí ban đầu nếu di chuyển gần vị trí gốc (<= 5px)
        if (Math.abs(dx) <= 5) {
          rawTargetX = anchorOrig.x
          guideX = anchorOrig.x
        }
        if (Math.abs(dy) <= 5) {
          rawTargetY = anchorOrig.y
          guideY = anchorOrig.y
        }

        // 2. Tìm ghế lân cận (không thuộc nhóm đang kéo) để hít nam châm thông minh (Smart Magnetic Alignment)
        const otherSeats = seatsRef.current.filter((s) => !seatDragOriginals[s.localId])

        // --- Căn thẳng hàng X (cột dọc thẳng tắp, ví dụ C18 thẳng hàng với B11) ---
        if (guideX === null) {
          let bestDiffX = 1e9
          let bestSnapX = null

          // a) Thẳng hàng X với ghế lân cận (cùng cột dọc trong phạm vi 280px theo Y)
          for (const s of otherSeats) {
            const distY = Math.abs(rawTargetY - s.y)
            if (distY <= 280) {
              const diffX = Math.abs(rawTargetX - s.x)
              if (diffX <= 8 && diffX < bestDiffX) {
                bestDiffX = diffX
                bestSnapX = s.x
              }
            }
          }

          // b) Bước khoảng cách tiêu chuẩn 34px sang trái/phải với ghế cùng hàng (Y lệch <= 16px)
          if (bestSnapX === null) {
            for (const s of otherSeats) {
              const distY = Math.abs(rawTargetY - s.y)
              if (distY <= 16) {
                for (const offset of [-SNAP_X, SNAP_X]) {
                  const targetCandX = s.x + offset
                  const diffX = Math.abs(rawTargetX - targetCandX)
                  if (diffX <= 6 && diffX < bestDiffX) {
                    bestDiffX = diffX
                    bestSnapX = targetCandX
                  }
                }
              }
            }
          }

          if (bestSnapX !== null) {
            rawTargetX = bestSnapX
            guideX = bestSnapX
          }
        }

        // --- Căn thẳng hàng Y (hàng ngang thẳng tắp) ---
        if (guideY === null) {
          let bestDiffY = 1e9
          let bestSnapY = null

          // a) Thẳng hàng Y với ghế lân cận (cùng hàng ngang trong phạm vi 280px theo X)
          for (const s of otherSeats) {
            const distX = Math.abs(rawTargetX - s.x)
            if (distX <= 280) {
              const diffY = Math.abs(rawTargetY - s.y)
              if (diffY <= 8 && diffY < bestDiffY) {
                bestDiffY = diffY
                bestSnapY = s.y
              }
            }
          }

          // b) Bước khoảng cách tiêu chuẩn 36px lên/xuống với ghế cùng cột (X lệch <= 16px)
          if (bestSnapY === null) {
            for (const s of otherSeats) {
              const distX = Math.abs(rawTargetX - s.x)
              if (distX <= 16) {
                for (const offset of [-SNAP_Y, SNAP_Y]) {
                  const targetCandY = s.y + offset
                  const diffY = Math.abs(rawTargetY - targetCandY)
                  if (diffY <= 6 && diffY < bestDiffY) {
                    bestDiffY = diffY
                    bestSnapY = targetCandY
                  }
                }
              }
            }
          }

          if (bestSnapY !== null) {
            rawTargetY = bestSnapY
            guideY = bestSnapY
          }
        }

        deltaX = Math.round(rawTargetX - anchorOrig.x)
        deltaY = Math.round(rawTargetY - anchorOrig.y)
      } else {
        deltaX = Math.round(dx)
        deltaY = Math.round(dy)
      }

      setActiveSnapGuides({ x: guideX, y: guideY })

      setSeats((prev) =>
        prev.map((s) => {
          if (seatDragOriginals[s.localId]) {
            return {
              ...s,
              x: Math.max(0, seatDragOriginals[s.localId].x + deltaX),
              y: Math.max(0, seatDragOriginals[s.localId].y + deltaY),
            }
          }
          return s
        }),
      )
      return
    }

    if (isPainting) {
      handlePaintAt(pt)
      return
    }

    if (rubberBand) {
      setRubberBand((rb) => (rb ? { ...rb, x2: pt.x, y2: pt.y } : null))
    }
  }

  function handleMouseUp() {
    setIsPanning(false)
    setPanStart(null)
    setIsPainting(false)
    setIsDraggingStage(false)
    setDraggingAuxId(null)
    setDraggingStandingId(null)
    setDraggingHandle(null)

    if (groupDragState) {
      if (groupDragState.moved) {
        saveHistory()
      }
      setGroupDragState(null)
    }

    if (isDraggingSeats) {
      if (hasDraggedSeats) {
        saveHistory()
      }
      setIsDraggingSeats(false)
      setSeatDragStartPt(null)
      setSeatDragOriginals({})
      setSeatDragAnchorId(null)
      setActiveSnapGuides({ x: null, y: null })
    }

    paintVisited.current = new Set()

    if (rubberBand) {
      const box = {
        x1: Math.min(rubberBand.x1, rubberBand.x2),
        y1: Math.min(rubberBand.y1, rubberBand.y2),
        x2: Math.max(rubberBand.x1, rubberBand.x2),
        y2: Math.max(rubberBand.y1, rubberBand.y2),
      }
      const inRect = seatsInRect(seats, rubberBand.x1, rubberBand.y1, rubberBand.x2, rubberBand.y2)
      setSelectedIds((prev) => {
        const next = new Set(prev)
        inRect.forEach((s) => next.add(s.localId))
        return next
      })

      const hitShapeIds = []
      const stageBounds = getStageBounds(stageConfig)
      if (stageBounds && rectIntersects(box, stageBounds)) {
        hitShapeIds.push('STAGE')
      }
      standingAreas.forEach((a) => {
        if (rectIntersects(box, { x: a.x, y: a.y, w: a.w, h: a.h })) {
          hitShapeIds.push(String(a.id))
        }
      })
      auxElements.forEach((a) => {
        if (rectIntersects(box, { x: a.x, y: a.y, w: a.w, h: a.h })) {
          hitShapeIds.push(String(a.id))
        }
      })
      if (hitShapeIds.length > 0) {
        setSelectedShapeIds((prev) => {
          const next = new Set(prev)
          hitShapeIds.forEach((id) => next.add(id))
          return next
        })
      }
      setRubberBand(null)
    }
  }

  function handleWheel(e) {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.1 : 0.9
    setZoom((z) => Math.min(2.5, Math.max(0.4, z * factor)))
  }

  async function handleSave() {
    if (!mapName.trim()) {
      const message = 'Vui lòng nhập tên sơ đồ ghế.'
      setError(message)
      toast.error(message)
      return
    }

    let seatsToSave = seats
    if (layoutType === 'GRID' && seatsToSave.length === 0 && gridConfig.rows > 0 && gridConfig.cols > 0) {
      const generated = []
      const startY = stageConfig.position === 'TOP' ? STAGE_OFFSET_Y : 20
      const startX = stageConfig.position === 'LEFT' ? STAGE_OFFSET_Y : 20
      for (let r = 0; r < gridConfig.rows; r += 1) {
        const rowLabel = rowLabelForIndex(r)
        for (let c = 0; c < gridConfig.cols; c += 1) {
          generated.push({
            localId: newLocalId(),
            rowLabel,
            seatNumber: String(c + 1),
            x: startX + c * SNAP_X,
            y: startY + r * SNAP_Y,
            zoneLocalId: null,
            isDisabled: false,
          })
        }
      }
      seatsToSave = generated
      setSeats(generated)
    }

    if (seatsToSave.length > 2000) {
      const message = 'Tối đa 2000 ghế mỗi sơ đồ.'
      setError(message)
      toast.error(message)
      return
    }

    const zoneIndexMap = {}
    zones.forEach((z, i) => {
      zoneIndexMap[z.localId] = i
    })

    const normalizedSeats = normalizeSeatsForSave(seatsToSave, isAppendOnly ? existingSeatIds : new Set())

    const payload = {
      name: mapName,
      layout_type: layoutType,
      canvas_width: 900,
      canvas_height: 600,
      config: {
        stageLabel: stageConfig.label,
        stagePosition: stageConfig.position,
        stageShape: stageConfig.shape || 'RECTANGLE',
        stageColor: stageConfig.color || '#3B82F6',
        stageX: Math.round(stageConfig.x),
        stageY: Math.round(stageConfig.y),
        stageWidth: Math.round(stageConfig.w),
        stageHeight: Math.round(stageConfig.h),
        stageRotation: stageConfig.rotation || 0,
        auxiliaryElements: auxElements,
        standingAreas: standingAreas,
        canvasBg: canvasBg || '#0F172A',
      },
      rows_count: gridConfig.rows,
      cols_count: gridConfig.cols,
      zones: zones.map((z, i) => ({
        id: isAppendOnly && existingZoneIds.has(String(z.localId)) ? z.localId : undefined,
        name: z.name,
        color: z.color,
        sort_order: i,
      })),
      seats: normalizedSeats.map((s) => ({
        id: isAppendOnly && existingSeatIds.has(String(s.localId)) ? s.localId : undefined,
        row_label: s.rowLabel,
        seat_number: s.seatNumber,
        x_position: Math.round(s.x),
        y_position: Math.round(s.y),
        zone_index: s.zoneLocalId != null ? zoneIndexMap[s.zoneLocalId] ?? null : null,
        is_disabled: s.isDisabled,
      })),
    }

    isSavingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const result = seatMapId
        ? await updateSeatMap(seatMapId, payload)
        : await createSeatMap(venueId, payload)
      try {
        localStorage.removeItem(AUTOSAVE_KEY)
      } catch (e) { }
      setAutoSaveStatus('SAVED')
      if (isAppendOnly) {
        toast.success(
          isEnglish
            ? 'Seat map updated successfully with new seats! Note: Adding seats does not automatically increase ticket quota; remember to assign new seats/zones to ticket types.'
            : 'Đã bổ sung ghế mới thành công! Lưu ý: Thêm ghế không tự động tăng số lượng vé, hãy gán khu vực/ghế mới vào loại vé phù hợp để mở bán.',
          { duration: 6000 },
        )
      } else {
        toast.success(isEnglish ? 'Seat map saved successfully!' : 'Đã lưu sơ đồ ghế thành công!')
      }
      onSave(result)
    } catch (err) {
      console.error(err)
      const message = getApiMessage(err, 'Không thể lưu sơ đồ ghế.')
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
      isSavingRef.current = false
    }
  }

  const visibleTools = tools

  if (loading) {
    return createPortal(
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="mx-auto mb-3 h-10 w-10 animate-spin rounded-full border-4 border-[#E6C17A]/25 border-t-[#E6C17A]" />
          <p className="text-sm text-muted">{isEnglish ? 'Loading seat map...' : 'Đang tải sơ đồ ghế...'}</p>
        </div>
      </div>,
      document.body,
    )
  }

  const cursorStyle = isPanning
    ? 'grabbing'
    : tool === 'ADD'
      ? 'crosshair'
      : tool === 'ERASE'
        ? 'not-allowed'
        : tool === 'PAINT'
          ? 'copy'
          : 'default'

  return createPortal(
    <div className="fixed inset-0 z-[100] flex flex-col bg-background text-content">
      <RenameModal
        {...renameModalState}
        onClose={() => setRenameModalState({ isOpen: false, title: '', initialValue: '', onSave: null })}
      />
      <SingleSeatModal
        isOpen={Boolean(singleSeatModalSeat)}
        seat={singleSeatModalSeat}
        allSeats={seats}
        isAppendOnly={isAppendOnly}
        existingSeatIds={existingSeatIds}
        onSave={(data) => {
          updateSingleSeat(data.localId, { rowLabel: data.rowLabel, seatNumber: data.seatNumber })
          setSingleSeatModalSeat(null)
        }}
        onClose={() => setSingleSeatModalSeat(null)}
      />
      <BatchSeatRenameModal
        isOpen={isBatchRenameOpen}
        selectedSeats={seats.filter((s) => selectedIds.has(s.localId))}
        allSeats={seats}
        isAppendOnly={isAppendOnly}
        existingSeatIds={existingSeatIds}
        onSave={(updatedList) => {
          applyBatchRename(updatedList)
          setIsBatchRenameOpen(false)
        }}
        onClose={() => setIsBatchRenameOpen(false)}
      />

      {/* Header */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border-soft/30 bg-surface/90 px-4 shadow-md backdrop-blur-sm">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl px-3 py-1.5 text-sm font-bold text-white transition hover:bg-white/10 hover:text-white"
        >
          {isEnglish ? '← Go back' : '← Quay lại'}
        </button>
        <div className="h-6 w-px bg-border-soft/20" />
        <input
          value={mapName}
          onChange={(e) => setMapName(e.target.value)}
          placeholder={isEnglish ? 'Seat map name...' : 'Tên sơ đồ ghế...'}
          className="min-w-0 flex-1 border-0 bg-transparent text-lg font-bold text-content outline-none placeholder:text-muted"
        />

        {/* Autosave Draft Status Indicator */}
        <div
          className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-panel-soft/60 border border-border-soft/20 text-xs shadow-xs"
          title={isEnglish ? "Drawings are continuously autosaved locally on this computer. Click 'Save diagram' to save to the system." : "Bản vẽ luôn được tự động lưu nháp liên tục trên máy (đề phòng mất điện hoặc lỡ tay tắt tab). Bấm 'Lưu sơ đồ' để lưu chính thức vào hệ thống và quay lại trang quản lý."}
        >
          <Check className="size-3.5 text-emerald-400 stroke-[2.5]" />
          <span className="text-emerald-300 font-medium">
            {isEnglish ? `Draft autosaved ${lastSavedTime ? `(${lastSavedTime})` : ''}` : `Đã tự động lưu nháp ${lastSavedTime ? `(${lastSavedTime})` : ''}`}
          </span>
        </div>
        <div className="hidden items-center gap-3 sm:flex">
          <span className="rounded-xl bg-panel-soft border border-border-soft/20 px-3 py-1 text-xs font-semibold text-content">
            {stats.active} {isEnglish ? 'seats' : 'ghế ngồi'} · {stats.standingCap} {isEnglish ? 'standing' : 'chỗ đứng'} · {stats.totalCap} {isEnglish ? 'total seats' : 'tổng chỗ'}
          </span>
          {stats.total > 1800 && (
            <span className="text-xs font-medium text-warning animate-pulse">{isEnglish ? 'Near 2,000 limit' : 'Gần giới hạn 2000'}</span>
          )}
        </div>

        <input
          ref={aiFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={handleAiImageChange}
          className="hidden"
        />
        <button
          type="button"
          onClick={handleAiSeatMapClick}
          disabled={aiGenerating || saving}
          className="btn-seatmap-ai-led"
          title={
            isAiSeatMapLocked
              ? (isEnglish ? 'Upgrade plan to unlock AI Seat Map' : 'Cần nâng cấp gói để dùng Tạo sơ đồ ghế bằng AI')
              : (isEnglish ? 'Upload seat map image for AI automatic recognition and layout generation' : 'Tải ảnh sơ đồ ghế lên để AI tự động nhận diện và dựng sơ đồ')
          }
        >
          <svg
            className="btn-seatmap-ai-led-svg"
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect className="btn-seatmap-ai-led-track" />
            <rect className="btn-seatmap-ai-led-beam-glow" pathLength="100" />
            <rect className="btn-seatmap-ai-led-beam-core" pathLength="100" />
          </svg>
          <span className="btn-seatmap-ai-led-content">
            {isAiSeatMapLocked ? (
              <Lock className="size-3.5 text-amber-300" />
            ) : (
              <Sparkles className={`size-3.5 ${aiGenerating ? 'animate-spin' : ''}`} />
            )}
            <span>{aiGenerating ? (isEnglish ? 'AI generating...' : 'AI đang dựng...') : (isEnglish ? 'Generate from Image (AI)' : 'Tạo từ ảnh (AI)')}</span>
          </span>
        </button>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving || aiGenerating}
          className="org-btn-primary min-w-[120px] shadow-md shadow-primary/20 cursor-pointer"
          title={isEnglish ? "Save seat map to system and return to management page" : "Lưu sơ đồ vào hệ thống và quay lại trang quản lý sơ đồ"}
        >
          {saving ? (isEnglish ? 'Saving & returning...' : 'Đang lưu & quay lại...') : (isEnglish ? 'Save diagram' : 'Lưu sơ đồ')}
        </button>
      </header>

      {/* Banner cảnh báo Chế độ Chỉ Bổ Sung (Append-Only) khi Event đã mở bán vé */}
      {isAppendOnly && (
        <div className="flex items-center justify-between border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 shrink-0 z-30 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-400">
              <Lock className="size-3.5" />
            </div>
            <div>
              <span className="font-bold text-amber-300">
                {isEnglish ? 'Append-Only Mode:' : 'Chế độ chỉ bổ sung:'}
              </span>{' '}
              <span>
                {isEnglish
                  ? 'Event is published or tickets have been reserved. Existing seats and zones are locked to protect sold tickets. You can add new zones and new seats.'
                  : 'Sự kiện đã mở bán hoặc đã có vé phát hành. Các ghế và khu vực cũ được khóa cố định để bảo vệ vé đã bán. Bạn chỉ có thể tạo khu vực mới và vẽ thêm ghế mới.'}
              </span>
            </div>
          </div>
          <span className="hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/20 px-3 py-1 font-bold text-amber-300 text-[11px] tracking-wide">
            <Lock className="size-3" />
            {isEnglish ? 'PROTECTING ISSUED TICKETS' : 'BẢO VỆ VÉ ĐÃ PHÁT HÀNH'}
          </span>
        </div>
      )}

      <div className="relative flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside
          className={`relative flex flex-col border-r border-border-soft/30 bg-surface/90 backdrop-blur-sm text-content overflow-hidden transition-[width] duration-300 ease-in-out z-20 ${sidebarOpen ? 'w-[340px] shrink-0' : 'w-0 shrink-0 border-r-0'
            }`}
        >
          <div className="flex h-full w-[340px] flex-col overflow-hidden">
            {/* Navigation Tabs */}
            <div className="border-b border-border-soft/30 bg-panel-soft/30 p-1 shrink-0">
              <div className="grid grid-cols-4 gap-1 w-full">
                {[
                  { id: 'STAGE', label: isEnglish ? 'Stage' : 'Sân khấu', icon: Shapes },
                  { id: 'ZONES', label: isEnglish ? 'Zones' : 'Khu vực', icon: Users },
                  { id: 'GRID', label: isEnglish ? 'Seats' : 'Lưới ghế', icon: Grid },
                  { id: 'THEMES', label: isEnglish ? 'Themes' : 'Giao diện', icon: Palette },
                ].map((tab) => {
                  const IconComp = tab.icon
                  const active = sidebarTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setSidebarTab(tab.id)
                        if (tab.id === 'GRID') {
                          setLayoutType('FREEFORM')
                        }
                      }}
                      className={`flex flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-bold rounded-lg transition-all ${active
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                          : 'text-subtle hover:text-content hover:bg-panel-soft'
                        }`}
                    >
                      <IconComp className="size-4 shrink-0" />
                      <span className="whitespace-nowrap tracking-tight leading-none text-center">
                        {tab.label}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* TAB 1: SÂN KHẤU & PRESETS */}
              {sidebarTab === 'STAGE' && (
                <div className="space-y-4">
                  <section className="rounded-xl border border-[#C99A47]/30 p-3.5 bg-[#C99A47]/5 space-y-3.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wide text-white">
                        {isEnglish ? 'Stage Configuration' : 'Cấu hình sân khấu'}
                      </p>
                      {stageConfig.position !== 'HIDDEN' && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-400 font-semibold border border-blue-500/30">
                          {isEnglish ? 'Visible' : 'Đang hiển thị'}
                        </span>
                      )}
                    </div>

                    {stageConfig.position === 'HIDDEN' ? (
                      <div className="rounded-xl border border-dashed border-[#C99A47]/40 bg-[#C99A47]/5 p-3 text-center space-y-2.5">
                        <p className="text-xs text-subtle">
                          {isEnglish
                            ? 'The main stage is currently hidden (not on the map).'
                            : 'Sân khấu chính hiện đang bị ẩn (chưa có trên sơ đồ).'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            setStageConfig((c) => ({
                              ...c,
                              position: 'TOP',
                              shape: 'RECTANGLE',
                              color: '#3B82F6',
                              label: c.label || (isEnglish ? 'MAIN STAGE' : 'SÂN KHẤU CHÍNH'),
                              x: 0,
                              y: 0,
                              w: 900,
                              h: 52,
                              rotation: 0,
                            }))
                            setSelectedShapeId('STAGE')
                            setSelectedIds(new Set())
                            toast.success(isEnglish ? 'Added main stage to the map!' : 'Đã thêm sân khấu chính vào sơ đồ!')
                          }}
                          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold text-xs shadow-md transition cursor-pointer"
                        >
                          <Plus className="size-4" />
                          <span>{isEnglish ? 'Add Main Stage' : 'Thêm sân khấu chính'}</span>
                        </button>
                      </div>
                    ) : (
                      <>
                        <label className="text-sm text-subtle block">
                          {isEnglish ? 'Display Name' : 'Tên hiển thị'}
                          <input
                            type="text"
                            value={stageConfig.label}
                            onChange={(e) => setStageConfig((c) => ({ ...c, label: e.target.value }))}
                            className="mt-1.5 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3.5 py-2 text-base font-bold text-content outline-none focus:border-primary"
                          />
                        </label>

                        <label className="text-sm text-subtle block">
                          {isEnglish ? 'Stage Block Shape' : 'Hình dạng khối sân khấu'}
                          <select
                            value={stageConfig.shape || 'RECTANGLE'}
                            onChange={(e) => setStageConfig((c) => ({ ...c, shape: e.target.value }))}
                            className="mt-1.5 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3.5 py-2 text-base text-content outline-none focus:border-primary"
                          >
                            {stageShapes.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div>
                          <label className="text-sm text-subtle block mb-1.5">{isEnglish ? 'Stage Color' : 'Màu sắc sân khấu'}</label>
                          <div className="flex items-center gap-2.5">
                            <input
                              type="color"
                              value={stageConfig.color || '#3B82F6'}
                              onChange={(e) => setStageConfig((c) => ({ ...c, color: e.target.value }))}
                              className="h-9 w-11 cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                            <div className="flex flex-wrap gap-1.5">
                              {['#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EF4444', '#64748B'].map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => setStageConfig((c) => ({ ...c, color: hex }))}
                                  className="size-6 rounded-full border border-white/20 transition-transform hover:scale-110"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                          </div>
                        </div>

                        <label className="text-sm text-subtle block">
                          {isEnglish ? 'Position' : 'Vị trí'}
                          <select
                            value={stageConfig.position}
                            onChange={(e) => setStageConfig((c) => ({ ...c, position: e.target.value }))}
                            className="mt-1.5 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3.5 py-2 text-base text-content outline-none focus:border-primary"
                          >
                            <option value="TOP">{isEnglish ? 'Top' : 'Bên trên'}</option>
                            <option value="BOTTOM">{isEnglish ? 'Bottom' : 'Bên dưới'}</option>
                            <option value="LEFT">{isEnglish ? 'Left' : 'Trái'}</option>
                            <option value="RIGHT">{isEnglish ? 'Right' : 'Phải'}</option>
                            <option value="CUSTOM">{isEnglish ? 'Custom (Drag & Drop)' : 'Tuỳ chỉnh (Kéo thả)'}</option>
                            <option value="HIDDEN">{isEnglish ? 'Hide Stage' : 'Ẩn sân khấu'}</option>
                          </select>
                        </label>

                        {stageConfig.position === 'CUSTOM' && (
                          <div className="grid grid-cols-3 gap-2 pt-1">
                            <label className="text-xs text-subtle">
                              {isEnglish ? 'Width' : 'Ngang'}
                              <input type="number" value={stageConfig.w} onChange={(e) => setStageConfig(c => ({ ...c, w: Number(e.target.value) }))} className="mt-1 w-full rounded-md border border-border-soft/40 bg-surface px-1.5 py-1 text-sm text-content outline-none focus:border-primary" />
                            </label>
                            <label className="text-xs text-subtle">
                              {isEnglish ? 'Height' : 'Dọc'}
                              <input type="number" value={stageConfig.h} onChange={(e) => setStageConfig(c => ({ ...c, h: Number(e.target.value) }))} className="mt-1 w-full rounded-md border border-border-soft/40 bg-surface px-1.5 py-1 text-sm text-content outline-none focus:border-primary" />
                            </label>
                            <label className="text-xs text-subtle">
                              {isEnglish ? 'Rotate (°)' : 'Xoay (°)'}
                              <input type="number" value={stageConfig.rotation || 0} onChange={(e) => setStageConfig(c => ({ ...c, rotation: Number(e.target.value) }))} className="mt-1 w-full rounded-md border border-border-soft/40 bg-surface px-1.5 py-1 text-sm text-content outline-none focus:border-primary" />
                            </label>
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            setStageConfig((c) => ({ ...c, position: 'HIDDEN' }))
                            if (selectedShapeId === 'STAGE') setSelectedShapeId(null)
                            toast.info(isEnglish ? 'Stage hidden from map (Delete/Backspace)' : 'Đã ẩn sân khấu khỏi sơ đồ (Delete/Backspace)')
                          }}
                          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border border-error/40 bg-error/10 text-error hover:bg-error/20 font-bold text-xs transition cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                          <span>{isEnglish ? 'Hide / Remove Main Stage' : 'Ẩn / Xóa sân khấu chính'}</span>
                        </button>
                      </>
                    )}

                    {/* Các nút thêm vật thể phụ */}
                    <div className="space-y-2 pt-1 border-t border-border-soft/20">
                      <p className="text-xs font-bold uppercase tracking-wide text-white">{isEnglish ? 'Auxiliary Objects & Screens' : 'Vật thể phụ & Màn hình'}</p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            const newId = `aux-${newLocalId()}`
                            setAuxElements(p => [...p, { id: newId, type: 'AUX_STAGE', label: isEnglish ? 'Aux Stage' : 'Sân khấu phụ', x: 300, y: 300, w: 180, h: 40 }])
                            setSelectedShapeId(newId)
                            setSelectedIds(new Set())
                            toast.success(isEnglish ? 'Added Aux Stage' : 'Đã thêm Sân khấu phụ')
                          }}
                          className="flex items-center gap-1.5 p-2 rounded-xl border border-border-soft/40 hover:bg-panel-soft transition justify-center text-xs font-semibold bg-surface text-content shadow-sm cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-tertiary" /> {isEnglish ? 'Aux Stage' : 'Sân phụ'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            const newId = `aux-${newLocalId()}`
                            setAuxElements(p => [...p, { id: newId, type: 'SCREEN', label: isEnglish ? 'LED Screen' : 'Màn hình LED', x: 300, y: 300, w: 120, h: 20 }])
                            setSelectedShapeId(newId)
                            setSelectedIds(new Set())
                            toast.success(isEnglish ? 'Added LED Screen' : 'Đã thêm Màn hình LED')
                          }}
                          className="flex items-center gap-1.5 p-2 rounded-xl border border-border-soft/40 hover:bg-panel-soft transition justify-center text-xs font-semibold bg-surface text-content shadow-sm cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-tertiary" /> {isEnglish ? 'LED Screen' : 'Màn hình'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            const newId = `aux-${newLocalId()}`
                            setAuxElements(p => [...p, { id: newId, type: 'FOH', label: 'FOH Kỹ thuật', x: 300, y: 300, w: 100, h: 40 }])
                            setSelectedShapeId(newId)
                            setSelectedIds(new Set())
                            toast.success('Đã thêm FOH Kỹ thuật')
                          }}
                          className="flex items-center gap-1.5 p-2 rounded-xl border border-border-soft/40 hover:bg-panel-soft transition justify-center text-xs font-semibold bg-surface text-content shadow-sm cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-tertiary" /> FOH
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveHistory()
                            const newId = `aux-${newLocalId()}`
                            setAuxElements(p => [...p, { id: newId, type: 'ENTRANCE', label: 'Cổng vào', x: 300, y: 300, w: 90, h: 30 }])
                            setSelectedShapeId(newId)
                            setSelectedIds(new Set())
                            toast.success('Đã thêm Cổng vào')
                          }}
                          className="flex items-center gap-1.5 p-2 rounded-xl border border-border-soft/40 hover:bg-panel-soft transition justify-center text-xs font-semibold bg-surface text-content shadow-sm cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-tertiary" /> Cổng vào
                        </button>
                      </div>
                      {auxElements.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          {auxElements.map(a => (
                            <div key={a.id} className="flex flex-col gap-1.5 p-2.5 rounded-xl bg-surface border border-border-soft/30 text-content shadow-sm">
                              <div className="flex items-center justify-between">
                                <input
                                  type="text"
                                  value={isEnglish ? (translatePhrase(a.label, 'en') || a.label) : a.label}
                                  onChange={(e) => setAuxElements(p => p.map(x => x.id === a.id ? { ...x, label: e.target.value } : x))}
                                  className="bg-transparent font-bold px-1 w-32 outline-none border-b border-border-soft/40 focus:border-tertiary text-xs"
                                />
                                <button type="button" onClick={() => setAuxElements(p => p.filter(x => x.id !== a.id))} title={isEnglish ? "Delete" : "Xóa"} className="p-1 hover:bg-panel-soft rounded text-muted hover:text-error transition"><Trash2 className="w-3.5 h-3.5" /></button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* Mẫu có sẵn */}
                  <section className="rounded-xl border border-border-soft/20 p-3.5 bg-panel-soft/10 space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-white">
                      {isEnglish ? 'Quick Presets & AI' : 'Mẫu thiết kế nhanh & AI'}
                    </p>
                    <div className="grid grid-cols-1 gap-2">
                      <button
                        type="button"
                        onClick={handleAiSeatMapClick}
                        disabled={aiGenerating}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#C99A47]/60 bg-gradient-to-r from-[#C99A47]/15 to-[#E6C17A]/10 p-3 text-center hover:border-[#E6C17A] hover:from-[#C99A47]/25 hover:to-[#E6C17A]/20 transition disabled:opacity-50"
                      >
                        <span className="flex items-center gap-1.5 text-sm font-extrabold text-[#E6C17A]">
                          {isAiSeatMapLocked ? <Lock className="size-4 text-amber-300" /> : <Sparkles className="size-4" />}
                          {aiGenerating ? (isEnglish ? 'AI analyzing image...' : 'AI đang phân tích ảnh...') : (isEnglish ? 'Import map from image' : 'Nhập sơ đồ từ ảnh')}
                        </span>
                        <span className="text-[11px] text-subtle">
                          {isEnglish ? 'Auto-detect seats, stage, zones & standing areas' : 'Tự động nhận diện ghế, sân khấu, khu vực & vùng đứng'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('THEATER')}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-border-soft/30 bg-surface p-3 text-center hover:border-[#C99A47] hover:bg-[#C99A47]/5 transition"
                      >
                        <span className="text-base font-bold text-white">{isEnglish ? 'Theater / Hall' : 'Nhà hát / Hội trường'}</span>
                        <span className="text-xs text-muted">{isEnglish ? 'Square + 200 seats' : 'Vuông + 200 ghế'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('T_STAGE')}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-border-soft/30 bg-surface p-3 text-center hover:border-[#C99A47] hover:bg-[#C99A47]/5 transition"
                      >
                        <span className="text-base font-bold text-white">{isEnglish ? 'Concert Stage T' : 'Concert Sân khấu T'}</span>
                        <span className="text-xs text-muted">{isEnglish ? 'T-Stage + Standing + Seats' : 'Sân T + Đứng + Ghế'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('FESTIVAL')}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-border-soft/30 bg-surface p-3 text-center hover:border-[#C99A47] hover:bg-[#C99A47]/5 transition"
                      >
                        <span className="text-base font-bold text-white">{isEnglish ? 'Mixed Festival' : 'Festival Hỗn hợp'}</span>
                        <span className="text-xs text-muted">{isEnglish ? 'Semi-circle + Standing Area' : 'Bán nguyệt + Vùng đứng'}</span>
                      </button>
                    </div>
                  </section>
                </div>
              )}

              {/* TAB 2: KHU VỰC & VÙNG ĐỨNG */}
              {sidebarTab === 'ZONES' && (
                <div className="space-y-3">
                  {/* Sub Tab Switcher: Khối & Vùng đứng vs Phân hạng vé */}
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-panel-soft/60 border border-border-soft/30 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setZoneSubTab('STANDING')}
                      className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${zoneSubTab === 'STANDING'
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm font-black'
                          : 'text-subtle hover:text-content'
                        }`}
                    >
                      <Shapes className="size-3.5" />
                      <span>{isEnglish ? `Blocks & Standing (${standingAreas.length})` : `Khối & Vùng đứng (${standingAreas.length})`}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoneSubTab('ZONES')}
                      className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${zoneSubTab === 'ZONES'
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-sm font-black'
                          : 'text-subtle hover:text-content'
                        }`}
                    >
                      <Users className="size-3.5" />
                      <span>{isEnglish ? `Ticket Zones (${zones.length})` : `Phân hạng vé (${zones.length})`}</span>
                    </button>
                  </div>

                  {/* SUBTAB 1: KHỐI & VÙNG ĐỨNG */}
                  {zoneSubTab === 'STANDING' && (
                    <div className="space-y-3">
                      <section className="rounded-xl border border-[#C99A47]/30 p-3 bg-[#C99A47]/5 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold uppercase tracking-wide text-white">
                            {isEnglish ? 'Add Blocks & Standing Areas' : 'Thêm khối & Vùng đứng'}
                          </p>
                          <span className="text-[10px] text-[#E6C17A] font-semibold">
                            {standingAreas.length} {isEnglish ? 'blocks' : 'khối'}
                          </span>
                        </div>

                        {/* 4 quick shape buttons */}
                        <div className="grid grid-cols-4 gap-1.5">
                          <button
                            type="button"
                            onClick={() => addStandingArea('RECTANGLE')}
                            className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 transition cursor-pointer"
                            title={isEnglish ? 'Add rectangle block / standard standing area' : 'Thêm khối chữ nhật / Vùng đứng tiêu chuẩn'}
                          >
                            <div className="w-4 h-3 border-2 border-[#E6C17A] rounded-xs" />
                            <span className="text-[10px] font-bold text-[#E6C17A]">{isEnglish ? 'Rectangle' : 'Chữ nhật'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => addStandingArea('TRIANGLE')}
                            className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 transition cursor-pointer"
                            title={isEnglish ? 'Add triangle block (drag 3 vertices)' : 'Thêm khối tam giác (kéo 3 đỉnh tùy biến)'}
                          >
                            <div className="w-0 h-0 border-l-[7px] border-l-transparent border-r-[7px] border-r-transparent border-b-[12px] border-b-[#E6C17A]" />
                            <span className="text-[10px] font-bold text-[#E6C17A]">{isEnglish ? 'Triangle' : 'Tam giác'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => addStandingArea('CIRCLE')}
                            className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 transition cursor-pointer"
                            title={isEnglish ? 'Add circle / ellipse block' : 'Thêm khối hình tròn / Ellipse'}
                          >
                            <div className="size-3.5 rounded-full border-2 border-[#E6C17A]" />
                            <span className="text-[10px] font-bold text-[#E6C17A]">{isEnglish ? 'Circle' : 'Hình tròn'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => addStandingArea('DIAMOND')}
                            className="flex flex-col items-center justify-center gap-1 p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 transition cursor-pointer"
                            title={isEnglish ? 'Add diamond block' : 'Thêm khối hình thoi'}
                          >
                            <div className="size-3 border-2 border-[#E6C17A] rotate-45" />
                            <span className="text-[10px] font-bold text-[#E6C17A]">{isEnglish ? 'Diamond' : 'Hình thoi'}</span>
                          </button>
                        </div>

                        <p className="text-[11px] text-subtle leading-relaxed">
                          {isEnglish
                            ? 'Create general admission standing areas or geometric shapes. Drag directly on the canvas to rotate, resize, or move.'
                            : 'Tạo các vùng đứng tự do hoặc khối hình học. Có thể kéo chuột trực tiếp trên sơ đồ để xoay, chỉnh kích thước hoặc dịch chuyển.'}
                        </p>
                      </section>

                      {/* Danh sách các khối */}
                      <div className="space-y-2">
                        {standingAreas.length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted border border-dashed border-border-soft/30 rounded-xl">
                            {isEnglish
                              ? 'No blocks or standing areas yet. Click the shape buttons above to add.'
                              : 'Chưa có khối hoặc vùng đứng nào. Nhấp vào các nút hình học phía trên để thêm.'}
                          </p>
                        ) : (
                          standingAreas.map((area) => {
                            const isSelected = selectedShapeId === area.id
                            return (
                              <div
                                key={area.id}
                                onClick={() => {
                                  setSelectedShapeId(area.id)
                                  setSelectedIds(new Set())
                                }}
                                className={`p-2.5 rounded-xl border transition-all cursor-pointer space-y-2 ${isSelected
                                    ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47]/15 to-[#E6C17A]/20 shadow-md ring-1 ring-[#C99A47]/40'
                                    : 'border-border-soft/40 bg-surface/90 hover:border-border-soft/70'
                                  }`}
                              >
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={isEnglish ? (translatePhrase(area.name, 'en') || area.name) : area.name}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) =>
                                      setStandingAreas((prev) =>
                                        prev.map((a) => (a.id === area.id ? { ...a, name: e.target.value } : a)),
                                      )
                                    }
                                    className="bg-transparent font-bold text-sm text-content outline-none border-b border-transparent focus:border-[#E6C17A] flex-1 min-w-0"
                                    placeholder={isEnglish ? 'Standing area name...' : 'Tên vùng đứng...'}
                                  />
                                  <input
                                    type="color"
                                    value={area.color || '#EF4444'}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) =>
                                      setStandingAreas((prev) =>
                                        prev.map((a) => (a.id === area.id ? { ...a, color: e.target.value } : a)),
                                      )
                                    }
                                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0 shrink-0"
                                    title={isEnglish ? 'Select color' : 'Chọn màu sắc'}
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      duplicateSelected()
                                    }}
                                    className="text-subtle hover:text-[#E6C17A] transition p-1.5 shrink-0 rounded hover:bg-panel-soft"
                                    title={isEnglish ? 'Duplicate this block (Ctrl+D)' : 'Nhân bản khối này (Ctrl+D)'}
                                  >
                                    <Copy className="size-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      deleteStandingArea(area.id)
                                    }}
                                    className="text-subtle hover:text-error transition p-1.5 shrink-0 rounded hover:bg-error/10"
                                    title={isEnglish ? 'Delete block (Delete)' : 'Xóa khối (Delete)'}
                                  >
                                    <Trash2 className="size-3.5" />
                                  </button>
                                </div>

                                <div>
                                  <select
                                    value={area.shape || 'RECTANGLE'}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      saveHistory()
                                      const newShape = e.target.value
                                      setStandingAreas((prev) =>
                                        prev.map((a) =>
                                          a.id === area.id
                                            ? {
                                              ...a,
                                              shape: newShape,
                                              trianglePoints:
                                                newShape === 'TRIANGLE'
                                                  ? a.trianglePoints || [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
                                                  : a.trianglePoints,
                                            }
                                            : a,
                                        ),
                                      )
                                    }}
                                    className="w-full rounded-lg border border-border-soft/50 bg-panel-soft px-2.5 py-1.5 text-xs font-semibold text-content outline-none cursor-pointer focus:border-[#E6C17A]"
                                  >
                                    <option value="RECTANGLE">{isEnglish ? 'Rectangle' : 'Chữ nhật'}</option>
                                    <option value="TRIANGLE">{isEnglish ? 'Triangle' : 'Tam giác'}</option>
                                    <option value="CIRCLE">{isEnglish ? 'Circle' : 'Hình tròn'}</option>
                                    <option value="DIAMOND">{isEnglish ? 'Diamond' : 'Hình thoi'}</option>
                                  </select>
                                </div>

                                <div className="grid grid-cols-2 gap-2 items-center text-xs">
                                  <div className="flex items-center gap-1.5 rounded-lg border border-border-soft/50 bg-panel-soft px-2.5 py-1.5" title={isEnglish ? 'Capacity (people)' : 'Sức chứa (người)'}>
                                    <Users className="size-3.5 text-subtle shrink-0" />
                                    <input
                                      type="number"
                                      min={1}
                                      value={area.capacity}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) =>
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, capacity: Number(e.target.value) } : a)),
                                        )
                                      }
                                      className="w-full bg-transparent text-xs font-semibold text-content outline-none text-right min-w-0"
                                    />
                                  </div>

                                  <div className="flex items-center justify-center gap-1.5 rounded-lg border border-border-soft/50 bg-panel-soft px-2 py-1.5 text-xs text-subtle" title={isEnglish ? 'Size W × H' : 'Kích thước W × H'}>
                                    <input
                                      type="number"
                                      value={area.w}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) =>
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, w: Number(e.target.value) } : a)),
                                        )
                                      }
                                      className="w-full min-w-0 bg-transparent text-xs font-semibold text-content outline-none text-center"
                                    />
                                    <span className="text-subtle font-medium">×</span>
                                    <input
                                      type="number"
                                      value={area.h}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) =>
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, h: Number(e.target.value) } : a)),
                                        )
                                      }
                                      className="w-full min-w-0 bg-transparent text-xs font-semibold text-content outline-none text-center"
                                    />
                                  </div>
                                </div>

                                {area.shape === 'TRIANGLE' && (
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs pt-1.5 border-t border-border-soft/20">
                                    <span className="text-subtle font-semibold">{isEnglish ? 'Preset:' : 'Mẫu:'}</span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        saveHistory()
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, trianglePoints: [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] } : a)),
                                        )
                                      }}
                                      className="px-2 py-1 rounded-md bg-panel-soft hover:bg-tertiary/20 text-xs font-bold border border-border-soft/30"
                                    >
                                      {isEnglish ? 'Isosceles' : 'Cân'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        saveHistory()
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, trianglePoints: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] } : a)),
                                        )
                                      }}
                                      className="px-2 py-1 rounded-md bg-panel-soft hover:bg-tertiary/20 text-xs font-bold border border-border-soft/30"
                                    >
                                      {isEnglish ? 'Left Right' : 'Vuông trái'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        saveHistory()
                                        setStandingAreas((prev) =>
                                          prev.map((a) => (a.id === area.id ? { ...a, trianglePoints: [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] } : a)),
                                        )
                                      }}
                                      className="px-2 py-1 rounded-md bg-panel-soft hover:bg-tertiary/20 text-xs font-bold border border-border-soft/30"
                                    >
                                      {isEnglish ? 'Right Right' : 'Vuông phải'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        saveHistory()
                                        const cur = getTrianglePoints(area)
                                        setStandingAreas((prev) =>
                                          prev.map((a) =>
                                            a.id === area.id
                                              ? { ...a, trianglePoints: cur.map((p) => ({ x: p.x, y: 1 - p.y })) }
                                              : a,
                                          ),
                                        )
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-panel-soft hover:bg-tertiary/20 font-bold border border-border-soft/30"
                                    >
                                      {isEnglish ? 'Flip Vert' : 'Lật dọc'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            )
                          })
                        )}
                      </div>
                    </div>
                  )}

                  {/* SUBTAB 2: PHÂN HẠNG VÉ GHẾ */}
                  {zoneSubTab === 'ZONES' && (
                    <section className="rounded-xl border border-border-soft/20 p-3 bg-panel-soft/10 space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wide text-white">
                          {isEnglish ? 'Ticket Zones (Seated)' : 'Phân hạng vé ghế ngồi'}
                        </p>
                        <button
                          type="button"
                          onClick={addZone}
                          className="flex items-center gap-1 rounded-lg border border-[#C99A47]/60 bg-[#C99A47]/10 hover:bg-[#C99A47]/20 px-2.5 py-1 text-xs font-bold text-[#E6C17A] hover:text-white transition cursor-pointer"
                        >
                          <Plus className="size-3" /> {isEnglish ? 'Add Zone' : 'Thêm hạng vé'}
                        </button>
                      </div>

                      <div className="space-y-2">
                        {zones.length === 0 && (
                          <p className="py-3 text-center text-xs text-muted border border-dashed border-border-soft/30 rounded-xl">
                            {isEnglish ? 'No seat zones yet. Click "Add Zone" to create.' : 'Chưa có khu vực ghế nào. Nhấp "Thêm hạng vé" để tạo.'}
                          </p>
                        )}
                        {zones.map((zone) => {
                          const count = seats.filter((s) => s.zoneLocalId === zone.localId).length
                          const isActive = activeZoneId === zone.localId
                          return (
                            <div
                              key={zone.localId}
                              onClick={() => {
                                setActiveZoneId(isActive ? null : zone.localId)
                                if (selectedIds.size > 0) applyZoneToSelected(zone.localId)
                              }}
                              className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition cursor-pointer ${isActive
                                ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47]/20 to-[#E6C17A]/25 text-white shadow-sm ring-1 ring-[#C99A47]/40'
                                : 'border-border-soft/30 bg-surface hover:border-border-soft/60'
                                }`}
                            >
                              <div className="flex items-center gap-2 flex-1 min-w-0">
                                <input
                                  type="color"
                                  value={zone.color}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    setZones((prev) =>
                                      prev.map((z) => (z.localId === zone.localId ? { ...z, color: e.target.value } : z)),
                                    )
                                  }
                                  className="h-6 w-6 shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
                                />
                                <input
                                  type="text"
                                  value={isEnglish ? (translatePhrase(zone.name, 'en') || zone.name) : zone.name}
                                  title={isEnglish ? (translatePhrase(zone.name, 'en') || zone.name) : zone.name}
                                  onClick={(e) => e.stopPropagation()}
                                  disabled={isAppendOnly && existingZoneIds.has(String(zone.localId))}
                                  onChange={(e) =>
                                    setZones((prev) =>
                                      prev.map((z) => (z.localId === zone.localId ? { ...z, name: e.target.value } : z)),
                                    )
                                  }
                                  className={`bg-transparent font-bold text-xs text-content outline-none border-b border-transparent focus:border-tertiary truncate flex-1 min-w-0 w-full ${isAppendOnly && existingZoneIds.has(String(zone.localId)) ? 'opacity-70 cursor-not-allowed' : ''
                                    }`}
                                />
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-[11px] font-bold text-subtle whitespace-nowrap">{count} {isEnglish ? 'seats' : 'ghế'}</span>
                                {selectedIds.size > 0 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      applyZoneToSelected(zone.localId)
                                    }}
                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-primary/20 text-primary hover:bg-primary/30"
                                    title={isEnglish ? 'Assign to selected seats' : 'Gán cho các ghế đang chọn'}
                                  >
                                    {isEnglish ? 'Assign' : 'Gán'}
                                  </button>
                                )}
                                {(!isAppendOnly || !existingZoneIds.has(String(zone.localId))) ? (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      deleteZone(zone.localId)
                                    }}
                                    className="text-muted hover:text-error transition p-1"
                                    title={isEnglish ? 'Delete ticket zone' : 'Xóa khu vực vé'}
                                  >
                                    <Trash2 className="size-3.5" />
                                  </button>
                                ) : (
                                  <span title={isEnglish ? 'Zone locked (Issued tickets protection)' : 'Khu vực cố định (Bảo vệ vé đã phát hành)'}>
                                    <Lock className="size-3 text-amber-400" />
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}
                </div>
              )}

              {/* TAB 3: QUẢN LÝ LƯỚI GHẾ */}
              {sidebarTab === 'GRID' && (
                <div className="space-y-4">
                  {/* 1. VẼ GHẾ TỰ DO */}
                  <section className="rounded-xl border border-[#C99A47]/30 p-3.5 bg-[#C99A47]/5 space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wide text-white">
                        {isEnglish ? 'Draw Freeform Seats' : 'Vẽ ghế tự do'}
                      </p>
                      <span className="text-[10px] text-[#E6C17A] font-semibold">
                        {isEnglish ? 'Click to place' : 'Click để đặt ghế'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTool((prev) => (prev === 'ADD' ? 'SELECT' : 'ADD'))}
                      className={`w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs font-bold transition-all cursor-pointer shadow-sm ${tool === 'ADD'
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] border-[#E6C17A] shadow-[0_0_14px_rgba(201,154,71,0.35)]'
                          : 'border-[#C99A47]/50 bg-[#C99A47]/10 text-[#E6C17A] hover:bg-[#C99A47]/20 hover:border-[#E6C17A]'
                        }`}
                    >
                      <Plus className="size-4" />
                      <span>
                        {tool === 'ADD'
                          ? (isEnglish ? 'Drawing Active: Click canvas to place seat' : 'Đang bật vẽ ghế')
                          : (isEnglish ? 'Draw Single Seat (Key A)' : 'Vẽ ghế tự do (Phím A)')}
                      </span>
                    </button>
                    <p className="text-[11px] text-subtle leading-relaxed">
                      {isEnglish
                        ? 'Click anywhere on canvas to place a new seat. Press V or click again to return to selection mode.'
                        : 'Khi bật, click vào bất kỳ vị trí nào trên sơ đồ để đặt ghế mới. Bấm phím V để quay lại chế độ chọn.'}
                    </p>
                  </section>

                  {/* 2. TẠO LƯỚI NHANH */}
                  <section className="rounded-xl border border-[#C99A47]/30 p-3 bg-[#C99A47]/5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wide text-white">
                        {isEnglish ? 'Quick Grid & Blocks' : 'Tạo lưới nhanh'}
                      </p>
                      <span className="text-[10px] text-[#E6C17A] font-semibold">
                        {isEnglish ? 'Place seat blocks' : 'Thêm cụm ghế'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => addSeatBlock(3, 8)}
                        className="p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 flex flex-col items-center justify-center gap-0.5 text-center transition cursor-pointer"
                      >
                        <span className="text-xs font-bold text-[#E6C17A]">+ Khối 3×8</span>
                        <span className="text-[10px] text-muted">{isEnglish ? '24 seats' : '24 ghế'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => addSeatBlock(5, 10)}
                        className="p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 flex flex-col items-center justify-center gap-0.5 text-center transition cursor-pointer"
                      >
                        <span className="text-xs font-bold text-[#E6C17A]">+ Khối 5×10</span>
                        <span className="text-[10px] text-muted">{isEnglish ? '50 seats' : '50 ghế'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => addSeatBlock(8, 12)}
                        className="p-2 rounded-xl border border-dashed border-[#C99A47]/50 hover:border-[#E6C17A] bg-[#C99A47]/10 hover:bg-[#C99A47]/20 flex flex-col items-center justify-center gap-0.5 text-center transition cursor-pointer"
                      >
                        <span className="text-xs font-bold text-[#E6C17A]">+ Khối 8×12</span>
                        <span className="text-[10px] text-muted">{isEnglish ? '96 seats' : '96 ghế'}</span>
                      </button>
                    </div>

                    {/* Custom block input & Add button */}
                    <div className="pt-2 border-t border-border-soft/20 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-subtle font-medium">
                          {isEnglish ? 'Custom size:' : 'Kích thước tùy chỉnh:'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <div className="flex items-center gap-1 bg-panel-soft px-2 py-1 rounded-lg border border-border-soft/40">
                            <input
                              type="number"
                              min={1}
                              max={30}
                              value={customBlockRows}
                              onChange={(e) => setCustomBlockRows(Math.max(1, Number(e.target.value)))}
                              className="w-8 bg-transparent text-xs text-white font-bold text-center outline-none"
                              title={isEnglish ? 'Rows' : 'Số hàng'}
                            />
                            <span className="text-[10px] text-muted">{isEnglish ? 'r' : 'hàng'}</span>
                          </div>
                          <span className="text-xs text-muted font-bold">×</span>
                          <div className="flex items-center gap-1 bg-panel-soft px-2 py-1 rounded-lg border border-border-soft/40">
                            <input
                              type="number"
                              min={1}
                              max={50}
                              value={customBlockCols}
                              onChange={(e) => setCustomBlockCols(Math.max(1, Number(e.target.value)))}
                              className="w-8 bg-transparent text-xs text-white font-bold text-center outline-none"
                              title={isEnglish ? 'Columns' : 'Số cột'}
                            />
                            <span className="text-[10px] text-muted">{isEnglish ? 'c' : 'cột'}</span>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => addSeatBlock(customBlockRows, customBlockCols)}
                        className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black hover:opacity-95 transition shadow-sm cursor-pointer"
                      >
                        <Plus className="size-3.5" />
                        <span>
                          {isEnglish
                            ? `Add block (${customBlockRows * customBlockCols} seats)`
                            : `Thêm khối (${customBlockRows * customBlockCols} ghế)`}
                        </span>
                      </button>
                    </div>
                  </section>

                  {/* ĐỔI TÊN & ĐÁNH SỐ GHẾ (Chỉnh sửa đơn lẻ & Thao tác nhanh) */}
                  <section className="rounded-xl border border-border-soft/20 p-3 bg-panel-soft/10 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wide text-white">
                        <span>{isEnglish ? 'Seat Naming & Numbering' : 'Đổi tên & Đánh số ghế'}</span>
                      </p>
                      {selectedIds.size > 0 && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-[#C99A47]/20 text-[#E6C17A] border border-[#C99A47]/30">
                          {selectedIds.size} {isEnglish ? 'selected' : 'đang chọn'}
                        </span>
                      )}
                    </div>

                    {selectedIds.size === 1 && (() => {
                      const single = seats.find((s) => selectedIds.has(s.localId))
                      if (!single) return null
                      const isLocked = isAppendOnly && existingSeatIds.has(String(single.localId))
                      return (
                        <div className="space-y-2 p-2.5 rounded-xl bg-surface/70 border border-border-soft/30">
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-subtle font-semibold">
                              {isEnglish ? 'Selected Seat:' : 'Ghế đang chọn:'}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-primary/20 text-primary border border-primary/30 text-xs font-black">
                              {single.rowLabel}{single.seatNumber}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] text-subtle font-bold block mb-1">
                                {isEnglish ? 'Row / Prefix:' : 'Hàng / Tiền tố:'}
                              </label>
                              <input
                                type="text"
                                value={single.rowLabel || ''}
                                onChange={(e) => updateSingleSeat(single.localId, { rowLabel: e.target.value.toUpperCase() })}
                                disabled={isLocked}
                                placeholder="A, B..."
                                className="w-full rounded-lg border border-border-soft/40 bg-panel-soft px-2.5 py-1.5 text-xs font-black uppercase text-white outline-none focus:border-[#E6C17A] disabled:opacity-50"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-subtle font-bold block mb-1">
                                {isEnglish ? 'Seat Number:' : 'Số ghế:'}
                              </label>
                              <input
                                type="text"
                                value={single.seatNumber || ''}
                                onChange={(e) => updateSingleSeat(single.localId, { seatNumber: e.target.value })}
                                disabled={isLocked}
                                placeholder="1, 2..."
                                className="w-full rounded-lg border border-border-soft/40 bg-panel-soft px-2.5 py-1.5 text-xs font-black text-white outline-none focus:border-[#E6C17A] disabled:opacity-50"
                              />
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setSingleSeatModalSeat(single)}
                            disabled={isLocked}
                            className="w-full py-1.5 rounded-lg border border-border-soft/40 bg-panel-soft hover:bg-panel-soft/80 text-xs font-bold text-white transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Pencil className="size-3" />
                            <span>{isEnglish ? 'Edit Details...' : 'Chỉnh sửa chi tiết...'}</span>
                          </button>
                        </div>
                      )
                    })()}

                    {selectedIds.size > 1 && (
                      <div className="space-y-2 p-2.5 rounded-xl bg-surface/70 border border-border-soft/30">
                        <button
                          type="button"
                          onClick={() => setIsBatchRenameOpen(true)}
                          className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black hover:opacity-95 transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span>{isEnglish ? `Batch Rename (${selectedIds.size} seats)...` : `Đổi tên hàng loạt (${selectedIds.size} ghế)...`}</span>
                        </button>

                        {/* Quick fast numbering */}
                        <div className="pt-1.5 border-t border-border-soft/20 space-y-1.5">
                          <p className="text-[10px] text-white font-bold uppercase tracking-wider">
                            {isEnglish ? 'Quick Numbering (Left ➜ Right):' : 'Đánh số nhanh (Trái ➜ Phải):'}
                          </p>
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              type="text"
                              value={quickRowInput}
                              onChange={(e) => setQuickRowInput(e.target.value.toUpperCase())}
                              placeholder={isEnglish ? 'Row (e.g. B)' : 'Hàng (VD: B)'}
                              className="rounded-lg border border-border-soft/40 bg-panel-soft px-2 py-1.5 text-xs font-black uppercase text-white outline-none focus:border-[#E6C17A]"
                            />
                            <input
                              type="number"
                              min={1}
                              value={quickStartNumber}
                              onChange={(e) => setQuickStartNumber(Number(e.target.value) || 1)}
                              placeholder={isEnglish ? 'Start (1)' : 'Số bắt đầu (1)'}
                              className="rounded-lg border border-border-soft/40 bg-panel-soft px-2 py-1.5 text-xs font-black text-white outline-none focus:border-[#E6C17A]"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => quickRenumberSelectedLTR(quickRowInput, quickStartNumber)}
                            className="w-full py-1.5 rounded-lg border border-[#C99A47]/40 bg-[#C99A47]/10 hover:bg-[#C99A47]/20 text-[#E6C17A] text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <span>{isEnglish ? 'Apply 1..N' : 'Áp dụng đánh số 1..N'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {selectedIds.size === 0 && (
                      <p className="text-[11px] text-subtle italic">
                        {isEnglish
                          ? 'Click or select seats on canvas to edit name or batch renumber.'
                          : 'Nhấp chọn hoặc quét chọn ghế trên sơ đồ để sửa tên hoặc đánh số nhanh.'}
                      </p>
                    )}
                  </section>

                  {/* Tiện ích căn chỉnh & Đánh số */}
                  <section className="rounded-xl border border-border-soft/20 p-3 bg-panel-soft/10 space-y-2.5">
                    <p className="text-xs font-bold uppercase tracking-wide text-white">
                      {isEnglish ? 'Align & Renumber Tools' : 'Tiện ích căn chỉnh & Đánh số'}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={autoAlignAllSeats}
                        className="flex items-center justify-center rounded-xl border border-primary/40 bg-primary/10 hover:bg-primary/20 py-2 px-2 text-xs font-bold text-primary transition cursor-pointer text-center"
                        title={isEnglish ? 'Auto align all seats' : 'Tự động căn thẳng hàng toàn bộ ghế'}
                      >
                        {isEnglish ? 'Auto Align' : 'Tự căn hàng'}
                      </button>
                      <button
                        type="button"
                        onClick={renumberSeats}
                        className="flex items-center justify-center rounded-xl border border-[#C99A47]/40 bg-[#C99A47]/10 hover:bg-[#C99A47]/20 py-2 px-2 text-xs font-bold text-[#E6C17A] transition cursor-pointer text-center"
                        title={isEnglish ? 'Renumber all seats A1..An from top to bottom' : 'Tự động đánh lại số thứ tự A1..An từ trên xuống dưới'}
                      >
                        {isEnglish ? 'Renumber A-Z' : 'Đánh lại số A-Z'}
                      </button>
                      <button
                        type="button"
                        onClick={alignSelectedHorizontal}
                        disabled={!selectedIds.size}
                        className="flex items-center justify-center rounded-xl border border-border-soft/30 bg-surface hover:bg-panel-soft py-2 px-2 text-xs font-semibold text-content transition disabled:opacity-40 cursor-pointer text-center"
                      >
                        {isEnglish ? 'Align Horiz' : 'Căn ngang'}
                      </button>
                      <button
                        type="button"
                        onClick={alignSelectedVertical}
                        disabled={!selectedIds.size}
                        className="flex items-center justify-center rounded-xl border border-border-soft/30 bg-surface hover:bg-panel-soft py-2 px-2 text-xs font-semibold text-content transition disabled:opacity-40 cursor-pointer text-center"
                      >
                        {isEnglish ? 'Align Vert' : 'Căn dọc'}
                      </button>
                    </div>
                  </section>

                  <section className="rounded-xl border border-border-soft/20 p-3.5 bg-panel-soft/10 space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-white">
                      {isEnglish ? 'Quick Seat Actions' : 'Thao tác nhanh ghế'}
                    </p>
                    <div className="grid grid-cols-1 gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set(seats.map((s) => s.localId)))}
                        className="rounded-xl border border-border-soft/30 bg-surface py-2 text-xs font-semibold text-content hover:bg-panel-soft transition"
                      >
                        {isEnglish ? `Select all seats (${seats.length})` : `Chọn tất cả ghế (${seats.length})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="rounded-xl border border-border-soft/30 bg-surface py-2 text-xs font-semibold text-content hover:bg-panel-soft transition"
                      >
                        {isEnglish ? 'Deselect all' : 'Bỏ chọn tất cả'}
                      </button>
                      <button
                        type="button"
                        onClick={disableSelected}
                        disabled={!selectedIds.size}
                        className="rounded-xl border border-error/30 bg-error/10 py-2 text-xs font-bold text-error hover:bg-error/20 transition disabled:opacity-50"
                      >
                        {isEnglish ? `Disable (${selectedIds.size}) selected seats` : `Vô hiệu hóa (${selectedIds.size}) ghế đang chọn`}
                      </button>
                    </div>
                  </section>
                </div>
              )}

              {/* TAB 4: GIAO DIỆN & NỀN */}
              {sidebarTab === 'THEMES' && (
                <div className="space-y-4">
                  <section className="rounded-xl border border-border-soft/20 p-3.5 bg-panel-soft/10 space-y-3">
                    <p className="text-xs font-bold uppercase tracking-wide text-white">
                      {isEnglish ? 'Canvas Background Color' : 'Màu nền Canvas'}
                    </p>
                    <div className="grid grid-cols-1 gap-2">
                      {canvasThemes.map((t) => {
                        const isSelected = canvasBg === t.color
                        return (
                          <label
                            key={t.id}
                            className={`flex items-center justify-between rounded-xl border px-3 py-2.5 transition cursor-pointer ${isSelected
                              ? 'border-[#E6C17A] bg-[#C99A47]/10 text-white shadow-sm ring-1 ring-[#C99A47]/40'
                              : 'border-border-soft/30 bg-surface text-subtle hover:border-border-soft/60 hover:text-content hover:bg-panel-soft/30'
                              }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <input
                                type="radio"
                                name="canvasTheme"
                                value={t.color}
                                checked={isSelected}
                                onChange={() => setCanvasBg(t.color)}
                                className="sr-only"
                              />
                              <div
                                className={`size-4 rounded-full border-2 shrink-0 flex items-center justify-center transition-all ${isSelected
                                  ? 'border-[#E6C17A] bg-[#C99A47]/20'
                                  : 'border-border-soft/60 bg-transparent'
                                  }`}
                              >
                                {isSelected && (
                                  <div className="size-2 rounded-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] shadow-xs" />
                                )}
                              </div>
                              <span className="text-sm font-semibold">{t.label}</span>
                            </div>
                            <div
                              className="size-4 rounded-full border border-white/20 shrink-0"
                              style={{ backgroundColor: t.color }}
                              title={isEnglish ? `Color code: ${t.color}` : `Mã màu: ${t.color}`}
                            />
                          </label>
                        )
                      })}
                    </div>

                    <div className="pt-2 border-t border-border-soft/20 flex items-center justify-between">
                      <span className="text-sm font-semibold text-white">{isEnglish ? 'Custom Color:' : 'Màu tự chọn:'}</span>
                      <input
                        type="color"
                        value={canvasBg}
                        onChange={(e) => setCanvasBg(e.target.value)}
                        className="h-8 w-12 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                    </div>
                  </section>

                  <section className="rounded-xl border border-border-soft/20 p-3.5 bg-panel-soft/10 space-y-2">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-white">
                      <input
                        type="checkbox"
                        checked={snapEnabled}
                        onChange={(e) => setSnapEnabled(e.target.checked)}
                        className="size-4 rounded border-border-soft/40 bg-panel-soft accent-[#C99A47]"
                      />
                      {isEnglish ? 'Snap to Grid Alignment' : 'Căn chỉnh Lưới Snap'}
                    </label>
                    <p className="text-xs leading-relaxed text-subtle">
                      {isEnglish
                        ? 'Automatically snap seats and objects to grid cells when dragging.'
                        : 'Tự động hít vị trí ghế & vật thể theo ô lưới khi kéo thả.'}
                    </p>
                  </section>
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Toggle Collapse/Expand Button on Outer Border */}
        <button
          type="button"
          onClick={() => {
            setToolbarExpandedManual(null)
            setSidebarOpen((prev) => !prev)
          }}
          title={
            sidebarOpen
              ? (isEnglish ? 'Collapse sidebar (Shortcut: [ or Ctrl+B)' : 'Thu gọn thanh bên để tiện vẽ (Phím tắt: [ hoặc Ctrl+B)')
              : (isEnglish ? 'Expand sidebar (Shortcut: [ or Ctrl+B)' : 'Mở rộng thanh bên cấu hình (Phím tắt: [ hoặc Ctrl+B)')
          }
          className={`group absolute top-1/2 -translate-y-1/2 z-30 flex h-14 w-6 items-center justify-center rounded-r-xl border border-l-0 shadow-2xl transition-all duration-300 cursor-pointer select-none ${sidebarOpen
              ? 'left-[340px] border-[#C99A47]/40 bg-[#0D1B2A]/95 text-[#C99A47] hover:w-7 hover:bg-[#C99A47] hover:text-[#0D1B2A] shadow-black/50'
              : 'left-0 border-[#C99A47]/60 bg-[#0D1B2A] text-[#C99A47] hover:w-7 hover:bg-[#C99A47] hover:text-[#0D1B2A] shadow-black/70 animate-pulse-subtle'
            }`}
          aria-label={sidebarOpen ? (isEnglish ? 'Collapse configuration panel' : 'Thu gọn bảng cấu hình') : (isEnglish ? 'Expand configuration panel' : 'Mở bảng cấu hình')}
        >
          {sidebarOpen ? (
            <ChevronLeft className="size-4 shrink-0 transition-transform group-hover:scale-110" />
          ) : (
            <ChevronRight className="size-4 shrink-0 transition-transform group-hover:scale-110" />
          )}
        </button>

        {/* Main Canvas Container */}
        <main ref={canvasContainerRef} className="relative flex flex-1 flex-col overflow-hidden">
          {/* Recovery Banner for Autosaved Draft */}
          {recoveredDraft && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 rounded-2xl border border-amber-500/50 bg-[#0D1B2A]/95 px-4 py-2 text-xs text-white shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-top-3">
              <AlertCircle className="size-4 text-amber-400 shrink-0" />
              <span>
                {isEnglish ? 'Found autosaved draft from ' : 'Tìm thấy bản vẽ tự động lưu lúc '}
                <b>{new Date(recoveredDraft.timestamp).toLocaleTimeString(isEnglish ? 'en-US' : 'vi-VN')}</b>
                {isEnglish ? ' (power outage / crash protection).' : ' (phòng mất điện/đột ngột).'}
              </span>
              <div className="flex items-center gap-1.5 ml-1">
                <button
                  type="button"
                  onClick={() => {
                    recordHistory()
                    applySnapshot(recoveredDraft)
                    if (recoveredDraft.mapName) setMapName(recoveredDraft.mapName)
                    setRecoveredDraft(null)
                    toast.success(isEnglish ? 'Autosaved draft restored!' : 'Đã khôi phục bản vẽ nháp tự động!')
                  }}
                  className="rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-1 font-extrabold transition shadow-sm cursor-pointer"
                >
                  {isEnglish ? 'Restore' : 'Khôi phục'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    try { localStorage.removeItem(AUTOSAVE_KEY) } catch (e) { }
                    setRecoveredDraft(null)
                  }}
                  className="rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 px-2.5 py-1 font-bold transition cursor-pointer"
                >
                  {isEnglish ? 'Dismiss' : 'Bỏ qua'}
                </button>
              </div>
            </div>
          )}

          {/* Top Floating Controls */}
          <div
            ref={toolbarRef}
            style={toolbarPos ? { left: `${toolbarPos.x}px`, top: `${toolbarPos.y}px`, transform: 'none', position: 'absolute' } : undefined}
            className={`z-10 flex ${!sidebarOpen
                ? 'flex-row items-center flex-nowrap'
                : isToolbarExpanded
                  ? 'flex-col items-start'
                  : 'flex-row items-center flex-wrap'
              } gap-2 transition-all duration-300 ease-in-out max-w-[calc(100%-2rem)] ${toolbarPos
                ? 'absolute pointer-events-auto'
                : `absolute pointer-events-none ${recoveredDraft ? 'top-16' : 'top-4'} ${sidebarOpen ? 'left-4 translate-x-0' : 'left-1/2 -translate-x-1/2'
                }`
              }`}
          >
            {/* Floating Toolbar */}
            <div className={`pointer-events-auto h-11 sm:h-12 flex items-center rounded-2xl border shadow-2xl backdrop-blur-md transition-all duration-300 max-w-full ${isToolbarExpanded ? 'gap-2 sm:gap-3 p-1.5 sm:p-2 sm:px-2.5' : 'gap-1.5 p-1.5 sm:px-2'
              } ${isLightCanvas
                ? 'border-slate-300 bg-white/95 text-slate-800 shadow-xl shadow-slate-900/10'
                : 'border-border-soft/40 bg-surface/90 text-content'
              }`}>
              <div
                className="flex items-center text-subtle hover:text-content cursor-grab active:cursor-grabbing px-1 py-1 select-none shrink-0"
                onMouseDown={makeDraggable(setToolbarPos, toolbarRef)}
                title={isEnglish ? 'Drag to move toolbar (Double-click to reset)' : 'Kéo để di chuyển thanh công cụ (Nhấp đúp để về mặc định)'}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setToolbarPos(null)
                }}
              >
                <GripVertical className="size-4" />
              </div>
              <div className={`flex items-center border-r transition-all duration-300 ${isToolbarExpanded ? 'gap-1 sm:gap-1.5 pr-2 sm:pr-2.5' : 'gap-1 pr-1.5'
                } ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                {visibleTools.map((t) => {
                  const IconComp = t.icon
                  const isActive = tool === t.id
                  const showLabel = canShowToolLabels || (!isToolbarExpanded && isActive)
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setTool(t.id)
                        if (t.id === 'PAINT') {
                          setSidebarTab('ZONES')
                          if (!activeZoneId && zones.length > 0) setActiveZoneId(zones[0].localId)
                        }
                      }}
                      title={`${t.label} (${t.shortcut})`}
                      className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${isToolbarExpanded
                          ? 'px-2.5 sm:px-3 py-2'
                          : isActive
                            ? 'px-2.5 py-1.5'
                            : 'p-1.5'
                        } ${isActive
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                          : isLightCanvas
                            ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                            : 'text-subtle hover:bg-panel-soft hover:text-content'
                        }`}
                    >
                      <IconComp className="size-4 shrink-0" />
                      <span className={`whitespace-nowrap ${showLabel ? 'inline' : 'hidden'}`}>
                        {t.label}
                      </span>
                    </button>
                  )
                })}
              </div>

              {/* Quick Actions: Quay lại (Undo), Tiếp tục (Redo), Chọn hết, Sao chép, Dán */}
              <div className={`flex items-center border-r transition-all duration-300 ${isToolbarExpanded ? 'gap-1 sm:gap-1.5 pr-2 sm:pr-2.5' : 'gap-0.5 pr-1.5'
                } ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                <button
                  type="button"
                  onClick={undo}
                  disabled={!canUndo}
                  title={isEnglish ? 'Undo previous action (Ctrl+Z)' : 'Quay lại thao tác trước đó (Ctrl+Z)'}
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <RotateCcw className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">{isEnglish ? 'Undo' : 'Quay lại'}</span>}
                </button>
                <button
                  type="button"
                  onClick={redo}
                  disabled={!canRedo}
                  title={isEnglish ? 'Redo next action (Ctrl+Y or Ctrl+Shift+Z)' : 'Quay lại thao tác sau đó (Ctrl+Y hoặc Ctrl+Shift+Z)'}
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <RotateCw className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">{isEnglish ? 'Redo' : 'Tiếp tục'}</span>}
                </button>
                <button
                  type="button"
                  onClick={selectAll}
                  title={isEnglish ? 'Select all seats (Ctrl+A)' : 'Chọn tất cả ghế (Ctrl+A)'}
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <CheckSquare className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">{isEnglish ? 'Select All' : 'Chọn hết'}</span>}
                </button>
                <button
                  type="button"
                  onClick={copySelected}
                  title={isEnglish ? 'Copy (Ctrl+C)' : 'Sao chép (Ctrl+C)'}
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <Copy className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">{isEnglish ? 'Copy' : 'Sao chép'}</span>}
                </button>
                <button
                  type="button"
                  onClick={cutSelected}
                  title="Cắt (Ctrl+X)"
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <Scissors className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">Cắt</span>}
                </button>
                <button
                  type="button"
                  onClick={duplicateSelected}
                  title="Nhân bản (Ctrl+D)"
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <Plus className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">Nhân bản</span>}
                </button>
                <button
                  type="button"
                  onClick={pasteCopied}
                  title={isEnglish ? 'Paste (Ctrl+V)' : 'Dán (Ctrl+V)'}
                  className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${canShowQuickActionLabels ? 'px-2.5 sm:px-3 py-2' : 'p-1.5'
                    } ${isLightCanvas
                      ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-bold'
                      : 'text-subtle hover:bg-panel-soft hover:text-content'
                    }`}
                >
                  <ClipboardPaste className="size-4 shrink-0" />
                  {canShowQuickActionLabels && <span className="whitespace-nowrap">{isEnglish ? 'Paste' : 'Dán'}</span>}
                </button>
              </div>

              {/* Quick Paint zone selector */}
              {tool === 'PAINT' && zones.length > 0 && (
                <div className={`shrink-0 flex items-center transition-all duration-300 ${isToolbarExpanded ? 'gap-2 pl-2' : 'gap-1.5 pl-1'
                  }`}>
                  {canShowPaintText ? (
                    <span className={`text-xs sm:text-sm font-extrabold whitespace-nowrap ${isLightCanvas ? 'text-slate-800' : 'text-subtle'}`}>
                      {isEnglish ? 'Paint Zone:' : 'Tô khu vực:'}
                    </span>
                  ) : (
                    <Paintbrush className="size-3.5 text-subtle shrink-0" title={isEnglish ? 'Paint zone' : 'Tô màu khu vực'} />
                  )}
                  <div className={`flex items-center ${isToolbarExpanded ? 'gap-1.5' : 'gap-1'}`}>
                    {zones.map((z) => (
                      <button
                        key={z.localId}
                        type="button"
                        onClick={() => {
                          setActiveZoneId(z.localId)
                          if (selectedIds.size > 0) applyZoneToSelected(z.localId)
                        }}
                        title={isEnglish ? `Zone: ${z.name}` : `Khu vực: ${z.name}`}
                        className={`size-5 sm:size-6 rounded-full border-2 transition-transform shrink-0 cursor-pointer ${activeZoneId === z.localId
                          ? isLightCanvas ? 'scale-115 border-slate-900 shadow-md ring-2 ring-[#C99A47]' : 'scale-115 border-white shadow-md'
                          : isLightCanvas ? 'border-slate-400/50 shadow-xs opacity-90 hover:opacity-100 hover:scale-105' : 'border-transparent opacity-80 hover:opacity-100'
                          }`}
                        style={{ backgroundColor: z.color }}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Manual Expand / Collapse Toggle Button */}
              <div className={`shrink-0 flex items-center pl-1 border-l ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                <button
                  type="button"
                  onClick={() => setToolbarExpandedManual(!isToolbarExpanded)}
                  title={isToolbarExpanded ? (isEnglish ? 'Collapse toolbar (Shortcut: T)' : 'Thu gọn thanh công cụ (Phím tắt: T)') : (isEnglish ? 'Expand toolbar (Shortcut: T)' : 'Mở rộng dãn thanh công cụ (Phím tắt: T)')}
                  className="p-1.5 rounded-xl transition text-subtle hover:bg-panel-soft hover:text-[#C99A47] cursor-pointer"
                  aria-label={isToolbarExpanded ? (isEnglish ? 'Collapse toolbar' : 'Thu gọn thanh công cụ') : (isEnglish ? 'Expand toolbar' : 'Mở rộng thanh công cụ')}
                >
                  {isToolbarExpanded ? (
                    <ChevronLeft className="size-4 shrink-0 stroke-[2.5]" />
                  ) : (
                    <ChevronRight className="size-4 shrink-0 stroke-[2.5]" />
                  )}
                </button>
              </div>
            </div>

            {/* Contextual Selection Action Bar for Seats */}
            {selectedIds.size > 0 && (
              <div className={`pointer-events-auto h-11 sm:h-12 flex items-center rounded-2xl border shadow-2xl backdrop-blur-md transition-all duration-200 select-none shrink-0 ${isToolbarExpanded ? 'gap-1.5 sm:gap-2 p-1.5 sm:p-2 sm:px-2.5' : 'gap-1 p-1.5 sm:px-2'
                } ${isLightCanvas
                  ? 'border-slate-300 bg-white/95 text-slate-800 shadow-xl shadow-slate-900/10'
                  : 'border-border-soft/40 bg-surface/90 text-content'
                }`}>
                {/* Badge count */}
                <div className={`h-7 sm:h-8 flex items-center gap-1 px-2.5 rounded-xl text-xs font-bold shrink-0 ${isLightCanvas
                    ? 'bg-slate-100 text-slate-800 border border-slate-300'
                    : 'bg-panel-soft text-white border border-border-soft/40'
                  }`}>
                  <span className="font-extrabold">{selectedIds.size}</span>
                  <span className={`text-[11px] font-medium ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>
                    {isEnglish ? 'seats' : 'ghế'}
                  </span>
                </div>

                {/* Assign zone quick swatches */}
                {zones.length > 0 && (
                  <div className={`flex items-center gap-1 px-1.5 border-l shrink-0 ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                    <span className={`text-[10px] font-bold hidden sm:inline mr-0.5 ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>
                      {isEnglish ? 'Zone:' : 'Khu vực:'}
                    </span>
                    {zones.map((z) => (
                      <button
                        key={z.localId}
                        type="button"
                        onClick={() => applyZoneToSelected(z.localId)}
                        title={isEnglish ? `Assign selected seats to ${z.name}` : `Gán các ghế đã chọn vào ${z.name}`}
                        className="size-5 rounded-full border-2 border-white/80 shadow-xs hover:scale-125 transition-transform cursor-pointer shrink-0"
                        style={{ backgroundColor: z.color }}
                      />
                    ))}
                  </div>
                )}

                {/* Quick Seat Name Editing / Renumbering */}
                {selectedIds.size === 1 && (() => {
                  const singleSeat = seats.find((s) => selectedIds.has(s.localId))
                  if (!singleSeat) return null
                  const isLocked = isAppendOnly && existingSeatIds.has(String(singleSeat.localId))
                  return (
                    <div className={`flex items-center gap-1.5 px-2 border-l shrink-0 ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                      <span className={`text-[11px] font-bold hidden sm:inline ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>
                        {isEnglish ? 'Seat:' : 'Ghế:'}
                      </span>
                      <input
                        type="text"
                        value={singleSeat.rowLabel || ''}
                        onChange={(e) => updateSingleSeat(singleSeat.localId, { rowLabel: e.target.value.toUpperCase() })}
                        disabled={isLocked}
                        title={isEnglish ? 'Row / Prefix' : 'Hàng / Tiền tố'}
                        placeholder="Hàng"
                        className={`h-7 w-12 rounded-lg border px-1 text-center text-xs font-black uppercase outline-none focus:border-[#E6C17A] ${
                          isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-white'
                        } disabled:opacity-50`}
                      />
                      <input
                        type="text"
                        value={singleSeat.seatNumber || ''}
                        onChange={(e) => updateSingleSeat(singleSeat.localId, { seatNumber: e.target.value })}
                        disabled={isLocked}
                        title={isEnglish ? 'Seat Number' : 'Số ghế'}
                        placeholder="Số"
                        className={`h-7 w-14 rounded-lg border px-1 text-center text-xs font-black outline-none focus:border-[#E6C17A] ${
                          isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-white'
                        } disabled:opacity-50`}
                      />
                      <button
                        type="button"
                        onClick={() => setSingleSeatModalSeat(singleSeat)}
                        disabled={isLocked}
                        title={isEnglish ? 'Edit seat name in detail' : 'Chỉnh sửa chi tiết tên ghế'}
                        className={`size-7 flex items-center justify-center rounded-lg transition cursor-pointer ${
                          isLightCanvas ? 'text-slate-700 hover:bg-slate-100' : 'text-subtle hover:bg-panel-soft hover:text-white'
                        } disabled:opacity-40`}
                      >
                        <Pencil className="size-3.5" />
                      </button>
                    </div>
                  )
                })()}

                {selectedIds.size > 1 && (
                  <div className={`flex items-center gap-1.5 px-2 border-l shrink-0 ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                    <button
                      type="button"
                      onClick={() => setIsBatchRenameOpen(true)}
                      className="h-7 sm:h-8 flex items-center gap-1.5 px-2.5 rounded-xl bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] text-xs font-black hover:opacity-95 shadow-md shadow-[#C99A47]/20 transition cursor-pointer"
                      title={isEnglish ? 'Batch rename & renumber selected seats' : 'Đổi tên & Đánh số hàng loạt cho các ghế đang chọn'}
                    >
                      <ListOrdered className="size-4 shrink-0" />
                      <span className="whitespace-nowrap">{isEnglish ? 'Rename / Renumber' : 'Đổi tên & Đánh số'}</span>
                    </button>
                  </div>
                )}

                {/* Alignment & Grid Tools */}
                <div className={`flex items-center gap-1 border-l px-1.5 shrink-0 ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                  <button
                    type="button"
                    onClick={() => {
                      alignSelectedHorizontal()
                      setActiveSeatAction('ALIGN_H')
                    }}
                    className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeSeatAction === 'ALIGN_H'
                        ? 'h-7 sm:h-8 px-2.5 bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                        : `size-7 sm:size-8 justify-center ${isLightCanvas
                          ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                          : 'text-subtle hover:bg-panel-soft hover:text-white'
                        }`
                      }`}
                    title={isEnglish ? 'Align horizontally' : 'Căn ngang'}
                  >
                    <AlignCenterHorizontal className="size-4 shrink-0" />
                    {activeSeatAction === 'ALIGN_H' && (
                      <span className="whitespace-nowrap">{isEnglish ? 'Align Horiz' : 'Căn ngang'}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      alignSelectedVertical()
                      setActiveSeatAction('ALIGN_V')
                    }}
                    className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeSeatAction === 'ALIGN_V'
                        ? 'h-7 sm:h-8 px-2.5 bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                        : `size-7 sm:size-8 justify-center ${isLightCanvas
                          ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                          : 'text-subtle hover:bg-panel-soft hover:text-white'
                        }`
                      }`}
                    title={isEnglish ? 'Align vertically' : 'Căn dọc'}
                  >
                    <AlignCenterVertical className="size-4 shrink-0" />
                    {activeSeatAction === 'ALIGN_V' && (
                      <span className="whitespace-nowrap">{isEnglish ? 'Align Vert' : 'Căn dọc'}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      snapSelectedToGrid()
                      setActiveSeatAction('SNAP_GRID')
                    }}
                    className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeSeatAction === 'SNAP_GRID'
                        ? 'h-7 sm:h-8 px-2.5 bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                        : `size-7 sm:size-8 justify-center ${isLightCanvas
                          ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                          : 'text-subtle hover:bg-panel-soft hover:text-white'
                        }`
                      }`}
                    title={isEnglish ? 'Snap to grid' : 'Hít lưới'}
                  >
                    <Grid className="size-4 shrink-0" />
                    {activeSeatAction === 'SNAP_GRID' && (
                      <span className="whitespace-nowrap">{isEnglish ? 'Snap Grid' : 'Hít lưới'}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      autoAlignSelected()
                      setActiveSeatAction('AUTO_ALIGN')
                    }}
                    className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeSeatAction === 'AUTO_ALIGN'
                        ? 'h-7 sm:h-8 px-2.5 bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 font-black'
                        : `size-7 sm:size-8 justify-center ${isLightCanvas
                          ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                          : 'text-subtle hover:bg-panel-soft hover:text-white'
                        }`
                      }`}
                    title={isEnglish ? 'Auto align' : 'Tự động căn hàng'}
                  >
                    <Sparkles className="size-4 shrink-0" />
                    {activeSeatAction === 'AUTO_ALIGN' && (
                      <span className="whitespace-nowrap">{isEnglish ? 'Auto Align' : 'Tự căn hàng'}</span>
                    )}
                  </button>
                </div>

                {/* Seat State Actions (Vô hiệu, Xóa, Bỏ chọn - đã bỏ Nhân bản và Cắt trùng lặp) */}
                <div className={`flex items-center gap-1 border-l px-1.5 shrink-0 ${isLightCanvas ? 'border-slate-300' : 'border-border-soft/30'}`}>
                  {(() => {
                    const isAllSelectedDisabled =
                      selectedIds.size > 0 &&
                      Array.from(selectedIds).every((id) => seats.find((s) => s.localId === id)?.isDisabled)
                    return (
                      <button
                        type="button"
                        onClick={disableSelected}
                        className={`shrink-0 flex items-center gap-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${isAllSelectedDisabled
                            ? 'h-7 sm:h-8 px-2.5 bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50 shadow-md font-black'
                            : `size-7 sm:size-8 justify-center ${isLightCanvas
                              ? 'text-slate-700 hover:bg-amber-100 hover:text-amber-700'
                              : 'text-subtle hover:bg-warning/20 hover:text-amber-400'
                            }`
                          }`}
                        title={isEnglish ? 'Disable / Enable seats' : 'Vô hiệu hóa / Bật lại ghế'}
                      >
                        <Ban className="size-4 shrink-0" />
                        {isAllSelectedDisabled && (
                          <span className="whitespace-nowrap">{isEnglish ? 'Disabled' : 'Vô hiệu'}</span>
                        )}
                      </button>
                    )
                  })()}
                  <button
                    type="button"
                    onClick={deleteSelected}
                    className={`size-7 sm:size-8 flex items-center justify-center rounded-xl transition cursor-pointer shrink-0 ${isLightCanvas
                        ? 'text-slate-700 hover:bg-red-100 hover:text-red-700 hover:scale-105 active:scale-95'
                        : 'text-subtle hover:bg-error/20 hover:text-error hover:scale-105 active:scale-95'
                      }`}
                    title={isEnglish ? 'Delete seats (Backspace/Delete)' : 'Xóa ghế (Backspace/Delete)'}
                  >
                    <Trash2 className="size-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedIds(new Set())
                      setActiveSeatAction(null)
                    }}
                    className={`size-7 sm:size-8 flex items-center justify-center rounded-xl transition cursor-pointer shrink-0 ${isLightCanvas
                        ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 hover:scale-105 active:scale-95'
                        : 'text-subtle hover:bg-panel-soft hover:text-white hover:scale-105 active:scale-95'
                      }`}
                    title={isEnglish ? 'Deselect all (Esc)' : 'Bỏ chọn tất cả (Esc)'}
                  >
                    <X className="size-4" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quick Edit Popup Inspector on Selection */}
          {selectedShapeId && (() => {
            if (selectedShapeId === 'STAGE') {
              return (
                <div
                  ref={shapeInspectorRef}
                  onMouseDown={makeDraggable(setShapeInspectorPos, shapeInspectorRef)}
                  style={shapeInspectorPos ? { left: `${shapeInspectorPos.x}px`, top: `${shapeInspectorPos.y}px`, right: 'auto', bottom: 'auto' } : undefined}
                  className={`absolute ${shapeInspectorPos ? '' : 'top-4 right-4'} z-20 flex items-center gap-2 rounded-2xl border px-2.5 py-1.5 shadow-2xl backdrop-blur-md select-none cursor-grab active:cursor-grabbing ${isLightCanvas
                      ? 'border-primary/50 bg-white/95 text-slate-800 shadow-slate-900/15'
                      : 'border-primary/40 bg-surface/95 text-content'
                    }`}
                >
                  <div
                    className="flex items-center text-subtle hover:text-content cursor-grab active:cursor-grabbing pr-0.5 select-none"
                    title={isEnglish ? 'Drag to move panel (Double-click to reset)' : 'Kéo để di chuyển khung (Nhấp đúp để về mặc định)'}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setShapeInspectorPos(null)
                    }}
                  >
                    <GripVertical className="size-4" />
                  </div>
                  <div className="flex items-center gap-2 cursor-default">
                    <input
                      type="text"
                      value={stageConfig.label}
                      onChange={(e) => setStageConfig((c) => ({ ...c, label: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                      }}
                      placeholder={isEnglish ? 'Enter stage name...' : 'Nhập tên sân khấu...'}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-bold outline-none focus:border-primary w-48 shadow-inner ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                        }`}
                    />
                    <input
                      type="color"
                      value={stageConfig.color || '#3B82F6'}
                      onChange={(e) => setStageConfig((c) => ({ ...c, color: e.target.value }))}
                      className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                      title={isEnglish ? 'Change stage color' : 'Đổi màu sân khấu'}
                    />
                    <select
                      value={stageConfig.shape || 'RECTANGLE'}
                      onChange={(e) => setStageConfig((c) => ({ ...c, shape: e.target.value }))}
                      className={`rounded-xl border px-2 py-1.5 text-xs font-bold outline-none focus:border-primary ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                        }`}
                    >
                      {stageShapes.map((s) => (
                        <option key={s.id} value={s.id}>{s.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={duplicateSelected}
                      className={`p-1.5 rounded-lg border transition cursor-pointer ${isLightCanvas ? 'border-[#C99A47]/40 bg-[#C99A47]/10 text-slate-800 hover:bg-[#C99A47]/20' : 'border-[#C99A47]/30 bg-[#C99A47]/10 text-[#E6C17A] hover:bg-[#C99A47]/20'
                        }`}
                      title="Tạo sân khấu phụ (Ctrl+D)"
                    >
                      <Plus className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        saveHistory()
                        setStageConfig((c) => ({ ...c, position: 'HIDDEN' }))
                        setSelectedShapeId(null)
                        toast.success('Đã ẩn/xóa sân khấu (Delete/Backspace)')
                      }}
                      className="text-error hover:bg-error/10 p-1.5 rounded-lg transition cursor-pointer"
                      title="Ẩn / Xóa sân khấu (Backspace/Delete)"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                    <button type="button" onClick={() => setSelectedShapeId(null)} className={`text-xs font-bold px-1.5 py-1 ${isLightCanvas ? 'text-slate-500 hover:text-slate-900' : 'text-muted hover:text-content'}`}>✕</button>
                  </div>
                </div>
              )
            }

            const standingItem = standingAreas.find((a) => String(a.id) === String(selectedShapeId))
            if (standingItem) {
              return (
                <div
                  ref={shapeInspectorRef}
                  onMouseDown={makeDraggable(setShapeInspectorPos, shapeInspectorRef)}
                  style={shapeInspectorPos ? { left: `${shapeInspectorPos.x}px`, top: `${shapeInspectorPos.y}px`, right: 'auto', bottom: 'auto' } : undefined}
                  className={`absolute ${shapeInspectorPos ? '' : 'top-4 right-4'} z-20 flex flex-col gap-1.5 rounded-2xl border px-2.5 py-1.5 shadow-2xl backdrop-blur-md select-none cursor-grab active:cursor-grabbing ${isLightCanvas
                      ? 'border-tertiary/50 bg-white/95 text-slate-800 shadow-slate-900/15'
                      : 'border-tertiary/40 bg-surface/95 text-content'
                    }`}
                >
                  <div className="flex items-center gap-2 cursor-default">
                    <div
                      className="flex items-center text-subtle hover:text-content cursor-grab active:cursor-grabbing pr-0.5 select-none"
                      title={isEnglish ? "Drag to move panel (Double click to reset position)" : "Kéo để di chuyển khung (Nhấp đúp để về mặc định)"}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        setShapeInspectorPos(null)
                      }}
                    >
                      <GripVertical className="size-4" />
                    </div>
                    <input
                      type="text"
                      value={isEnglish ? (translatePhrase(standingItem.name, 'en') || standingItem.name) : standingItem.name}
                      onChange={(e) => setStandingAreas((prev) => prev.map((a) => (String(a.id) === String(standingItem.id) ? { ...a, name: e.target.value } : a)))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                      }}
                      placeholder={isEnglish ? "Standing area name..." : "Tên vùng đứng..."}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-bold outline-none focus:border-tertiary w-36 shadow-inner ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                        }`}
                    />
                    <label className={`text-xs font-bold flex items-center gap-1.5 ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>
                      {isEnglish ? 'Capacity:' : 'Sức chứa:'}
                      <input
                        type="number"
                        min={1}
                        value={standingItem.capacity}
                        onChange={(e) => setStandingAreas((prev) => prev.map((a) => (String(a.id) === String(standingItem.id) ? { ...a, capacity: Number(e.target.value) } : a)))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                        }}
                        className={`w-16 rounded-xl border px-2.5 py-1 text-xs font-bold outline-none focus:border-tertiary ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                          }`}
                      />
                    </label>
                    <input
                      type="color"
                      value={standingItem.color || '#EF4444'}
                      onChange={(e) => setStandingAreas((prev) => prev.map((a) => (String(a.id) === String(standingItem.id) ? { ...a, color: e.target.value } : a)))}
                      className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                      title={isEnglish ? "Representative color" : "Màu đại diện"}
                    />
                    <select
                      value={standingItem.shape || 'RECTANGLE'}
                      onChange={(e) => {
                        saveHistory()
                        const newShape = e.target.value
                        setStandingAreas((prev) =>
                          prev.map((a) =>
                            String(a.id) === String(standingItem.id)
                              ? {
                                ...a,
                                shape: newShape,
                                trianglePoints:
                                  newShape === 'TRIANGLE'
                                    ? a.trianglePoints || [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
                                    : a.trianglePoints,
                              }
                              : a,
                          ),
                        )
                      }}
                      className={`rounded-xl border px-2.5 py-1.5 text-xs font-bold outline-none focus:border-primary ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                        }`}
                      title={isEnglish ? "Block shape" : "Hình dạng khối"}
                    >
                      <option value="RECTANGLE">{isEnglish ? 'Rectangle' : 'Chữ nhật'}</option>
                      <option value="TRIANGLE">{isEnglish ? 'Triangle' : 'Tam giác'}</option>
                      <option value="CIRCLE">{isEnglish ? 'Circle' : 'Hình tròn'}</option>
                      <option value="DIAMOND">{isEnglish ? 'Diamond' : 'Hình thoi'}</option>
                    </select>
                    <button
                      type="button"
                      onClick={duplicateSelected}
                      className={`p-1.5 rounded-lg border transition cursor-pointer ${isLightCanvas ? 'border-[#C99A47]/40 bg-[#C99A47]/10 text-slate-800 hover:bg-[#C99A47]/20' : 'border-[#C99A47]/30 bg-[#C99A47]/10 text-[#E6C17A] hover:bg-[#C99A47]/20'
                        }`}
                      title="Nhân bản khối này (Ctrl+D)"
                    >
                      <Plus className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteStandingArea(standingItem.id)}
                      className="text-error hover:bg-error/10 p-1.5 rounded-lg transition cursor-pointer"
                      title={isEnglish ? "Delete standing area (Backspace/Delete)" : "Xóa vùng đứng (Backspace/Delete)"}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedShapeId(null)}
                      className={`text-xs font-bold px-1.5 py-1 ${isLightCanvas ? 'text-slate-500 hover:text-slate-900' : 'text-muted hover:text-content'}`}
                    >
                      ✕
                    </button>
                  </div>
                  {standingItem.shape === 'TRIANGLE' && (
                    <div className="flex items-center gap-1.5 pt-1 border-t border-border-soft/20 text-[11px]">
                      <span className={`text-[10px] font-bold ${isLightCanvas ? 'text-slate-600' : 'text-subtle'}`}>
                        {isEnglish ? 'Preset:' : 'Mẫu tam giác:'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          saveHistory()
                          setStandingAreas((prev) =>
                            prev.map((a) =>
                              String(a.id) === String(standingItem.id)
                                ? { ...a, trianglePoints: [{ x: 0.5, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }
                                : a,
                            ),
                          )
                        }}
                        className="px-2 py-0.5 rounded-lg bg-panel-soft hover:bg-tertiary/20 font-bold border border-border-soft/40 transition"
                        title={isEnglish ? "Isosceles triangle" : "Tam giác cân"}
                      >
                        {isEnglish ? 'Isosceles' : 'Cân'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          saveHistory()
                          setStandingAreas((prev) =>
                            prev.map((a) =>
                              String(a.id) === String(standingItem.id)
                                ? { ...a, trianglePoints: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }
                                : a,
                            ),
                          )
                        }}
                        className="px-2 py-0.5 rounded-lg bg-panel-soft hover:bg-tertiary/20 font-bold border border-border-soft/40 transition"
                        title={isEnglish ? "Right triangle (left)" : "Tam giác vuông góc trái"}
                      >
                        {isEnglish ? 'Left Right' : 'Vuông trái'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          saveHistory()
                          setStandingAreas((prev) =>
                            prev.map((a) =>
                              String(a.id) === String(standingItem.id)
                                ? { ...a, trianglePoints: [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }
                                : a,
                            ),
                          )
                        }}
                        className="px-2 py-0.5 rounded-lg bg-panel-soft hover:bg-tertiary/20 font-bold border border-border-soft/40 transition"
                        title={isEnglish ? "Right triangle (right)" : "Tam giác vuông góc phải"}
                      >
                        {isEnglish ? 'Right Right' : 'Vuông phải'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          saveHistory()
                          const cur = getTrianglePoints(standingItem)
                          setStandingAreas((prev) =>
                            prev.map((a) =>
                              String(a.id) === String(standingItem.id)
                                ? {
                                  ...a,
                                  trianglePoints: cur.map((p) => ({ x: p.x, y: 1 - p.y })),
                                }
                                : a,
                            ),
                          )
                        }}
                        className="px-2 py-0.5 rounded-lg bg-panel-soft hover:bg-tertiary/20 font-bold border border-border-soft/40 transition"
                        title={isEnglish ? "Flip triangle vertically" : "Lật ngược tam giác theo chiều dọc"}
                      >
                        {isEnglish ? 'Flip Vert' : 'Lật dọc'}
                      </button>
                    </div>
                  )}
                </div>
              )
            }

            const auxItem = auxElements.find((a) => String(a.id) === String(selectedShapeId))
            if (auxItem) {
              return (
                <div
                  ref={shapeInspectorRef}
                  onMouseDown={makeDraggable(setShapeInspectorPos, shapeInspectorRef)}
                  style={shapeInspectorPos ? { left: `${shapeInspectorPos.x}px`, top: `${shapeInspectorPos.y}px`, right: 'auto', bottom: 'auto' } : undefined}
                  className={`absolute ${shapeInspectorPos ? '' : 'top-4 right-4'} z-20 flex items-center gap-2.5 rounded-2xl border p-3 shadow-2xl backdrop-blur-md select-none cursor-grab active:cursor-grabbing ${isLightCanvas
                      ? 'border-slate-300 bg-white/95 text-slate-800 shadow-slate-900/15'
                      : 'border-border-soft/40 bg-surface/95 text-content'
                    }`}
                >
                  <div
                    className="flex items-center text-subtle hover:text-content cursor-grab active:cursor-grabbing pr-0.5 select-none"
                    title={isEnglish ? "Drag to move panel (Double click to reset position)" : "Kéo để di chuyển khung (Nhấp đúp để về mặc định)"}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setShapeInspectorPos(null)
                    }}
                  >
                    <GripVertical className="size-4" />
                  </div>
                  <div className="flex flex-col gap-1 cursor-default">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${isLightCanvas ? 'text-slate-800' : 'text-white'}`}>
                      {isEnglish
                        ? `Edit ${auxItem.type === 'SCREEN' ? 'LED Screen' : auxItem.type === 'AUX_STAGE' ? 'Aux Stage' : auxItem.type === 'FOH' ? 'FOH Tech' : auxItem.type === 'ENTRANCE' ? 'Entrance' : 'Auxiliary Object'}`
                        : `Chỉnh sửa ${auxItem.type === 'SCREEN' ? 'Màn hình LED' : auxItem.type === 'AUX_STAGE' ? 'Sân khấu phụ' : auxItem.type === 'FOH' ? 'FOH Kỹ thuật' : auxItem.type === 'ENTRANCE' ? 'Cổng vào' : 'Vật thể phụ'}`}
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={isEnglish ? (translatePhrase(auxItem.label, 'en') || auxItem.label) : auxItem.label}
                        onChange={(e) => setAuxElements((prev) => prev.map((a) => (String(a.id) === String(auxItem.id) ? { ...a, label: e.target.value } : a)))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                        }}
                        placeholder={isEnglish ? "Object name..." : "Tên vật thể..."}
                        className={`rounded-xl border px-3 py-1.5 text-xs font-bold outline-none focus:border-primary w-48 shadow-inner ${isLightCanvas ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-border-soft/40 bg-panel-soft text-content'
                          }`}
                      />
                      <button
                        type="button"
                        onClick={duplicateSelected}
                        className={`p-1.5 rounded-lg border transition cursor-pointer ${isLightCanvas ? 'border-[#C99A47]/40 bg-[#C99A47]/10 text-slate-800 hover:bg-[#C99A47]/20' : 'border-[#C99A47]/30 bg-[#C99A47]/10 text-[#E6C17A] hover:bg-[#C99A47]/20'
                          }`}
                        title={isEnglish ? "Duplicate this object (Ctrl+D)" : "Nhân bản vật thể này (Ctrl+D)"}
                      >
                        <Plus className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteAuxElement(auxItem.id)}
                        className="text-error hover:bg-error/10 p-1.5 rounded-lg transition cursor-pointer"
                        title={isEnglish ? "Delete object (Backspace/Delete)" : "Xóa vật thể (Backspace/Delete)"}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                      <button type="button" onClick={() => setSelectedShapeId(null)} className={`text-xs font-bold px-1.5 py-1 ${isLightCanvas ? 'text-slate-500 hover:text-slate-900' : 'text-muted hover:text-content'}`}>✕</button>
                    </div>
                  </div>
                </div>
              )
            }

            return null
          })()}

          {/* Floating Zoom Controls */}
          <div className={`absolute bottom-4 left-4 z-10 flex items-center gap-1 rounded-2xl border p-1.5 shadow-2xl backdrop-blur-md transition-colors ${isLightCanvas
              ? 'border-slate-300 bg-white/95 text-slate-800 shadow-xl shadow-slate-900/10'
              : 'border-border-soft/40 bg-surface/90 text-content'
            }`}>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, z + 0.15))}
              className={`rounded-xl p-2 transition font-bold ${isLightCanvas ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950' : 'text-subtle hover:bg-panel-soft hover:text-content'}`}
              title={isEnglish ? "Zoom in" : "Phóng to"}
            >
              <ZoomIn className="size-4" />
            </button>
            <span className={`px-2 text-xs font-black ${isLightCanvas ? 'text-slate-900' : 'text-content'}`}>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, z - 0.15))}
              className={`rounded-xl p-2 transition font-bold ${isLightCanvas ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950' : 'text-subtle hover:bg-panel-soft hover:text-content'}`}
              title={isEnglish ? "Zoom out" : "Thu nhỏ"}
            >
              <ZoomOut className="size-4" />
            </button>
            <div className={`h-4 w-px mx-1 ${isLightCanvas ? 'bg-slate-300' : 'bg-border-soft/30'}`} />
            <button
              type="button"
              onClick={() => { setZoom(1); setPan({ x: 40, y: 80 }); }}
              className={`rounded-xl px-2.5 py-1 text-xs font-bold transition ${isLightCanvas ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950' : 'text-subtle hover:bg-panel-soft hover:text-content'}`}
            >
              100%
            </button>
          </div>

          {/* SVG Canvas */}
          <div
            className="relative flex-1 overflow-hidden"
            style={{
              backgroundColor: canvasBg,
              backgroundImage: isLightCanvas
                ? 'radial-gradient(circle, rgba(15, 23, 42, 0.18) 1.2px, transparent 1.2px)'
                : 'radial-gradient(circle, rgba(255,255,255,0.1) 1px, transparent 1px)',
              backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
            }}
            onWheel={handleWheel}
          >
            {!selectedShapeId && selectedIds.size === 0 && (
              <div className={`pointer-events-none absolute bottom-4 right-4 flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-medium shadow-lg backdrop-blur transition-colors ${isLightCanvas
                  ? 'border-slate-300/80 bg-white/95 text-slate-700 shadow-slate-900/10'
                  : 'border-border-soft/30 bg-surface/90 text-subtle'
                }`}>
                <Hand className="size-3.5 text-tertiary" />
                {isEnglish ? (
                  <>Click block to edit name directly · Hold <b>Alt</b> + drag mouse to move</>
                ) : (
                  <>Click khối để sửa tên trực tiếp · Giữ <b>Alt</b> + kéo chuột để di chuyển</>
                )}
              </div>
            )}

            {seats.length === 0 && standingAreas.length === 0 && stageConfig.position === 'HIDDEN' && auxElements.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center select-none z-0">
                <div className={`p-5 rounded-3xl border shadow-xl backdrop-blur-md max-w-md space-y-2.5 transition-colors ${isLightCanvas
                    ? 'border-slate-300/80 bg-white/80 text-slate-700 shadow-slate-900/5'
                    : 'border-border-soft/40 bg-surface/80 text-subtle'
                  }`}>
                  <div className="flex items-center justify-center gap-2 text-sm font-bold text-[#E6C17A]">
                    <Sparkles className="size-5 text-[#C99A47]" />
                    <span>Sơ đồ trống (Bản vẽ mới)</span>
                  </div>
                  <p className="text-xs leading-relaxed">
                    Bắt đầu bằng cách thêm <b>Sân khấu</b>, vẽ <b>Khối & Vùng đứng</b>, hoặc tạo <b>Cụm ghế</b> ở thanh công cụ bên trái.
                  </p>
                </div>
              </div>
            )}

            <svg
              ref={svgRef}
              width="100%"
              height="100%"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              style={{ cursor: cursorStyle }}
            >
              <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
                {/* Stage */}
                {(() => {
                  if (stageConfig.position === 'HIDDEN') return null
                  let x = 0, y = 0, w = 900, h = 52
                  if (stageConfig.position === 'CUSTOM') {
                    x = stageConfig.x
                    y = stageConfig.y
                    w = stageConfig.w
                    h = stageConfig.h
                  } else if (stageConfig.position === 'BOTTOM') {
                    y = 548
                  } else if (stageConfig.position === 'LEFT') {
                    w = 52
                    h = 600
                  } else if (stageConfig.position === 'RIGHT') {
                    x = 848
                    w = 52
                    h = 600
                  }

                  const isSelected = selectedShapeId === 'STAGE'
                  const isStageHighlighted = selectedShapeIds.has('STAGE')

                  return (
                    <g
                      key="stage-group"
                      onMouseDown={handleStageMouseDown}
                      onDoubleClick={handleStageDoubleClick}
                      style={{ cursor: tool === 'SELECT' ? 'move' : 'default' }}
                      transform={stageConfig.rotation ? `rotate(${stageConfig.rotation}, ${x + w / 2}, ${y + h / 2})` : undefined}
                    >
                      {renderStageShapeBody(x, y, w, h, stageConfig.shape, stageConfig.color, stageConfig.label, stageConfig.position, isLightCanvas)}

                      {isStageHighlighted && !isSelected && (
                        <rect x={x} y={y} width={w} height={h} rx={12} fill="none" stroke="#3B82F6" strokeWidth={2} strokeDasharray="4 4" pointerEvents="none" />
                      )}

                      {isSelected && (
                        <>
                          <line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y - 30} stroke="#3B82F6" strokeWidth={2} />
                          <circle
                            cx={x + w / 2} cy={y - 30} r={6} fill="white" stroke="#3B82F6" strokeWidth={2}
                            style={{ cursor: 'pointer' }}
                            onMouseDown={(e) => {
                              e.stopPropagation()
                              setDraggingHandle({ type: 'ROTATE', elementId: 'STAGE', cx: x + w / 2, cy: y + h / 2, startRot: stageConfig.rotation || 0, startPt: toSVGPoint(e) })
                            }}
                          />
                          <circle
                            cx={x + w} cy={y + h} r={6} fill="white" stroke="#3B82F6" strokeWidth={2}
                            style={{ cursor: 'nwse-resize' }}
                            onMouseDown={(e) => {
                              e.stopPropagation()
                              setDraggingHandle({ type: 'RESIZE', elementId: 'STAGE', startW: w, startH: h, startPt: toSVGPoint(e), cx: x + w / 2, cy: y + h / 2, rotation: stageConfig.rotation || 0 })
                            }}
                          />
                          <rect x={x} y={y} width={w} height={h} rx={12} fill="none" stroke="#3B82F6" strokeWidth={2} strokeDasharray="4 4" pointerEvents="none" />
                        </>
                      )}
                    </g>
                  )
                })()}

                {/* Standing Areas (Vùng đứng không ghế & Khối hình) */}
                {standingAreas.map((area) => {
                  const isSelected = String(selectedShapeId) === String(area.id)
                  const isAreaHighlighted = selectedShapeIds.has(String(area.id))
                  const { id, name, capacity, color, x, y, w, h, rotation, shape = 'RECTANGLE' } = area
                  const fillColor = color || '#EF4444'

                  const isTriangle = shape === 'TRIANGLE'
                  const tPts = isTriangle ? getTrianglePoints(area) : null
                  const p0 = isTriangle ? { x: x + w * tPts[0].x, y: y + h * tPts[0].y } : null
                  const p1 = isTriangle ? { x: x + w * tPts[1].x, y: y + h * tPts[1].y } : null
                  const p2 = isTriangle ? { x: x + w * tPts[2].x, y: y + h * tPts[2].y } : null
                  const centroid = isTriangle ? {
                    x: (p0.x + p1.x + p2.x) / 3,
                    y: (p0.y + p1.y + p2.y) / 3,
                  } : { x: x + w / 2, y: y + h / 2 }

                  const m01 = isTriangle ? { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 } : null
                  const m12 = isTriangle ? { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 } : null
                  const m20 = isTriangle ? { x: (p2.x + p0.x) / 2, y: (p2.y + p0.y) / 2 } : null

                  return (
                    <g
                      key={id}
                      transform={rotation ? `rotate(${rotation}, ${x + w / 2}, ${y + h / 2})` : undefined}
                      onMouseDown={(e) => handleStandingMouseDown(e, area)}
                      onDoubleClick={(e) => handleStandingDoubleClick(e, area)}
                      style={{ cursor: tool === 'SELECT' ? 'move' : 'default' }}
                    >
                      {isTriangle ? (
                        <polygon
                          points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
                          fill={fillColor}
                          fillOpacity={0.25}
                          stroke={fillColor}
                          strokeWidth={2}
                          strokeDasharray="6 4"
                        />
                      ) : shape === 'CIRCLE' ? (
                        <ellipse
                          cx={x + w / 2}
                          cy={y + h / 2}
                          rx={w / 2}
                          ry={h / 2}
                          fill={fillColor}
                          fillOpacity={0.25}
                          stroke={fillColor}
                          strokeWidth={2}
                          strokeDasharray="6 4"
                        />
                      ) : shape === 'DIAMOND' ? (
                        <polygon
                          points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`}
                          fill={fillColor}
                          fillOpacity={0.25}
                          stroke={fillColor}
                          strokeWidth={2}
                          strokeDasharray="6 4"
                        />
                      ) : (
                        <rect
                          x={x}
                          y={y}
                          width={w}
                          height={h}
                          rx={12}
                          fill={fillColor}
                          fillOpacity={0.25}
                          stroke={fillColor}
                          strokeWidth={2}
                          strokeDasharray="6 4"
                        />
                      )}
                      {/* Responsive text rendering so text never overflows the box */}
                      {(() => {
                        const rawName = isEnglish ? (translatePhrase(name, 'en') || name) : name
                        const title = rawName || (isEnglish ? 'Standing Area' : 'Vùng đứng')
                        const capText = isEnglish ? `Capacity: ${capacity || 0} people` : `Sức chứa: ${capacity || 0} người`
                        return renderStandingAreaLabel({
                          x,
                          y,
                          w,
                          h,
                          shape,
                          centroid,
                          title,
                          capText,
                          isLight: isLightCanvas,
                        })
                      })()}

                      {isAreaHighlighted && !isSelected && (
                        isTriangle ? (
                          <polygon
                            points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
                            fill="none"
                            stroke="#3B82F6"
                            strokeWidth={2}
                            strokeDasharray="4 4"
                            pointerEvents="none"
                          />
                        ) : (
                          <rect
                            x={x}
                            y={y}
                            width={w}
                            height={h}
                            rx={12}
                            fill="none"
                            stroke="#3B82F6"
                            strokeWidth={2}
                            strokeDasharray="4 4"
                            pointerEvents="none"
                          />
                        )
                      )}

                      {isSelected && (
                        <>
                          <line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y - 30} stroke="#3B82F6" strokeWidth={2} />
                          <circle
                            cx={x + w / 2}
                            cy={y - 30}
                            r={6}
                            fill="white"
                            stroke="#3B82F6"
                            strokeWidth={2}
                            style={{ cursor: 'pointer' }}
                            title={isEnglish ? "Rotate shape" : "Xoay hình"}
                            onMouseDown={(e) => {
                              e.stopPropagation()
                              setDraggingHandle({
                                type: 'ROTATE',
                                elementId: id,
                                cx: x + w / 2,
                                cy: y + h / 2,
                                startRot: rotation || 0,
                                startPt: toSVGPoint(e),
                              })
                            }}
                          />

                          {isTriangle ? (
                            <>
                              {/* Dashed triangle outline */}
                              <polygon
                                points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
                                fill="none"
                                stroke="#3B82F6"
                                strokeWidth={2}
                                strokeDasharray="4 4"
                                pointerEvents="none"
                              />

                              {/* 3 Edge Drag Handles at midpoints (Kéo cạnh) */}
                              {[
                                { idx: 0, pt: m01, label: isEnglish ? 'Right edge' : 'Cạnh phải' },
                                { idx: 1, pt: m12, label: isEnglish ? 'Bottom edge' : 'Cạnh đáy' },
                                { idx: 2, pt: m20, label: isEnglish ? 'Left edge' : 'Cạnh trái' },
                              ].map((edge) => (
                                <g key={`edge-${edge.idx}`}>
                                  <rect
                                    x={edge.pt.x - 7}
                                    y={edge.pt.y - 7}
                                    width={14}
                                    height={14}
                                    rx={3}
                                    fill="#F59E0B"
                                    stroke="#FFFFFF"
                                    strokeWidth={2}
                                    style={{ cursor: 'move' }}
                                    onMouseDown={(e) => {
                                      e.stopPropagation()
                                      saveHistory()
                                      setDraggingHandle({
                                        type: 'TRIANGLE_EDGE',
                                        elementId: id,
                                        edgeIndex: edge.idx,
                                        startPoints: tPts,
                                        startPt: toSVGPoint(e),
                                        areaX: x,
                                        areaY: y,
                                        areaW: w,
                                        areaH: h,
                                        rotation: rotation || 0,
                                      })
                                    }}
                                  >
                                    <title>{isEnglish ? `Drag to adjust ${edge.label}` : `Kéo để chỉnh ${edge.label}`}</title>
                                  </rect>
                                </g>
                              ))}

                              {/* 3 Vertex Drag Handles (Kéo đỉnh) */}
                              {[
                                { idx: 0, pt: p0, label: isEnglish ? 'Top vertex' : 'Đỉnh trên' },
                                { idx: 1, pt: p1, label: isEnglish ? 'Bottom-right vertex' : 'Đỉnh dưới phải' },
                                { idx: 2, pt: p2, label: isEnglish ? 'Bottom-left vertex' : 'Đỉnh dưới trái' },
                              ].map((vertex) => (
                                <circle
                                  key={`vertex-${vertex.idx}`}
                                  cx={vertex.pt.x}
                                  cy={vertex.pt.y}
                                  r={7}
                                  fill="#FFFFFF"
                                  stroke="#2563EB"
                                  strokeWidth={2.5}
                                  style={{ cursor: 'crosshair' }}
                                  onMouseDown={(e) => {
                                    e.stopPropagation()
                                    saveHistory()
                                    setDraggingHandle({
                                      type: 'TRIANGLE_VERTEX',
                                      elementId: id,
                                      vertexIndex: vertex.idx,
                                      startPoints: tPts,
                                      startPt: toSVGPoint(e),
                                      areaX: x,
                                      areaY: y,
                                      areaW: w,
                                      areaH: h,
                                      rotation: rotation || 0,
                                    })
                                  }}
                                >
                                  <title>{isEnglish ? `Drag to adjust ${vertex.label}` : `Kéo để chỉnh ${vertex.label}`}</title>
                                </circle>
                              ))}

                              {/* Bounding Corner Resize Handle (Bottom-Right) */}
                              <circle
                                cx={x + w}
                                cy={y + h}
                                r={6}
                                fill="white"
                                stroke="#3B82F6"
                                strokeWidth={2}
                                style={{ cursor: 'nwse-resize' }}
                                title={isEnglish ? "Drag to resize W x H" : "Kéo dãn kích thước W x H"}
                                onMouseDown={(e) => {
                                  e.stopPropagation()
                                  saveHistory()
                                  setDraggingHandle({
                                    type: 'RESIZE',
                                    elementId: id,
                                    startW: w,
                                    startH: h,
                                    startPt: toSVGPoint(e),
                                    cx: x + w / 2,
                                    cy: y + h / 2,
                                    rotation: rotation || 0,
                                  })
                                }}
                              />
                            </>
                          ) : (
                            <>
                              <circle
                                cx={x + w}
                                cy={y + h}
                                r={6}
                                fill="white"
                                stroke="#3B82F6"
                                strokeWidth={2}
                                style={{ cursor: 'nwse-resize' }}
                                onMouseDown={(e) => {
                                  e.stopPropagation()
                                  saveHistory()
                                  setDraggingHandle({
                                    type: 'RESIZE',
                                    elementId: id,
                                    startW: w,
                                    startH: h,
                                    startPt: toSVGPoint(e),
                                    cx: x + w / 2,
                                    cy: y + h / 2,
                                    rotation: rotation || 0,
                                  })
                                }}
                              />
                              <rect
                                x={x}
                                y={y}
                                width={w}
                                height={h}
                                rx={12}
                                fill="none"
                                stroke="#3B82F6"
                                strokeWidth={2}
                                strokeDasharray="4 4"
                                pointerEvents="none"
                              />
                            </>
                          )}
                        </>
                      )}
                    </g>
                  )
                })}

                {/* Aux Elements */}
                {auxElements.map((a) => (
                  <g
                    key={a.id}
                    onMouseDown={(e) => handleAuxMouseDown(e, a)}
                    onDoubleClick={(e) => handleAuxDoubleClick(e, a)}
                    style={{ cursor: tool === 'SELECT' ? 'move' : 'default' }}
                    transform={a.rotation ? `rotate(${a.rotation}, ${a.x + a.w / 2}, ${a.y + a.h / 2})` : undefined}
                  >
                    {renderAuxElementBody(a.x, a.y, a.w, a.h, a.type, isEnglish ? (translatePhrase(a.label, 'en') || a.label) : a.label, isLightCanvas)}

                    {selectedShapeIds.has(String(a.id)) && String(selectedShapeId) !== String(a.id) && (
                      <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="none" stroke="#3B82F6" strokeWidth={2} strokeDasharray="4 4" pointerEvents="none" />
                    )}

                    {String(selectedShapeId) === String(a.id) && (
                      <>
                        <line x1={a.x + a.w / 2} y1={a.y} x2={a.x + a.w / 2} y2={a.y - 30} stroke="#3B82F6" strokeWidth={2} />
                        <circle
                          cx={a.x + a.w / 2} cy={a.y - 30} r={6} fill="white" stroke="#3B82F6" strokeWidth={2}
                          style={{ cursor: 'pointer' }}
                          onMouseDown={(e) => {
                            e.stopPropagation()
                            setDraggingHandle({ type: 'ROTATE', elementId: a.id, cx: a.x + a.w / 2, cy: a.y + a.h / 2, startRot: a.rotation || 0, startPt: toSVGPoint(e) })
                          }}
                        />
                        <circle
                          cx={a.x + a.w} cy={a.y + a.h} r={6} fill="white" stroke="#3B82F6" strokeWidth={2}
                          style={{ cursor: 'nwse-resize' }}
                          onMouseDown={(e) => {
                            e.stopPropagation()
                            setDraggingHandle({ type: 'RESIZE', elementId: a.id, startW: a.w, startH: a.h, startPt: toSVGPoint(e), cx: a.x + a.w / 2, cy: a.y + a.h / 2, rotation: a.rotation || 0 })
                          }}
                        />
                        <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="none" stroke="#3B82F6" strokeWidth={2} strokeDasharray="4 4" pointerEvents="none" />
                      </>
                    )}
                  </g>
                ))}

                {/* Seats */}
                {seats.map((seat) => {
                  const isLocked = isAppendOnly && existingSeatIds.has(String(seat.localId))
                  const zone = zones.find((z) => z.localId === seat.zoneLocalId)
                  const fill = seat.isDisabled
                    ? (isLightCanvas ? '#E2E8F0' : '#1E293B')
                    : zone
                      ? zone.color
                      : (isLightCanvas ? '#CBD5E1' : '#72787c')
                  const isSelected = selectedIds.has(seat.localId)
                  const isFillLight = isLightColor(fill)
                  const seatTextColor = seat.isDisabled ? '#94A3B8' : isFillLight ? '#0D1B2A' : '#FFFFFF'

                  return (
                    <g
                      key={seat.localId}
                      transform={`translate(${seat.x},${seat.y})`}
                      onMouseDown={(e) => handleSeatMouseDown(e, seat)}
                      onDoubleClick={(e) => handleSeatDoubleClick(e, seat)}
                      style={{ cursor: tool === 'ERASE' || isLocked ? 'not-allowed' : 'pointer' }}
                    >
                      <rect
                        width={SEAT_W}
                        height={SEAT_H}
                        rx={6}
                        fill={fill}
                        stroke={isSelected
                          ? '#2563EB'
                          : isLocked
                            ? '#F59E0B'
                            : seat.isDisabled
                              ? (isLightCanvas ? '#94A3B8' : '#475569')
                              : isLightCanvas
                                ? 'rgba(15, 23, 42, 0.3)'
                                : 'rgba(255, 255, 255, 0.12)'
                        }
                        strokeWidth={isSelected ? 3 : isLocked ? 1.5 : 1}
                        strokeDasharray={seat.isDisabled ? '2 2' : undefined}
                        opacity={seat.isDisabled ? (isLightCanvas ? 0.45 : 0.35) : 1}
                      />
                      <text
                        x={14}
                        y={18}
                        textAnchor="middle"
                        fontSize={8.5}
                        fill={seatTextColor}
                        fontWeight="800"
                        style={{ pointerEvents: 'none', userSelect: 'none' }}
                      >
                        {seat.rowLabel}{seat.seatNumber}
                      </text>
                      {isLocked && (
                        <circle
                          cx={SEAT_W - 4.5}
                          cy={4.5}
                          r={2.5}
                          fill="#F59E0B"
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                      <title>
                        {isLocked
                          ? `Ghế ${seat.rowLabel}${seat.seatNumber} (Đã phát hành - Khóa cố định)`
                          : `Ghế ${seat.rowLabel}${seat.seatNumber} (Nhấp đúp để đổi tên)`}
                      </title>
                    </g>
                  )
                })}

                {/* Rubberband Selection Box */}
                {rubberBand && (
                  <rect
                    x={Math.min(rubberBand.x1, rubberBand.x2)}
                    y={Math.min(rubberBand.y1, rubberBand.y2)}
                    width={Math.abs(rubberBand.x2 - rubberBand.x1)}
                    height={Math.abs(rubberBand.y2 - rubberBand.y1)}
                    fill="rgba(59, 130, 246, 0.15)"
                    stroke="#3B82F6"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    pointerEvents="none"
                  />
                )}

                {/* Smart Magnetic Guides khi kéo ghế */}
                {activeSnapGuides.x !== null && (
                  <line
                    x1={activeSnapGuides.x + SEAT_W / 2}
                    y1={-1000}
                    x2={activeSnapGuides.x + SEAT_W / 2}
                    y2={5000}
                    stroke="#3B82F6"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    pointerEvents="none"
                    opacity={0.85}
                  />
                )}
                {activeSnapGuides.y !== null && (
                  <line
                    x1={-1000}
                    y1={activeSnapGuides.y + SEAT_H / 2}
                    x2={5000}
                    y2={activeSnapGuides.y + SEAT_H / 2}
                    stroke="#3B82F6"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    pointerEvents="none"
                    opacity={0.85}
                  />
                )}
              </g>
            </svg>
          </div>
        </main>
      </div>
    </div>,
    document.body,
  )
}

/**
 * SeatMapPreview – component xem trước sơ đồ ghế (dùng trong chi tiết sự kiện & mua vé)
 */
export function SeatMapPreview({
  seatMap,
  seats: propSeats,
  zones: propZones,
  width: defaultWidth = 800,
  height = 300,
  interactive = false,
  mode = 'VIEW', // 'VIEW' | 'TOGGLE_DISABLE' | 'SELECT_SEATS'
  disabledSeatIds = [],
  selectedSeatIds = [],
  soldSeatIds = [],
  pausedSeatIds = [],
  onToggleSeat,
  showControls = true,
}) {
  const { isEnglish } = useLanguage()
  const containerRef = useRef(null)
  const [width, setWidth] = useState(defaultWidth)
  const [zoomLevel, setZoomLevel] = useState(1)

  useEffect(() => {
    if (!containerRef.current) return undefined
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setWidth(entry.contentRect.width)
        }
      }
    })
    ro.observe(containerRef.current)
    return () => ro.disconnect()
  }, [])

  const finalSeats = propSeats || seatMap?.seats || []
  const zones = propZones || seatMap?.zones || []
  const standingAreas = seatMap?.config?.standingAreas || []
  const canvasBg = seatMap?.config?.canvasBg || '#0F172A'

  const disabledSet = useMemo(() => new Set((disabledSeatIds || []).map(String)), [disabledSeatIds])
  const selectedSet = useMemo(() => new Set((selectedSeatIds || []).map(String)), [selectedSeatIds])
  const soldSet = useMemo(() => new Set((soldSeatIds || []).map(String)), [soldSeatIds])
  const pausedSet = useMemo(() => new Set((pausedSeatIds || []).map(String)), [pausedSeatIds])

  const stagePos = seatMap?.config?.stagePosition || 'TOP'
  const stageShape = seatMap?.config?.stageShape || 'RECTANGLE'
  const stageColor = seatMap?.config?.stageColor || '#3B82F6'

  let rawMinX = Infinity, rawMaxX = -Infinity, rawMinY = Infinity, rawMaxY = -Infinity

  finalSeats.forEach((s) => {
    const x = s.x_position ?? s.x
    const y = s.y_position ?? s.y
    if (x < rawMinX) rawMinX = x
    if (x + 28 > rawMaxX) rawMaxX = x + 28
    if (y < rawMinY) rawMinY = y
    if (y + 28 > rawMaxY) rawMaxY = y + 28
  })

  standingAreas.forEach((a) => {
    if (a.x < rawMinX) rawMinX = a.x
    if (a.x + a.w > rawMaxX) rawMaxX = a.x + a.w
    if (a.y < rawMinY) rawMinY = a.y
    if (a.y + a.h > rawMaxY) rawMaxY = a.y + a.h
  })

  const stageCustomX = seatMap?.config?.stageX || 0
  const stageCustomY = seatMap?.config?.stageY || 0
  const stageCustomW = seatMap?.config?.stageWidth || 900
  const stageCustomH = seatMap?.config?.stageHeight || 52

  if (stagePos === 'CUSTOM') {
    if (stageCustomX < rawMinX) rawMinX = stageCustomX
    if (stageCustomX + stageCustomW > rawMaxX) rawMaxX = stageCustomX + stageCustomW
    if (stageCustomY < rawMinY) rawMinY = stageCustomY
    if (stageCustomY + stageCustomH > rawMaxY) rawMaxY = stageCustomY + stageCustomH
  }

  if (!isFinite(rawMinX)) {
    rawMinX = 0; rawMaxX = 300; rawMinY = 0; rawMaxY = 200;
  }

  const gap = 20
  let stageW = 0, stageH = 0, stageX = 0, stageY = 0

  if (stagePos && stagePos !== 'HIDDEN' && stagePos !== 'CUSTOM') {
    if (stagePos === 'TOP') {
      stageW = Math.max(300, rawMaxX - rawMinX)
      stageH = 52
      stageX = rawMinX
      stageY = rawMinY - gap - stageH
      rawMinY = stageY
    } else if (stagePos === 'BOTTOM') {
      stageW = Math.max(300, rawMaxX - rawMinX)
      stageH = 52
      stageX = rawMinX
      stageY = rawMaxY + gap
      rawMaxY = stageY + stageH
    } else if (stagePos === 'LEFT') {
      stageH = Math.max(200, rawMaxY - rawMinY)
      stageW = 52
      stageX = rawMinX - gap - stageW
      stageY = rawMinY
      rawMinX = stageX
    } else if (stagePos === 'RIGHT') {
      stageH = Math.max(200, rawMaxY - rawMinY)
      stageW = 52
      stageX = rawMaxX + gap
      stageY = rawMinY
      rawMaxX = stageX + stageW
    }
  }

  const padding = 24
  const minX = rawMinX - padding
  const maxX = rawMaxX + padding
  const minY = rawMinY - padding
  const maxY = rawMaxY + padding

  const originalW = maxX - minX
  const originalH = maxY - minY

  const scaleX = width / originalW
  const scaleY = height / originalH
  const baseScale = Math.min(scaleX, scaleY, 1)
  const scale = baseScale * zoomLevel

  const svgWidth = Math.max(width, originalW * scale + padding * 2)
  const svgHeight = Math.max(height, originalH * scale + padding * 2)

  const zoneColorById = useMemo(() => {
    const m = new Map()
      ; (zones || []).forEach((z) => m.set(z.id || z.localId, z.color))
    return m
  }, [zones])

  const renderStage = () => {
    if (!stagePos || stagePos === 'HIDDEN') return null
    let x, y, w, h
    const label = seatMap?.config?.stageLabel || 'SÂN KHẤU'
    if (stagePos === 'CUSTOM') {
      x = stageCustomX - minX
      y = stageCustomY - minY
      w = stageCustomW
      h = stageCustomH
    } else {
      x = stageX - minX
      y = stageY - minY
      w = stageW
      h = stageH
    }

    return (
      <g transform={seatMap?.config?.stageRotation ? `rotate(${seatMap.config.stageRotation}, ${x + w / 2}, ${y + h / 2})` : undefined}>
        {renderStageShapeBody(x, y, w, h, stageShape, stageColor, label, stagePos, isLightPreview)}
      </g>
    )
  }

  const isLightPreview = isLightColor(canvasBg)

  return (
    <div
      ref={containerRef}
      className="relative rounded-xl border border-border-soft/30 overflow-auto w-full select-none"
      style={{
        backgroundColor: canvasBg,
        backgroundImage: isLightPreview
          ? 'radial-gradient(circle, rgba(15, 23, 42, 0.18) 1.2px, transparent 1.2px)'
          : 'radial-gradient(circle, rgba(255,255,255,0.08) 1px, transparent 1px)',
        backgroundSize: `${20 * scale}px ${20 * scale}px`,
        width: '100%',
        height,
      }}
    >
      {/* Zoom controls for interactive modes */}
      {(interactive || showControls) && (
        <div className="sticky top-2 right-2 float-right z-10 mr-2 mb-[-36px] flex items-center gap-1 rounded-lg bg-[#0b1329]/90 border border-white/10 px-2 py-1 backdrop-blur-md shadow-lg text-xs text-white">
          <button
            type="button"
            title="Thu nhỏ"
            onClick={() => setZoomLevel((z) => Math.max(0.6, Math.round((z - 0.2) * 10) / 10))}
            className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white transition"
          >
            <Minus className="size-3.5" />
          </button>
          <span className="font-mono text-[11px] px-1 text-amber-300 font-bold min-w-[36px] text-center">
            {Math.round(zoomLevel * 100)}%
          </span>
          <button
            type="button"
            title="Phóng to"
            onClick={() => setZoomLevel((z) => Math.min(2.5, Math.round((z + 0.2) * 10) / 10))}
            className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white transition"
          >
            <Plus className="size-3.5" />
          </button>
          {zoomLevel !== 1 && (
            <button
              type="button"
              title="Khôi phục kích thước ban đầu"
              onClick={() => setZoomLevel(1)}
              className="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-white/10 hover:bg-white/20 text-slate-200 transition"
            >
              Fit
            </button>
          )}
        </div>
      )}

      <svg width={svgWidth} height={svgHeight}>
        <g transform={`translate(${(svgWidth - originalW * scale) / 2}, ${(svgHeight - originalH * scale) / 2}) scale(${scale})`}>
          {renderStage()}

          {/* Standing Areas */}
          {standingAreas.map((a) => {
            const isTriangle = a.shape === 'TRIANGLE'
            const tPts = isTriangle ? getTrianglePoints(a) : null
            const ax = a.x - minX
            const ay = a.y - minY
            const p0 = isTriangle ? { x: ax + a.w * tPts[0].x, y: ay + a.h * tPts[0].y } : null
            const p1 = isTriangle ? { x: ax + a.w * tPts[1].x, y: ay + a.h * tPts[1].y } : null
            const p2 = isTriangle ? { x: ax + a.w * tPts[2].x, y: ay + a.h * tPts[2].y } : null
            const cx = isTriangle ? (p0.x + p1.x + p2.x) / 3 : ax + a.w / 2
            const cy = isTriangle ? (p0.y + p1.y + p2.y) / 3 : ay + a.h / 2

            return (
              <g key={a.id} transform={a.rotation ? `rotate(${a.rotation}, ${ax + a.w / 2}, ${ay + a.h / 2})` : undefined}>
                {isTriangle ? (
                  <polygon
                    points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
                    fill={a.color || '#EF4444'}
                    fillOpacity={isLightPreview ? 0.35 : 0.25}
                    stroke={a.color || '#EF4444'}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                ) : a.shape === 'CIRCLE' ? (
                  <ellipse
                    cx={ax + a.w / 2}
                    cy={ay + a.h / 2}
                    rx={a.w / 2}
                    ry={a.h / 2}
                    fill={a.color || '#EF4444'}
                    fillOpacity={isLightPreview ? 0.35 : 0.25}
                    stroke={a.color || '#EF4444'}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                ) : a.shape === 'DIAMOND' ? (
                  <polygon
                    points={`${ax + a.w / 2},${ay} ${ax + a.w},${ay + a.h / 2} ${ax + a.w / 2},${ay + a.h} ${ax},${ay + a.h / 2}`}
                    fill={a.color || '#EF4444'}
                    fillOpacity={isLightPreview ? 0.35 : 0.25}
                    stroke={a.color || '#EF4444'}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                ) : (
                  <rect
                    x={ax}
                    y={ay}
                    width={a.w}
                    height={a.h}
                    rx={12}
                    fill={a.color || '#EF4444'}
                    fillOpacity={isLightPreview ? 0.35 : 0.25}
                    stroke={a.color || '#EF4444'}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                )}
                {/* Responsive text rendering so text never overflows the box */}
                {renderStandingAreaLabel({
                  x: ax,
                  y: ay,
                  w: a.w,
                  h: a.h,
                  shape: a.shape || 'RECTANGLE',
                  centroid: { x: cx, y: cy },
                  title: a.name || 'Vùng đứng',
                  capText: `Sức chứa: ${a.capacity || 0} người`,
                  isLight: isLightPreview,
                })}
              </g>
            )
          })}

          {/* Auxiliary Elements */}
          {seatMap?.config?.auxiliaryElements?.map((a) => (
            <g key={a.id} transform={a.rotation ? `rotate(${a.rotation}, ${a.x - minX + a.w / 2}, ${a.y - minY + a.h / 2})` : undefined}>
              {renderAuxElementBody(a.x - minX, a.y - minY, a.w, a.h, a.type, a.label, isLightPreview)}
            </g>
          ))}

          {/* Seats */}
          {finalSeats.map((s) => {
            const x = (s.x_position ?? s.x) - minX
            const y = (s.y_position ?? s.y) - minY
            const sId = String(s.id || s.seat_id || s.localId || '')
            const rowLabel = s.row_label ?? s.rowLabel ?? ''
            const seatNumber = s.seat_number ?? s.seatNumber ?? ''
            const label = `${rowLabel}${seatNumber}`

            const isSold = soldSet.has(sId) || s.status === 'SOLD'
            const isPaused = pausedSet.has(sId) || (mode !== 'TOGGLE_DISABLE' && s.status === 'BLOCKED')
            const isExplicitlyDisabled = disabledSet.has(sId) || Boolean(s.is_disabled ?? s.isDisabled)
            const isDisabled = mode === 'TOGGLE_DISABLE' ? isExplicitlyDisabled : false
            const isSelected = selectedSet.has(sId)

            let fill = zoneColorById.get(s.zone_id ?? s.zoneLocalId ?? s.zone?.id) ?? (isLightPreview ? '#CBD5E1' : '#64748B')
            let stroke = isLightPreview ? 'rgba(15, 23, 42, 0.3)' : 'rgba(255,255,255,0.1)'
            let strokeWidth = 1
            let opacity = 1
            let cursor = interactive ? 'pointer' : 'default'
            let tooltipText = `${label} • Đang hoạt động`

            if (isSold) {
              fill = '#1E293B'
              stroke = '#334155'
              opacity = 0.35
              cursor = 'not-allowed'
              tooltipText = `${label} • Đã bán (Không thể thao tác)`
            } else if (mode === 'TOGGLE_DISABLE') {
              if (isDisabled) {
                fill = '#1E293B'
                stroke = '#475569'
                strokeWidth = 1
                opacity = 0.35
                tooltipText = `${label} • Đã vô hiệu hóa (Bấm để mở lại)`
              } else {
                tooltipText = `${label} • Đang mở bán (Bấm để vô hiệu hóa)`
              }
            } else if (mode === 'SELECT_SEATS') {
              if (isSelected) {
                fill = '#F59E0B'
                stroke = '#FDE68A'
                strokeWidth = 2.5
                opacity = 1
                tooltipText = `${label} • Đang chọn`
              } else if (isPaused) {
                fill = '#EF4444'
                stroke = '#DC2626'
                strokeWidth = 1.5
                opacity = 0.7
                tooltipText = `${label} • Đang tạm dừng bán (Bấm để chọn)`
              } else {
                tooltipText = `${label} • Đang mở bán (Bấm để chọn tạm dừng)`
              }
            } else if (s.is_disabled ?? s.isDisabled) {
              fill = isLightPreview ? '#E2E8F0' : '#1E293B'
              stroke = isLightPreview ? '#94A3B8' : '#475569'
              strokeWidth = 1
              opacity = isLightPreview ? 0.45 : 0.35
              tooltipText = `${label} • Vô hiệu hóa`
            }

            const isSeatDisabled = (mode === 'TOGGLE_DISABLE' && isDisabled) || Boolean(s.is_disabled ?? s.isDisabled)
            const isFillLight = isLightColor(fill)
            const seatTextColor = isSold || isSeatDisabled ? '#64748B' : isFillLight ? '#0D1B2A' : '#FFFFFF'

            return (
              <g
                key={sId || `${rowLabel}-${seatNumber}`}
                transform={`translate(${x},${y})`}
                onClick={() => {
                  if (!interactive || isSold) return
                  if (onToggleSeat) {
                    onToggleSeat({
                      ...s,
                      id: s.id || s.seat_id || s.localId,
                      seat_id: s.seat_id || s.id,
                      row_label: rowLabel,
                      seat_number: seatNumber,
                      label,
                      is_disabled: isDisabled,
                      is_paused: isPaused,
                      is_selected: isSelected,
                    })
                  }
                }}
                style={{ cursor }}
                className={interactive && !isSold ? 'hover:brightness-125 transition-all' : ''}
              >
                <title>{tooltipText}</title>
                <rect
                  width={28}
                  height={28}
                  rx={6}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={isSeatDisabled ? '2 2' : undefined}
                  opacity={opacity}
                />
                <text
                  x={14}
                  y={18}
                  textAnchor="middle"
                  fontSize={8.5}
                  fill={seatTextColor}
                  fontWeight="800"
                  style={{ pointerEvents: 'none', userSelect: 'none' }}
                >
                  {label}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
}

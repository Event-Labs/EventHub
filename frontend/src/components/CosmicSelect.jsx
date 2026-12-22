import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { useLanguage } from '@/i18n/LanguageContext.jsx'

/**
 * CosmicSelect – Custom high-fidelity dropdown select synced with Dashboard UI:
 * - Rounded-xl trigger button, rounded-2xl floating popover
 * - Full Dark & Light Mode support (#0D1B2A, #C99A47 gold accents)
 * - Immune to clipping & overflow via createPortal
 * - Instant positioning (no top-left jump on first mount)
 * - Keyboard navigation (Escape, Enter) & click-outside handling
 */
export function CosmicSelect({
  value,
  onChange,
  options = [],
  placeholder = 'Chọn...',
  className = '',
  buttonClassName = '',
  dropdownClassName = '',
  disabled = false,
  minWidth = 'min-w-[160px]',
  size = 'md', // 'sm' | 'md'
  align = 'auto', // 'auto' | 'left' | 'right'
  placement = 'auto', // 'auto' | 'bottom' | 'top'
  label,
  icon: Icon,
}) {
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef(null)
  const popupRef = useRef(null)
  const [popupStyle, setPopupStyle] = useState(null)

  const { isEnglish, t } = useLanguage()
  const displayPlaceholder = typeof placeholder === 'string' ? (placeholder === 'Chọn...' ? (isEnglish ? 'Select...' : 'Chọn...') : t(placeholder)) : placeholder
  const displayLabel = typeof label === 'string' ? t(label) : label

  // Normalize options to object format: { value, label }
  const normalizedOptions = options.map((opt) => {
    if (typeof opt === 'string' || typeof opt === 'number') {
      const str = String(opt)
      return { value: opt, label: t(str) }
    }
    const rawLabel = opt.label || opt.name || String(opt.value)
    return {
      value: opt.value,
      label: typeof rawLabel === 'string' ? t(rawLabel) : rawLabel,
      disabled: Boolean(opt.disabled),
      tone: opt.tone,
      badge: opt.badge,
    }
  })

  const selectedOption = normalizedOptions.find((opt) => String(opt.value) === String(value))

  const calculatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return null

    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const itemH = size === 'sm' ? 34 : 40
    const estimatedHeight = Math.min(normalizedOptions.length * itemH + 16, 320)

    let top = rect.bottom + 6
    let maxHeight = 256
    if (placement === 'bottom') {
      top = rect.bottom + 6
      maxHeight = Math.max(140, Math.min(260, spaceBelow - 16))
    } else if (placement === 'top') {
      top = Math.max(12, rect.top - estimatedHeight - 6)
    } else if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      // If not enough room below but enough room above, flip upward
      top = Math.max(12, rect.top - estimatedHeight - 6)
    }

    // Determine horizontal alignment:
    // Align right if explicitly requested OR if trigger is positioned in the right portion of the screen
    // or if a standard-width dropdown opening from left would overflow the viewport.
    const isRight =
      align === 'right' ||
      (align !== 'left' && (rect.left + 280 > window.innerWidth - 16 || rect.left > window.innerWidth * 0.55))

    const minW = Math.max(rect.width, size === 'sm' ? 200 : 180)

    if (isRight) {
      const right = Math.max(16, window.innerWidth - rect.right)
      const maxW = Math.min(window.innerWidth - 32, rect.right - 16, 480)
      return {
        top,
        right,
        left: 'auto',
        minWidth: minW,
        maxWidth: Math.max(rect.width, maxW),
        maxHeight,
      }
    }

    const left = Math.max(16, rect.left)
    const maxW = Math.min(window.innerWidth - left - 16, 480)
    return {
      top,
      left,
      right: 'auto',
      minWidth: minW,
      maxWidth: Math.max(rect.width, maxW),
      maxHeight,
    }
  }, [normalizedOptions.length, size, align, placement])

  // Synchronously compute position before browser paints whenever open
  useLayoutEffect(() => {
    if (!isOpen) return undefined

    const updatePosition = () => {
      const pos = calculatePosition()
      if (pos) setPopupStyle(pos)
    }

    updatePosition()

    const handlePointerDown = (e) => {
      if (
        !triggerRef.current?.contains(e.target) &&
        !popupRef.current?.contains(e.target)
      ) {
        setIsOpen(false)
      }
    }

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsOpen(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [isOpen, calculatePosition])

  const handleToggle = () => {
    if (disabled) return
    if (!isOpen) {
      // Compute immediately before mounting into DOM
      const pos = calculatePosition()
      if (pos) setPopupStyle(pos)
      setIsOpen(true)
    } else {
      setIsOpen(false)
    }
  }

  const handleSelect = (val) => {
    onChange?.(val)
    setIsOpen(false)
  }

  const isSmall = size === 'sm'

  return (
    <div className={`relative inline-block ${className}`}>
      {displayLabel && (
        <span className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-400 [html.light_&]:text-[#536b88]">
          {displayLabel}
        </span>
      )}

      {/* Trigger Button */}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        className={`flex items-center justify-between gap-2 border text-left shadow-sm transition outline-none disabled:opacity-50 disabled:cursor-not-allowed ${minWidth} ${
          isSmall
            ? 'h-8 rounded-lg px-2.5 text-xs font-semibold'
            : 'h-10 rounded-xl px-3 text-sm font-semibold'
        } ${
          isOpen
            ? 'border-primary/60 bg-[#0d172e] ring-2 ring-primary/20 text-white [html.light_&]:bg-white [html.light_&]:border-[#C99A47] [html.light_&]:text-[#0D1B2A] [html.light_&]:ring-[#C99A47]/20'
            : 'border-white/15 bg-[#0d172e] text-white hover:border-white/30 [html.light_&]:bg-white [html.light_&]:border-[#C99A47]/40 [html.light_&]:text-[#0D1B2A] [html.light_&]:hover:border-[#C99A47]'
        } ${buttonClassName}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {Icon && (
            <Icon
              className={`shrink-0 text-[#E6C17A] [html.light_&]:text-[#C99A47] ${
                isSmall ? 'size-3.5' : 'size-4'
              }`}
            />
          )}
          <span
            className="truncate"
            title={selectedOption ? selectedOption.label : displayPlaceholder}
          >
            {selectedOption ? selectedOption.label : displayPlaceholder}
          </span>
        </span>

        <ChevronDown
          className={`shrink-0 text-slate-400 transition-transform duration-200 ${
            isSmall ? 'size-3.5' : 'size-4'
          } ${isOpen ? 'rotate-180 text-primary [html.light_&]:text-[#C99A47]' : ''}`}
        />
      </button>

      {/* Floating Popover Dropdown (Portal) */}
      {isOpen && popupStyle &&
        createPortal(
          <div
            ref={popupRef}
            style={{
              top: `${popupStyle.top}px`,
              left: popupStyle.left !== 'auto' && popupStyle.left !== undefined ? `${popupStyle.left}px` : 'auto',
              right: popupStyle.right !== 'auto' && popupStyle.right !== undefined ? `${popupStyle.right}px` : 'auto',
              minWidth: `${popupStyle.minWidth}px`,
              maxWidth: `${popupStyle.maxWidth}px`,
            }}
            className={`fixed z-[9999] overflow-hidden border border-white/20 bg-[#0b1329]/95 p-1.5 text-white shadow-2xl shadow-black/95 backdrop-blur-2xl [html.light_&]:bg-white/98 [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#0D1B2A] [html.light_&]:shadow-xl animate-in fade-in-0 zoom-in-95 duration-100 ${
              isSmall ? 'rounded-xl' : 'rounded-2xl'
            } ${dropdownClassName}`}
          >
            <div
              className="max-h-64 space-y-1 overflow-y-auto overscroll-contain pr-0.5 no-scrollbar"
              style={popupStyle.maxHeight ? { maxHeight: `${popupStyle.maxHeight}px` } : undefined}
            >
              {normalizedOptions.map((opt) => {
                const isSelected = String(opt.value) === String(value)

                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    disabled={opt.disabled}
                    onClick={() => {
                      if (!opt.disabled) handleSelect(opt.value)
                    }}
                    className={`flex w-full items-center justify-between gap-3 text-left transition-all ${
                      isSmall
                        ? 'rounded-lg px-2.5 py-1.5 text-xs'
                        : 'rounded-xl px-3 py-2 text-sm'
                    } ${
                      opt.disabled
                        ? 'cursor-not-allowed border border-transparent font-medium text-slate-500 opacity-60 [html.light_&]:text-slate-400'
                        : isSelected
                          ? 'border border-[#C99A47]/45 bg-gradient-to-r from-[#C99A47]/20 via-[#E6C17A]/15 to-[#C99A47]/20 font-bold text-[#E6C17A] shadow-sm [html.light_&]:bg-[#FAF4EB] [html.light_&]:border-[#C99A47]/50 [html.light_&]:text-[#0D1B2A]'
                          : 'border border-transparent font-medium text-slate-300 hover:bg-white/10 hover:text-white [html.light_&]:text-[#1B365D] [html.light_&]:hover:bg-amber-50/80 [html.light_&]:hover:text-[#0D1B2A]'
                    }`}
                  >
                    <span className="truncate flex-1" title={opt.label}>
                      {opt.label}
                    </span>
                    {isSelected && (
                      <Check
                        className={`shrink-0 text-[#E6C17A] [html.light_&]:text-[#C99A47] ${
                          isSmall ? 'size-3.5' : 'size-4'
                        }`}
                      />
                    )}
                  </button>
                )
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}


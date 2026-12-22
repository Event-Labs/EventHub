/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { normalizeMessage } from '@/lib/messages.js'

const ToastContext = createContext(null)

const TOAST_STYLES = {
  success: {
    icon: CheckCircle2,
    className: 'border-success/30 bg-success/15 text-success',
  },
  error: {
    icon: AlertCircle,
    className: 'border-rose-500/50 bg-[#1f0d14]/95 text-rose-200 [html.light_&]:border-rose-300 [html.light_&]:bg-rose-50 [html.light_&]:text-rose-700',
  },
  warning: {
    icon: AlertCircle,
    className: 'border-warning/30 bg-warning/15 text-warning',
  },
  info: {
    icon: Info,
    className: 'border-[#E6C17A]/50 bg-neutral-900/95 text-white [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-900',
    iconClassName: 'text-[#E6C17A] [html.light_&]:text-[#8A6118]',
  },
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timersRef = useRef(new Map())
  const replaceMapRef = useRef(new Map())

  const clearToastTimers = useCallback((id) => {
    const entry = timersRef.current.get(id)
    if (!entry) return
    if (entry.autoTimer) window.clearTimeout(entry.autoTimer)
    if (entry.leaveTimer) window.clearTimeout(entry.leaveTimer)
    timersRef.current.delete(id)
  }, [])

  useEffect(() => {
    const timers = timersRef.current
    const replaceMap = replaceMapRef.current
    return () => {
      timers.forEach((entry) => {
        if (entry.autoTimer) window.clearTimeout(entry.autoTimer)
        if (entry.leaveTimer) window.clearTimeout(entry.leaveTimer)
      })
      timers.clear()
      replaceMap.clear()
    }
  }, [])

  const removeToast = useCallback((id) => {
    clearToastTimers(id)
    replaceMapRef.current.forEach((mappedId, key) => {
      if (mappedId === id) {
        replaceMapRef.current.delete(key)
      }
    })
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [clearToastTimers])

  const dismiss = useCallback((id) => {
    clearToastTimers(id)
    setToasts((current) =>
      current.map((toast) =>
        toast.id === id ? { ...toast, leaving: true } : toast,
      ),
    )
    const leaveTimer = window.setTimeout(() => removeToast(id), 320)
    timersRef.current.set(id, { leaveTimer })
  }, [clearToastTimers, removeToast])

  const showToast = useCallback((message, options = {}) => {
    if (!message) return null
    const toastType = options.type || 'info'
    const replaceKey = options.replaceKey || null
    const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`

    if (replaceKey) {
      const previousId = replaceMapRef.current.get(replaceKey)
      if (previousId) {
        clearToastTimers(previousId)
      }
      replaceMapRef.current.set(replaceKey, id)
      const autoTimer = window.setTimeout(() => dismiss(id), options.duration || 4500)
      timersRef.current.set(id, { autoTimer })
      setToasts((current) => [
        ...current.filter((t) => t.replaceKey !== replaceKey),
        { id, message, type: toastType, replaceKey },
      ].slice(-4))
      return id
    }

    setToasts((current) => {
      // Deduplicate: Do not stack duplicate identical toasts or overlapping refund success toasts
      const isRefundSuccess = (msg) => {
        const lower = String(msg || '').toLowerCase()
        return lower.includes('hoàn tiền') && (lower.includes('thành công') || lower.includes('hoàn tất'))
      }
      if (
        current.some((t) => !t.leaving && (
          (t.message === message && t.type === toastType) ||
          (toastType === 'success' && isRefundSuccess(message) && isRefundSuccess(t.message))
        ))
      ) {
        return current
      }
      const autoTimer = window.setTimeout(() => dismiss(id), options.duration || 4500)
      timersRef.current.set(id, { autoTimer })
      const toast = {
        id,
        message,
        type: toastType,
      }
      return [...current, toast].slice(-4)
    })

    return id
  }, [clearToastTimers, dismiss])

  const value = useMemo(() => ({
    showToast,
    success: (message, options) => showToast(message, { ...options, type: 'success' }),
    error: (message, options) => showToast(message, { ...options, type: 'error' }),
    warning: (message, options) => showToast(message, { ...options, type: 'warning' }),
    info: (message, options) => showToast(message, { ...options, type: 'info' }),
    dismiss,
  }), [dismiss, showToast])

  useEffect(() => {
    const handleToastEvent = (event) => {
      const detail = event.detail || {}
      showToast(detail.message, {
        type: detail.type || 'info',
        duration: detail.duration,
        replaceKey: detail.replaceKey,
      })
    }

    window.addEventListener('eventhub:toast', handleToastEvent)
    return () => window.removeEventListener('eventhub:toast', handleToastEvent)
  }, [showToast])

  const toastContainer = (
    <div className="pointer-events-none fixed right-4 top-20 z-[100000] flex w-[min(420px,calc(100vw-2rem))] flex-col gap-3">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  )

  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== 'undefined' ? createPortal(toastContainer, document.body) : toastContainer}
    </ToastContext.Provider>
  )
}

const FALLBACK_TOAST = Object.freeze({
  showToast: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: options?.type || 'info', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  success: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: 'success', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  error: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: 'error', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  warning: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: 'warning', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  info: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: 'info', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  warn: (message, options) => {
    try {
      window.dispatchEvent(
        new CustomEvent('eventhub:toast', {
          detail: { message, type: 'warning', duration: options?.duration, replaceKey: options?.replaceKey },
        })
      )
    } catch (_) {}
  },
  dismiss: () => {},
  toasts: [],
})

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    return FALLBACK_TOAST
  }
  return context
}

function ToastItem({ toast, onDismiss }) {
  const { language } = useLanguage()
  const config = TOAST_STYLES[toast.type] || TOAST_STYLES.info
  const Icon = config.icon

  const displayMessage = useMemo(() => {
    if (!toast.message) return ''
    if (typeof toast.message !== 'string') return toast.message
    return normalizeMessage(toast.message, toast.message, language)
  }, [toast.message, language])

  return (
    <div
      role="status"
      className={`eventhub-toast pointer-events-auto ${toast.leaving ? 'eventhub-toast-leave' : 'eventhub-toast-enter'} flex items-start gap-3 rounded-lg border px-4 py-3 shadow-lg backdrop-blur-md ${config.className}`}
    >
      <Icon className={`mt-0.5 size-5 shrink-0 ${config.iconClassName || ''}`} />
      <p className="min-w-0 flex-1 text-sm font-semibold leading-5">{displayMessage}</p>
      <button
        type="button"
        className="rounded p-1 opacity-70 transition hover:bg-white/10 hover:opacity-100"
        onClick={() => onDismiss(toast.id)}
        aria-label={language === 'en' ? 'Close notification' : 'Đóng thông báo'}
      >
        <X className="size-4" />
      </button>
    </div>
  )
}

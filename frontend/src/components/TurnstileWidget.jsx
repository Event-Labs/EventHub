import React, { useEffect, useRef, useState } from 'react'

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-script'
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'))
  if (window.turnstile) return Promise.resolve(window.turnstile)

  const existing = document.getElementById(TURNSTILE_SCRIPT_ID)
  if (existing) {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (window.turnstile) resolve(window.turnstile)
        else setTimeout(check, 100)
      }
      existing.addEventListener('load', () => resolve(window.turnstile))
      existing.addEventListener('error', () => reject(new Error('Turnstile script failed to load')))
      setTimeout(check, 100)
    })
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.id = TURNSTILE_SCRIPT_ID
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.onload = () => resolve(window.turnstile)
    script.onerror = () => reject(new Error('Không thể tải dịch vụ xác thực Cloudflare Turnstile.'))
    document.head.appendChild(script)
  })
}

export function TurnstileWidget({
  action = 'general',
  onVerify,
  onExpire,
  onError,
  resetKey = 0,
  theme = 'dark',
}) {
  const containerRef = useRef(null)
  const widgetIdRef = useRef(null)
  const [loadError, setLoadError] = useState(null)

  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || '1x00000000000000000000AA'

  useEffect(() => {
    let active = true

    loadTurnstileScript()
      .then((turnstile) => {
        if (!active || !containerRef.current || !turnstile) return
        if (widgetIdRef.current !== null) {
          try {
            turnstile.remove(widgetIdRef.current)
          } catch (_) {}
          widgetIdRef.current = null
        }

        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          callback: (token) => {
            onVerify?.(token)
          },
          'expired-callback': () => {
            onExpire?.()
          },
          'error-callback': (errCode) => {
            setLoadError('Xác thực bảo mật gặp sự cố. Vui lòng thử lại.')
            onError?.(errCode)
          },
        })
      })
      .catch((err) => {
        if (!active) return
        setLoadError(err?.message || 'Cloudflare Turnstile hiện không khả dụng.')
        onError?.(err)
      })

    return () => {
      active = false
      if (widgetIdRef.current !== null && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current)
        } catch (_) {}
        widgetIdRef.current = null
      }
    }
  }, [siteKey, action, theme, resetKey])

  if (loadError) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
        {loadError}
      </div>
    )
  }

  return <div ref={containerRef} className="my-2 flex justify-center" />
}

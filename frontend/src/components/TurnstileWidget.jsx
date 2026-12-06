import React, { useEffect, useRef, useState } from 'react'

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-script'
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
// Fallback to Cloudflare's official "Forces an interactive challenge" test key when no site key is configured
const FALLBACK_INTERACTIVE_TEST_SITE_KEY = '3x00000000000000000000FF'

function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'))
  if (window.turnstile) return Promise.resolve(window.turnstile)

  return new Promise((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID)
    if (existing) {
      const startedAt = Date.now()
      const poll = () => {
        if (window.turnstile) {
          resolve(window.turnstile)
          return
        }
        if (Date.now() - startedAt > 10000) {
          existing.remove()
          reject(new Error('Không thể tải dịch vụ xác thực Cloudflare Turnstile (hết thời gian chờ).'))
          return
        }
        setTimeout(poll, 100)
      }
      const onLoad = () => {
        if (window.turnstile) resolve(window.turnstile)
      }
      const onError = () => {
        existing.remove()
        reject(new Error('Không thể tải dịch vụ xác thực Cloudflare Turnstile.'))
      }
      existing.addEventListener('load', onLoad, { once: true })
      existing.addEventListener('error', onError, { once: true })
      setTimeout(poll, 100)
      return
    }

    const script = document.createElement('script')
    script.id = TURNSTILE_SCRIPT_ID
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true

    const timer = setTimeout(() => {
      script.remove()
      reject(new Error('Không thể tải dịch vụ xác thực Cloudflare Turnstile (hết thời gian chờ).'))
    }, 10000)

    script.onload = () => {
      clearTimeout(timer)
      if (window.turnstile) resolve(window.turnstile)
      else reject(new Error('Cloudflare Turnstile chưa sẵn sàng.'))
    }
    script.onerror = () => {
      clearTimeout(timer)
      script.remove()
      reject(new Error('Không thể tải dịch vụ xác thực Cloudflare Turnstile.'))
    }
    document.head.appendChild(script)
  })
}

export function TurnstileWidget({
  siteKey = null,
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
  const [retryTick, setRetryTick] = useState(0)

  const onVerifyRef = useRef(onVerify)
  const onExpireRef = useRef(onExpire)
  const onErrorRef = useRef(onError)
  onVerifyRef.current = onVerify
  onExpireRef.current = onExpire
  onErrorRef.current = onError

  const resolvedSiteKey =
    (typeof siteKey === 'string' && siteKey.trim()) ||
    import.meta.env.VITE_TURNSTILE_SITE_KEY ||
    FALLBACK_INTERACTIVE_TEST_SITE_KEY

  useEffect(() => {
    let active = true
    setLoadError(null)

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
          sitekey: resolvedSiteKey,
          action,
          theme,
          appearance: 'always',
          language: 'vi',
          retry: 'auto',
          'refresh-expired': 'auto',
          callback: (token) => {
            onVerifyRef.current?.(token)
          },
          'expired-callback': () => {
            onExpireRef.current?.()
          },
          'error-callback': (errCode) => {
            setLoadError('Xác thực bảo mật gặp sự cố. Vui lòng thử lại.')
            onErrorRef.current?.(errCode)
          },
        })
      })
      .catch((err) => {
        if (!active) return
        setLoadError(err?.message || 'Cloudflare Turnstile hiện không khả dụng.')
        onErrorRef.current?.(err)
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
  }, [resolvedSiteKey, action, theme, resetKey, retryTick])

  if (loadError) {
    return (
      <div className="my-2 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
        <p>{loadError}</p>
        <button
          type="button"
          onClick={() => setRetryTick((t) => t + 1)}
          className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-400/25"
        >
          Tải lại xác thực
        </button>
      </div>
    )
  }

  return <div ref={containerRef} className="my-2 flex min-h-[66px] items-center justify-center" />
}

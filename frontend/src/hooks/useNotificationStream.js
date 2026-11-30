import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { getNotificationStreamUrl } from '@/services/notifications.js'

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 15000]

/**
 * Keeps a resilient SSE notification subscription active and emits desktop toast events immediately.
 */
export function useNotificationStream({ enabled = true, token }) {
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!enabled || !token) return undefined

    let disposed = false
    let source = null
    let reconnectTimer = null
    let retryAttempt = 0

    const invalidateNotificationQueries = () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] })
      queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] })
    }

    const handleNotification = (event) => {
      try {
        const data = JSON.parse(event.data)
        if (data?.title) {
          window.dispatchEvent(
            new CustomEvent('eventhub:desktop-notification', {
              detail: data,
            }),
          )
        }
      } catch {
        // Ignore malformed SSE payload
      }
      invalidateNotificationQueries()
    }

    const handleUnreadCount = () => {
      invalidateNotificationQueries()
    }

    const cleanupSource = () => {
      if (!source) return
      source.removeEventListener('connected', handleConnected)
      source.removeEventListener('notification', handleNotification)
      source.removeEventListener('unread_count', handleUnreadCount)
      source.onerror = null
      source.close()
      source = null
    }

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
    }

    function handleConnected() {
      retryAttempt = 0
    }

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return
      const delay = RECONNECT_DELAYS_MS[Math.min(retryAttempt, RECONNECT_DELAYS_MS.length - 1)]
      retryAttempt += 1
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null
        connect()
      }, delay)
    }

    function connect() {
      if (disposed) return
      clearReconnectTimer()
      cleanupSource()

      const nextSource = new EventSource(getNotificationStreamUrl(token))
      nextSource.addEventListener('connected', handleConnected)
      nextSource.addEventListener('notification', handleNotification)
      nextSource.addEventListener('unread_count', handleUnreadCount)
      nextSource.onerror = () => {
        cleanupSource()
        scheduleReconnect()
      }
      source = nextSource
    }

    const handleVisibilityOrOnline = () => {
      if (disposed) return
      if (document.visibilityState === 'hidden') return
      if (!source || source.readyState === EventSource.CLOSED) {
        retryAttempt = 0
        connect()
      }
    }

    connect()
    document.addEventListener('visibilitychange', handleVisibilityOrOnline)
    window.addEventListener('online', handleVisibilityOrOnline)

    return () => {
      disposed = true
      clearReconnectTimer()
      cleanupSource()
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline)
      window.removeEventListener('online', handleVisibilityOrOnline)
    }
  }, [enabled, token, queryClient])
}

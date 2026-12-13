import { http } from './http'

const baseURL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3000/api'

/**
 * Service for Virtual Waiting Room API calls
 */
export const waitingRoomService = {
  /**
   * Join the Virtual Waiting Room or recover an existing queue session
   */
  async joinQueue(eventId, sessionId = null, captchaToken = null) {
    const headers = {}
    if (captchaToken) {
      headers['x-turnstile-token'] = captchaToken
    }
    const res = await http.post(
      `/events/${eventId}/queue/join`,
      {
        session_id: sessionId,
        ...(captchaToken ? { captcha_token: captchaToken } : {}),
      },
      { headers }
    )
    return res.data?.data || res.data
  },

  /**
   * Get queue status and position (fallback polling)
   */
  async getQueueStatus(eventId, sessionId) {
    const res = await http.get(`/events/${eventId}/queue/status`, {
      params: { sessionId },
    })
    return res.data?.data || res.data
  },

  /**
   * Renew Active Booking Lease via Heartbeat
   */
  async heartbeat(eventId, sessionId = null, bookingToken = null) {
    const headers = {}
    if (bookingToken) headers['x-booking-token'] = bookingToken
    if (sessionId) headers['x-queue-session-id'] = sessionId

    const res = await http.post(
      `/events/${eventId}/queue/heartbeat`,
      {
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(bookingToken ? { booking_token: bookingToken } : {}),
      },
      { headers }
    )
    return res.data?.data || res.data
  },

  /**
   * Build SSE Stream URL
   */
  getStreamUrl(eventId, sessionId) {
    const cleanBase = String(baseURL).replace(/\/$/, '')
    return `${cleanBase}/events/${encodeURIComponent(eventId)}/queue/stream?sessionId=${encodeURIComponent(sessionId)}`
  },

  /**
   * Leave the queue voluntarily
   */
  async leaveQueue(eventId, sessionId) {
    const res = await http.post(`/events/${eventId}/queue/leave`, {
      session_id: sessionId,
    })
    return res.data?.data || res.data
  },

  /**
   * Admin: Get Live Queue Statistics
   */
  async getAdminStats(eventId) {
    const res = await http.get(`/events/${eventId}/queue/admin/stats`)
    return res.data?.data || res.data
  },

  /**
   * Admin: Update Queue Configuration
   */
  async updateConfig(eventId, payload) {
    const res = await http.put(`/events/${eventId}/queue/admin/config`, payload)
    return res.data?.data || res.data
  },

  /**
   * Admin: Pause Queue
   */
  async pauseQueue(eventId) {
    const res = await http.post(`/events/${eventId}/queue/admin/pause`)
    return res.data?.data || res.data
  },

  /**
   * Admin: Resume Queue
   */
  async resumeQueue(eventId) {
    const res = await http.post(`/events/${eventId}/queue/admin/resume`)
    return res.data?.data || res.data
  },
}

import { http } from '@/services/http.js'

// Organizer Rescheduling APIs
export async function fetchOrganizerRescheduleContext(eventId) {
  const response = await http.get(`/organizer/events/${eventId}/reschedule-context`)
  return response.data.data
}

export async function fetchOrganizerRescheduleRequests(eventId) {
  const response = await http.get(`/organizer/events/${eventId}/reschedule-requests`)
  return response.data.data
}

export async function checkSessionRescheduleCompatibility(eventId, sessionId, payload) {
  const response = await http.post(
    `/organizer/events/${eventId}/sessions/${sessionId}/reschedule-compatibility`,
    payload,
  )
  return response.data.data
}

export async function submitOrganizerRescheduleRequest(eventId, payload) {
  const response = await http.post(`/organizer/events/${eventId}/reschedule-requests`, payload)
  return response.data.data
}

export async function reopenOrganizerRescheduledSales(eventId, requestId, payload = {}) {
  const response = await http.post(
    `/organizer/events/${eventId}/reschedule-requests/${requestId}/reopen-sales`,
    payload,
  )
  return response.data.data
}

// Admin Rescheduling APIs
export async function fetchAdminRescheduleRequests(params = {}) {
  const response = await http.get('/admin/events/reschedule-requests', { params })
  return response.data.data
}

export async function fetchAdminRescheduleDetail(requestId) {
  const response = await http.get(`/admin/events/reschedule-requests/${requestId}`)
  return response.data.data
}

export async function approveAdminRescheduleRequest(requestId, payload = {}) {
  const response = await http.post(`/admin/events/reschedule-requests/${requestId}/approve`, payload)
  return response.data.data
}

export async function rejectAdminRescheduleRequest(requestId, payload) {
  const response = await http.post(`/admin/events/reschedule-requests/${requestId}/reject`, payload)
  return response.data.data
}

export async function completeAdminRescheduleRequest(requestId, payload = {}) {
  const response = await http.post(`/admin/events/reschedule-requests/${requestId}/complete`, payload)
  return response.data.data
}

export async function resendAdminRescheduleNotifications(requestId, payload = {}) {
  const response = await http.post(`/admin/events/reschedule-requests/${requestId}/resend-notifications`, payload)
  return response.data.data
}

export async function resolveAdminExpiredRescheduleResponse(responseId, payload) {
  const response = await http.post(`/admin/events/reschedule-responses/${responseId}/resolve`, payload)
  return response.data.data
}

// Customer Rescheduling APIs
export async function fetchMyRescheduleResponses(params = {}) {
  const response = await http.get('/reschedules/my-responses', { params })
  return response.data.data
}

export async function acceptRescheduleSchedule(responseId, payload = {}) {
  const response = await http.post(`/reschedules/responses/${responseId}/accept`, payload)
  return response.data.data
}

export async function requestRescheduleTicketRefund(responseId, payload = {}) {
  const response = await http.post(`/reschedules/responses/${responseId}/refund`, payload)
  return response.data.data
}

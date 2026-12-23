import { http } from '@/services/http.js'

export async function fetchEvents(params = {}) {
  const response = await http.get('/events', { params })
  return response.data.data
}

export async function fetchEventCategories() {
  const response = await http.get('/events/categories')
  return response.data.data
}

export async function fetchAdminEventCategories() {
  const response = await http.get('/admin/event-categories')
  return response.data.data
}

export async function createAdminEventCategory(payload) {
  const response = await http.post('/admin/event-categories', payload)
  return response.data.data
}

export async function updateAdminEventCategory(categoryId, payload) {
  const response = await http.patch(`/admin/event-categories/${categoryId}`, payload)
  return response.data.data
}

export async function deleteAdminEventCategory(categoryId) {
  const response = await http.delete(`/admin/event-categories/${categoryId}`)
  return response.data.data
}

export async function fetchEventDetail(identifier, { includeDescription = true } = {}) {
  const encoded = encodeURIComponent(String(identifier || '').trim());
  const response = await http.get(`/events/${encoded}`, {
    params: includeDescription ? undefined : { includeDescription: 'false' },
  })
  return response.data.data
}

export async function fetchEventDescription(identifier) {
  const encoded = encodeURIComponent(String(identifier || '').trim());
  const response = await http.get(`/events/${encoded}/description`)
  return response.data.data
}

export async function fetchSessionSeats(sessionId, params = {}) {
  const response = await http.get(`/events/sessions/${sessionId}/seats`, { params })
  return response.data.data
}

export async function checkTicketAvailability(payload) {
  const response = await http.post('/events/availability/check', payload)
  return response.data.data
}


export async function holdSeats(payload, idempotencyKey = null, captchaToken = null) {
  const headers = {}
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  if (captchaToken) headers['x-turnstile-token'] = captchaToken
  const response = await http.post(
    '/events/availability/hold',
    captchaToken ? { ...payload, captcha_token: captchaToken } : payload,
    { headers }
  )
  return response.data.data
}

export async function releaseSeatHolds(payload) {
  const response = await http.post('/events/availability/release', payload)
  return response.data.data
}

export async function fetchActiveHold(identifier) {
  const encoded = encodeURIComponent(String(identifier || '').trim())
  const response = await http.get(`/events/${encoded}/active-hold`)
  return response.data.data
}

export async function cancelActiveHold(identifier) {
  const encoded = encodeURIComponent(String(identifier || '').trim())
  const response = await http.post(`/events/${encoded}/hold/cancel`)
  return response.data.data
}

export async function fetchFavoriteEvents() {
  const response = await http.get('/events/favorites/me')
  return response.data.data
}

export async function addFavorite(eventId) {
  const response = await http.post(`/events/${eventId}/favorite`)
  return response.data.data
}

export async function removeFavorite(eventId) {
  const response = await http.delete(`/events/${eventId}/favorite`)
  return response.data.data
}

export async function toggleFavorite(eventId) {
  const response = await http.post(`/events/${eventId}/favorite/toggle`)
  return response.data.data
}

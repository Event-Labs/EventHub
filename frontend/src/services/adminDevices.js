import { http } from './http.js'
import { getAuthToken } from '@/lib/auth.js'

export async function fetchAdminDevices(params = {}) {
  const response = await http.get('/admin/devices', { params })
  return response.data.data
}

export async function fetchAssignableEvents() {
  const response = await http.get('/admin/devices/events')
  return response.data.data
}

export async function fetchAssignableEventGates(eventId) {
  const response = await http.get(`/admin/devices/events/${eventId}/gates`)
  return response.data.data
}

export async function fetchAdminDeviceDetail(deviceId) {
  const response = await http.get(`/admin/devices/${deviceId}`)
  return response.data.data
}

export async function fetchAdminDeviceHistory(deviceId, params = {}) {
  const response = await http.get(`/admin/devices/${deviceId}/history`, { params })
  return response.data.data
}

export async function approveAdminDevice(deviceId, payload) {
  const response = await http.post(`/admin/devices/${deviceId}/approve`, payload)
  return response.data.data
}

export async function updateAdminDevice(deviceId, payload) {
  const response = await http.patch(`/admin/devices/${deviceId}`, payload)
  return response.data.data
}

export async function disableAdminDevice(deviceId) {
  const response = await http.post(`/admin/devices/${deviceId}/disable`)
  return response.data.data
}

export async function enableAdminDevice(deviceId) {
  const response = await http.post(`/admin/devices/${deviceId}/enable`)
  return response.data.data
}

export async function revokeAdminDevice(deviceId) {
  const response = await http.post(`/admin/devices/${deviceId}/revoke`)
  return response.data.data
}

export async function resetAdminDevicePairing(deviceId) {
  const response = await http.post(`/admin/devices/${deviceId}/reset-pairing`)
  return response.data.data
}

export async function deleteAdminDevice(deviceId) {
  const response = await http.delete(`/admin/devices/${deviceId}`)
  return response.data.data
}

export async function fetchAdminDeviceLiveStatus(deviceId) {
  const response = await http.get(`/admin/devices/${deviceId}/live-status`)
  return response.data.data
}

export async function sendAdminDeviceCommand(deviceId, payload) {
  const response = await http.post(`/admin/devices/${deviceId}/command`, payload)
  return response.data.data
}

export async function confirmAdminDeviceTicket(deviceId, ticketCode) {
  const response = await http.post(`/admin/devices/${deviceId}/confirm-ticket`, {
    ticket_code: ticketCode,
  })
  return response.data.data
}

export function getAdminDeviceStreamUrl(deviceId, cacheBust = '') {
  const baseURL = String(http.defaults.baseURL || 'http://localhost:3000/api').replace(/\/$/, '')
  const token = getAuthToken() || ''
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  if (cacheBust) params.set('t', String(cacheBust))
  return `${baseURL}/admin/devices/${deviceId}/stream?${params.toString()}`
}

export function getAdminDeviceLiveEventsUrl(deviceId) {
  const baseURL = String(http.defaults.baseURL || 'http://localhost:3000/api').replace(/\/$/, '')
  const token = getAuthToken() || ''
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  return `${baseURL}/admin/devices/${deviceId}/stream-events?${params.toString()}`
}


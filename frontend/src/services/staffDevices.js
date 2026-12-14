import { http } from './http.js'
import { getAuthToken } from '@/lib/auth.js'

export async function fetchStaffDevices(params = {}) {
  const response = await http.get('/staff/devices', { params })
  return response.data.data
}

export async function fetchStaffDeviceDetail(deviceId) {
  const response = await http.get(`/staff/devices/${deviceId}`)
  return response.data.data
}

export async function fetchStaffDeviceHistory(deviceId, params = {}) {
  const response = await http.get(`/staff/devices/${deviceId}/history`, { params })
  return response.data.data
}

export async function updateStaffDevice(deviceId, payload) {
  const response = await http.patch(`/staff/devices/${deviceId}`, payload)
  return response.data.data
}

export async function disableStaffDevice(deviceId) {
  const response = await http.post(`/staff/devices/${deviceId}/disable`)
  return response.data.data
}

export async function enableStaffDevice(deviceId) {
  const response = await http.post(`/staff/devices/${deviceId}/enable`)
  return response.data.data
}

export async function fetchStaffDeviceLiveStatus(deviceId) {
  const response = await http.get(`/staff/devices/${deviceId}/live-status`)
  return response.data.data
}

export async function sendStaffDeviceCommand(deviceId, payload) {
  const response = await http.post(`/staff/devices/${deviceId}/command`, payload)
  return response.data.data
}

export async function confirmStaffDeviceTicket(deviceId, ticketCode) {
  const response = await http.post(`/staff/devices/${deviceId}/confirm-ticket`, {
    ticket_code: ticketCode,
  })
  return response.data.data
}

export function getStaffDeviceStreamUrl(deviceId, cacheBust = '') {
  const baseURL = String(http.defaults.baseURL || 'http://localhost:3000/api').replace(/\/$/, '')
  const token = getAuthToken() || ''
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  if (cacheBust) params.set('t', String(cacheBust))
  return `${baseURL}/staff/devices/${deviceId}/stream?${params.toString()}`
}

export function getStaffDeviceLiveEventsUrl(deviceId) {
  const baseURL = String(http.defaults.baseURL || 'http://localhost:3000/api').replace(/\/$/, '')
  const token = getAuthToken() || ''
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  return `${baseURL}/staff/devices/${deviceId}/stream-events?${params.toString()}`
}

export const staffDeviceApiAdapter = {
  fetchLiveStatus: fetchStaffDeviceLiveStatus,
  sendCommand: sendStaffDeviceCommand,
  fetchHistory: fetchStaffDeviceHistory,
  updateDevice: updateStaffDevice,
  confirmTicket: confirmStaffDeviceTicket,
  getStreamUrl: getStaffDeviceStreamUrl,
  getLiveEventsUrl: getStaffDeviceLiveEventsUrl,
}


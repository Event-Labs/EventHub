import { http } from './http.js'

export async function fetchAdminServersHealth() {
  const response = await http.get('/admin/servers-health', {
    timeout: 8000,
  })
  return response.data.data
}


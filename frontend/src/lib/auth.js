const AUTH_TOKEN_KEY = 'eventhub-token'
const AUTH_USER_KEY = 'eventhub-user'
const AUTH_FLAG_KEY = 'eventhub-auth'
const REMEMBER_LOGIN_KEY = 'eventhub-remember-login'
const REMEMBERED_EMAIL_KEY = 'eventhub-remembered-email'

function dispatchAuthEvent(detail) {
  window.dispatchEvent(new CustomEvent(AUTH_FLAG_KEY, { detail }))
}

function getStorageValue(key) {
  return localStorage.getItem(key) || sessionStorage.getItem(key)
}

export function getAuthToken() {
  return getStorageValue(AUTH_TOKEN_KEY)
}

export function getStoredUser() {
  const raw = getStorageValue(AUTH_USER_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    clearAuthSession()
    return null
  }
}

export function getStoredUserKey(user = getStoredUser()) {
  return user?.id || user?.user_id || user?._id || user?.email || null
}

export function isAuthenticated() {
  return Boolean(getAuthToken())
}

export function getRememberedEmail() {
  return localStorage.getItem(REMEMBERED_EMAIL_KEY) || ''
}

export function setRememberedEmail(email) {
  if (email && typeof email === 'string') {
    localStorage.setItem(REMEMBERED_EMAIL_KEY, email.trim())
  } else {
    localStorage.removeItem(REMEMBERED_EMAIL_KEY)
  }
}

export function clearRememberedEmail() {
  localStorage.removeItem(REMEMBERED_EMAIL_KEY)
}

export function getRememberLoginPreference() {
  const pref = localStorage.getItem(REMEMBER_LOGIN_KEY)
  if (pref === 'false') return false
  if (pref === 'true') return true
  return true
}

export function setRememberLoginPreference(remember) {
  localStorage.setItem(REMEMBER_LOGIN_KEY, remember ? 'true' : 'false')
}

export function setAuthSession({ accessToken, user, remember = true, email = null }) {
  clearAuthSession({ dispatch: false })
  const storage = remember ? localStorage : sessionStorage
  storage.setItem(AUTH_TOKEN_KEY, accessToken)
  storage.setItem(AUTH_USER_KEY, JSON.stringify(user))
  storage.setItem(AUTH_FLAG_KEY, 'true')
  setRememberLoginPreference(remember)
  if (remember) {
    const emailToSave = email || user?.email
    if (emailToSave) {
      setRememberedEmail(emailToSave)
    }
  } else {
    clearRememberedEmail()
  }
  dispatchAuthEvent({ type: 'login', userKey: getStoredUserKey(user) })
}

export function clearAuthSession({ dispatch = true } = {}) {
  for (const storage of [localStorage, sessionStorage]) {
    storage.removeItem(AUTH_TOKEN_KEY)
    storage.removeItem(AUTH_USER_KEY)
    storage.removeItem(AUTH_FLAG_KEY)
    storage.removeItem('eventhub-booking-draft')

    // Clean up all event-specific booking drafts
    try {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i)
        if (key && key.startsWith('eventhub-booking-draft')) {
          storage.removeItem(key)
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }
  localStorage.setItem(AUTH_FLAG_KEY, 'false')
  if (dispatch) dispatchAuthEvent({ type: 'logout' })
}

export function updateStoredUser(userPatch) {
  const currentUser = getStoredUser() || {}
  const nextUser = { ...currentUser, ...userPatch }
  const storage = localStorage.getItem(AUTH_TOKEN_KEY) ? localStorage : sessionStorage
  storage.setItem(AUTH_USER_KEY, JSON.stringify(nextUser))
  dispatchAuthEvent({ type: 'user-updated', userKey: getStoredUserKey(nextUser) })
  return nextUser
}

export function updateAuthToken(newAccessToken) {
  if (!newAccessToken) return
  if (localStorage.getItem(AUTH_TOKEN_KEY)) {
    localStorage.setItem(AUTH_TOKEN_KEY, newAccessToken)
  } else if (sessionStorage.getItem(AUTH_TOKEN_KEY)) {
    sessionStorage.setItem(AUTH_TOKEN_KEY, newAccessToken)
  } else {
    const remember = getRememberLoginPreference()
    const storage = remember ? localStorage : sessionStorage
    storage.setItem(AUTH_TOKEN_KEY, newAccessToken)
  }
}

export function getUserRoles(user) {
  const rawRoles = [
    user?.role,
    user?.role?.name,
    ...(Array.isArray(user?.roles) ? user.roles : []),
  ].filter(Boolean)

  return rawRoles
    .map((role) => (typeof role === 'string' ? role : role?.name || role?.code))
    .filter(Boolean)
    .map((role) => role.toLowerCase())
}

export function isAdminUser(user) {
  return getUserRoles(user).some((role) =>
    ['admin', 'super_admin', 'superadmin', 'administrator'].includes(role),
  )
}

export function sanitizeRedirectPath(redirectPath = '/') {
  if (!redirectPath || typeof redirectPath !== 'string') return '/'
  const trimmed = redirectPath.trim()
  // Only allow safe same-origin relative paths (reject //evil.com, /\evil.com, https://..., javascript:...)
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return '/'
  }
  return trimmed
}

export function getPostLoginPath(user, redirectPath = '/') {
  const safePath = sanitizeRedirectPath(redirectPath)

  if (isAdminUser(user)) {
    return safePath.startsWith('/admin') ? safePath : '/admin'
  }

  const roles = getUserRoles(user)
  if (roles.includes('organizer')) {
    return safePath.startsWith('/organizer') ? safePath : '/organizer'
  }
  if (roles.includes('staff')) {
    return safePath.startsWith('/staff') ? safePath : '/staff'
  }

  if (
    safePath.startsWith('/admin') ||
    safePath.startsWith('/organizer') ||
    safePath.startsWith('/staff')
  ) {
    return '/'
  }

  return safePath || '/'
}

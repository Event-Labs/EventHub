export const BOOKING_DRAFT_KEY = 'eventhub-booking-draft'

export function getEventDraftKey(eventId) {
  return eventId ? `${BOOKING_DRAFT_KEY}-${eventId}` : null
}

export function secondsLeft(expiredAt) {
  if (!expiredAt) return 0
  const ms = new Date(expiredAt).getTime() - Date.now()
  return Math.max(0, Math.floor(ms / 1000))
}

export function formatCountdown(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(s / 60)
  const rest = s % 60
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

export function hasActiveSeatHold(cart) {
  if (!cart) return false
  const expiresAt = cart.holdExpiresAt || cart.hold_expires_at
  if (!expiresAt) return false
  if (secondsLeft(expiresAt) <= 0) return false

  const hasSeats = Boolean(
    (cart.selectedSeatIds && cart.selectedSeatIds.length > 0) ||
    (cart.items && cart.items.some((item) => Number(item.quantity || 0) > 0))
  )
  return hasSeats
}

export function getResumeBookingPath(cart) {
  if (!cart) return '/events'

  // If all tickets in cart are free (0đ), the booking flow never has a payment step
  const isAllFreeTickets = Boolean(
    cart.items &&
    cart.items.length > 0 &&
    cart.items.every((it) => Number(it.ticketType?.price ?? it.ticketType?.unit_price ?? 0) === 0)
  )

  if (isAllFreeTickets) {
    if (cart.currentStep === 1) return '/booking/seats'
    if (cart.currentStep === 2) return '/booking/attendees'
    return '/booking/review'
  }

  if (cart.currentPath) return cart.currentPath
  if (cart.currentStep === 4 || cart.orderId) {
    return cart.orderId ? `/booking/payment?orderId=${cart.orderId}` : '/booking/payment'
  }
  if (cart.currentStep === 3) return '/booking/review'
  if (cart.currentStep === 2) return '/booking/attendees'
  if (cart.currentStep === 1) return '/booking/seats'

  if (cart.orderId) return `/booking/payment?orderId=${cart.orderId}`
  const hasAttendees = cart.attendees && Object.values(cart.attendees).some((a) => a?.name?.trim())
  if (hasAttendees) return '/booking/review'
  const hasSeats = Boolean(
    (cart.selectedSeatIds && cart.selectedSeatIds.length > 0) ||
    (cart.items && cart.items.some((item) => Number(item.quantity || 0) > 0))
  )
  if (hasSeats) {
    return cart.requireAttendeeInfo ? '/booking/attendees' : '/booking/review'
  }
  return '/booking/seats'
}

export function readBookingDraft(targetEventId = null) {
  if (typeof window === 'undefined') return null
  try {
    if (targetEventId) {
      const eventKey = getEventDraftKey(targetEventId)
      if (eventKey) {
        const rawEvent = window.localStorage.getItem(eventKey)
        if (rawEvent) {
          const cart = JSON.parse(rawEvent)
          if (cart) {
            const expiresAt = cart.holdExpiresAt || cart.hold_expires_at
            if (expiresAt && secondsLeft(expiresAt) <= 0) {
              window.localStorage.removeItem(eventKey)
            } else {
              return cart
            }
          }
        }
      }
    }

    const raw = window.localStorage.getItem(BOOKING_DRAFT_KEY)
    if (!raw) return null
    const cart = JSON.parse(raw)
    if (!cart) return null

    const expiresAt = cart.holdExpiresAt || cart.hold_expires_at
    if (expiresAt && secondsLeft(expiresAt) <= 0) {
      window.localStorage.removeItem(BOOKING_DRAFT_KEY)
      if (cart.eventId) {
        window.localStorage.removeItem(getEventDraftKey(cart.eventId))
      }
      return null
    }

    if (targetEventId && String(cart.eventId) !== String(targetEventId)) {
      return null
    }

    return cart
  } catch {
    return null
  }
}

export function saveBookingDraft(cart, source = 'booking-flow') {
  if (typeof window === 'undefined' || !cart) return
  try {
    const raw = JSON.stringify(cart)
    if (cart.eventId) {
      const eventKey = getEventDraftKey(cart.eventId)
      if (eventKey) {
        window.localStorage.setItem(eventKey, raw)
      }
    }

    const existingRaw = window.localStorage.getItem(BOOKING_DRAFT_KEY)
    if (existingRaw) {
      try {
        const existingCart = JSON.parse(existingRaw)
        // If an existing main draft has an active seat hold for another event,
        // do not overwrite the main draft with a cart that has no active hold.
        if (
          existingCart &&
          String(existingCart.eventId) !== String(cart.eventId) &&
          hasActiveSeatHold(existingCart) &&
          !hasActiveSeatHold(cart)
        ) {
          return
        }
      } catch { }
    }

    window.localStorage.setItem(BOOKING_DRAFT_KEY, raw)
    try {
      window.dispatchEvent(new CustomEvent('eventhub-booking-draft-updated', { detail: { cart, source } }))
    } catch { }
  } catch { }
}

export function clearBookingDraft(eventId = null, { reason = 'cleared' } = {}) {
  if (typeof window === 'undefined') return
  let clearedHoldExpiresAt = null
  try {
    if (eventId) {
      const eventDraftKey = getEventDraftKey(eventId)
      const eventDraftRaw = eventDraftKey ? window.localStorage.getItem(eventDraftKey) : null
      if (eventDraftRaw) {
        try {
          const eventDraft = JSON.parse(eventDraftRaw)
          clearedHoldExpiresAt = eventDraft?.holdExpiresAt || eventDraft?.hold_expires_at || null
        } catch { }
      }
      if (eventDraftKey) window.localStorage.removeItem(eventDraftKey)
    }
    const mainRaw = window.localStorage.getItem(BOOKING_DRAFT_KEY)
    if (mainRaw) {
      try {
        const mainCart = JSON.parse(mainRaw)
        if (
          !eventId ||
          !mainCart?.eventId ||
          String(mainCart?.eventId) === String(eventId) ||
          String(mainCart?.eventSlug) === String(eventId)
        ) {
          clearedHoldExpiresAt = mainCart?.holdExpiresAt || mainCart?.hold_expires_at || clearedHoldExpiresAt
          window.localStorage.removeItem(BOOKING_DRAFT_KEY)
          if (mainCart?.eventId) {
            window.localStorage.removeItem(getEventDraftKey(mainCart.eventId))
          }
        }
      } catch { }
    }
    if (!eventId) {
      window.localStorage.removeItem(BOOKING_DRAFT_KEY)
    }

    try {
      window.sessionStorage.removeItem(BOOKING_DRAFT_KEY)
      if (eventId) {
        window.sessionStorage.removeItem(getEventDraftKey(eventId))
      }
    } catch { }

    // Sweep any leftover booking draft keys in localStorage
    const keysToRemove = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(BOOKING_DRAFT_KEY)) {
        if (!eventId || k.includes(String(eventId))) {
          keysToRemove.push(k)
        }
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k))

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('eventhub-booking-draft-cleared', {
        detail: { eventId, reason, holdExpiresAt: clearedHoldExpiresAt }
      }))
    }
  } catch { }
}

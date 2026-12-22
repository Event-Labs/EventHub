const CHUNK_RELOAD_KEY = 'eventhub_chunk_reload_at'
const CHUNK_RELOAD_COOLDOWN_MS = 15000

const DYNAMIC_IMPORT_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading chunk \d+ failed/i

export function isDynamicImportError(error) {
  if (!error) return false
  const message = typeof error === 'string' ? error : (error.message || String(error))
  return DYNAMIC_IMPORT_ERROR_PATTERN.test(message)
}

export function tryRecoverFromChunkError(error) {
  if (!isDynamicImportError(error)) return false
  if (typeof window === 'undefined') return false

  try {
    const now = Date.now()
    const lastReloadAt = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0)
    if (lastReloadAt && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now))
  } catch {
    // Ignore storage errors in restricted environments
  }

  window.location.reload()
  return true
}


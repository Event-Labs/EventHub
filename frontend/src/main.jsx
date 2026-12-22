import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AppProviders } from './providers/AppProviders.jsx'
import { tryRecoverFromChunkError } from './utils/chunkRecovery.js'

window.addEventListener('vite:preloadError', (event) => {
  if (tryRecoverFromChunkError(event?.payload || new Error('Failed to fetch dynamically imported module'))) {
    event.preventDefault()
  }
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
)

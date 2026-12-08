import React from 'react'
import ReactDOM from 'react-dom/client'
import './i18n'
import App from './App.tsx'
import './styles.css'
import { applyTheme } from '@pd/ui'
import { startDesktopTheme } from './theme/desktopTheme'

// Pinned to dark, matching the inline script in index.html. Most desktop
// screens still paint hardcoded dark colours instead of the theme tokens, so
// following a light OS would turn only the token-driven parts (dialogs,
// toasts, login) white inside an otherwise dark window. Go back to
// watchSystemTheme() once the screens read the tokens.
applyTheme('dark')

// The account's uploaded theme, fetched by Rust and cached for offline starts
// (src/theme/desktopTheme.ts). Without one the bundled styles are the look.
startDesktopTheme()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

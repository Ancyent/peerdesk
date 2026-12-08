import React from 'react'
import ReactDOM from 'react-dom/client'
import './i18n'
import App from './App.tsx'
import './styles.css'
import { watchSystemTheme } from '@pd/ui'
import { startDesktopTheme } from './theme/desktopTheme'

// Matches the inline script in index.html and keeps tracking the OS preference
// while the stored choice is 'system'. Desktop has no theme picker in its own
// Settings yet, so today this only follows the OS.
watchSystemTheme()

// The account's uploaded theme, fetched by Rust and cached for offline starts
// (src/theme/desktopTheme.ts). Without one the bundled styles are the look.
startDesktopTheme()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

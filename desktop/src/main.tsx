import React from 'react'
import ReactDOM from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import './i18n'
import App from './App.tsx'
import { HostBar } from './host/HostBar'
import { SessionWindow } from './sessions/SessionWindow'
import { sessionOf } from './sessions/bridge'
import './styles.css'
import { startAppearance } from './theme/appearance'
import { startDesktopTheme } from './theme/desktopTheme'
import { guardWindow } from './windowGuard'

if (!import.meta.env.DEV) guardWindow()

// Light/dark choice from Settings > General; dark until the user picks
// otherwise (src/theme/appearance.ts). Matches the inline script in index.html.
startAppearance()

// The account's uploaded theme, fetched by Rust and cached for offline starts
// (src/theme/desktopTheme.ts). Without one the bundled styles are the look.
startDesktopTheme()

// Every window loads this page; its label says which one it is
// (src-tauri/src/windows.rs).
const label = getCurrentWindow().label
const viewed = sessionOf(label)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {viewed !== null ? <SessionWindow peerId={viewed} /> : label === 'hostbar' ? <HostBar /> : <App />}
  </React.StrictMode>,
)

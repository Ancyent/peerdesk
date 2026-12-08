import React from 'react'
import ReactDOM from 'react-dom/client'
import './i18n'
import App from './App.tsx'
import './styles.css'
import { startAppearance } from './theme/appearance'
import { startDesktopTheme } from './theme/desktopTheme'

// Light/dark choice from Settings > General; dark until the user picks
// otherwise (src/theme/appearance.ts). Matches the inline script in index.html.
startAppearance()

// The account's uploaded theme, fetched by Rust and cached for offline starts
// (src/theme/desktopTheme.ts). Without one the bundled styles are the look.
startDesktopTheme()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

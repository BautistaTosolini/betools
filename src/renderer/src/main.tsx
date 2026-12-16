import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import '@fontsource-variable/inter'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import './styles.css'
import './theme.css'
import './theme-industrial.css'
import './theme-industrial-light.css'
import { initTheme } from './theme'
import { App } from './App'
import { AuthGate } from './components/AuthGate'

initTheme()
createRoot(document.getElementById('root')!).render(
  <AuthGate>
    <App />
  </AuthGate>
)

import type { Theme } from '../../shared/types'

// The theme lives in settings.json (main process, the source of truth). A copy in localStorage lets it be applied
// synchronously at startup, before the settings arrive over IPC, so the window does not flash the wrong theme.
const KEY = 'betools.theme'
export const DEFAULT_THEME: Theme = 'industrial'
export const THEME_EVENT = 'betools-theme'

export function currentTheme(): Theme {
  // No theme class (the web client only loads styles.css) behaves like Classic.
  const c = document.documentElement.classList
  if (!c.contains('theme-industrial')) return 'classic'
  return c.contains('theme-light') ? 'industrial-light' : 'industrial'
}

export function applyTheme(t: Theme): void {
  const root = document.documentElement
  // Industrial light is Industrial dark with a light palette on top (theme-industrial-light.css).
  root.classList.toggle('theme-industrial', t !== 'classic')
  root.classList.toggle('theme-light', t === 'industrial-light')
  root.classList.toggle('theme-classic', t === 'classic')
  try {
    localStorage.setItem(KEY, t)
  } catch {
    // storage unavailable: the setting still applies through IPC
  }
  window.dispatchEvent(new Event(THEME_EVENT))
}

// Applies the cached theme right away, then reconciles with the persisted setting.
export function initTheme(): void {
  let cached: string | null = null
  try {
    cached = localStorage.getItem(KEY)
  } catch {
    // ignore
  }
  applyTheme(cached === 'classic' || cached === 'industrial' || cached === 'industrial-light' ? cached : DEFAULT_THEME)
  void window.clawhip.getSettings().then((s) => {
    if (s.theme && s.theme !== currentTheme()) applyTheme(s.theme)
  })
}

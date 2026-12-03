import { useEffect, useState } from 'react'
import type { Settings, Theme } from '../../../shared/types'
import { applyTheme } from '../theme'

const THEMES: { key: Theme; label: string }[] = [
  { key: 'industrial', label: 'Industrial dark' },
  { key: 'classic', label: 'Classic' }
]

const OPTIONS: { key: keyof Omit<Settings, 'theme'>; label: string; hint: string }[] = [
  { key: 'autostart', label: 'Open at login', hint: 'Starts hidden in the tray' },
  { key: 'closeToTray', label: 'Close to tray', hint: 'The X hides the window; sessions keep running' },
  { key: 'notifications', label: 'Notifications', hint: 'When a session finishes or asks for permission' },
  { key: 'eagerStart', label: 'Start all on launch', hint: 'Otherwise each one starts when selected' },
  { key: 'remoteControl', label: 'Remote Control', hint: 'Every session, new or resumed, can be used from claude.ai and the phone. Applies on (re)start' }
]

export function SettingsMenu() {
  const [s, setS] = useState<Settings | null>(null)

  useEffect(() => {
    window.clawhip.getSettings().then(setS)
  }, [])

  if (!s) return null
  return (
    <>
      <div className="settings">
        <div className="menu-title">Settings</div>
        <div className="theme-pick">
          <span className="theme-pick-label">Theme</span>
          <div className="seg" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.key}
                role="radio"
                aria-checked={s.theme === t.key}
                className={s.theme === t.key ? 'on' : ''}
                data-testid={`theme-${t.key}`}
                onClick={async () => {
                  applyTheme(t.key)
                  setS(await window.clawhip.updateSettings({ theme: t.key }))
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {OPTIONS.map((o) => (
          <label key={o.key} className="check">
            <input
              type="checkbox"
              checked={s[o.key]}
              onChange={async (e) => setS(await window.clawhip.updateSettings({ [o.key]: e.target.checked }))}
            />
            <span>
              {o.label}
              <small>{o.hint}</small>
            </span>
          </label>
        ))}
        <p className="muted small">
          Shortcuts: Ctrl+1..9 go to session · Ctrl+Tab next · Ctrl+Shift+N new · Ctrl+Shift+C/V copy/paste · Shift+Enter newline · Ctrl+Enter send now (skip the queue)
        </p>
      </div>
    </>
  )
}

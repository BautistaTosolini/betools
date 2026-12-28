import type { Settings, Theme } from '../../../shared/types'
import { applyTheme } from '../theme'
import { updateSettings, useSettings } from '../settings'
import { Modal } from './Modal'

const THEMES: { key: Theme; label: string }[] = [
  { key: 'industrial', label: 'Industrial dark' },
  { key: 'industrial-light', label: 'Industrial light' }
]

type Flag = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]

const USAGE: { key: Flag; label: string; hint: string }[] = [
  { key: 'usageSession', label: 'Model and context', hint: 'Model of the selected session and how full its context window is' },
  { key: 'usageLimits', label: 'Plan limits', hint: '5-hour and weekly usage of your plan, with the time each one resets' },
  { key: 'usageToday', label: 'Tokens today', hint: 'Tokens used today across all Claude Code sessions' }
]

const GENERAL: { key: Flag; label: string; hint: string }[] = [
  { key: 'autostart', label: 'Open at login', hint: 'Starts hidden in the tray' },
  { key: 'closeToTray', label: 'Close to tray', hint: 'The X hides the window; sessions keep running' },
  { key: 'notifications', label: 'Notifications', hint: 'When a session finishes or asks for permission' },
  { key: 'eagerStart', label: 'Start all on launch', hint: 'Otherwise each one starts when selected' },
  { key: 'remoteControl', label: 'Remote Control', hint: 'Every session, new or resumed, can be used from claude.ai and the phone. Applies on (re)start' }
]

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const s = useSettings()
  if (!s) return null

  const toggles = (list: typeof GENERAL) =>
    list.map((o) => (
      <label key={o.key} className="check">
        <input type="checkbox" data-testid={`setting-${o.key}`} checked={s[o.key]} onChange={(e) => void updateSettings({ [o.key]: e.target.checked })} />
        <span>
          {o.label}
          <small>{o.hint}</small>
        </span>
      </label>
    ))

  return (
    <Modal title="Settings" className="settings-dialog" onClose={onClose}>
        <section>
          <h3>Appearance</h3>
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
                  onClick={() => {
                    applyTheme(t.key)
                    void updateSettings({ theme: t.key })
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </section>
        <section>
          <h3>Usage bar</h3>
          <p className="muted small">Shown under the message box. Turn everything off to hide it.</p>
          {toggles(USAGE)}
        </section>
        <section>
          <h3>General</h3>
          {toggles(GENERAL)}
          <label className="setting-number">
            <span>
              Memory limit per session (GB)
              <small>Over it, only the process that uses the most is stopped, not betools. 0 = no limit. Needs systemd. Applies on (re)start</small>
            </span>
            <input
              type="number"
              min={0}
              step={1}
              data-testid="setting-memoryLimitGb"
              defaultValue={s.memoryLimitGb}
              onBlur={(e) => {
                const n = Number(e.target.value)
                // Claude alone needs more than half a GB.
                if (e.target.value === '' || !(n === 0 || n >= 1)) e.target.value = String(s.memoryLimitGb)
                else void updateSettings({ memoryLimitGb: n })
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </label>
        </section>
        <p className="muted small">
          Shortcuts: Ctrl+1..9 go to session · Ctrl+Tab next · Ctrl+Shift+N new · Alt+Shift+↑/↓ move the session · Ctrl+Shift+C/V copy/paste · Shift+Enter newline · Ctrl+Enter send now (skip the queue)
        </p>
        <div className="actions">
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
    </Modal>
  )
}

import { useEffect, useState } from 'react'
import type { Settings, Theme, VoiceStatus } from '../../../shared/types'
import { voiceAvailable } from '../voice'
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

// Languages Whisper handles well; 'auto' lets it detect the language of each clip.
const LANGUAGES: [string, string][] = [
  ['auto', 'Detect automatically'],
  ['en', 'English'],
  ['es', 'Spanish'],
  ['pt', 'Portuguese'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian']
]

const GENERAL: { key: Flag; label: string; hint: string }[] = [
  { key: 'autostart', label: 'Open at login', hint: 'Starts hidden in the tray' },
  { key: 'closeToTray', label: 'Close to tray', hint: 'The X hides the window; sessions keep running' },
  { key: 'notifications', label: 'Notifications', hint: 'When a session finishes or asks for permission' },
  { key: 'eagerStart', label: 'Start all on launch', hint: 'Otherwise each one starts when selected' },
  { key: 'remoteControl', label: 'Remote Control', hint: 'Every session, new or resumed, can be used from claude.ai and the phone. Applies on (re)start' }
]

function VoiceSettings({ s }: { s: Settings }) {
  const [st, setSt] = useState<VoiceStatus | null>(null)
  useEffect(() => {
    void window.clawhip.voiceStatus().then(setSt)
  }, [s.voiceModel])
  if (!st) return null
  return (
    <section className="voice-settings">
      <h3>Voice input</h3>
      <p className="muted small">
        Dictate with the Voice button or Ctrl+Shift+Space: the words show up while you speak and each phrase goes in the box at the next pause,
        for you to review. It is transcribed on this computer with whisper.cpp; the audio is not sent anywhere.
      </p>
      {st.ready ? (
        <p className="small voice-ready" data-testid="voice-status" title={`${st.bin}\nModels in ${st.dir}`}>
          Ready: {st.live ? 'whisper-server' : st.bin?.split('/').pop()} with the <b>{st.model}</b> model.
          {!st.live && ' Text shows up at each pause; with whisper-server in the same folder it shows up while you speak.'}
        </p>
      ) : (
        <div className="small voice-setup" data-testid="voice-status">
          <p>{!st.bin && !st.live ? 'whisper.cpp was not found.' : 'No Whisper model was found.'} To set it up:</p>
          <ol>
            {!st.bin && !st.live && (
              <li>
                Build whisper.cpp (github.com/ggml-org/whisper.cpp) and put <code>whisper-server</code> and <code>whisper-cli</code> on your PATH or in{' '}
                <code>{st.dir}</code>.
              </li>
            )}
            {!st.models.length && (
              <li>
                Download a model, for example <code>ggml-base.bin</code> from huggingface.co/ggerganov/whisper.cpp, into <code>{st.dir}</code>.
              </li>
            )}
            <li>Open Settings again to check.</li>
          </ol>
        </div>
      )}
      {s.voiceLanguage === 'auto' && (
        <p className="muted small">Choose your language if you always speak the same one: detecting it makes the first phrase slower.</p>
      )}
      <div className="voice-row">
        <label>
          <span>Language</span>
          <select data-testid="voice-language" value={s.voiceLanguage} onChange={(e) => void updateSettings({ voiceLanguage: e.target.value })}>
            {LANGUAGES.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {st.models.length > 1 && (
          <label>
            <span>Model</span>
            <select data-testid="voice-model" value={st.model ?? ''} onChange={(e) => void updateSettings({ voiceModel: e.target.value })}>
              {st.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label className="voice-vocab">
        <span>Words you use</span>
        <small>Names, acronyms and English terms, so they are spelled as you write them. Separate them with commas.</small>
        <textarea
          data-testid="voice-vocabulary"
          rows={2}
          maxLength={300}
          placeholder="Claude Code, LLM, SOC 2, Kubernetes, Terraform, pull request, deploy"
          defaultValue={s.voiceVocabulary}
          onBlur={(e) => void updateSettings({ voiceVocabulary: e.target.value })}
        />
      </label>
    </section>
  )
}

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
        {voiceAvailable && <VoiceSettings s={s} />}
        <section>
          <h3>General</h3>
          {toggles(GENERAL)}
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

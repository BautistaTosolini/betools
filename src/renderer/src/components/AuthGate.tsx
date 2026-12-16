import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AuthState, LoginStep } from '../../../shared/types'
import logo from '../assets/logo.svg'

const api = window.clawhip
// Hosts with their own main process (the web build) may not have the sign-in API: there the app just opens.
const supported = typeof api.authState === 'function'

// Without a Claude session the app does not open: no session starts (each one would only ask to sign in) until the
// sign-in finishes here. If the session is lost later, this covers the app without closing anything.
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState | null>(supported ? null : 'in')
  const [opened, setOpened] = useState(!supported)
  useEffect(() => {
    if (!supported) return
    const set = (s: AuthState) => {
      setState(s)
      if (s === 'in') setOpened(true)
    }
    const off = api.onAuth(set)
    void api.authState().then(set, () => set('in'))
    return off
  }, [])
  return (
    <>
      {opened && (
        <div style={{ display: 'contents' }} inert={state === 'out'}>
          {children}
        </div>
      )}
      {state === 'out' && <SignIn again={opened} />}
    </>
  )
}

function SignIn({ again }: { again: boolean }) {
  const [step, setStep] = useState<LoginStep>({ step: 'idle' })
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const main = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const off = api.onLoginStep(setStep)
    void api.loginStep().then(setStep)
    return off
  }, [])
  const start = step.step === 'idle' || step.step === 'error'
  useEffect(() => {
    if (start) {
      setCode('')
      setCopied(false)
      main.current?.focus()
    }
  }, [start])

  return (
    <div className="signin" role="dialog" aria-modal="true" aria-labelledby="signin-title">
      <form
        className="signin-card"
        onSubmit={(e) => {
          e.preventDefault()
          void api.loginCode(code)
        }}
      >
        <div className="signin-brand">
          <img src={logo} alt="" />
          <span>betools</span>
          <span className="brand-version">v{__APP_VERSION__}</span>
        </div>
        <h1 id="signin-title">{again ? 'Your Claude session ended' : 'Sign in to Claude'}</h1>
        <p className="signin-lead">
          {again
            ? 'Sign in again to continue. Your sessions are still open behind this screen.'
            : 'betools runs Claude Code with your account. Sign in once and every session uses it.'}
        </p>
        {step.step === 'error' && (
          <p className="signin-error" role="alert">
            {step.message}
          </p>
        )}
        {start && (
          <div className="signin-actions">
            <button ref={main} type="button" className="primary" data-testid="signin" onClick={() => void api.login(false)}>
              Sign in with Claude
            </button>
            <button type="button" className="ghost" onClick={() => void api.login(true)}>
              Use an Anthropic Console account
            </button>
          </div>
        )}
        {(step.step === 'opening' || step.step === 'checking') && (
          <p className="signin-wait" role="status">
            <span className="activity-dot" /> {step.step === 'opening' ? 'Opening your browser…' : 'Signing in…'}
          </p>
        )}
        {step.step === 'waiting' && (
          <>
            <p className="signin-wait" role="status">
              <span className="activity-dot" /> Finish signing in in your browser. This screen closes by itself.
            </p>
            <div className="signin-links">
              <button type="button" className="btn-sm" onClick={() => void api.openExternal(step.url)}>
                Open the browser again
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  void api.writeClipboard(step.url)
                  setCopied(true)
                }}
              >
                {copied ? 'Link copied' : 'Copy link'}
              </button>
            </div>
            <label className="signin-code">
              <span>If the browser gives you a code</span>
              <span className="signin-row">
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code" spellCheck={false} autoComplete="off" />
                <button type="submit" disabled={!code.trim()}>
                  Continue
                </button>
              </span>
            </label>
          </>
        )}
        {!start && (
          <button type="button" className="ghost signin-cancel" onClick={() => void api.cancelLogin()}>
            Cancel
          </button>
        )}
      </form>
    </div>
  )
}

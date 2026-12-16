import { execFile } from 'node:child_process'
import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as pty from 'node-pty'
import type { AuthState, LoginStep } from '../shared/types'
import { claudeBin } from './claude-paths'
import { cleanEnv } from './pty-manager'

// Sign-in state of Claude Code, from `claude auth status` (no model call, ~0.1 s), and sign-in with
// `claude auth login`. betools never reads the credentials file: it only watches it to know when to ask again.

// Variables with which Claude Code works without a stored login (checked with 2.1.348). They can be set only for a
// folder or a session, where `claude auth status` does not see them.
export const AUTH_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
]

// Only an explicit "loggedIn": false counts as signed out. No binary, an old version without `auth`, a timeout or
// any other output let the app through: a failed check must not lock the user out.
export function parseAuthStatus(stdout: string): AuthState {
  try {
    return JSON.parse(stdout).loggedIn === false ? 'out' : 'in'
  } catch {
    return 'in'
  }
}

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

export function loginUrl(output: string): string | null {
  return /https:\/\/\S+/.exec(strip(output))?.[0] ?? null
}

// Last meaningful line of a failed login, without the "Couldn't log in:" prefix.
export function loginError(output: string): string {
  const m = /Couldn't log in:\s*(.+)/.exec(strip(output))
  return m?.[1].trim() ?? 'Sign-in did not finish. Try again.'
}

const configDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

export class ClaudeAuth {
  private current: AuthState | null = null
  private checking: Promise<AuthState> | null = null
  private lastCheck = 0
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | undefined
  private login: pty.IPty | null = null
  private step: LoginStep = { step: 'idle' }

  constructor(
    private readonly events: {
      hasOwnAuth(): boolean
      onState(s: AuthState): void
      onStep(s: LoginStep): void
    }
  ) {}

  signedOut(): boolean {
    return this.current === 'out'
  }

  // Known state, or the first check.
  async state(): Promise<AuthState> {
    return this.current ?? this.check()
  }

  loginStep(): LoginStep {
    return this.step
  }

  check(): Promise<AuthState> {
    this.checking ??= this.read()
      .then(async (s) => {
        // The file is rewritten when the token refreshes: confirm before interrupting someone who was signed in.
        if (s === 'out' && this.current === 'in') {
          await new Promise((r) => setTimeout(r, 1500))
          s = await this.read()
        }
        this.lastCheck = Date.now()
        if (s !== this.current) {
          this.current = s
          this.events.onState(s)
        }
        return s
      })
      .finally(() => (this.checking = null))
    return this.checking
  }

  checkSoon(minGap = 0): void {
    if (Date.now() - this.lastCheck < minGap) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.check(), 400)
  }

  private read(): Promise<AuthState> {
    if (this.events.hasOwnAuth()) return Promise.resolve('in')
    return new Promise((resolve) => {
      // Signed out exits with code 1 and still prints the JSON.
      execFile(claudeBin(), ['auth', 'status'], { env: cleanEnv(), timeout: 8000, encoding: 'utf8' }, (_e, stdout) => resolve(parseAuthStatus(stdout)))
    })
  }

  watch(): void {
    try {
      mkdirSync(configDir(), { recursive: true })
      this.watcher = watch(configDir(), (_e, name) => {
        if (name?.startsWith('.credentials.json')) this.checkSoon()
      })
      this.watcher.on('error', () => this.watcher?.close())
    } catch {
      // no watch: it is also checked when the window gets the focus
    }
  }

  private setStep(s: LoginStep): void {
    this.step = s
    this.events.onStep(s)
  }

  // Runs `claude auth login`: it opens the browser, prints the link and waits for the browser or for a pasted code.
  startLogin(console: boolean): void {
    this.cancelLogin()
    let out = ''
    this.setStep({ step: 'opening' })
    let proc: pty.IPty
    try {
      // Wide on purpose: the link must not be cut into lines.
      proc = pty.spawn(claudeBin(), ['auth', 'login', console ? '--console' : '--claudeai'], {
        name: 'xterm-256color', cols: 4000, rows: 30, cwd: homedir(), env: cleanEnv()
      })
    } catch {
      return this.setStep({ step: 'error', message: 'Claude Code could not be started.' })
    }
    this.login = proc
    proc.onData((d) => {
      if (this.login !== proc) return
      out += d
      const url = loginUrl(out)
      if (url && this.step.step === 'opening' && /Paste code/i.test(out)) this.setStep({ step: 'waiting', url })
    })
    proc.onExit(({ exitCode }) => {
      if (this.login !== proc) return
      this.login = null
      if (exitCode !== 0) return this.setStep({ step: 'error', message: loginError(out) })
      void this.check().then((s) => this.setStep(s === 'in' ? { step: 'idle' } : { step: 'error', message: 'Claude Code still reports no session. Try again.' }))
    })
  }

  sendCode(code: string): void {
    const c = code.replace(/\s+/g, '')
    if (!this.login || !c) return
    this.setStep({ step: 'checking' })
    this.login.write(c + '\r')
  }

  cancelLogin(): void {
    const p = this.login
    this.login = null
    p?.kill()
    if (this.step.step !== 'idle') this.setStep({ step: 'idle' })
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.watcher?.close()
    this.cancelLogin()
  }
}

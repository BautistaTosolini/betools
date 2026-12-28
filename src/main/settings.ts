import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '../shared/types'

const DEFAULTS: Settings = { closeToTray: true, autostart: false, notifications: true, eagerStart: false, remoteControl: true, theme: 'industrial',
  usageSession: true, usageLimits: true, usageToday: true, memoryLimitGb: Math.max(2, Math.round(totalmem() / 1024 ** 3 / 2)) }
const AUTOSTART_FILE = join(homedir(), '.config', 'autostart', 'betools.desktop')
// Entrada de autoarranque del nombre anterior de la app.
const LEGACY_AUTOSTART = join(homedir(), '.config', 'autostart', 'clawhip.desktop')

export class SettingsStore {
  private readonly file = join(app.getPath('userData'), 'settings.json')
  private state: Settings

  constructor() {
    try {
      this.state = { ...DEFAULTS, ...JSON.parse(readFileSync(this.file, 'utf8')) }
      // A theme that no longer exists (Classic, until 0.27).
      if (this.state.theme !== 'industrial-light') this.state.theme = 'industrial'
    } catch {
      this.state = { ...DEFAULTS }
    }
    // Si estaba el autoarranque con el nombre anterior (clawhip), se reemplaza por el nuevo.
    if (existsSync(LEGACY_AUTOSTART)) {
      rmSync(LEGACY_AUTOSTART, { force: true })
      setAutostart(true)
    }
    // El archivo de autostart manda: si el usuario lo borró a mano, se refleja.
    this.state.autostart = existsSync(AUTOSTART_FILE)
    // Reescribe la entrada para que apunte al ejecutable actual (p. ej. al pasar de dev a instalada).
    if (this.state.autostart) setAutostart(true)
  }

  get(): Settings {
    return { ...this.state }
  }

  update(patch: Partial<Settings>): Settings {
    if (patch.memoryLimitGb !== undefined && !(patch.memoryLimitGb >= 0)) delete patch.memoryLimitGb
    this.state = { ...this.state, ...patch }
    if (patch.autostart !== undefined) setAutostart(patch.autostart)
    writeFileSync(this.file, JSON.stringify(this.state, null, 2))
    return this.get()
  }
}

// Entrada XDG en ~/.config/autostart. En desarrollo apunta al electron de node_modules
// más la carpeta del proyecto (corre el último `npm run build`); empaquetada, al ejecutable.
function setAutostart(enabled: boolean): void {
  if (!enabled) {
    rmSync(AUTOSTART_FILE, { force: true })
    return
  }
  const q = (s: string) => `"${s.replace(/(["\\`$])/g, '\\$1')}"`
  const exec = app.isPackaged
    ? `${q(process.execPath)} --hidden`
    : `${q(process.execPath)} ${q(app.getAppPath())} --hidden`
  mkdirSync(join(homedir(), '.config', 'autostart'), { recursive: true })
  writeFileSync(
    AUTOSTART_FILE,
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=betools',
      'Comment=Claude Code sessions',
      `Exec=${exec}`,
      'X-GNOME-Autostart-enabled=true',
      ''
    ].join('\n')
  )
}

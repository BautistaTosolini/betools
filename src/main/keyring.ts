import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Which system keyring Electron's safeStorage uses on Linux. Electron decides by desktop name only: on KDE it takes
// KWallet even if it is turned off, and on a desktop it does not know it takes none, without trying the others. Values
// saved under one desktop could then not be read after switching to another one, with their key still in the keyring.
// No Electron here, so the choice can be tested.

export type Keyring = 'libsecret' | 'kwallet'

export const keyringOf = (backend: string): Keyring | null =>
  backend === 'gnome_libsecret' ? 'libsecret' : /^kwallet[56]?$/.test(backend) ? 'kwallet' : null

export interface Desktop {
  name: string // XDG_CURRENT_DESKTOP
  kwalletEnabled: boolean // KWallet's own setting
  services: () => Set<string> // D-Bus session services, running or that can be started
}

const SECRETS = 'org.freedesktop.secrets'
// Desktops where Electron already takes libsecret (electron.d.ts, getSelectedStorageBackend).
const LIBSECRET_DESKTOPS = /(^|:)(X-Cinnamon|Deepin|GNOME|Pantheon|XFCE|UKUI|Unity)(:|$)/i
export const isKde = (name: string) => /(^|:)KDE(:|$)/i.test(name)

// Value for --password-store, or null to leave Electron's choice. recorded: keyring that encrypted the saved values.
export function choosePasswordStore(recorded: Keyring | null, d: Desktop): string | null {
  const kde = isKde(d.name)
  if (recorded === 'libsecret') return LIBSECRET_DESKTOPS.test(d.name) ? null : 'gnome-libsecret'
  if (recorded === 'kwallet') {
    // On KDE Electron picks the version that matches (Plasma 6 migrates the wallet of Plasma 5).
    if (kde) return null
    return d.services().has('org.kde.kwalletd6') ? 'kwallet6' : 'kwallet5'
  }
  if (LIBSECRET_DESKTOPS.test(d.name)) return null
  const services = d.services()
  // No record (first run, or values saved before 0.26): with a working KWallet, Electron's choice stays.
  if (kde && d.kwalletEnabled && [...services].some((s) => /^org\.kde\.kwalletd\d?$/.test(s))) return null
  return services.has(SECRETS) ? 'gnome-libsecret' : null
}

export function kwalletEnabled(config: string): boolean {
  const wallet = /^\[Wallet\]$([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(config)?.[1] ?? ''
  return !/^\s*Enabled\s*=\s*false\s*$/im.test(wallet)
}

// Names on the session bus. Synchronous: the keyring has to be chosen before Electron is ready.
function busServices(): Set<string> {
  const out = new Set<string>()
  for (const method of ['ListNames', 'ListActivatableNames']) {
    try {
      const text = execFileSync(
        'dbus-send',
        ['--session', '--print-reply', '--reply-timeout=1500', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', `org.freedesktop.DBus.${method}`],
        { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }
      )
      for (const m of text.matchAll(/string "([^":][^"]*)"/g)) out.add(m[1])
    } catch {
      // no session bus or no dbus-send: nothing is known, Electron's choice stays
    }
  }
  return out
}

export function currentDesktop(): Desktop {
  let config = ''
  try {
    config = readFileSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kwalletrc'), 'utf8')
  } catch {
    // no file: KWallet is enabled by default
  }
  return { name: process.env.XDG_CURRENT_DESKTOP ?? '', kwalletEnabled: kwalletEnabled(config), services: busServices }
}

// The record is a separate file: secrets.json is only written when a value changes.
const recordFile = (userData: string) => join(userData, 'secrets-keyring.json')

export function readKeyring(userData: string): Keyring | null {
  try {
    const k = JSON.parse(readFileSync(recordFile(userData), 'utf8')).keyring
    return k === 'libsecret' || k === 'kwallet' ? k : null
  } catch {
    return null
  }
}

export function recordKeyring(userData: string, backend: string): void {
  const k = keyringOf(backend)
  if (!k || (existsSync(recordFile(userData)) && readKeyring(userData) === k)) return
  try {
    writeFileSync(recordFile(userData), JSON.stringify({ keyring: k }) + '\n', { mode: 0o600 })
  } catch {
    // without the record the choice is made again on the next start
  }
}

// Messages for the user: what was chosen, where, and what to do.
const LABEL: Record<Keyring, string> = { libsecret: 'GNOME Keyring', kwallet: 'KWallet' }
export function keyringLabel(backend: string): string {
  const k = keyringOf(backend)
  return k ? LABEL[k] : 'this system'
}

export function unavailableMessage(backend: string, desktop: string): string {
  const where = desktop || 'an unknown desktop'
  if (keyringOf(backend) === 'kwallet')
    return `KWallet is not available (chosen for ${where}). Turn it on in System Settings > KDE Wallet, or install and unlock GNOME Keyring, and restart betools.`
  if (keyringOf(backend) === 'libsecret')
    return `GNOME Keyring is not available (chosen for ${where}). Check that it is installed, running and unlocked, and restart betools.`
  return `No system keyring was found on ${where}. Install GNOME Keyring or turn on KWallet, and restart betools.`
}

export function otherKeyringMessage(backend: string): string {
  const flag = keyringOf(backend) === 'kwallet' ? 'gnome-libsecret' : 'kwallet5'
  return (
    `The saved value cannot be decrypted with ${keyringLabel(backend)}: it was encrypted with another keyring or its key was deleted. ` +
    `Quit betools and open it once with --password-store=${flag}; if that does not work, delete the variable and add it again.`
  )
}

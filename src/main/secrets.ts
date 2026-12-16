import { app, safeStorage } from 'electron'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EnvScope } from '../shared/types'
import { LocalStoreError, type LocalStore } from './env-core'
import { otherKeyringMessage, recordKeyring, unavailableMessage } from './keyring'

export { awsProfiles, EnvExistsError, moveEnv, resolveEnv, resolveRef, validateName, type ResolvedEnv } from './env-core'

const keyOf = (scope: EnvScope, name: string) => `${scope.kind}:${scope.id}:${name}`

// Valores "local" cifrados con el llavero del sistema. El archivo solo tiene texto cifrado
// (base64) y permisos 0600. Nunca se devuelven al renderer.
export class LocalSecrets implements LocalStore {
  private readonly file = join(app.getPath('userData'), 'secrets.json')
  private data: Record<string, string> = {}

  constructor() {
    try {
      this.data = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      this.data = {}
    }
  }

  private backend(): string {
    return process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os'
  }

  // En Linux, sin un llavero (GNOME Keyring/KWallet) Electron cae a "basic_text": una clave fija,
  // equivalente a texto plano. En ese caso no se guarda nada.
  assertSecureBackend(): void {
    const backend = this.backend()
    if (backend === 'basic_text' || backend === 'unknown' || !safeStorage.isEncryptionAvailable())
      throw new LocalStoreError(unavailableMessage(backend, process.env.XDG_CURRENT_DESKTOP ?? ''))
  }

  private decrypt(enc: string): string {
    const backend = this.backend()
    let value: string
    try {
      value = safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      throw new LocalStoreError(otherKeyringMessage(backend))
    }
    // It works: from now on this keyring is used, whatever the desktop.
    recordKeyring(app.getPath('userData'), backend)
    return value
  }

  // With saved values that this keyring cannot read, a new one would leave the file encrypted with two keys.
  private assertSameKeyring(): void {
    const saved = Object.values(this.data)
    if (!saved.length) return
    let failure: unknown
    for (const enc of saved) {
      try {
        this.decrypt(enc)
        return
      } catch (e) {
        failure = e
      }
    }
    throw failure
  }

  set(scope: EnvScope, name: string, value: string): void {
    this.assertSecureBackend()
    const key = keyOf(scope, name)
    // Entering the only saved value again is the way out when its key was lost.
    if (Object.keys(this.data).some((k) => k !== key)) this.assertSameKeyring()
    this.data[key] = safeStorage.encryptString(value).toString('base64')
    this.save()
    recordKeyring(app.getPath('userData'), this.backend())
  }

  get(scope: EnvScope, name: string): string | null {
    const enc = this.data[keyOf(scope, name)]
    if (!enc) return null
    this.assertSecureBackend()
    return this.decrypt(enc)
  }

  delete(scope: EnvScope, name: string): void {
    if (delete this.data[keyOf(scope, name)]) this.save()
  }

  deleteScope(scope: EnvScope): void {
    const prefix = `${scope.kind}:${scope.id}:`
    let changed = false
    for (const k of Object.keys(this.data)) {
      if (k.startsWith(prefix)) {
        delete this.data[k]
        changed = true
      }
    }
    if (changed) this.save()
  }

  private save(): void {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
    chmodSync(this.file, 0o600)
  }
}


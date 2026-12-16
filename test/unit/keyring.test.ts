import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { choosePasswordStore, kwalletEnabled, otherKeyringMessage, readKeyring, recordKeyring, unavailableMessage, type Desktop } from '../../src/main/keyring'

const desktop = (name: string, services: string[] = [], kwallet = true): Desktop => ({ name, kwalletEnabled: kwallet, services: () => new Set(services) })
const SECRETS = 'org.freedesktop.secrets'
const KW5 = 'org.kde.kwalletd5'

describe('choosePasswordStore', () => {
  it.each<[string, Parameters<typeof choosePasswordStore>, string | null]>([
    ['KDE with KWallet off and GNOME Keyring running', [null, desktop('KDE', [SECRETS, KW5], false)], 'gnome-libsecret'],
    ['KDE without KWallet installed', [null, desktop('KDE', [SECRETS])], 'gnome-libsecret'],
    ['KDE with KWallet on', [null, desktop('KDE', [SECRETS, KW5])], null],
    ['KDE with no keyring at all', [null, desktop('KDE', [], false)], null],
    ['GNOME', [null, desktop('ubuntu:GNOME', [SECRETS])], null],
    ['a desktop Electron does not know', [null, desktop('Hyprland', [SECRETS])], 'gnome-libsecret'],
    ['values of GNOME Keyring, on KDE with KWallet on', ['libsecret', desktop('KDE', [SECRETS, KW5])], 'gnome-libsecret'],
    ['values of GNOME Keyring, on GNOME', ['libsecret', desktop('GNOME', [SECRETS])], null],
    ['values of KWallet, on KDE', ['kwallet', desktop('KDE', [SECRETS, KW5])], null],
    ['values of KWallet, on GNOME', ['kwallet', desktop('GNOME', [SECRETS, KW5])], 'kwallet5'],
    ['values of KWallet, on GNOME with Plasma 6', ['kwallet', desktop('GNOME', ['org.kde.kwalletd6'])], 'kwallet6']
  ])('%s', (_name, args, expected) => expect(choosePasswordStore(...args)).toBe(expected))

  it('does not ask the session bus on desktops that Electron handles', () => {
    const d = { ...desktop('GNOME'), services: () => { throw new Error('asked') } }
    expect(choosePasswordStore(null, d)).toBeNull()
  })
})

it('reads the KWallet switch only from its own section', () => {
  expect(kwalletEnabled('[Wallet]\nEnabled=false\nFirst Use=false\n\n[Other]\nx=1\n')).toBe(false)
  expect(kwalletEnabled('[Wallet]\nFirst Use=false\n\n[Other]\nEnabled=false\n')).toBe(true)
  expect(kwalletEnabled('')).toBe(true)
})

describe('record', () => {
  it('keeps the keyring that worked, never a plain-text backend', () => {
    const dir = mkdtempSync(join(tmpdir(), 'betools-keyring-'))
    expect(readKeyring(dir)).toBeNull()
    recordKeyring(dir, 'basic_text')
    expect(readKeyring(dir)).toBeNull()
    recordKeyring(dir, 'gnome_libsecret')
    expect(readKeyring(dir)).toBe('libsecret')
    recordKeyring(dir, 'kwallet6')
    expect(readKeyring(dir)).toBe('kwallet')
    expect(readFileSync(join(dir, 'secrets-keyring.json'), 'utf8')).toBe('{"keyring":"kwallet"}\n')
    writeFileSync(join(dir, 'secrets-keyring.json'), 'broken')
    expect(readKeyring(dir)).toBeNull()
  })
})

it('says which keyring, which desktop and what to do', () => {
  expect(unavailableMessage('kwallet5', 'KDE')).toMatch(/KWallet.*KDE.*System Settings/)
  expect(unavailableMessage('basic_text', '')).toMatch(/No system keyring.*unknown desktop.*Install/)
  expect(otherKeyringMessage('kwallet5')).toContain('--password-store=gnome-libsecret')
  expect(otherKeyringMessage('gnome_libsecret')).toContain('--password-store=kwallet5')
})

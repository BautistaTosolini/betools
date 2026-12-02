import { describe, expect, it } from 'vitest'
import { countChanges, languageFor, minimalEdit } from '../../src/renderer/src/editor-lang'

describe('languageFor', () => {
  it('maps extensions and well-known file names', () => {
    const cases: Record<string, string> = {
      '/home/user/infra/main.tf': 'hcl',
      '/home/user/infra/prod.tfvars': 'hcl',
      '/home/user/infra/root.hcl': 'hcl',
      '/home/user/chart/values.yaml': 'yaml',
      '/home/user/ci.yml': 'yaml',
      '/home/user/a.json': 'json',
      '/home/user/tsconfig.jsonc': 'json',
      '/home/user/app/Dockerfile': 'dockerfile',
      '/home/user/app/Dockerfile.dev': 'dockerfile',
      '/home/user/run.sh': 'shell',
      '/home/user/.zshrc': 'shell',
      '/home/user/Makefile': 'shell',
      '/home/user/app/.env': 'ini',
      '/home/user/app/.env.local': 'ini',
      '/home/user/x.py': 'python',
      '/home/user/x.go': 'go',
      '/home/user/x.tsx': 'typescript',
      '/home/user/x.mjs': 'javascript',
      '/home/user/x.ps1': 'powershell'
    }
    for (const [path, lang] of Object.entries(cases)) expect(languageFor(path), path).toBe(lang)
  })

  it('falls back to plain text', () => {
    expect(languageFor('/home/user/LICENSE')).toBe('plaintext')
    expect(languageFor('/home/user/.gitignore')).toBe('plaintext')
    expect(languageFor('/home/user/data.unknownext')).toBe('plaintext')
  })
})

describe('countChanges', () => {
  it('counts added and removed lines; a side with end 0 has no lines', () => {
    const c = [
      { originalStartLineNumber: 3, originalEndLineNumber: 3, modifiedStartLineNumber: 3, modifiedEndLineNumber: 5 },
      { originalStartLineNumber: 9, originalEndLineNumber: 10, modifiedStartLineNumber: 8, modifiedEndLineNumber: 0 },
      { originalStartLineNumber: 12, originalEndLineNumber: 0, modifiedStartLineNumber: 12, modifiedEndLineNumber: 12 }
    ]
    expect(countChanges(c)).toEqual({ add: 4, del: 3, blocks: 3 })
    expect(countChanges(null)).toEqual({ add: 0, del: 0, blocks: 0 })
  })
})

describe('minimalEdit', () => {
  it('trims the common prefix and suffix', () => {
    expect(minimalEdit('a\nb\nc\n', 'a\nB\nc\n')).toEqual({ start: 2, end: 3, text: 'B' })
    expect(minimalEdit('abc', 'abcd')).toEqual({ start: 3, end: 3, text: 'd' })
    expect(minimalEdit('abcd', 'ad')).toEqual({ start: 1, end: 3, text: '' })
    expect(minimalEdit('same', 'same')).toBeNull()
  })
})

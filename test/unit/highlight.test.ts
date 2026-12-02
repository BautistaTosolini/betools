import { describe, expect, it } from 'vitest'
import { highlight, highlightLang, langLabel } from '../../src/renderer/src/highlight'

const kinds = (text: string, path: string) => highlight(text, path).map((l) => l.filter((t) => t.kind !== 'plain').map((t) => `${t.kind}:${t.text}`))

describe('highlight', () => {
  it('HCL: keywords, strings, numbers and # comments', () => {
    expect(kinds('resource "aws_s3_bucket" "logs" { # acme logs\n  count = 2\n}', 'main.tf')).toEqual([
      ['keyword:resource', 'string:"aws_s3_bucket"', 'string:"logs"', 'comment:# acme logs'],
      ['keyword:count', 'number:2'],
      []
    ])
  })

  it('YAML: keys and comments, and # inside a value is not a comment', () => {
    expect(kinds('name: acme # app\nurl: http://x/#top', 'config.yaml')).toEqual([
      ['key:name', 'comment:# app'],
      ['key:url']
    ])
  })

  it('block comments span lines', () => {
    expect(kinds('a /* one\ntwo */ const', 'x.ts')).toEqual([['comment:/* one'], ['comment:two */', 'keyword:const']])
  })

  it('does not take numbers inside names', () => {
    expect(kinds('v2 = x1', 'a.py')).toEqual([[]])
  })
  it('code block languages: aliases, plain text and labels', () => {
    expect(highlightLang('resource "x" {}', 'terraform')?.[0][0]).toEqual({ kind: 'keyword', text: 'resource' })
    expect(highlightLang('echo hi # note', 'sh')?.[0].map((t) => t.kind)).toContain('comment')
    expect(highlightLang('anything', '')).toBeNull()
    expect(highlightLang('anything', 'brainfuck')).toBeNull()
    expect(langLabel('hcl')).toBe('HCL / Terraform')
    expect(langLabel('rust')).toBe('rust')
    expect(langLabel(null)).toBe('')
  })
})

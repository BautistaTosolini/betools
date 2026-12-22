import { describe, expect, it } from 'vitest'
import { parseEnvBlock } from '../../src/shared/env-paste'

const vals = (src: string) => Object.fromEntries(parseEnvBlock(src).vars.map((v) => [v.name, v.value]))

describe('parseEnvBlock', () => {
  it('reads export lines with every quoting style', () => {
    const block = [
      'export AWS_ACCESS_KEY_ID="AKIAEXAMPLE"',
      "export AWS_SECRET_ACCESS_KEY='abc/def+ghi'",
      'export AWS_SESSION_TOKEN=plain123',
      'export AWS_REGION=us-east-1 # comment',
      'API_URL=https://acme.example.com/a#b',
      'export ESCAPED="say \\"hi\\" and \\\\ \\$HOME"',
      "export ANSI=$'line1\\nline2\\tx'",
      'export MIXED="a"\'b\'c'
    ].join('\n')
    expect(vals(block)).toEqual({
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'abc/def+ghi',
      AWS_SESSION_TOKEN: 'plain123',
      AWS_REGION: 'us-east-1',
      API_URL: 'https://acme.example.com/a#b',
      ESCAPED: 'say "hi" and \\ $HOME',
      ANSI: 'line1\nline2\tx',
      MIXED: 'abc'
    })
    expect(parseEnvBlock(block).skipped).toEqual([])
  })

  it('keeps multi-line values, several assignments per line, separators and CRLF', () => {
    const block = 'export KEY="-----BEGIN KEY-----\nAAAA\n-----END KEY-----"\r\nexport A=1 B=2; C=3 && export D=\'\'\r\nE='
    const r = parseEnvBlock(block)
    expect(vals(block)).toEqual({ KEY: '-----BEGIN KEY-----\nAAAA\n-----END KEY-----', A: '1', B: '2', C: '3', D: '', E: '' })
    expect(r.vars.find((v) => v.name === 'A')?.line).toBe(4)
  })

  it('accepts declare -x, setenv and line continuations', () => {
    expect(vals('declare -x A=1\nsetenv B two words\nexport C=one\\\ntwo')).toEqual({ A: '1', B: 'two words', C: 'onetwo' })
  })

  it('flags values the shell would expand and keeps them as written', () => {
    const r = parseEnvBlock('export A=$HOME/x\nexport B="${USER}"\nexport C=\'$LITERAL\'\nexport D=`date`\nexport E=~/f\nexport F="cost $5"')
    const by = Object.fromEntries(r.vars.map((v) => [v.name, v]))
    expect(by.A).toMatchObject({ value: '$HOME/x', expands: true })
    expect(by.B).toMatchObject({ value: '${USER}', expands: true })
    expect(by.C).toMatchObject({ value: '$LITERAL', expands: false })
    expect(by.D.expands).toBe(true)
    expect(by.E.expands).toBe(true)
    expect(by.F.expands).toBe(true)
  })

  it('the last assignment of a repeated name wins', () => {
    const r = parseEnvBlock('export A=1\nexport B=2\nexport A=3')
    expect(r.vars.map((v) => `${v.name}=${v.value}`)).toEqual(['B=2', 'A=3'])
  })

  it('skips reserved names, bare exports and commands, without values', () => {
    const r = parseEnvBlock('export PATH=/x:$PATH\nexport ONLY_NAME\naws configure set a b\nexport OK=1\nexport CLAUDE_CODE_X=secret')
    expect(vals('export OK=1')).toEqual({ OK: '1' })
    expect(r.vars.map((v) => v.name)).toEqual(['OK'])
    expect(r.skipped.map((s) => [s.line, s.text])).toEqual([
      [1, 'PATH'],
      [2, 'ONLY_NAME'],
      [3, 'aws'],
      [5, 'CLAUDE_CODE_X']
    ])
    expect(JSON.stringify(r.skipped)).not.toContain('secret')
  })

  it('stops at an unclosed quote and reports the line, keeping what came before', () => {
    const r = parseEnvBlock('export A=1\nexport B="open\nexport C=3')
    expect(r.vars.map((v) => v.name)).toEqual(['A'])
    expect(r.skipped).toEqual([{ line: 2, text: '', reason: 'unclosed double quote: the rest of the block was not read' }])
  })

  it('ignores blank lines, comments and a BOM', () => {
    expect(vals('\uFEFF# creds\n\n   \nexport A=1 # trailing\n#export B=2')).toEqual({ A: '1' })
  })
})

import { describe, expect, it } from 'vitest'
import { formatComments, narrowLines, sendBlocker, stripText, type DocComment } from '../../src/renderer/src/doc-comments'

const doc = [
  '# Plan', //                                   1
  '', //                                         2
  'The **migration** runs on Friday and', //    3
  'takes [two hours](https://acme.example/x).', // 4
  '', //                                         5
  '- Back up the database', //                   6
  '- Switch the DNS' //                          7
].join('\n')

describe('doc comments', () => {
  it('stripText keeps letters and digits only, accents included', () => {
    expect(stripText('The **migration**, runs — 2 días')).toBe('themigrationruns2días')
  })

  it('narrowLines finds the quote inside the block lines, across Markdown marks and line breaks', () => {
    expect(narrowLines(doc, 3, 4, 'migration runs')).toEqual({ from: 3, to: 3 })
    expect(narrowLines(doc, 3, 4, 'on Friday and takes two')).toEqual({ from: 3, to: 4 })
    expect(narrowLines(doc, 6, 7, 'Switch the DNS')).toEqual({ from: 7, to: 7 })
  })

  it('narrowLines falls back to the start and end of the quote, then to the block', () => {
    // The link URL sits between "hours" and the next block: the whole quote is not in the source as one run.
    expect(narrowLines(doc, 3, 7, 'two hours. Back up the database')).toEqual({ from: 4, to: 6 })
    expect(narrowLines(doc, 3, 4, 'not in the file at all')).toEqual({ from: 3, to: 4 })
  })

  it('formats one or several comments with lines, quotes and multi-line text', () => {
    const c = (id: string, from: number, to: number, quote: string, text: string): DocComment => ({ id, from, to, quote, text, createdAt: '2026-12-22T10:00:00Z' })
    const one = formatComments('docs/plan.md', [c('a', 3, 3, 'migration runs', 'Is it Friday or Saturday?')])
    expect(one).toBe(
      'A comment on docs/plan.md, made in the betools document view. It quotes the text it refers to (lines of the file as it was then). ' +
        'Make the corrections asked for in the file and answer the questions.\n\n' +
        '1. Line 3: "migration runs"\n   Is it Friday or Saturday?'
    )
    const two = formatComments('docs/plan.md', [c('a', 3, 4, 'x', 'first\nsecond line'), c('b', 7, 7, 'Switch the DNS', 'Say which provider.')], new Set(['b']))
    expect(two).toContain('2 comments on docs/plan.md')
    expect(two).toContain('1. Lines 3-4: "x"\n   first\n   second line')
    expect(two).toContain('2. Line 7: "Switch the DNS" (this text is no longer in the file: it may have changed since)\n   Say which provider.')
  })

  it('long quotes are clipped in the message', () => {
    const q = 'word '.repeat(200).trim()
    const m = formatComments('a.md', [{ id: 'a', from: 1, to: 1, quote: q, text: 't', createdAt: '' }])
    expect(m).toMatch(/"word( word)*…"/)
    expect(m.length).toBeLessThan(700)
  })

  it('sendBlocker: only a running session that is not waiting for an answer receives comments', () => {
    expect(sendBlocker('idle')).toBeNull()
    expect(sendBlocker('working')).toBeNull()
    expect(sendBlocker('done')).toBeNull()
    expect(sendBlocker('waiting')).toMatch(/waiting/)
    expect(sendBlocker('stopped')).toMatch(/not running/)
    expect(sendBlocker(undefined)).toMatch(/not running/)
  })
})

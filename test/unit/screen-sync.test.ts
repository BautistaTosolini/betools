import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('window', { clawhip: {} })
const { judge, sameMessage, sameTail, tailOf } = await import('../../src/renderer/src/screen-sync')
const { promptWrites } = await import('../../src/renderer/src/send-prompt')

const cli = (text: string, o = {}) => ({ text, lines: text.split('\n').length, collapsed: false, ...o })
const quiet = { footer: false, spinner: false }
const base = { status: 'working' as const, work: quiet, cli: cli(''), mine: ['one', 'two'], tail: ['two'], footerSeen: true, quietSeen: true }

describe('judge: what the screen says and no hook tells', () => {
  it('a message back in the prompt box, with nothing after it, was cancelled', () => {
    expect(judge({ ...base, cli: cli('two') })).toBe('cancelled')
    // Same message wrapped by the screen, or with the mark of an image.
    expect(judge({ ...base, tail: ['a long message'], cli: cli('a long\nmessage') })).toBe('cancelled')
    expect(judge({ ...base, tail: ['[Image #1] look'], cli: cli('[Image #1] look', { collapsed: true }) })).toBe('cancelled')
  })
  it('several queued messages come back together', () => {
    expect(sameTail(cli('b\nc'), ['a', 'b', 'c'])).toBe(2)
    expect(judge({ ...base, tail: ['a', 'b', 'c'], cli: cli('b\nc') })).toBe('cancelled')
  })
  it('text you type in the CLI while Claude writes is not a cancelled message', () => {
    expect(judge({ ...base, cli: cli('tw') })).toBeNull()
    expect(judge({ ...base, cli: cli('something else') })).toBeNull()
  })
  it('the message passing through the box on its way is not a cancelled one', () => {
    expect(judge({ ...base, cli: cli('two'), sent: { text: 'two', ago: 100 } })).toBeNull()
    expect(judge({ ...base, status: 'idle', cli: cli('two'), sent: { text: 'two', ago: 900 } })).toBeNull()
  })
  it('without the signs of work the turn is over, unless the window never showed them whole', () => {
    expect(judge(base)).toBe('idle')
    expect(judge({ ...base, footerSeen: false })).toBeNull()
    expect(judge({ ...base, work: { footer: false, spinner: true } })).toBeNull()
  })
  it('idle or done, but the screen works', () => {
    expect(judge({ ...base, status: 'done', work: { footer: true, spinner: false } })).toBe('working')
    expect(judge({ ...base, status: 'idle' })).toBeNull()
  })
  it('the Stop hooks of the turn that just ended are not new work', () => {
    const work = { footer: true, spinner: true }
    expect(judge({ ...base, status: 'done', work, quietSeen: false })).toBeNull()
    expect(judge({ ...base, status: 'idle', work, quietSeen: false })).toBeNull()
    expect(judge({ ...base, status: 'done', work })).toBe('working')
  })
  it('cancelled while a UserPromptSubmit hook ran: it never reached the transcript', () => {
    const sent = { text: 'three', ago: 2000 }
    expect(judge({ ...base, tail: [], cli: cli('three'), sent })).toBe('cancelled')
    expect(judge({ ...base, tail: [], cli: cli('[Pasted text #1 +9 lines]', { collapsed: true }), sent })).toBe('cancelled')
  })
  it('Rewind leaves one of your messages in the box', () => {
    expect(judge({ ...base, status: 'idle', cli: cli('one') })).toBe('restored')
  })
  it('says nothing with a dialog open, waiting for you, or stopped', () => {
    expect(judge({ ...base, work: null })).toBeNull()
    expect(judge({ ...base, status: 'waiting' })).toBeNull()
    expect(judge({ ...base, status: 'exited' })).toBeNull()
  })
  it('a prompt box that scrolls shows part of the message', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    expect(sameMessage(cli(long.split('\n').slice(-8).join('\n')), long)).toBe(true)
    expect(sameMessage(cli('line 3'), long)).toBe(false)
  })
  it('tailOf skips the withdrawn ones and stops at a reply', () => {
    const it_ = (kind: string, text: string, withdrawn?: boolean) => ({ kind, text, at: '', withdrawn }) as never
    expect(tailOf([it_('user', 'a'), it_('assistant', 'r'), it_('user', 'b'), it_('user', 'x', true), it_('user', 'c')])).toEqual(['b', 'c'])
  })
})

describe('promptWrites: how a message is typed', () => {
  it('goes in short pieces with its line breaks, not as a paste', () => {
    expect(promptWrites('a\nb\nc\nd')).toEqual(['a\nb\nc\nd'])
    const w = promptWrites('word '.repeat(100))
    expect(w.length).toBe(3)
    expect(w.join('')).toBe('word '.repeat(100))
    expect(w.every((x) => !x.includes('\x1b'))).toBe(true)
  })
  it('never cuts a character in two', () => {
    const t = 'x'.repeat(199) + '🙂🙂'
    expect(promptWrites(t)[0]).toBe('x'.repeat(199))
    expect(promptWrites(t).join('')).toBe(t)
  })
  it('a tab, a lone ? and very long text go as a paste', () => {
    expect(promptWrites('a\tb')).toEqual(['\x1b[200~a\tb\x1b[201~'])
    expect(promptWrites('?')).toEqual(['\x1b[200~?\x1b[201~'])
    expect(promptWrites('x'.repeat(5000))).toHaveLength(1)
  })
  it('what you pasted goes as a paste, and your words around it typed', () => {
    expect(promptWrites('look:\nL1\nL2\nL3\nL4\nwhy?', ['L1\r\nL2\r\nL3\r\nL4\n'])).toEqual(['look:\n', '\x1b[200~L1\nL2\nL3\nL4\x1b[201~', '\nwhy?'])
  })
  it('drops control characters that would act as keys', () => {
    expect(promptWrites('a\x1b[31mred\x03')).toEqual(['a[31mred'])
  })
})

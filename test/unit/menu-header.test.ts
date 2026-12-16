import { describe, expect, it } from 'vitest'
import { headerParts } from '../../src/renderer/src/menu-header'

describe('headerParts', () => {
  it('joins a long AskUserQuestion question wrapped with "│" bars into one heading', () => {
    const lines = [
      ' ☐ Other tabs ',
      '│ Variables and Commands can move into the composer, but the composer only shows in Rendered. In',
      '│ Terminal, CLI and open files there is no composer, and that is where Commands is used. What should',
      '│ happen in those tabs?'
    ]
    const { tabs, rest, qi } = headerParts(lines)
    expect(tabs).toEqual(['☐ Other tabs'])
    expect(rest).toHaveLength(1)
    expect(qi).toBe(0)
    expect(rest[0].text).toBe(
      'Variables and Commands can move into the composer, but the composer only shows in Rendered. In Terminal, CLI and open files there is no composer, and that is where Commands is used. What should happen in those tabs?'
    )
  })

  it('keeps a short question without bars as the heading', () => {
    const { rest, qi } = headerParts([' ☐ Color ', '', 'Which color do you want?'])
    expect(rest[qi].text).toBe('Which color do you want?')
  })
})

describe('long AskUserQuestion screen (Claude Code 2.1.335)', () => {
  it('parses the wrapped question as one heading and keeps the options', async () => {
    const { parseMenu } = await import('../../src/renderer/src/menu-parser')
    const screen = [
      '❯ ask me',
      '─'.repeat(110),
      ' ☐ Other tabs ',
      '│ Variables and Commands can move into the composer, but the composer only shows in Rendered. In ',
      '│ Terminal, CLI and open files there is no composer, and that is where Commands is used. What ',
      '│ should happen in those tabs?',
      '❯ 1. Icon in the bar',
      '     Small icons at the end of the tab bar.',
      '  2. Always in the composer',
      '     Only in Rendered.',
      '  3. Type something.',
      '─'.repeat(110),
      '  4. Chat about this',
      '',
      'Enter to select · ↑/↓ to navigate · Esc to cancel'
    ]
    const menu = parseMenu(screen)!
    expect(menu.options.map((o) => o.label)).toEqual(['Icon in the bar', 'Always in the composer', 'Type something.', 'Chat about this'])
    const { rest, qi } = headerParts(menu.header)
    expect(rest).toHaveLength(1)
    expect(rest[qi].text).toMatch(/^Variables and Commands .* What should happen in those tabs\?$/)
  })
})

describe('tabs of Claude Code 2.1.348', () => {
  it('one question', () => expect(headerParts(['Ask · Fruit', '', 'Which fruit?']).tabs).toEqual(['☐ Fruit']))
  it('several questions, with the answered ones marked', () =>
    expect(headerParts(['Ask  Main fruit ✔   Size   Submit', '', 'Which size?']).tabs).toEqual(['☒ Main fruit', '☐ Size', '☐ Submit']))
})

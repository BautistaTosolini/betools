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

describe('a permission whose command does not fit on the screen', () => {
  // Claude Code cuts the top of a long command: its opening "╌╌╌" line and its title go, "↑ N more lines" shows below.
  const screen = [
    '❯ write the report',
    '─'.repeat(110),
    '│ | Daily window (N) | 7 days |',
    '│ | Latency | 1 day |',
    '│',
    '│ Why:',
    '│ - **The 7-day window covers 99.7 % of the changes** of the main collection.',
    '│ E',
    '│ cd /tmp/scratch && python render.py docs/report.md report.pdf && rm -f out/*; pdftoppm -r 60 -png',
    '│  report.pdf out/x',
    '╌'.repeat(110),
    "│ Dangerous rm operation on 'out/*': Claude Code can't follow the directory changes in this command",
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    '↑ 31 more lines',
    'tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
  ]

  it('keeps the options and shows the end of the command as one block, marked as cut, then the warning and the question', async () => {
    const { parseMenu } = await import('../../src/renderer/src/menu-parser')
    const menu = parseMenu(screen)!
    expect(menu.options.map((o) => o.label)).toEqual(['Yes', 'No'])
    const { rest, qi } = headerParts(menu.header)
    expect(rest.map((r) => r.kind)).toEqual(['block', 'text', 'text'])
    expect(rest[0].cut).toBe(true)
    expect(rest[0].text.split('\n')[0]).toBe('| Daily window (N) | 7 days |')
    expect(rest[0].text).toContain('rm -f out/*')
    expect(rest[0].text).not.toMatch(/^│/m)
    expect(rest[1].text).toMatch(/^Dangerous rm operation/)
    expect(rest[qi].text).toBe('Do you want to proceed?')
  })

  it('a whole command (both "╌╌╌" lines on screen) is not marked as cut', () => {
    const { rest } = headerParts(['Bash command', '╌'.repeat(40), '│ ls -la', '╌'.repeat(40), 'Do you want to proceed?'])
    expect(rest.map((r) => [r.kind, r.cut])).toEqual([['title', undefined], ['block', undefined], ['text', undefined]])
  })
})

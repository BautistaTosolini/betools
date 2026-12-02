import { describe, expect, it } from 'vitest'
import { Marked } from 'marked'
import { lenientLists } from '../../src/renderer/src/md-lenient'

const html = (s: string) => new Marked({ gfm: true }).parse(lenientLists(s), { async: false }) as string

describe('lenientLists', () => {
  it('nests a sublist indented 2 spaces under a numbered item (loose and tight lists)', () => {
    const loose = '1. One [5]\n   - a\n\n2. Two [1]\n  - b\n  - c\n\n3. Three\n  - d\n'
    expect(lenientLists(loose)).toBe('1. One [5]\n   - a\n\n2. Two [1]\n   - b\n   - c\n\n3. Three\n   - d\n')
    expect(html(loose)).not.toContain('<ol start')
    expect(html('1. One\n  - a\n2. Two\n  - b\n')).toMatch(/^<ol>\n<li>One<ul>\n<li>a<\/li>\n<\/ul>\n<\/li>\n<li>Two/)
    expect(lenientLists('10. Ten\n  - x\n')).toBe('10. Ten\n    - x\n')
  })

  it('leaves alone what is already right, bullets, code and text', () => {
    for (const s of [
      '- a\n  - b\n    - c\n',
      '1. a\n   - b\n',
      'Para\n\n    - indented code\n',
      '1. a\n\n```\n  - not a list\n```\n',
      '1. a\n\nText\n  - b\n'
    ])
      expect(lenientLists(s)).toBe(s)
  })

  it('deeper levels: a numbered sublist under a numbered item', () => {
    expect(lenientLists('1. a\n   1. b\n     - c\n')).toBe('1. a\n   1. b\n      - c\n')
  })
})

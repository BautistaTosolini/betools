import { describe, expect, it } from 'vitest'
import { nextActive, tabsToClose } from '../../src/renderer/src/tab-close'

const tabs = ['/p/a.md', '/p/b.tf', '/p/c.png', '/p/d.sh']
const dirty = (p: string) => p === '/p/b.tf' || p === '/p/d.sh'

describe('tabsToClose', () => {
  it('Close: only that tab', () => expect(tabsToClose(tabs, '/p/b.tf', 'self', dirty)).toEqual(['/p/b.tf']))
  it('Close Others: everything but that tab', () =>
    expect(tabsToClose(tabs, '/p/b.tf', 'others', dirty)).toEqual(['/p/a.md', '/p/c.png', '/p/d.sh']))
  it('Close to the Right: the tabs after it, in order', () => {
    expect(tabsToClose(tabs, '/p/b.tf', 'right', dirty)).toEqual(['/p/c.png', '/p/d.sh'])
    expect(tabsToClose(tabs, '/p/d.sh', 'right', dirty)).toEqual([])
  })
  it('Close Saved: only tabs without unsaved changes', () =>
    expect(tabsToClose(tabs, '/p/a.md', 'saved', dirty)).toEqual(['/p/a.md', '/p/c.png']))
  it('Close All: every tab', () => expect(tabsToClose(tabs, '/p/c.png', 'all', dirty)).toEqual(tabs))
  it('an unknown tab closes nothing for self and right', () => {
    expect(tabsToClose(tabs, '/p/x', 'self', dirty)).toEqual([])
    expect(tabsToClose(tabs, '/p/x', 'right', dirty)).toEqual([])
  })
})

describe('nextActive', () => {
  it('keeps the active tab if it stays open', () => expect(nextActive(tabs, ['/p/a.md'], '/p/c.png')).toBe('/p/c.png'))
  it('falls to the tab that took its place', () => expect(nextActive(tabs, ['/p/b.tf'], '/p/b.tf')).toBe('/p/c.png'))
  it('falls to the previous one when it was the last', () => expect(nextActive(tabs, ['/p/d.sh'], '/p/d.sh')).toBe('/p/c.png'))
  it('with Close to the Right it ends on the chosen tab', () =>
    expect(nextActive(tabs, ['/p/c.png', '/p/d.sh'], '/p/d.sh')).toBe('/p/b.tf'))
  it('null when none is left', () => expect(nextActive(tabs, tabs, '/p/a.md')).toBeNull())
})

import { describe, expect, it } from 'vitest'
import { NoticeBoard, type Notice } from '../../src/main/notices'

class FakeNotice implements Notice {
  closed = 0
  private listeners: (() => void)[] = []
  close(): void {
    this.closed++
    for (const l of this.listeners) l()
  }
  on(_event: 'close', listener: () => void): void {
    this.listeners.push(listener)
  }
  // The user or the desktop dismissed it.
  dismissedOutside(): void {
    for (const l of this.listeners) l()
  }
}

describe('NoticeBoard', () => {
  it('closes the notice of a session when dismissed, once', () => {
    const board = new NoticeBoard<FakeNotice>()
    const n = new FakeNotice()
    board.show('a', n)
    board.dismiss('a')
    board.dismiss('a')
    expect(n.closed).toBe(1)
    expect(board.has('a')).toBe(false)
  })

  it('keeps one notice per session: a new one closes the previous', () => {
    const board = new NoticeBoard<FakeNotice>()
    const first = new FakeNotice()
    const second = new FakeNotice()
    board.show('a', first)
    board.show('a', second)
    expect(first.closed).toBe(1)
    expect(second.closed).toBe(0)
    expect(board.has('a')).toBe(true)
    board.dismiss('a')
    expect(second.closed).toBe(1)
  })

  it('leaves the other sessions alone', () => {
    const board = new NoticeBoard<FakeNotice>()
    const a = new FakeNotice()
    const b = new FakeNotice()
    board.show('a', a)
    board.show('b', b)
    board.dismiss('a')
    expect(b.closed).toBe(0)
    expect(board.has('b')).toBe(true)
  })

  it('forgets a notice closed from outside and does not close it again', () => {
    const board = new NoticeBoard<FakeNotice>()
    const n = new FakeNotice()
    board.show('a', n)
    n.dismissedOutside()
    expect(board.has('a')).toBe(false)
    board.dismiss('a')
    expect(n.closed).toBe(0)
  })

  it('survives a notice that throws on close', () => {
    const board = new NoticeBoard<Notice>()
    board.show('a', { close: () => { throw new Error('gone') }, on: () => undefined })
    expect(() => board.dismiss('a')).not.toThrow()
    expect(board.has('a')).toBe(false)
  })
})

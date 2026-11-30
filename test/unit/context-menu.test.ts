import { describe, expect, it, vi } from 'vitest'
import { contextMenuTemplate, type ContextParams } from '../../src/main/context-menu'

const flags = { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
const base: ContextParams = { linkURL: '', selectionText: '', isEditable: false, editFlags: flags }
const labels = (t: ReturnType<typeof contextMenuTemplate>) => t.map((i) => (i.type === 'separator' ? '---' : i.label))

describe('contextMenuTemplate', () => {
  it('offers nothing on plain text without a selection', () => {
    expect(contextMenuTemplate(base, { openExternal: vi.fn(), copyText: vi.fn() })).toEqual([])
  })

  it('copies the URL of an embedded link', () => {
    const copyText = vi.fn()
    const openExternal = vi.fn()
    const t = contextMenuTemplate({ ...base, linkURL: 'https://acme.example/OPS-123' }, { openExternal, copyText })
    expect(labels(t)).toEqual(['Open link', 'Copy link'])
    t[1].click!({} as never, undefined, {} as never)
    expect(copyText).toHaveBeenCalledWith('https://acme.example/OPS-123')
    t[0].click!({} as never, undefined, {} as never)
    expect(openExternal).toHaveBeenCalledWith('https://acme.example/OPS-123')
  })

  it('copies a mailto link as a bare address', () => {
    const copyText = vi.fn()
    const t = contextMenuTemplate({ ...base, linkURL: 'mailto:ops@acme.example' }, { openExternal: vi.fn(), copyText })
    expect(labels(t)).toEqual(['Open link', 'Copy email address'])
    t[1].click!({} as never, undefined, {} as never)
    expect(copyText).toHaveBeenCalledWith('ops@acme.example')
  })

  it('ignores internal links', () => {
    const t = contextMenuTemplate({ ...base, linkURL: 'file:///etc/passwd' }, { openExternal: vi.fn(), copyText: vi.fn() })
    expect(t).toEqual([])
  })

  it('offers Copy for selected text, and with a link both groups', () => {
    const a = { openExternal: vi.fn(), copyText: vi.fn() }
    expect(labels(contextMenuTemplate({ ...base, selectionText: 'hello' }, a))).toEqual(['Copy'])
    expect(labels(contextMenuTemplate({ ...base, selectionText: 'hi', linkURL: 'https://x.example' }, a))).toEqual([
      'Open link',
      'Copy link',
      '---',
      'Copy'
    ])
  })

  it('offers edit actions in editable fields, enabled by the edit flags', () => {
    const t = contextMenuTemplate({ ...base, isEditable: true }, { openExternal: vi.fn(), copyText: vi.fn() })
    expect(labels(t)).toEqual(['Cut', 'Copy', 'Paste', '---', 'Select all'])
    expect(t.map((i) => i.enabled)).toEqual([false, false, true, undefined, true])
  })
})

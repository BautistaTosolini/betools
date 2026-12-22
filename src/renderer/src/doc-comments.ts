// Comments on a selection of a Markdown document, sent to the session in one message. They live only in betools
// (localStorage, per file): the .md is never touched.

export interface DocComment {
  id: string
  quote: string // the selected text as shown, whitespace collapsed
  from: number // 1-based source lines
  to: number
  text: string
  createdAt: string
  sentAt?: string
}

const KEY = (path: string) => `docComments:${path}`
const MAX = 200

export function loadComments(path: string): DocComment[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(path)) ?? '[]')
    return Array.isArray(v) ? v.filter((c) => c && typeof c.id === 'string' && typeof c.quote === 'string') : []
  } catch {
    return []
  }
}

export function saveComments(path: string, list: DocComment[]): void {
  try {
    if (list.length) localStorage.setItem(KEY(path), JSON.stringify(list.slice(-MAX)))
    else localStorage.removeItem(KEY(path))
  } catch {
    /* full storage: the comments stay for this run */
  }
}

// Letters and digits only, lowercased: matching ignores Markdown marks, punctuation and spacing, so a quote taken from
// the rendered view is found in the source and again after a re-render.
const WORD = /[\p{L}\p{N}]/u
export const keyChar = (c: string): string => (WORD.test(c) ? (c.toLowerCase()[0] ?? c) : '')
export const stripText = (s: string): string => Array.from(s, keyChar).join('')

// Narrows the lines of the blocks a selection touches (from..to) to the lines that hold the quote, when it can be
// found in the source; otherwise the block lines stay.
export function narrowLines(source: string, from: number, to: number, quote: string): { from: number; to: number } {
  const q = stripText(quote)
  const lines = source.split('\n')
  if (!q || from < 1 || to < from) return { from, to }
  let hay = ''
  const lineOf: number[] = []
  for (let n = from; n <= Math.min(to, lines.length); n++) {
    for (const c of lines[n - 1]) {
      const k = keyChar(c)
      if (!k) continue
      hay += k
      lineOf.push(n)
    }
  }
  const whole = hay.indexOf(q)
  if (whole >= 0) return { from: lineOf[whole], to: lineOf[whole + q.length - 1] }
  // A link URL or similar inside the quote breaks the whole match: find the longest start of the quote, and the
  // longest end after it (at least 6 characters, or the whole quote if shorter).
  const min = Math.min(6, q.length)
  let head = -1
  for (let n = Math.min(40, q.length); n >= min && head < 0; n--) head = hay.indexOf(q.slice(0, n))
  if (head < 0) return { from, to }
  for (let n = Math.min(40, q.length); n >= min; n--) {
    const tail = hay.indexOf(q.slice(-n), head)
    if (tail >= 0) return { from: lineOf[head], to: lineOf[tail + n - 1] }
  }
  return { from: lineOf[head], to }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// The message the session receives. `missing`: comments whose text is no longer in the file.
export function formatComments(file: string, list: DocComment[], missing: ReadonlySet<string> = new Set()): string {
  const one = list.length === 1
  const head = `${one ? 'A comment' : `${list.length} comments`} on ${file}, made in the betools document view. ${
    one ? 'It quotes' : 'Each one quotes'
  } the text it refers to (lines of the file as it was then). Make the corrections asked for in the file and answer the questions.`
  const items = list.map((c, i) => {
    const lines = c.from === c.to ? `Line ${c.from}` : `Lines ${c.from}-${c.to}`
    const gone = missing.has(c.id) ? ' (this text is no longer in the file: it may have changed since)' : ''
    const body = c.text.trim().split('\n').join('\n   ')
    return `${i + 1}. ${lines}: "${clip(c.quote, 400)}"${gone}\n   ${body}`
  })
  return `${head}\n\n${items.join('\n\n')}`
}

// Why comments cannot be sent to the session now, or null if they can.
export function sendBlocker(status: string | undefined): string | null {
  if (status === 'stopped' || status === 'exited' || !status) return 'The session is not running: start it to send comments.'
  if (status === 'waiting') return 'Claude is waiting for an answer in the session: answer it first.'
  return null
}

// Text that is not part of the document's prose: HTML previews (iframes) and their source.
const SKIP = '.html-preview, .html-source, .find-bar'

// Where a comment's quote is in the rendered document now. With several matches, the one in the block nearest to the
// lines it was made on. Null when the text is gone.
export function locateQuote(root: HTMLElement, quote: string, line: number): Range | null {
  const q = stripText(quote)
  if (!q) return null
  const pos: { node: Text; off: number }[] = []
  let hay = ''
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const d = n.data
    for (let i = 0; i < d.length; i++) {
      const k = keyChar(d[i])
      if (!k) continue
      hay += k
      pos.push({ node: n, off: i })
    }
  }
  let best: { i: number; dist: number } | null = null
  for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + 1)) {
    const block = pos[i].node.parentElement?.closest('[data-line]')?.getAttribute('data-line') ?? ''
    const [a, b] = block.split('-').map(Number)
    const dist = a && b ? (line < a ? a - line : line > b ? line - b : 0) : Number.MAX_SAFE_INTEGER
    if (!best || dist < best.dist) best = { i, dist }
    if (dist === 0) break
  }
  if (!best) return null
  const start = pos[best.i]
  const end = pos[best.i + q.length - 1]
  const r = document.createRange()
  r.setStart(start.node, start.off)
  r.setEnd(end.node, end.off + 1)
  return r
}

// Lines of the blocks a selection range touches, from their data-line marks.
export function rangeLines(range: Range): { from: number; to: number } | null {
  const mark = (n: Node, last: boolean) => {
    const el = (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)?.closest('[data-line]')
    const v = el?.getAttribute('data-line')?.split('-').map(Number)
    return v && v.length === 2 ? v[last ? 1 : 0] : null
  }
  const from = mark(range.startContainer, false)
  const to = mark(range.endContainer, true)
  if (from === null && to === null) return null
  return { from: from ?? to!, to: Math.max(to ?? from!, from ?? 0) }
}

type Registry = { set(name: string, h: unknown): void; delete(name: string): void }
type HighlightCtor = new (...ranges: Range[]) => unknown
const registry = (): Registry | null => (globalThis.CSS as unknown as { highlights?: Registry }).highlights ?? null
const Highlight = (): HighlightCtor | null => (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight ?? null
const NAMES = ['doc-comment', 'doc-comment-sent', 'doc-comment-active'] as const

// Paints the comments with the CSS highlight API (the DOM is not touched). One document view is visible at a time.
export function paintComments(open: Range[], sent: Range[], active: Range[]): void {
  const reg = registry()
  const H = Highlight()
  if (!reg || !H) return
  ;[open, sent, active].forEach((rs, i) => (rs.length ? reg.set(NAMES[i], new H(...rs)) : reg.delete(NAMES[i])))
}
export function clearComments(): void {
  const reg = registry()
  NAMES.forEach((n) => reg?.delete(n))
}

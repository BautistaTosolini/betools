const api = window.clawhip

// Escribe en el mismo proceso de Claude que la pestaña CLI; el Enter final va aparte, después de que procese el texto.
// Cada imagen va antes como la ruta de su archivo pegada sola: Claude la lee y la adjunta como "[Image #N]",
// igual que al arrastrar una imagen a la terminal. Leerla le lleva un momento, por eso las pausas.
export const IMAGE_PASTE_MS = 400
// "Enviar ahora" de Claude Code (chat:sendNow, Ctrl+X Ctrl+S): con Claude trabajando corta el paso en curso y le
// manda el mensaje ya, en vez de dejarlo encolado; sin borrador manda los encolados. Con Claude quieto es un envío
// normal. Va como el acorde y no como Ctrl+Enter porque la terminal no distingue Ctrl+Enter de Enter.
export const SEND_NOW = ['\x18', '\x13']
export function sendNowKeys(id: string, at = 0): number[] {
  return [window.setTimeout(() => api.input(id, SEND_NOW[0]), at), window.setTimeout(() => api.input(id, SEND_NOW[1]), at + 40)]
}

// How a message is written in Claude's prompt box. Claude Code hands anything it takes for a paste (several lines in a
// bracketed paste, or a long burst) to the model marked as pasted text, not as your own words, so what you wrote goes
// the way a keyboard would send it: in short pieces, with line breaks as Ctrl+J. Really pasted blocks (pasted), very
// long messages and text the prompt box would take as a key (a tab, a lone "?") do go as a paste.
const PIECE = 200
const PIECE_MS = 10
const TYPED_MAX = 4000
const asPaste = (t: string) => `\x1b[200~${t}\x1b[201~`

export function promptWrites(raw: string, pasted: string[] = []): string[] {
  // Other control characters would act as keys (Esc, Ctrl+C…).
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  if (!text) return []
  if (text.length > TYPED_MAX || text.includes('\t') || text === '?') return [asPaste(text)]
  const block = pasted.map((p) => p.replace(/\r\n?/g, '\n').trim()).find((p) => p && text.includes(p))
  if (block) {
    const at = text.indexOf(block)
    return [...promptWrites(text.slice(0, at), pasted), asPaste(block), ...promptWrites(text.slice(at + block.length), pasted)]
  }
  const out: string[] = []
  let piece = ''
  for (const ch of text) {
    if (piece.length + ch.length > PIECE) {
      out.push(piece)
      piece = ''
    }
    piece += ch
  }
  if (piece) out.push(piece)
  return out
}

export interface SentImage {
  path: string
  url: string
}
// The last message sent from betools in each session: to bring it back whole if it is cancelled.
export interface Sent {
  text: string
  images: SentImage[]
  at: number
  // The Enter has been sent (before it, cancelling is only a matter of not sending it).
  entered: boolean
  timers: number[]
}
const sent = new Map<string, Sent>()
export const lastSent = (id: string): Sent | undefined => sent.get(id)

// A message typed in the CLI and cancelled there: its whole text, which the screen shows wrapped.
export function rememberSent(id: string, text: string): void {
  sent.set(id, { text, images: [], at: 0, entered: true, timers: [] })
}

export function typePrompt(id: string, text: string, pasted: string[] = [], at = 0, timers: number[] = []): number {
  for (const w of promptWrites(text, pasted)) {
    timers.push(window.setTimeout(() => api.input(id, w), at))
    at += PIECE_MS
  }
  return at
}

export function sendPrompt(id: string, text: string, images: SentImage[] = [], now = false, pasted: string[] = []): void {
  // Not the ones that come back in this message after being cancelled.
  sent.get(id)?.images.forEach((im) => images.some((x) => x.url === im.url) || URL.revokeObjectURL(im.url))
  const s: Sent = { text, images, at: Date.now(), entered: false, timers: [] }
  sent.set(id, s)
  let at = 0
  for (const { path } of images) {
    s.timers.push(window.setTimeout(() => api.input(id, asPaste(path)), at))
    at += IMAGE_PASTE_MS
    s.timers.push(window.setTimeout(() => api.input(id, ' '), at))
    at += 30
  }
  // A backslash before Enter is a line break for Claude Code, not a send: a space after it avoids that.
  at = typePrompt(id, text.endsWith('\\') ? `${text} ` : text, pasted, at, s.timers) + 120
  s.timers.push(
    window.setTimeout(() => {
      s.entered = true
    }, at)
  )
  if (now) s.timers.push(...sendNowKeys(id, at))
  else s.timers.push(window.setTimeout(() => api.input(id, '\r'), at))
}

// Empties Claude's prompt box: Ctrl+U deletes back to the start of the line; two per line cover the breaks.
export const clearPrompt = (id: string, lines = 1): void => api.input(id, '\x15'.repeat(lines * 2 + 2))

// Cancels a message whose Enter has not been sent yet. False if it is already on its way.
export function cancelUnsent(id: string): boolean {
  const s = sent.get(id)
  if (!s || s.entered) return false
  s.timers.forEach((t) => clearTimeout(t))
  sent.delete(id)
  clearPrompt(id, s.text.split('\n').length)
  return true
}

// Same message, whatever the screen did to it: line wraps, the marks of images and the <pasted_content> tags.
export const flatMessage = (t: string): string => t.replace(/<\/?pasted_content[^>]*>/g, '').replace(/\[Image #\d+\]/g, '').replace(/\s+/g, '')

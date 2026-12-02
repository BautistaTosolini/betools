// Ancla de lectura de un documento: el texto del bloque que está arriba de la vista. Sirve para abrir el editor de
// fuente (o volver a la vista) en el mismo lugar: una proporción del scroll no alcanza, porque la vista y el
// Markdown tienen altos distintos por bloque.

// Texto comparable: sin marcas de Markdown ni espacios repetidos, en minúscula.
export const norm = (t: string) =>
  t
    .replace(/[*_`~#>|[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

const ANCHOR_LEN = 40

const blocksOf = (pv: HTMLElement) => [...pv.querySelectorAll<HTMLElement>('article .md > *, article .rich-md > *')]

// Bloque de la vista que está arriba de todo (el primero cuyo final todavía se ve).
// Los bloques van de arriba abajo: búsqueda binaria, para que alcance con calcularla en cada scroll.
export function viewAnchor(pv: HTMLElement): string | null {
  const top = pv.getBoundingClientRect().top + 4
  const blocks = blocksOf(pv)
  let lo = 0
  let hi = blocks.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].getBoundingClientRect().bottom <= top) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < blocks.length; i++) {
    const t = norm(blocks[i].textContent ?? '').slice(0, ANCHOR_LEN)
    if (t) return t
  }
  return null
}

// Lleva la vista al bloque del ancla. false si no está (se usa la proporción).
export function scrollViewTo(pv: HTMLElement, anchor: string): boolean {
  const b = blocksOf(pv).find((x) => norm(x.textContent ?? '').startsWith(anchor))
  if (!b) return false
  pv.scrollTop += b.getBoundingClientRect().top - pv.getBoundingClientRect().top - 8
  return true
}

// Alto (desde el comienzo del texto) del carácter `idx` en el textarea, con sus líneas cortadas como las muestra:
// un calco invisible con el mismo ancho y tipografía.
function caretTop(ed: HTMLTextAreaElement, idx: number): number {
  const cs = getComputedStyle(ed)
  const m = document.createElement('div')
  const s = m.style
  s.position = 'absolute'
  s.visibility = 'hidden'
  s.left = '-99999px'
  s.top = '0'
  s.boxSizing = 'border-box'
  s.width = `${ed.clientWidth}px`
  s.whiteSpace = 'pre-wrap'
  s.overflowWrap = 'break-word'
  s.border = '0'
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingLeft', 'paddingRight', 'tabSize', 'wordBreak'] as const) s[k] = cs[k]
  m.textContent = ed.value.slice(0, idx)
  const mark = document.createElement('span')
  mark.textContent = '​'
  m.append(mark)
  document.body.append(m)
  const top = mark.offsetTop
  m.remove()
  return top
}

const lineStarts = (text: string) => {
  const out = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1)
  return out
}

// Ancla del editor de fuente: la primera línea con texto que se ve arriba.
export function sourceAnchor(ed: HTMLTextAreaElement): string | null {
  const lines = ed.value.split('\n')
  const starts = lineStarts(ed.value)
  const want = ed.scrollTop
  // Búsqueda binaria de la última línea que empieza arriba del borde.
  let lo = 0
  let hi = lines.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (caretTop(ed, starts[mid]) <= want + 2) lo = mid
    else hi = mid - 1
  }
  for (let i = lo; i < lines.length; i++) {
    const t = norm(lines[i]).slice(0, ANCHOR_LEN)
    if (t) return t
  }
  return null
}

// Lleva el editor de fuente a la línea del ancla. false si no está.
export function scrollSourceTo(ed: HTMLTextAreaElement, anchor: string): boolean {
  const lines = ed.value.split('\n')
  // El ancla puede ser el comienzo de un párrafo que en la fuente ocupa varias líneas.
  const short = anchor.slice(0, 24)
  const i = lines.findIndex((l) => {
    const n = norm(l)
    return n.length >= Math.min(8, anchor.length) && (anchor.startsWith(n.slice(0, ANCHOR_LEN)) || n.startsWith(short))
  })
  if (i < 0) return false
  ed.scrollTop = caretTop(ed, lineStarts(ed.value)[i])
  return true
}

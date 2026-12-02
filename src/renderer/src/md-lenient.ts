// Sublistas con poca sangría debajo de un ítem numerado. CommonMark pide llegar a la columna del texto del ítem
// ("2. " = 3 espacios); con 2 la sublista se corta y queda como otra lista suelta. Mucha gente (y Claude) escribe
// 2, y el editor visual ya las anida, así que la vista también: solo para mostrar, el archivo no se toca.
const ITEM = /^( *)([-*+]|\d{1,9}[.)])( +)(?=\S)/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

export function lenientLists(src: string): string {
  if (!/^ {1,}([-*+]|\d{1,9}[.)]) /m.test(src)) return src
  const lines = src.split('\n')
  // Ítems abiertos: columna del marcador y columna donde empieza su texto.
  const stack: { mark: number; content: number }[] = []
  let fence: string | null = null
  let changed = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null
      continue
    }
    if (f) {
      fence = f[1]
      continue
    }
    if (!line.trim()) continue
    const m = ITEM.exec(line)
    if (!m) {
      // Texto pegado al margen: termina la lista.
      if (!/^\s/.test(line)) stack.length = 0
      continue
    }
    let ind = m[1].length
    while (stack.length && ind <= stack[stack.length - 1].mark) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent && ind < parent.content) {
      lines[i] = ' '.repeat(parent.content) + line.slice(ind)
      ind = parent.content
      changed = true
    }
    // Más de 4 espacios después del marcador es código dentro del ítem: el texto empieza a 1.
    const gap = m[3].length > 4 ? 1 : m[3].length
    stack.push({ mark: ind, content: ind + m[2].length + gap })
  }
  return changed ? lines.join('\n') : src
}

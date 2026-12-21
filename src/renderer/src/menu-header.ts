// Encabezado del diálogo: pestañas de AskUserQuestion (☐ Color), líneas de código (comando a aprobar,
// sangradas) y texto. La última línea de texto es la pregunta y va como título.
// Partes del encabezado de un diálogo. En un permiso (Claude Code 2.1.33x) el comando va entre dos líneas "╌╌╌",
// cada línea con "│ " adelante (también las que la terminal parte por largas): se junta en un solo bloque. La primera
// línea de un permiso es el tipo ("Bash command") y "Tip: …" es un consejo, no parte de la pregunta.
// cut: a block whose start does not fit on the screen (Claude Code shows "↑ N more lines"): only its end is here.
export type HeaderPart = { kind: 'code' | 'text' | 'bullet' | 'title' | 'tip' | 'block'; text: string; cut?: boolean }
const DASHED = /^\s*╌{8,}\s*$/
export function headerParts(lines: string[]) {
  const tabs: string[] = []
  const rest: HeaderPart[] = []
  const dashes = lines.filter((l) => DASHED.test(l)).length
  // A command too long for the screen loses its top, the opening "╌╌╌" line with it: only the closing one is left, and
  // the "│" lines above it are the end of the command.
  const cutTop = dashes === 1 && lines.some((l) => /^\s*│/.test(l))
  const hasBlock = dashes >= 2 || cutTop
  let inBlock = cutTop
  let block: string[] = []
  // Pregunta larga de AskUserQuestion (Claude Code 2.1.335): la parte en varias líneas, cada una con "│ " adelante.
  // Es un solo párrafo: se junta en una parte para que la pregunta entera sea el título.
  let quoted = false
  for (const raw of lines) {
    if (!inBlock && /^\s*│(\s|$)/.test(raw)) {
      const t = raw.replace(/^\s*│\s?/, '').trim()
      const prev = rest[rest.length - 1]
      if (t && quoted && prev?.kind === 'text') prev.text += ' ' + t
      else if (t) rest.push({ kind: 'text', text: t })
      quoted = !!t || quoted
      continue
    }
    quoted = false
    if (DASHED.test(raw)) {
      if (inBlock) {
        rest.push({ kind: 'block', text: block.join('\n'), ...(cutTop && !rest.length ? { cut: true } : {}) })
        block = []
      }
      inBlock = !inBlock
      continue
    }
    if (inBlock) {
      block.push(raw.replace(/^\s*│ ?/, '').trimEnd())
      continue
    }
    const t = raw.trim()
    if (!t) continue
    // Línea de pestañas: "← ☐ Región  ☐ Entorno  ✔ Submit →" (las flechas indican que hay varias preguntas).
    const bare = t.replace(/^←\s*/, '').replace(/\s*→$/, '')
    if (/^[☐☒✔✓□■]/.test(bare)) tabs.push(...bare.split(/(?=[☐☒✔✓□■])/).map((x) => x.trim()).filter(Boolean))
    // Claude Code 2.1.348: "Ask · Color" with one question, "Ask  Color ✔   Size   Submit" with several.
    else if (!rest.length && !tabs.length && /^Ask(\s·\s|\s{2,})\S/.test(t))
      tabs.push(
        ...t
          .replace(/^Ask(\s·\s|\s{2,})/, '')
          .split(/\s{2,}/)
          .map((x) => (/\s[✔✓]$/.test(x) ? `☒ ${x.slice(0, -2)}` : `☐ ${x}`))
      )
    // Resumen de respuestas: "● pregunta" / "→ respuesta".
    else if (/^[●•]\s/.test(t)) rest.push({ kind: 'bullet', text: t.replace(/^[●•]\s*/, '') })
    else if (/^→\s/.test(t)) rest.push({ kind: 'bullet', text: t })
    else if (hasBlock && !rest.length) rest.push({ kind: 'title', text: t })
    else if (/^Tip:\s/.test(t)) rest.push({ kind: 'tip', text: t.replace(/^Tip:\s*/, '') })
    else if (/^\s{2,}/.test(raw)) rest.push({ kind: 'code', text: t })
    else rest.push({ kind: 'text', text: t })
  }
  if (inBlock && block.length) rest.push({ kind: 'block', text: block.join('\n') })
  let qi = -1
  for (let i = rest.length - 1; i >= 0; i--) if (rest[i].kind === 'text') { qi = i; break }
  return { tabs, rest, qi }
}

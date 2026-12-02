// Archivos y carpetas que toca una herramienta de Claude (Read, Edit, Write, Grep, Glob, y lo que se lee o escribe
// desde Bash), como rutas absolutas. Alimenta el panel Files: qué está leyendo, editando o buscando el agente,
// también fuera de la carpeta de la sesión. Para Bash es una heurística: solo cuenta rutas que existen.
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { ToolFile, ToolFileKind } from '../shared/types'

const MAX = 30

// Comandos cuyos argumentos son archivos que se leen (o carpetas que se recorren).
const READERS = new Set(
  (
    'cat head tail less more sed awk grep rg egrep fgrep zgrep wc diff cmp jq yq ls find tree cut sort uniq file stat bat ' +
    'python python3 node bash sh zsh source . du realpath readlink md5sum sha256sum xxd od hexdump strings column tac nl ' +
    'tee cp mv touch mkdir rm unzip tar dpkg-deb'
  ).split(' ')
)
// Comandos que escriben en sus argumentos (en cp y mv, solo el último).
const WRITERS = new Set(['tee', 'touch', 'mkdir'])
const LAST_WRITES = new Set(['cp', 'mv'])
const PATTERN_FIRST = new Set(['sed', 'awk', 'grep', 'rg', 'egrep', 'fgrep', 'zgrep'])
// Prefijos que no cambian qué comando corre.
const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'xargs', 'command', 'exec', 'timeout'])
const SKIP = /^\/(dev|proc|sys)(\/|$)/

function kindOf(p: string): 'file' | 'dir' | null {
  try {
    return statSync(p).isDirectory() ? 'dir' : 'file'
  } catch {
    return null
  }
}

function absolute(p: unknown, cwd: string | undefined): string | null {
  if (typeof p !== 'string' || !p.trim()) return null
  let a = p.trim()
  if (a === '~') a = homedir()
  else if (a.startsWith('~/')) a = resolve(homedir(), a.slice(2))
  if (!isAbsolute(a)) {
    if (!cwd) return null
    a = resolve(cwd, a)
  }
  a = resolve(a)
  return SKIP.test(a) ? null : a
}

// Partición simple de una línea de shell en palabras, respetando comillas simples y dobles.
function words(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let has = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur)
      cur = ''
      has = false
    } else if (ch === '\\' && i + 1 < s.length) cur += s[++i]
    else cur += ch
  }
  if (cur || has) out.push(cur)
  return out
}

// Rutas de un comando Bash. Sigue los "cd" para resolver las rutas relativas.
export function bashFiles(command: string, cwd: string | undefined): ToolFile[] {
  const out: ToolFile[] = []
  const seen = new Set<string>()
  let dir = cwd
  const add = (raw: string, kind: ToolFileKind, mustExist = true) => {
    if (out.length >= MAX || !raw || /[*?$`{}()<>|;&]|:\/\//.test(raw)) return
    const p = absolute(raw, dir)
    if (!p) return
    const k = kindOf(p)
    if (!k && mustExist) return
    const key = `${kind}:${p}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ path: p, kind: k === 'dir' && kind === 'read' ? 'search' : kind, ...(k === 'dir' ? { dir: true } : {}) })
  }
  // Heredocs: el texto que va adentro no son comandos.
  const body = command.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?=\n|$)/g, '')
  for (const seg of body.split(/&&|\|\||;|\||\n/)) {
    const w = words(seg.trim())
    // Redirecciones de salida: "> archivo", ">> archivo", "2>/dev/null" (esta última se descarta sola).
    const args: string[] = []
    for (let i = 0; i < w.length; i++) {
      const r = /^\d*>>?(.*)$/.exec(w[i])
      if (r) {
        const target = r[1] || w[++i]
        if (target && !target.startsWith('&')) add(target, 'edit', false)
      } else if (/^\d*</.test(w[i])) {
        const target = w[i].replace(/^\d*<+/, '') || w[++i]
        if (target) add(target, 'read')
      } else args.push(w[i])
    }
    while (args.length && (WRAPPERS.has(args[0]) || /^\w+=/.test(args[0]))) args.shift()
    const cmd = args[0]?.replace(/^.*\//, '')
    if (!cmd) continue
    if (cmd === 'cd') {
      const to = absolute(args[1] ?? '~', dir)
      if (to) dir = to
      continue
    }
    if (!READERS.has(cmd)) continue
    const rest = args.slice(1).filter((a) => !a.startsWith('-'))
    // El primer argumento de sed, awk y grep es el script o el patrón, no un archivo.
    if (PATTERN_FIRST.has(cmd) && !args.some((a) => a === '-e' || a === '-f')) rest.shift()
    const inPlace = cmd === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))
    rest.forEach((a, i) => {
      if (inPlace) add(a, 'edit')
      // tee, touch, mkdir y el destino de cp y mv pueden crear la ruta.
      else if (WRITERS.has(cmd) || (LAST_WRITES.has(cmd) && i === rest.length - 1)) add(a, 'edit', false)
      else add(a, 'read')
    })
  }
  return out
}

export function toolFiles(name: string, input: any, cwd: string | undefined): ToolFile[] {
  if (!input || typeof input !== 'object') return []
  const one = (p: unknown, kind: ToolFileKind): ToolFile[] => {
    const a = absolute(p, cwd)
    return a ? [{ path: a, kind }] : []
  }
  switch (name) {
    case 'Read':
      return one(input.file_path, 'read')
    case 'Edit':
    case 'MultiEdit':
      return one(input.file_path, 'edit')
    case 'NotebookEdit':
      return one(input.notebook_path, 'edit')
    case 'Write':
      return one(input.file_path, 'write')
    case 'Grep':
    case 'Glob':
    case 'LS': {
      const a = absolute(input.path ?? cwd, cwd)
      if (!a) return []
      const k = kindOf(a)
      return [k === 'file' ? { path: a, kind: 'read' } : { path: a, kind: 'search', dir: true }]
    }
    case 'Bash':
      return typeof input.command === 'string' ? bashFiles(input.command, cwd) : []
    default:
      return []
  }
}

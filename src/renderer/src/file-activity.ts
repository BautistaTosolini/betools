// Lo que hizo Claude con cada archivo o carpeta en la sesión, a partir de las herramientas de la conversación:
// leer, editar, crear o buscar, cuándo fue la última vez y si la herramienta sigue corriendo.
import type { ConversationItem, ToolFileKind } from '../../shared/types'

export interface Touch {
  path: string
  dir: boolean
  // Lo último que hizo con la ruta, y todo lo que hizo.
  kind: ToolFileKind
  kinds: Set<ToolFileKind>
  at: number
  // La herramienta todavía no terminó.
  active: boolean
  count: number
}

// Una herramienta "en curso" que nunca terminó (sesión cortada) no queda viva para siempre.
const STALE_MS = 10 * 60_000
// Después de terminar, la fila sigue marcada como "en vivo" un momento: un Read dura milisegundos.
export const LIVE_MS = 2500

export function fileActivity(items: ConversationItem[] | null, since = 0, now = Date.now()): Map<string, Touch> {
  const out = new Map<string, Touch>()
  if (!items) return out
  for (const it of items) {
    const t = it.tool
    if (!t?.files?.length || t.error) continue
    const at = Date.parse(it.at) || 0
    if (at < since) continue
    const active = !t.done && now - at < STALE_MS
    for (const f of t.files) {
      const prev = out.get(f.path)
      if (!prev) {
        out.set(f.path, { path: f.path, dir: !!f.dir, kind: f.kind, kinds: new Set([f.kind]), at, active, count: 1 })
        continue
      }
      prev.kinds.add(f.kind)
      prev.count++
      prev.dir = prev.dir || !!f.dir
      if (at >= prev.at) {
        prev.at = at
        prev.kind = f.kind
      }
      prev.active = prev.active || active
    }
  }
  return out
}

export const isLive = (t: Touch, now: number) => t.active || now - t.at < LIVE_MS

export const ACT_LIVE: Record<ToolFileKind, string> = { read: 'Reading', edit: 'Editing', write: 'Writing', search: 'Searching' }
export const ACT_DONE: Record<ToolFileKind, string> = { read: 'Read', edit: 'Edited', write: 'Written', search: 'Searched' }

// Ruta para mostrar: relativa a la carpeta de la sesión si está adentro; si no, con ~ para la carpeta personal.
export function shortPath(path: string, cwd: string, home: string): string {
  if (cwd && (path === cwd || path.startsWith(cwd + '/'))) return path.slice(cwd.length + 1) || '.'
  if (home && (path === home || path.startsWith(home + '/'))) return '~' + path.slice(home.length)
  return path
}

export interface OutNode {
  // Nombre para mostrar: las carpetas con una sola subcarpeta se juntan ("~/workdir/personal").
  name: string
  path: string
  dir: boolean
  children: OutNode[]
}

// Árbol de las rutas fuera de la carpeta de la sesión, armado solo con lo que tocó Claude.
export function outsideTree(paths: { path: string; dir: boolean }[], home: string): OutNode[] {
  interface N {
    path: string
    dir: boolean
    kids: Map<string, N>
  }
  const root: N = { path: '', dir: true, kids: new Map() }
  for (const { path, dir } of paths) {
    const inHome = home && path.startsWith(home + '/')
    const parts = (inHome ? path.slice(home.length + 1) : path.slice(1)).split('/').filter(Boolean)
    let n = root
    let acc = inHome ? home : ''
    if (inHome) {
      let h = n.kids.get('~')
      if (!h) n.kids.set('~', (h = { path: home, dir: true, kids: new Map() }))
      n = h
    }
    parts.forEach((p, i) => {
      acc = `${acc}/${p}`
      let k = n.kids.get(p)
      if (!k) n.kids.set(p, (k = { path: acc, dir: i < parts.length - 1 || dir, kids: new Map() }))
      else if (i < parts.length - 1) k.dir = true
      n = k
    })
  }
  const build = (name: string, n: N): OutNode => {
    let label = name
    let cur = n
    // Carpeta con una sola carpeta adentro: una sola fila.
    while (cur.kids.size === 1) {
      const [[k, only]] = [...cur.kids]
      if (!only.dir || !only.kids.size) break
      label = `${label}/${k}`
      cur = only
    }
    const children = [...cur.kids].map(([k, c]) => build(k, c))
    children.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.dir ? -1 : 1))
    return { name: label, path: cur.path, dir: cur.dir, children }
  }
  return [...root.kids].map(([k, c]) => build(k === '~' ? '~' : `/${k}`, c))
}

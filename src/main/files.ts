import { execFile } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'
import type { FileChange, FileEntry, GitFile, GitInfo } from '../shared/types'

// Árbol de archivos de la carpeta de una sesión (panel Files): listado de a una carpeta, estado de git y búsqueda
// por nombre. Las rutas que vienen del renderer son relativas a la carpeta de la sesión y no pueden salir de ella.

const MAX_ENTRIES = 3000

// Ruta absoluta de `rel` dentro de `root`; error si se sale (con "..", una ruta absoluta, etc.).
export function inside(root: string, rel: string): string {
  const base = resolve(root)
  const abs = resolve(base, rel || '.')
  if (abs !== base && !abs.startsWith(base + sep)) throw new Error('The path is outside the session folder.')
  return abs
}

// Contenido de una carpeta: primero las carpetas, después los archivos, por nombre. .git no se muestra.
export function listDir(root: string, rel: string): FileEntry[] {
  const dir = inside(root, rel)
  const out: FileEntry[] = []
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.name === '.git') continue
    const path = join(dir, d.name)
    let isDir = d.isDirectory()
    let mtime = 0
    let size = 0
    try {
      const l = lstatSync(path)
      mtime = l.mtimeMs
      size = l.size
      // Un link a una carpeta se muestra como carpeta.
      if (l.isSymbolicLink()) {
        const t = statSync(path)
        isDir = t.isDirectory()
        mtime = t.mtimeMs
        size = t.size
      }
    } catch {
      // link roto o sin permiso: se muestra igual, sin fecha
    }
    out.push({ name: d.name, dir: isDir, mtime, size, ...(d.isSymbolicLink() && { link: true }) })
    if (out.length >= MAX_ENTRIES) break
  }
  const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  return out.sort((a, b) => (a.dir === b.dir ? coll.compare(a.name, b.name) : a.dir ? -1 : 1))
}

export function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) =>
    // --no-optional-locks: status no reescribe el índice; si no, vigilar .git dispararía otra lectura sin fin.
    execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { timeout: 8000, maxBuffer: 32 * 1024 * 1024 }, (e, out) =>
      e ? fail(e) : ok(out)
    )
  )
}

// Interpreta `git status --porcelain=v1 -z`. Las rutas vuelven relativas a la raíz del repo; las carpetas
// (sin seguir o ignoradas) terminan en "/".
export function parseStatus(out: string): { path: string; x: string; y: string }[] {
  const parts = out.split('\0')
  const res: { path: string; x: string; y: string }[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.length < 4) continue
    const x = p[0]
    const y = p[1]
    res.push({ path: p.slice(3), x, y })
    // Renombre o copia: la ruta de origen viene en la parte siguiente.
    if (x === 'R' || x === 'C') i++
  }
  return res
}

// Interpreta `git diff --numstat -z`: "add\tdel\tpath\0", o en un renombre "add\tdel\t\0origen\0destino\0".
// Los binarios traen "-".
export function parseNumstat(out: string): Map<string, { add: number; del: number }> {
  const parts = out.split('\0')
  const res = new Map<string, { add: number; del: number }>()
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i])
    if (!m) continue
    let path = m[3]
    if (!path) {
      path = parts[i + 2] ?? ''
      i += 2
    }
    res.set(path, { add: m[1] === '-' ? 0 : Number(m[1]), del: m[2] === '-' ? 0 : Number(m[2]) })
  }
  return res
}

function statusLetter(x: string, y: string): GitFile['status'] {
  if (x === '?' && y === '?') return 'U'
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'C'
  if (x === 'D' || y === 'D') return 'D'
  if (x === 'A') return 'A'
  if (x === 'R' || x === 'C') return 'R'
  return 'M'
}

const lineCount = async (abs: string): Promise<number> => {
  try {
    const st = await stat(abs)
    if (!st.isFile() || st.size > 1024 * 1024) return 0
    const buf = await readFile(abs)
    if (buf.subarray(0, 8000).includes(0)) return 0
    let n = 0
    for (const b of buf) if (b === 10) n++
    return buf.length && buf[buf.length - 1] !== 10 ? n + 1 : n
  } catch {
    return 0
  }
}

// Contenido de un archivo en HEAD, para comparar en el editor. Sin texto: 'not-git' (fuera de un repo, o git no
// está instalado) o 'new-file' (no está en HEAD: sin seguir, o un repo sin commits).
export async function headContent(path: string): Promise<{ text: string } | { text: null; reason: 'not-git' | 'new-file' }> {
  let real: string
  let top: string
  try {
    real = realpathSync(path)
    top = realpathSync((await git(dirname(real), ['rev-parse', '--show-toplevel'])).trim())
  } catch {
    return { text: null, reason: 'not-git' }
  }
  const rel = relative(top, real).split(sep).join('/')
  try {
    return { text: await git(top, ['show', `HEAD:${rel}`]) }
  } catch {
    return { text: null, reason: 'new-file' }
  }
}

// Rama y cambios del repo de la carpeta, con las rutas relativas a esa carpeta (que puede ser una subcarpeta del
// repo). null si no es un repo de git o git no está instalado.
export async function gitInfo(root: string): Promise<GitInfo | null> {
  let top: string
  try {
    top = (await git(root, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    return null
  }
  const prefix = relative(top, resolve(root)).split(sep).join('/')
  const under = (p: string): string | null => (!prefix ? p : p === prefix + '/' ? '' : p.startsWith(prefix + '/') ? p.slice(prefix.length + 1) : null)

  const [branch, status, numstat] = await Promise.all([
    git(root, ['branch', '--show-current']).then((b) => b.trim() || git(root, ['rev-parse', '--short', 'HEAD']).then((h) => `(${h.trim()})`)).catch(() => ''),
    git(root, ['status', '--porcelain=v1', '-z', '--ignored=matching']).catch(() => ''),
    // Contra HEAD: lo preparado y lo que no. Un repo sin commits no tiene HEAD y se queda sin números.
    git(root, ['diff', 'HEAD', '--numstat', '-z']).catch(() => '')
  ])
  const counts = parseNumstat(numstat)
  const files: Record<string, GitFile> = {}
  const ignored: string[] = []
  let untrackedLines = 0
  for (const e of parseStatus(status)) {
    const rel = under(e.path)
    if (rel === null || rel === '') continue
    if (e.x === '!') {
      ignored.push(rel)
      continue
    }
    const status = statusLetter(e.x, e.y)
    const n = counts.get(e.path)
    let add = n?.add ?? 0
    const del = n?.del ?? 0
    // Un archivo nuevo sin seguir: sus líneas cuentan como agregadas (las primeras 500, para no leer de más).
    if (status === 'U' && !rel.endsWith('/') && untrackedLines < 500) {
      add = await lineCount(join(top, e.path))
      untrackedLines++
    }
    files[rel] = { status, add, del }
  }
  return { branch, files, ignored }
}

// Búsqueda por nombre: los archivos del repo (seguidos y nuevos, sin los ignorados) o, fuera de git, un recorrido
// de la carpeta. La lista se guarda unos segundos para que escribir la búsqueda no recorra el disco cada vez.
const listCache = new Map<string, { at: number; files: string[] }>()

// Asíncrono: en carpetas grandes (decenas de miles de archivos) un recorrido síncrono congelaba el proceso
// principal medio segundo, y con él las teclas que van a Claude.
async function walk(root: string, limit = 50000): Promise<string[]> {
  const out: string[] = []
  const skip = new Set(['.git', 'node_modules', '.terraform', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target'])
  const stack = ['']
  while (stack.length && out.length < limit) {
    const rel = stack.pop()!
    let list
    try {
      list = await readdir(join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of list) {
      const p = rel ? `${rel}/${d.name}` : d.name
      if (d.isDirectory()) {
        if (!skip.has(d.name)) stack.push(p)
      } else out.push(p)
    }
  }
  return out
}

async function allFiles(root: string, fresh = false): Promise<string[]> {
  const hit = listCache.get(root)
  if (!fresh && hit && Date.now() - hit.at < 10_000) return hit.files
  let files: string[]
  try {
    files = (await git(root, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
  } catch {
    files = await walk(root)
  }
  listCache.set(root, { at: Date.now(), files })
  return files
}

// Coincidencias por nombre (sin distinguir mayúsculas): primero las que tienen el texto en el nombre del archivo,
// después en la ruta. Hasta 200.
export async function findFiles(root: string, query: string): Promise<string[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const files = await allFiles(root)
  const inName: string[] = []
  const inPath: string[] = []
  for (const f of files) {
    const low = f.toLowerCase()
    if (!low.includes(q)) continue
    if (low.slice(low.lastIndexOf('/') + 1).includes(q)) inName.push(f)
    else inPath.push(f)
    if (inName.length >= 200) break
  }
  const byPath = (a: string, b: string) => a.localeCompare(b)
  return [...inName.sort(byPath), ...inPath.sort(byPath)].slice(0, 200)
}

// Watches a folder like fs.watch, and when the system has no watchers left (EMFILE / ENOSPC: the inotify limits are per
// user and shared by every program) looks at it every few seconds instead of leaving the panel without updates.
const POLL_MS = 2000
export function watchFolder(path: string, onChange: (name: string | null) => void, start: typeof watch = watch, recursive = false): { close(): void } {
  let timer: ReturnType<typeof setInterval> | null = null
  let w: FSWatcher | null = null
  let closed = false
  const look = (): Map<string, string> => {
    const seen = new Map<string, string>()
    try {
      for (const name of readdirSync(path, { recursive, encoding: 'utf8' })) {
        try {
          const st = lstatSync(join(path, name))
          seen.set(name, `${st.mtimeMs} ${st.size}`)
        } catch {
          // gone in between
        }
      }
    } catch {
      // folder deleted
    }
    return seen
  }
  const poll = (): void => {
    if (timer || closed) return
    let before = look()
    timer = setInterval(() => {
      const now = look()
      for (const name of new Set([...before.keys(), ...now.keys()])) if (before.get(name) !== now.get(name)) onChange(name)
      before = now
    }, POLL_MS)
  }
  const noneLeft = (e: unknown) => ['EMFILE', 'ENFILE', 'ENOSPC'].includes((e as NodeJS.ErrnoException)?.code ?? '')
  const failed = (e: unknown): void => {
    w?.close()
    w = null
    if (noneLeft(e)) poll()
  }
  try {
    w = start(path, { recursive }, (_ev, name) => onChange(name === null ? null : String(name)))
    w.on('error', failed)
  } catch (e) {
    if (!noneLeft(e)) throw e
    poll()
  }
  return {
    close() {
      closed = true
      w?.close()
      if (timer) clearInterval(timer)
    }
  }
}

// Vigila las carpetas abiertas del árbol (sin recursión: en un repo grande, vigilar todo es caro) y la carpeta
// .git (índice, HEAD), y avisa con una sola llamada por ráfaga de cambios.
export class FileWatcher {
  private dirs = new Map<string, { close(): void }>()
  private gitDir: { close(): void } | null = null
  private gitPath: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private root: string,
    private onChange: () => void
  ) {}

  private ping = (): void => {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      listCache.delete(this.root)
      this.onChange()
    }, 400)
  }

  async setDirs(rels: string[]): Promise<void> {
    const want = new Set(rels)
    for (const [rel, w] of this.dirs) {
      if (want.has(rel)) continue
      w.close()
      this.dirs.delete(rel)
    }
    for (const rel of want) {
      if (this.dirs.has(rel)) continue
      try {
        this.dirs.set(rel, watchFolder(inside(this.root, rel), this.ping))
      } catch {
        // carpeta borrada o sin permiso
      }
    }
    if (this.gitPath === null) {
      this.gitPath = ''
      try {
        this.gitPath = (await git(this.root, ['rev-parse', '--absolute-git-dir'])).trim()
        if (this.gitPath && !this.closed) {
          this.gitDir = watchFolder(this.gitPath, (name) => {
            // Los .lock van y vienen mientras git trabaja; cuenta el archivo final (index, HEAD, refs).
            if (name && !name.endsWith('.lock')) this.ping()
          })
        }
      } catch {
        // no es un repo
      }
    }
  }

  private closed = false
  close(): void {
    this.closed = true
    for (const w of this.dirs.values()) w.close()
    this.dirs.clear()
    this.gitDir?.close()
    if (this.timer) clearTimeout(this.timer)
  }
}

// Cambios de la sesión: qué archivos se crearon, editaron o borraron desde que se abrió el panel Files en esta
// sesión (o desde el último Clear). Funciona sin git: se compara una foto de la carpeta (fecha y tamaño de cada
// archivo, sin lo ignorado ni carpetas pesadas) con la actual. Un archivo que se crea y se borra queda como borrado.
const SNAPSHOT_MAX = 20000
type Stat = { mtime: number; size: number }

async function snapshot(root: string): Promise<{ files: Map<string, Stat>; truncated: boolean }> {
  const list = await allFiles(root, true)
  const files = new Map<string, Stat>()
  // stat asíncrono en tandas: el proceso principal sigue atendiendo (teclas, terminales) mientras tanto.
  const todo = list.slice(0, SNAPSHOT_MAX)
  for (let i = 0; i < todo.length; i += 256) {
    await Promise.all(
      todo.slice(i, i + 256).map(async (rel) => {
        try {
          const st = await stat(join(root, rel))
          if (st.isFile()) files.set(rel, { mtime: st.mtimeMs, size: st.size })
        } catch {
          // borrado (git todavía lo lista) o sin permiso
        }
      })
    )
  }
  return { files, truncated: list.length > SNAPSHOT_MAX }
}

export class ChangeTracker {
  private base = new Map<string, Stat>()
  private seen = new Map<string, Stat>()
  private goneAt = new Map<string, number>()
  private ready: Promise<void>
  truncated = false

  constructor(private root: string) {
    this.ready = this.reset()
  }

  async reset(): Promise<void> {
    const { files, truncated } = await snapshot(this.root)
    this.base = files
    this.seen = new Map(files)
    this.goneAt.clear()
    this.truncated = truncated
  }

  // Un recorrido a la vez: si el anterior sigue en curso (carpeta grande), se usa el mismo.
  private running: Promise<{ files: Map<string, Stat>; truncated: boolean }> | null = null

  async changes(): Promise<FileChange[]> {
    await this.ready
    const run = (this.running ??= snapshot(this.root).finally(() => (this.running = null)))
    const { files, truncated } = await run
    this.truncated = truncated
    const out: FileChange[] = []
    const now = Date.now()
    for (const [rel, st] of files) {
      this.seen.set(rel, st)
      this.goneAt.delete(rel)
      const before = this.base.get(rel)
      if (!before) out.push({ path: rel, kind: 'created', at: st.mtime })
      else if (before.mtime !== st.mtime || before.size !== st.size) out.push({ path: rel, kind: 'modified', at: st.mtime })
    }
    // Con la foto incompleta (carpeta enorme) no se puede saber qué se borró.
    if (!truncated) {
      for (const rel of this.seen.keys()) {
        if (files.has(rel)) continue
        if (!this.goneAt.has(rel)) this.goneAt.set(rel, now)
        out.push({ path: rel, kind: 'deleted', at: this.goneAt.get(rel)! })
      }
    }
    return out.sort((a, b) => b.at - a.at)
  }
}

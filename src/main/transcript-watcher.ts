import { closeSync, openSync, readSync, statSync, unwatchFile, watch, watchFile, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import { findTranscript, transcriptPath } from './claude-paths'
import { TranscriptParser } from './transcript-parser'
import { claudeIdOf, type Artifact, type ConversationItem, type PrLink, type Session } from '../shared/types'

const CHUNK = 4 * 1024 * 1024

interface Watched {
  file: string
  offset: number
  parser: TranscriptParser
  dirWatch?: FSWatcher
}

// Sigue el .jsonl de cada sesión y avisa cuando cambian sus artefactos.
// fs.watch sobre la carpeta lee apenas Claude escribe (con solo el polling, cada mensaje llegaba hasta 1 s
// tarde a Rendered). fs.watchFile (polling) queda de respaldo: el archivo o su carpeta pueden no existir todavía
// (sesión nueva sin mensajes) y fs.watch pierde eventos cuando el archivo se reemplaza.
export class TranscriptWatcher {
  private readonly watched = new Map<string, Watched>()

  constructor(
    private readonly onChange: (id: string, artifacts: Artifact[]) => void,
    private readonly onTitle: (id: string, title: string | null) => void,
    private readonly onModel: (id: string, model: string | null) => void = () => {},
    // start: desde qué índice reemplazar (0 si se releyó el archivo desde cero).
    private readonly onConversation: (id: string, start: number, items: ConversationItem[]) => void = () => {}
  ) {}

  conversation(id: string): ConversationItem[] {
    return this.watched.get(id)?.parser.items ?? []
  }

  model(id: string): string | null {
    return this.watched.get(id)?.parser.model() ?? null
  }

  title(id: string): string | null {
    return this.watched.get(id)?.parser.title() ?? null
  }

  customTitle(id: string): string | null {
    return this.watched.get(id)?.parser.custom() ?? null
  }

  watch(session: Session): void {
    if (this.watched.has(session.id)) return
    // Sesión nueva: todavía no hay archivo; Claude lo va a crear en la ubicación esperada.
    const cid = claudeIdOf(session)
    const file = findTranscript(session.cwd, cid) ?? transcriptPath(session.cwd, cid)
    const w: Watched = { file, offset: 0, parser: new TranscriptParser() }
    this.watched.set(session.id, w)
    this.read(session.id, w)
    watchFile(w.file, { interval: 1000 }, () => {
      this.read(session.id, w)
      this.watchDir(session.id, w)
    })
    this.watchDir(session.id, w)
  }

  private watchDir(id: string, w: Watched): void {
    if (w.dirWatch) return
    const name = basename(w.file)
    try {
      w.dirWatch = watch(dirname(w.file), (_ev, f) => {
        if (!f || f.toString() === name) this.read(id, w)
      })
      w.dirWatch.on('error', () => {
        w.dirWatch?.close()
        w.dirWatch = undefined
      })
    } catch {
      // La carpeta todavía no existe: el polling la vuelve a intentar.
    }
  }

  // The session moved to another Claude session (/clear): follow its transcript and replace what Rendered shows.
  rewatch(session: Session): void {
    this.unwatch(session.id)
    this.watch(session)
    const p = this.watched.get(session.id)!.parser
    this.onConversation(session.id, 0, p.items)
    this.onChange(session.id, p.list())
    this.onTitle(session.id, p.title())
    this.onModel(session.id, p.model())
  }

  unwatch(id: string): void {
    const w = this.watched.get(id)
    if (!w) return
    unwatchFile(w.file)
    w.dirWatch?.close()
    this.watched.delete(id)
  }

  // Lo que usa el panel Git: PRs anotados, carpetas por las que pasó y archivos que tocó Claude.
  gitTraces(id: string): { prs: PrLink[]; cwds: string[]; files: string[] } {
    const p = this.watched.get(id)?.parser
    return { prs: [...(p?.prs.values() ?? [])], cwds: [...(p?.cwds ?? [])], files: p?.list().map((a) => a.path) ?? [] }
  }

  list(id: string): Artifact[] {
    return this.watched.get(id)?.parser.list() ?? []
  }

  private read(id: string, w: Watched): void {
    let reset = false
    let size: number
    try {
      size = statSync(w.file).size
    } catch {
      return // todavía no existe
    }
    if (size < w.offset) {
      // Se truncó o reemplazó: se vuelve a leer desde cero.
      w.offset = 0
      w.parser = new TranscriptParser()
      reset = true
    }
    if (size === w.offset) {
      // Truncado a 0: la conversación quedó vacía y hay que avisarlo (si no, la UI conserva lo viejo).
      if (reset) this.onConversation(id, 0, [])
      return
    }

    let changed = false
    const items = w.parser.items
    const countBefore = items.length
    const titleBefore = w.parser.title()
    const modelBefore = w.parser.model()
    const fd = openSync(w.file, 'r')
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, size - w.offset))
      while (w.offset < size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, size - w.offset), w.offset)
        if (n <= 0) break
        w.offset += n
        changed = w.parser.push(buf.subarray(0, n)) || changed
      }
    } finally {
      closeSync(fd)
    }
    if (changed) this.onChange(id, w.parser.list())
    const now = w.parser.items
    if (reset) {
      this.onConversation(id, 0, now)
    } else {
      // Se reenvía desde el primer ítem tocado (un bloque más de la misma respuesta, el resultado de una
      // herramienta) o desde los nuevos.
      const start = Math.min(w.parser.takeChangedFrom(), countBefore)
      if (now.length > start) this.onConversation(id, start, now.slice(start))
    }
    if (w.parser.title() !== titleBefore) this.onTitle(id, w.parser.title())
    if (w.parser.model() !== modelBefore) this.onModel(id, w.parser.model())
  }
}

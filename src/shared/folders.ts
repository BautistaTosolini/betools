import type { Folder, Session } from './types'

// Path of the folder that contains the cwd (to show the relative path), or null if it is outside.
export function basePathFor(cwd: string, folder: Folder): string | null {
  let best: string | null = null
  for (const p of [folder.path, ...(folder.extraPaths ?? [])]) {
    const base = p.replace(/\/+$/, '')
    if ((cwd === base || cwd.startsWith(base + '/')) && (!best || base.length > best.length)) best = base
  }
  return best
}

// Folder of a session: the one it was created in or moved to. Without one (older or imported sessions, or that folder
// was deleted), the one with the longest path, main or extra, that contains its cwd.
export function folderFor(session: Pick<Session, 'cwd' | 'folderId'>, folders: Folder[]): Folder | undefined {
  const chosen = session.folderId && folders.find((f) => f.id === session.folderId)
  if (chosen) return chosen
  let best: Folder | undefined
  let bestLen = -1
  for (const f of folders) {
    const len = basePathFor(session.cwd, f)?.length ?? -1
    if (len > bestLen) {
      best = f
      bestLen = len
    }
  }
  return best
}

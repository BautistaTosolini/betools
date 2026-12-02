import { useSyncExternalStore } from 'react'

// Archivos con cambios sin guardar en el editor de código. Vive fuera del componente (y sin importar Monaco) para que
// App pueda marcar la pestaña con ● y pedir confirmación al cerrarla, y para que el búfer sobreviva si se cambia de
// sesión (el editor se desmonta pero lo escrito se conserva en memoria hasta cerrar la pestaña).
const dirty = new Set<string>()
const closers = new Map<string, () => void>() // ruta → liberar el búfer (modelo de Monaco, etc.)
let snapshot: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function emit(): void {
  snapshot = new Set(dirty)
  listeners.forEach((cb) => cb())
}

export function setDirty(path: string, on: boolean): void {
  if (on === dirty.has(path)) return
  if (on) dirty.add(path)
  else dirty.delete(path)
  emit()
}

export const isDirty = (path: string): boolean => dirty.has(path)

// El editor de `path` registra cómo liberar lo que guarda en memoria.
export function onEditorClosed(path: string, fn: () => void): void {
  closers.set(path, fn)
}

// Se cierra la pestaña (ya confirmado si había cambios): se libera el búfer y se limpia la marca.
export function closeEditor(path: string): void {
  const fn = closers.get(path)
  closers.delete(path)
  fn?.()
  if (dirty.delete(path)) emit()
}

export function useDirtyPaths(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    () => snapshot
  )
}

// "Open diff" del panel Files: el archivo se abre directamente en la vista de diferencias con HEAD. Cada pedido tiene
// un número; el editor atiende el que todavía no vio (también si la pestaña ya estaba abierta).
const diffAsked = new Map<string, number>()
const diffDone = new Map<string, number>()

export function requestDiff(path: string): void {
  diffAsked.set(path, (diffAsked.get(path) ?? 0) + 1)
  listeners.forEach((cb) => cb())
}

export function takeDiffRequest(path: string): boolean {
  const n = diffAsked.get(path) ?? 0
  if (n === (diffDone.get(path) ?? 0)) return false
  diffDone.set(path, n)
  return true
}

// Cambia cuando hay un pedido nuevo para `path` (para que el editor lo atienda).
export function useDiffRequest(path: string): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    () => diffAsked.get(path) ?? 0
  )
}

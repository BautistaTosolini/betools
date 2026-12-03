// Cierres en bloque del menú de las pestañas de archivos (como VS Code). Lógica pura: qué pestañas afecta cada uno.
export type CloseKind = 'self' | 'others' | 'right' | 'saved' | 'all'

// Pestañas (en el orden de la barra) que cierra la acción `kind` hecha sobre `path`.
// "Saved" cierra las que no tienen cambios sin guardar; las demás quedan abiertas.
export function tabsToClose(list: string[], path: string, kind: CloseKind, dirty: (p: string) => boolean): string[] {
  const i = list.indexOf(path)
  switch (kind) {
    case 'self':
      return i < 0 ? [] : [path]
    case 'others':
      return list.filter((p) => p !== path)
    case 'right':
      return i < 0 ? [] : list.slice(i + 1)
    case 'saved':
      return list.filter((p) => !dirty(p))
    case 'all':
      return [...list]
  }
}

// Pestaña que queda activa tras cerrar `closed`: la misma si sigue abierta; si no, la que quedó en su lugar (o la
// anterior si era la última). null: no queda ninguna.
export function nextActive(list: string[], closed: string[], active: string | null): string | null {
  const rest = list.filter((p) => !closed.includes(p))
  if (active && rest.includes(active)) return active
  if (!rest.length) return null
  const at = active ? list.indexOf(active) : 0
  // Cuántas de las anteriores a la activa siguen abiertas = posición donde cae.
  const before = list.slice(0, Math.max(at, 0)).filter((p) => rest.includes(p)).length
  return rest[Math.min(before, rest.length - 1)]
}

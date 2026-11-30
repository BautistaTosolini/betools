import type { MenuItemConstructorOptions } from 'electron'

// Lo que el menú contextual necesita de los parámetros del evento 'context-menu' de Electron.
export interface ContextParams {
  linkURL: string
  selectionText: string
  isEditable: boolean
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
}

export interface ContextActions {
  openExternal(url: string): void
  copyText(text: string): void
}

const EXTERNAL = /^(https?:|mailto:)/i

// Arma el menú del click derecho: link (abrir / copiar), texto seleccionado (copiar) y campos editables
// (cortar, copiar, pegar, seleccionar todo). Devuelve [] si no hay nada que ofrecer, y entonces no se muestra.
export function contextMenuTemplate(p: ContextParams, actions: ContextActions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = []

  if (p.linkURL && EXTERNAL.test(p.linkURL)) {
    const url = p.linkURL
    const isMail = /^mailto:/i.test(url)
    groups.push([
      { label: 'Open link', click: () => actions.openExternal(url) },
      {
        label: isMail ? 'Copy email address' : 'Copy link',
        click: () => actions.copyText(isMail ? url.replace(/^mailto:/i, '') : url)
      }
    ])
  }

  if (p.isEditable) {
    groups.push([
      { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste }
    ])
    groups.push([{ label: 'Select all', role: 'selectAll', enabled: p.editFlags.canSelectAll }])
  } else if (p.selectionText.trim()) {
    groups.push([{ label: 'Copy', role: 'copy' }])
  }

  return groups.flatMap((g, i) => (i === 0 ? g : [{ type: 'separator' } as MenuItemConstructorOptions, ...g]))
}

import CodeBlock from '@tiptap/extension-code-block'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { CODE_LANGS, highlightLang } from './highlight'

// Bloque de código del editor visual, como en Notion: un selector arriba a la derecha define el lenguaje (el que
// va después de ```), y el texto se pinta según ese lenguaje mientras se escribe. El Markdown que sale es el mismo
// de siempre: ```lenguaje … ```.

function decorations(doc: PMNode): DecorationSet {
  const decos: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return
    const lines = highlightLang(node.textContent, node.attrs.language)
    if (!lines) return false
    let at = pos + 1
    for (const toks of lines) {
      for (const t of toks) {
        if (t.kind !== 'plain') decos.push(Decoration.inline(at, at + t.text.length, { class: `tok-${t.kind}` }))
        at += t.text.length
      }
      at += 1 // salto de línea
    }
    return false
  })
  return DecorationSet.create(doc, decos)
}

const key = new PluginKey<DecorationSet>('codeHighlight')

export const RichCodeBlock = CodeBlock.extend({
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, { doc }) => decorations(doc),
          apply: (tr, old) => (tr.docChanged ? decorations(tr.doc) : old)
        },
        props: { decorations: (state) => key.getState(state) }
      })
    ]
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node
      const dom = document.createElement('div')
      dom.className = 'code-block-edit'
      const bar = document.createElement('div')
      bar.className = 'code-lang-bar'
      bar.contentEditable = 'false'
      const select = document.createElement('select')
      select.className = 'code-lang-select'
      select.title = 'Code language'
      const fill = (lang: string) => {
        select.replaceChildren(
          ...CODE_LANGS.map((l) => new Option(l.label, l.value)),
          // Un lenguaje escrito a mano que no está en la lista se conserva como opción.
          ...(lang && !CODE_LANGS.some((l) => l.value === lang) ? [new Option(lang, lang)] : [])
        )
        select.value = lang
      }
      fill(node.attrs.language ?? '')
      select.addEventListener('change', () => {
        const pos = getPos()
        if (typeof pos !== 'number') return
        editor.view.dispatch(editor.view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, language: select.value || null }))
        editor.view.focus()
      })
      bar.append(select)
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      pre.append(code)
      dom.append(bar, pre)
      return {
        dom,
        contentDOM: code,
        update(n) {
          if (n.type !== current.type) return false
          current = n
          const lang = n.attrs.language ?? ''
          if (select.value !== lang || ![...select.options].some((o) => o.value === lang)) fill(lang)
          return true
        },
        // El selector maneja sus propios eventos; ProseMirror no los toma como edición del texto.
        stopEvent: (e) => bar.contains(e.target as Node),
        ignoreMutation: (m) => bar.contains(m.target)
      }
    }
  }
})

// Monaco a medida: solo el núcleo del editor, las contribuciones que se usan y los lenguajes básicos (que se cargan
// recién cuando se abre un archivo de ese tipo). Sin el servicio de TypeScript (pesado): TS/JS solo tienen colores.
// '@monaco' apunta a monaco-editor/esm/vs (alias en electron.vite.config.ts): el campo exports del paquete no deja
// importar los .css ni los archivos de las contribuciones.
import type { Theme } from '../../shared/types'
import { currentTheme, THEME_EVENT } from './theme'
import * as monaco from '@monaco/editor/editor.api'
import '@monaco/base/browser/ui/codicons/codicon/codicon.css'
import '@monaco/base/browser/ui/codicons/codicon/codicon-modifiers.css'
import '@monaco/editor/browser/coreCommands.js'
import '@monaco/editor/browser/widget/codeEditor/codeEditorWidget.js'
import '@monaco/editor/browser/widget/diffEditor/diffEditor.contribution.js'
import '@monaco/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js'
import '@monaco/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess.js'
import '@monaco/editor/standalone/browser/quickAccess/standaloneHelpQuickAccess.js'
import '@monaco/editor/standalone/browser/quickAccess/standaloneGotoSymbolQuickAccess.js'
import '@monaco/editor/common/standaloneStrings.js'
import '@monaco/features/find/register.js'
import '@monaco/editor/contrib/anchorSelect/browser/anchorSelect.js'
import '@monaco/editor/contrib/bracketMatching/browser/bracketMatching.js'
import '@monaco/editor/contrib/caretOperations/browser/transpose.js'
import '@monaco/editor/contrib/clipboard/browser/clipboard.js'
import '@monaco/editor/contrib/codeAction/browser/codeActionContributions.js'
import '@monaco/editor/contrib/comment/browser/comment.js'
import '@monaco/editor/contrib/contextmenu/browser/contextmenu.js'
import '@monaco/editor/contrib/cursorUndo/browser/cursorUndo.js'
import '@monaco/editor/contrib/dnd/browser/dnd.js'
import '@monaco/editor/contrib/documentSymbols/browser/documentSymbols.js'
import '@monaco/editor/contrib/find/browser/findController.js'
import '@monaco/editor/contrib/folding/browser/folding.js'
import '@monaco/editor/contrib/format/browser/formatActions.js'
import '@monaco/editor/contrib/hover/browser/hoverContribution.js'
import '@monaco/editor/contrib/indentation/browser/indentation.js'
import '@monaco/editor/contrib/insertFinalNewLine/browser/insertFinalNewLine.js'
import '@monaco/editor/contrib/lineSelection/browser/lineSelection.js'
import '@monaco/editor/contrib/linesOperations/browser/linesOperations.js'
import '@monaco/editor/contrib/multicursor/browser/multicursor.js'
import '@monaco/editor/contrib/smartSelect/browser/smartSelect.js'
import '@monaco/editor/contrib/snippet/browser/snippetController2.js'
import '@monaco/editor/contrib/stickyScroll/browser/stickyScrollContribution.js'
import '@monaco/editor/contrib/suggest/browser/suggestController.js'
import '@monaco/editor/contrib/suggest/browser/suggestInlineCompletions.js'
import '@monaco/editor/contrib/tokenization/browser/tokenization.js'
import '@monaco/editor/contrib/unicodeHighlighter/browser/unicodeHighlighter.js'
import '@monaco/editor/contrib/unusualLineTerminators/browser/unusualLineTerminators.js'
import '@monaco/editor/contrib/wordHighlighter/browser/wordHighlighter.js'
import '@monaco/editor/contrib/wordOperations/browser/wordOperations.js'
import '@monaco/editor/contrib/wordPartOperations/browser/wordPartOperations.js'
import '@monaco/editor/contrib/caretOperations/browser/caretOperations.js'
// Lenguajes (registro liviano; el tokenizador de cada uno se carga al usarlo).
import '@monaco/languages/definitions/hcl/register.js'
import '@monaco/languages/definitions/yaml/register.js'
import '@monaco/languages/definitions/dockerfile/register.js'
import '@monaco/languages/definitions/shell/register.js'
import '@monaco/languages/definitions/python/register.js'
import '@monaco/languages/definitions/go/register.js'
import '@monaco/languages/definitions/javascript/register.js'
import '@monaco/languages/definitions/typescript/register.js'
import '@monaco/languages/definitions/ini/register.js'
import '@monaco/languages/definitions/sql/register.js'
import '@monaco/languages/definitions/mysql/register.js'
import '@monaco/languages/definitions/pgsql/register.js'
import '@monaco/languages/definitions/xml/register.js'
import '@monaco/languages/definitions/html/register.js'
import '@monaco/languages/definitions/css/register.js'
import '@monaco/languages/definitions/scss/register.js'
import '@monaco/languages/definitions/less/register.js'
import '@monaco/languages/definitions/markdown/register.js'
import '@monaco/languages/definitions/ruby/register.js'
import '@monaco/languages/definitions/rust/register.js'
import '@monaco/languages/definitions/java/register.js'
import '@monaco/languages/definitions/powershell/register.js'
import '@monaco/languages/definitions/cpp/register.js'
import '@monaco/languages/definitions/csharp/register.js'
import '@monaco/languages/definitions/php/register.js'
import '@monaco/languages/definitions/kotlin/register.js'
import '@monaco/languages/definitions/swift/register.js'
import '@monaco/languages/definitions/lua/register.js'
import '@monaco/languages/definitions/graphql/register.js'
import '@monaco/languages/definitions/protobuf/register.js'
import '@monaco/languages/definitions/bicep/register.js'
import '@monaco/languages/definitions/bat/register.js'
// JSON: validación, plegado y símbolos (con su worker).
import '@monaco/languages/features/json/register.js'
import EditorWorker from '@monaco/editor/editor.worker.js?worker'
import JsonWorker from '@monaco/language/json/json.worker.js?worker'

// Workers empaquetados por Vite (archivos propios en out/renderer/assets, sin CDN).
self.MonacoEnvironment = {
  getWorker: (_id: string, label: string) => (label === 'json' ? new JsonWorker() : new EditorWorker())
}

export { monaco }

interface Palette {
  card: string
  card2: string
  text: string
  text2: string
  muted: string
  link: string
  warn: string
  ok: string
  danger: string
  border: string
  selected: string
  hover: string
  inset: string
  gutter: string
  ws: string
  comment: string
  // Light themes use Monaco's light base and a syntax palette made for a light background.
  light?: boolean
}

// Syntax colors (One Dark for the dark themes, One Light for the light one), like .tok-* in Rendered.
const SYNTAX = {
  dark: { string: '98c379', escape: '56b6c2', number: 'd19a66', keyword: 'c678dd', type: 'e5c07b', tag: 'e06c75', key: '61afef' },
  light: { string: '50a14f', escape: '0184bc', number: '986801', keyword: 'a626a4', type: 'c18401', tag: 'e45649', key: '4078f2' }
}

// Colors of each app theme (theme.css for Classic, theme-industrial.css for Industrial dark).
const PALETTES: Record<Theme, Palette> = {
  classic: {
    card: '#0f0f11', card2: '#151518', text: '#ededef', text2: '#b4b4bc', muted: '#6f6f79', link: '#8ab4ff', warn: '#f5a524',
    ok: '#3ecf8e', danger: '#ff6369', border: '#27272c', selected: '#1c1c20', hover: '#17171a', inset: '#0b0b0d', gutter: '#4d4d56', ws: '#3a3a42',
    comment: '6f7a87'
  },
  industrial: {
    card: '#141413', card2: '#232321', text: '#ecebe6', text2: '#b3b1a9', muted: '#7c7a73', link: '#86abd9', warn: '#f2703a',
    ok: '#93b85e', danger: '#ef6b62', border: '#2c2b28', selected: '#2c2c29', hover: '#1b1b19', inset: '#1b1b19', gutter: '#55534d', ws: '#34332f',
    comment: '7c7a73'
  },
  'industrial-light': {
    card: '#fbfaf7', card2: '#ffffff', text: '#1c1c1a', text2: '#4a4944', muted: '#7a786f', link: '#2f6db5', warn: '#d9591f',
    ok: '#4f8a2b', danger: '#c8443b', border: '#dddbd3', selected: '#e6e4dd', hover: '#f3f2ee', inset: '#f0efea', gutter: '#a8a59b', ws: '#d3d1c8',
    comment: '9a978d', light: true
  }
}

// One Monaco theme per app theme; the editor picks the one that matches the current app theme.
export const THEMES: Record<Theme, string> = {
  classic: 'betools',
  industrial: 'betools-industrial',
  'industrial-light': 'betools-industrial-light'
}
export const monacoTheme = (): string => THEMES[currentTheme()]
let defined = false
export function defineTheme(): void {
  if (defined) return
  defined = true
  for (const t of Object.keys(PALETTES) as Theme[]) define(THEMES[t], PALETTES[t])
}
function define(name: string, pal: Palette): void {
  const { card, card2, text, text2, muted, link, warn, ok, danger, border, selected, hover } = pal
  const h = (c: string) => c.replace('#', '')
  const syn = pal.light ? SYNTAX.light : SYNTAX.dark
  const slider = pal.light ? '#000000' : '#ffffff'
  monaco.editor.defineTheme(name, {
    base: pal.light ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: h(text) },
      { token: 'comment', foreground: pal.comment, fontStyle: 'italic' },
      { token: 'string', foreground: syn.string },
      { token: 'string.escape', foreground: syn.escape },
      { token: 'number', foreground: syn.number },
      { token: 'keyword', foreground: syn.keyword },
      { token: 'type', foreground: syn.type },
      { token: 'tag', foreground: syn.tag },
      { token: 'attribute.name', foreground: syn.number },
      { token: 'attribute.value', foreground: syn.string },
      { token: 'variable', foreground: syn.tag },
      { token: 'regexp', foreground: syn.escape },
      { token: 'delimiter', foreground: h(text2) },
      // Claves de JSON, YAML e INI, como .tok-key
      { token: 'string.key.json', foreground: syn.key },
      { token: 'type.yaml', foreground: syn.key },
      { token: 'attribute.name.ini', foreground: syn.key },
      { token: 'predefined', foreground: syn.key }
    ],
    colors: {
      'editor.background': card,
      'editor.foreground': text,
      'editorLineNumber.foreground': pal.gutter,
      'editorLineNumber.activeForeground': text2,
      'editorCursor.foreground': link,
      'editor.selectionBackground': link + '40',
      'editor.inactiveSelectionBackground': link + '22',
      'editor.lineHighlightBackground': hover,
      'editor.lineHighlightBorder': '#00000000',
      'editor.findMatchBackground': warn + '66',
      'editor.findMatchHighlightBackground': warn + '33',
      'editor.wordHighlightBackground': link + '22',
      'editorIndentGuide.background1': border,
      'editorIndentGuide.activeBackground1': muted,
      'editorWhitespace.foreground': pal.ws,
      'editorBracketMatch.background': link + '33',
      'editorBracketMatch.border': '#00000000',
      'editorGutter.background': card,
      'editorWidget.background': card2,
      'editorWidget.border': border,
      'editorSuggestWidget.background': card2,
      'editorSuggestWidget.border': border,
      'editorSuggestWidget.selectedBackground': selected,
      'editorHoverWidget.background': card2,
      'editorHoverWidget.border': border,
      'input.background': pal.inset,
      'input.border': border,
      focusBorder: link,
      'list.hoverBackground': selected,
      'list.activeSelectionBackground': selected,
      'list.activeSelectionForeground': text,
      'menu.background': card2,
      'menu.foreground': text2,
      'menu.selectionBackground': selected,
      'menu.separatorBackground': border,
      'quickInput.background': card2,
      'quickInputList.focusBackground': selected,
      'scrollbarSlider.background': slider + '14',
      'scrollbarSlider.hoverBackground': slider + '24',
      'scrollbarSlider.activeBackground': slider + '30',
      'editorStickyScroll.background': card2,
      'editorStickyScrollHover.background': selected,
      'diffEditor.insertedTextBackground': ok + '26',
      'diffEditor.insertedLineBackground': ok + '14',
      'diffEditor.removedTextBackground': danger + '2e',
      'diffEditor.removedLineBackground': danger + '14',
      'diffEditor.diagonalFill': border,
      'diffEditorGutter.insertedLineBackground': ok + '30',
      'diffEditorGutter.removedLineBackground': danger + '30',
      'editorOverviewRuler.border': '#00000000'
    }
  })
}

// Switching the app theme at runtime: Monaco's theme is global to every open editor.
window.addEventListener(THEME_EVENT, () => {
  if (!defined) return
  monaco.editor.setTheme(monacoTheme())
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim()
  for (const e of monaco.editor.getEditors()) e.updateOptions({ fontFamily })
  for (const d of monaco.editor.getDiffEditors()) d.updateOptions({ fontFamily })
  monaco.editor.remeasureFonts()
})

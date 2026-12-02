// Resaltado de sintaxis liviano y genérico para los bloques de código de Markdown (vista y editor visual): comentarios, strings, números y palabras
// clave comunes (HCL/Terraform, YAML, JSON, JS/TS, Python, shell, Go…). No entiende cada lenguaje: alcanza para
// leer cómodo sin sumar una dependencia.

export type TokenKind = 'comment' | 'string' | 'number' | 'keyword' | 'key' | 'plain'
export interface Token {
  kind: TokenKind
  text: string
}

const KEYWORDS = new Set(
  (
    'resource data module variable output locals provider terraform backend required_providers dynamic for_each count depends_on lifecycle ' +
    'true false null none nil yes no on off True False None ' +
    'if else elif for while in of return function func def class import from export default const let var new this self async await ' +
    'try catch finally throw raise with as pass break continue switch case type interface enum package struct public private static ' +
    'then fi do done esac echo local readonly'
  ).split(' ')
)

// Comentarios de línea según la extensión (# en HCL, YAML, shell, Python; // en C, JS, Go…; -- en SQL).
function lineComments(ext: string): string[] {
  if (/^(ya?ml|sh|bash|zsh|py|rb|toml|conf|ini|env|dockerfile|mk|makefile|r|pl|properties|cfg|gitignore)$/.test(ext)) return ['#']
  if (/^(tf|tfvars|hcl)$/.test(ext)) return ['#', '//']
  if (/^(sql)$/.test(ext)) return ['--']
  if (/^(json)$/.test(ext)) return []
  return ['//']
}

const blockComments = (ext: string) => /^(js|jsx|ts|tsx|mjs|cjs|c|h|cpp|hpp|cc|java|go|rs|cs|css|scss|less|tf|hcl|kt|swift|php|sql)$/.test(ext)

// Tokens de cada línea. `inBlock` sigue un comentario /* … */ de una línea a la siguiente.
export function highlight(text: string, path: string): Token[][] {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
  const lc = lineComments(ext)
  const bc = blockComments(ext)
  const yaml = /^ya?ml$/.test(ext)
  let inBlock = false
  return text.split('\n').map((line) => {
    const out: Token[] = []
    const push = (kind: TokenKind, t: string) => {
      if (!t) return
      const last = out[out.length - 1]
      if (last && last.kind === kind) last.text += t
      else out.push({ kind, text: t })
    }
    let i = 0
    // YAML: la clave antes de ":" al comienzo de la línea.
    if (yaml) {
      const m = /^(\s*(?:-\s+)?)([\w.\-/"' ]+?)(:)(?=\s|$)/.exec(line)
      if (m && !m[1].trimStart().startsWith('#')) {
        push('plain', m[1])
        push('key', m[2])
        push('plain', m[3])
        i = m[0].length
      }
    }
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf('*/', i)
        if (end < 0) {
          push('comment', line.slice(i))
          i = line.length
        } else {
          push('comment', line.slice(i, end + 2))
          i = end + 2
          inBlock = false
        }
        continue
      }
      const rest = line.slice(i)
      if (bc && rest.startsWith('/*')) {
        inBlock = true
        push('comment', '/*')
        i += 2
        continue
      }
      if (lc.some((c) => rest.startsWith(c) && (c !== '#' || i === 0 || /\s/.test(line[i - 1])))) {
        push('comment', rest)
        break
      }
      const ch = line[i]
      if (ch === '"' || ch === "'" || ch === '`') {
        let j = i + 1
        while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1
        push('string', line.slice(i, j + 1))
        i = j + 1
        continue
      }
      const num = /^-?\d[\d_.]*(?:e[+-]?\d+)?\b/i.exec(rest)
      if (num && (i === 0 || !/[\w$]/.test(line[i - 1]))) {
        push('number', num[0])
        i += num[0].length
        continue
      }
      const word = /^[A-Za-z_$][\w$-]*/.exec(rest)
      if (word) {
        const w = word[0]
        push(KEYWORDS.has(w) ? 'keyword' : 'plain', w)
        i += w.length
        continue
      }
      push('plain', ch)
      i++
    }
    return out
  })
}

// Lenguajes que se ofrecen al elegir el de un bloque de código (como en Notion). value = lo que va después de ```.
export const CODE_LANGS: { value: string; label: string }[] = [
  { value: '', label: 'Plain text' },
  { value: 'bash', label: 'Bash' },
  { value: 'hcl', label: 'HCL / Terraform' },
  { value: 'yaml', label: 'YAML' },
  { value: 'json', label: 'JSON' },
  { value: 'python', label: 'Python' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'go', label: 'Go' },
  { value: 'sql', label: 'SQL' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'css', label: 'CSS' },
  { value: 'html', label: 'HTML' }
]

// Nombre del lenguaje de un bloque → extensión que entiende highlight(). '' si no se resalta (texto plano).
const LANG_EXT: Record<string, string> = {
  bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', shellscript: 'sh',
  hcl: 'tf', terraform: 'tf', tf: 'tf', tfvars: 'tf',
  yaml: 'yaml', yml: 'yaml',
  json: 'json', jsonc: 'js', json5: 'js',
  python: 'py', py: 'py',
  javascript: 'js', js: 'js', jsx: 'js', mjs: 'js', node: 'js',
  typescript: 'ts', ts: 'ts', tsx: 'ts',
  go: 'go', golang: 'go',
  sql: 'sql', postgres: 'sql', postgresql: 'sql', mysql: 'sql',
  dockerfile: 'dockerfile', docker: 'dockerfile',
  css: 'css', scss: 'css', less: 'css',
  html: 'html', xml: 'html',
  toml: 'toml', ini: 'ini', ruby: 'rb', rb: 'rb', rust: 'rs', rs: 'rs', java: 'java', c: 'c', cpp: 'cpp',
  'c++': 'cpp', csharp: 'cs', cs: 'cs', kotlin: 'kt', swift: 'swift', php: 'php', makefile: 'mk', make: 'mk'
}
export const langExt = (lang: string | null | undefined): string => LANG_EXT[(lang ?? '').trim().toLowerCase()] ?? ''

// Tokens de un bloque de código según su lenguaje; null si no tiene uno conocido (se muestra sin colores).
export function highlightLang(text: string, lang: string | null | undefined): Token[][] | null {
  const ext = langExt(lang)
  return ext ? highlight(text, `code.${ext}`) : null
}

// Etiqueta corta del lenguaje para mostrar en el bloque ("HCL / Terraform", o lo que se haya escrito).
export function langLabel(lang: string | null | undefined): string {
  const l = (lang ?? '').trim()
  if (!l) return ''
  const known = CODE_LANGS.find((c) => c.value === l.toLowerCase())
  return known ? known.label : l
}

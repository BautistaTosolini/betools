// Lenguaje de Monaco según el nombre del archivo. Devuelve 'plaintext' si no se reconoce.
// Monaco no trae HCL con `.tf` ni Makefile: se asignan aquí (Makefile se parece bastante a shell).

const BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'shell',
  gnumakefile: 'shell',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  '.profile': 'shell',
  '.bash_profile': 'shell',
  '.envrc': 'shell',
  '.env': 'ini',
  '.editorconfig': 'ini',
  '.gitconfig': 'ini',
  '.terraformrc': 'hcl',
  '.terraform.lock.hcl': 'hcl',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.eslintrc': 'json',
  '.prettierrc': 'json'
}

const BY_EXT: Record<string, string> = {
  tf: 'hcl', tfvars: 'hcl', hcl: 'hcl', nomad: 'hcl', tftest: 'hcl',
  yml: 'yaml', yaml: 'yaml',
  json: 'json', jsonc: 'json', tfstate: 'json', har: 'json', webmanifest: 'json',
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', mk: 'shell',
  env: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', toml: 'ini', service: 'ini', tfbackend: 'ini',
  dockerfile: 'dockerfile',
  py: 'python', pyi: 'python',
  go: 'go',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  sql: 'sql',
  xml: 'xml', svg: 'xml', xsd: 'xml', plist: 'xml',
  html: 'html', htm: 'html', vue: 'html', tpl: 'html',
  css: 'css', scss: 'scss', less: 'less',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  rb: 'ruby', rs: 'rust', java: 'java',
  ps1: 'powershell', psm1: 'powershell',
  c: 'cpp', h: 'cpp', cc: 'cpp', cpp: 'cpp', hpp: 'cpp',
  cs: 'csharp', php: 'php', kt: 'kotlin', swift: 'swift', lua: 'lua',
  graphql: 'graphql', gql: 'graphql', proto: 'protobuf', bicep: 'bicep', bat: 'bat', cmd: 'bat'
}

export function languageFor(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (BY_NAME[name]) return BY_NAME[name]
  // Dockerfile.dev, Dockerfile.prod; .env.local, .env.production
  if (/^dockerfile\./.test(name)) return 'dockerfile'
  if (/^\.env\./.test(name)) return 'ini'
  const dot = name.lastIndexOf('.')
  // Un nombre que empieza con punto y no tiene otra (".gitignore") no tiene extensión.
  return dot > 0 ? (BY_EXT[name.slice(dot + 1)] ?? 'plaintext') : 'plaintext'
}

// Cuenta de cambios "+N −M" a partir de los bloques de línea que da el editor de diferencias de Monaco.
export interface LineChange {
  originalStartLineNumber: number
  originalEndLineNumber: number
  modifiedStartLineNumber: number
  modifiedEndLineNumber: number
}
export function countChanges(changes: readonly LineChange[] | null): { add: number; del: number; blocks: number } {
  let add = 0
  let del = 0
  for (const c of changes ?? []) {
    // Un extremo en 0 significa que de ese lado no hay líneas (solo se agregó o solo se quitó).
    if (c.modifiedEndLineNumber > 0) add += c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1
    if (c.originalEndLineNumber > 0) del += c.originalEndLineNumber - c.originalStartLineNumber + 1
  }
  return { add, del, blocks: changes?.length ?? 0 }
}

// Reemplazo mínimo entre dos textos: recorta el prefijo y el sufijo comunes para que, al actualizar el modelo con lo
// que cambió en disco, el cursor y el scroll queden donde estaban. Devuelve null si son iguales.
export function minimalEdit(a: string, b: string): { start: number; end: number; text: string } | null {
  if (a === b) return null
  let s = 0
  const max = Math.min(a.length, b.length)
  while (s < max && a.charCodeAt(s) === b.charCodeAt(s)) s++
  let ea = a.length
  let eb = b.length
  while (ea > s && eb > s && a.charCodeAt(ea - 1) === b.charCodeAt(eb - 1)) {
    ea--
    eb--
  }
  return { start: s, end: ea, text: b.slice(s, eb) }
}

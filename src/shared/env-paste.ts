// Parses a pasted block of shell variable assignments ("export NAME=value", .env lines) without running a shell.
// Supports single quotes, double quotes with backslash escapes, $'…' quotes, values that span lines inside quotes,
// several assignments on one line and comments. Nothing is expanded: a value that would expand ($VAR, $(cmd), `cmd`)
// is kept as written and flagged, so the person can decide.

export const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
// Variables that cannot be overridden: they would break the session or the status tracking.
export const RESERVED = /^(PATH|HOME|USER|SHELL|TERM|COLORTERM|PWD|CLAWHIP_.*|BETOOLS.*|CLAUDE_CODE_.*|CLAUDECODE)$/

export interface PastedVar {
  name: string
  value: string
  line: number // 1-based line where the assignment starts
  expands: boolean // the shell would have expanded part of the value
}

export interface PasteResult {
  vars: PastedVar[] // the last assignment wins when a name repeats
  skipped: { line: number; text: string; reason: string }[] // never includes values
}

const ANSI_C: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', '0': '\0' }

interface Word {
  text: string
  expands: boolean
  line: number
}

// Splits the block into shell words, keeping line boundaries (a newline outside quotes ends the command).
function words(src: string): { words: Word[]; error?: string; errorLine?: number }[] {
  const commands: { words: Word[]; error?: string; errorLine?: number }[] = []
  let cmd: Word[] = []
  let cur: Word | null = null
  let line = 1
  let i = 0
  const start = () => (cur ??= { text: '', expands: false, line })
  const endWord = () => {
    if (cur) cmd.push(cur)
    cur = null
  }
  const endCommand = () => {
    endWord()
    if (cmd.length) commands.push({ words: cmd })
    cmd = []
  }
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') {
      endCommand()
      line++
      i++
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      i++
    } else if (c === ';' || c === '&') {
      endCommand()
      i++
    } else if (c === '#' && !cur) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '\\') {
      if (src[i + 1] === '\n') {
        line++ // line continuation
        i += 2
      } else {
        start().text += src[i + 1] ?? ''
        i += 2
      }
    } else if (c === "'") {
      const w = start()
      const end = src.indexOf("'", i + 1)
      if (end < 0) {
        commands.push({ words: [], error: 'unclosed single quote', errorLine: w.line })
        return commands
      }
      const part = src.slice(i + 1, end)
      line += part.split('\n').length - 1
      w.text += part
      i = end + 1
    } else if (c === '$' && src[i + 1] === "'") {
      const w = start()
      let j = i + 2
      for (; j < src.length && src[j] !== "'"; j++) {
        if (src[j] === '\n') line++
        if (src[j] === '\\' && j + 1 < src.length) {
          const e = src[++j]
          if (e === 'x' && /^[0-9a-fA-F]{1,2}/.test(src.slice(j + 1))) {
            const hex = src.slice(j + 1).match(/^[0-9a-fA-F]{1,2}/)![0]
            w.text += String.fromCharCode(parseInt(hex, 16))
            j += hex.length
          } else w.text += ANSI_C[e] ?? `\\${e}`
        } else w.text += src[j]
      }
      if (j >= src.length) {
        commands.push({ words: [], error: 'unclosed $\'…\' quote', errorLine: w.line })
        return commands
      }
      i = j + 1
    } else if (c === '"') {
      const w = start()
      let j = i + 1
      for (; j < src.length && src[j] !== '"'; j++) {
        const d = src[j]
        if (d === '\n') line++
        if (d === '\\' && '"\\$`\n'.includes(src[j + 1] ?? '')) {
          if (src[j + 1] === '\n') line++
          else w.text += src[j + 1]
          j++
        } else {
          if ((d === '$' && /[A-Za-z_{(0-9@*#?!$-]/.test(src[j + 1] ?? '')) || d === '`') w.expands = true
          w.text += d
        }
      }
      if (j >= src.length) {
        commands.push({ words: [], error: 'unclosed double quote', errorLine: w.line })
        return commands
      }
      i = j + 1
    } else {
      const w = start()
      if ((c === '$' && /[A-Za-z_{(0-9@*#?!$-]/.test(src[i + 1] ?? '')) || c === '`') w.expands = true
      // A leading ~ (or right after NAME=) becomes the home folder.
      if (c === '~' && (w.text === '' || /^[A-Za-z_][A-Za-z0-9_]*=$/.test(w.text))) w.expands = true
      w.text += c
      i++
    }
  }
  endCommand()
  return commands
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=/

export function parseEnvBlock(src: string): PasteResult {
  const found = new Map<string, PastedVar>()
  const skipped: PasteResult['skipped'] = []
  const skip = (line: number, text: string, reason: string) => skipped.push({ line, text, reason })

  for (const cmd of words(src.replace(/^\uFEFF/, ''))) {
    if (cmd.error) {
      skip(cmd.errorLine ?? 0, '', `${cmd.error}: the rest of the block was not read`)
      break
    }
    let ws = cmd.words
    // "export", "declare -x", "set -a" style prefixes; "setenv NAME value" (csh) too.
    if (ws[0]?.text === 'setenv') {
      const [, n, ...rest] = ws
      if (!n) continue
      const v = rest.map((w) => w.text).join(' ')
      add(n.text, v, n.line, rest.some((w) => w.expands))
      continue
    }
    const exported = ['export', 'declare', 'typeset', 'local'].includes(ws[0]?.text ?? '')
    if (exported) {
      ws = ws.slice(1)
      while (ws[0]?.text.startsWith('-')) ws = ws.slice(1)
    }
    for (const w of ws) {
      const m = w.text.match(ASSIGN)
      if (m) {
        // The name part must not come from a quote or an escape; the shell would not treat it as an assignment.
        add(m[1], w.text.slice(m[0].length), w.line, w.expands)
      } else if (exported && NAME_RE.test(w.text)) {
        skip(w.line, w.text, 'no value (export of an existing variable)')
      } else {
        skip(w.line, w.text.length > 40 ? `${w.text.slice(0, 40)}…` : w.text, 'not an assignment')
        break // a command, not a list of assignments: the rest of the line is its arguments
      }
    }
  }

  function add(name: string, value: string, line: number, expands: boolean) {
    if (!NAME_RE.test(name)) return skip(line, name, 'invalid name')
    if (RESERVED.test(name)) return skip(line, name, 'reserved: betools does not let it be overridden')
    found.delete(name) // keep the order of the last assignment
    found.set(name, { name, value, line, expands })
  }

  // Skipped words never carry values: an assignment is only skipped by name.
  return { vars: [...found.values()], skipped }
}

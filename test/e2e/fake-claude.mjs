#!/usr/bin/env node
// "claude" falso para las pruebas de punta a punta: imita lo que betools lee de Claude Code sin llamar a ningún
// modelo.
// - Modo -p (sonda de comandos de betools): imprime el mensaje "init" con slash_commands y espera.
// - Modo interactivo: dibuja pantallas con el formato de la TUI (pantalla completa), corre los hooks que llegan
//   con --settings (estado de la sesión), escribe el transcript .jsonl en ~/.claude/projects y registra cada
//   entrada que recibe en $FAKE_LOG (una línea JSON por evento) para que las pruebas la verifiquen.
// Según el prompt que llega:
//   work  → trabaja ~3 s (actividad, lista de tareas, una herramienta con resultado), responde y corre Stop.
//   ask   → menú de permiso numerado (Notification "permission_prompt").
//   mcp   → menú sin números ("New MCP server found").
//   form  → formulario MCP (elicitation) con opciones, sí/no y texto.
//   copy  → pide copiar al portapapeles con OSC 52.
//   long  → agrega 60 respuestas largas (para probar el scroll).
//   slow  → works without answering until Esc (cancelled before any reply: nothing is written, as in Claude Code).
//   fail  → the turn ends with an API error (StopFailure hook).
//   otro  → responde "Echo: <texto>".
import { execSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const LOG = process.env.FAKE_LOG
const log = (ev) => LOG && appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...ev }) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// `claude auth status|login` (formato de Claude Code 2.1.348): sin sesión mientras exista ~/.fake-signed-out.
const SIGNED_OUT = join(homedir(), '.fake-signed-out')
if (args[0] === 'auth') {
  if (args[1] === 'status') {
    const loggedIn = !existsSync(SIGNED_OUT)
    console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none' }, null, 2))
    process.exit(loggedIn ? 0 : 1)
  }
  log({ ev: 'login', args })
  const url = 'https://claude.ai/oauth/authorize?fake=1'
  process.stdout.write(`Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${url}\x07\x1b[94m${url}\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > `)
  process.stdin.once('data', (d) => {
    console.log('\r\nSigning in…')
    if (String(d).trim() !== 'good-code') {
      console.log("Couldn't log in: That code wasn't accepted. It may be incomplete or expired. Sign in again to get a new code.")
      process.exit(1)
    }
    rmSync(SIGNED_OUT, { force: true })
    console.log('Login successful.')
    process.exit(0)
  })
} else if (args.includes('-p')) {
  log({ ev: 'probe', baseUrl: process.env.ANTHROPIC_BASE_URL ?? null })
  process.stdout.write(
    JSON.stringify({ type: 'system', subtype: 'init', slash_commands: ['fake-init-skill', 'compact', 'context', 'workflow-launch-exec', '__hidden'] }) + '\n'
  )
  setTimeout(() => process.exit(0), 30_000)
} else {
  interactive()
}

function interactive() {
  const flag = (name) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }
  // /clear moves to another session, with its own transcript, like Claude Code.
  let sessionId = flag('--resume') ?? flag('--session-id') ?? randomUUID()
  const settings = JSON.parse(flag('--settings') ?? '{}')
  log({
    ev: 'start', pid: process.pid,
    args: args.filter((a) => !a.startsWith('{')),
    sessionId,
    statusFile: !!process.env.CLAWHIP_STATUS_FILE,
    // Variables de prueba (E2E_*) que betools pasa al proceso, para verificar las de la sesión y la carpeta.
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('E2E_') && k !== 'E2E_SHOTS'))
  })

  const dir = join(homedir(), '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  let transcript = join(dir, `${sessionId}.jsonl`)
  // Each entry hangs from the one before, as in Claude Code.
  let parent = null
  const write = (entry) => {
    const uuid = randomUUID()
    appendEntry({ uuid, parentUuid: parent, ...entry })
    parent = uuid
  }
  const appendEntry = (entry) => appendFileSync(transcript, JSON.stringify({ sessionId, cwd: process.cwd(), timestamp: new Date().toISOString(), ...entry }) + '\n')
  const assistant = (content) => write({ type: 'assistant', message: { id: 'msg_' + randomUUID(), role: 'assistant', model: 'claude-fake-1', content } })
  const user = (content, extra = {}) => write({ type: 'user', message: { role: 'user', content }, ...extra })

  // Hooks de betools (los mismos comandos que usaría Claude Code): escriben el estado en $CLAWHIP_STATUS_FILE.
  const hook = (event, payload = '{}') => {
    for (const group of settings.hooks?.[event] ?? [])
      for (const h of group.hooks ?? []) {
        try {
          execSync(h.command, { input: payload, shell: '/bin/sh', env: process.env, timeout: 5000 })
        } catch (e) {
          log({ ev: 'hook-error', event, message: String(e) })
        }
      }
    log({ ev: 'hook', event })
  }

  let cols = process.stdout.columns || 100
  let rows = process.stdout.rows || 30
  process.stdout.on('resize', () => {
    cols = process.stdout.columns
    rows = process.stdout.rows
    render()
  })

  const rule = () => '─'.repeat(cols)
  const history = ['● Fake Claude ready.']
  let input = ''
  let mode = { kind: 'prompt' }
  let busy = false
  let interrupted = false
  let updated = false

  // focus: índice (en lines) de la fila enfocada; el cursor de la terminal queda ahí, como en Claude Code.
  function draw(lines, focus = -1) {
    const skip = Math.max(0, lines.length - (rows - 1))
    const body = lines.slice(skip)
    let out = '\x1b[H\x1b[2J' + body.join('\r\n')
    if (focus >= skip) out += `\x1b[${focus - skip + 1};3H`
    process.stdout.write(out)
  }

  // Fila de estado encima del prompt, alineada a la derecha, con el aviso de actualización (2.1.336).
  const statusRow = () => (updated ? ['◐ medium · /effort · ✔ Update installed · Restart to update'.padStart(cols - 2)] : [])

  // Messages sent while Claude works.
  const queue = []
  function promptBox(extra = []) {
    // The example has the cursor on its first letter, inverted instead of dimmed (2.1.356).
    const example = queue.length ? 'Press up to edit queued messages' : 'Try "work", "ask", "form"…'
    const shown = input ? input.split('\n').map((l, i) => (i ? '  ' : '❯ ') + l) : [`❯ \x1b[7m${example[0]}\x1b[27m\x1b[2m${example.slice(1)}\x1b[22m`]
    const stop = mode.kind === 'working' && !input ? ' · esc to interrupt' : ''
    return [...extra, rule(), ...shown, rule(), `  ⏵⏵ auto mode on (shift+tab to cycle)${stop}`]
  }
  const queueLines = () => (queue.length ? [...queue.flatMap((q) => q.split('\n').map((l, i) => (i ? '  ' : '❯ ') + l)), '  ⎿  Queued · ctrl+x ctrl+s to send now'] : [])

  function render() {
    if (mode.kind === 'prompt') return draw([...history.slice(-(rows - 8)), '', ...statusRow(), ...promptBox()])
    if (mode.kind === 'working') return draw([...history.slice(-(rows - 14 - queue.length * 2)), '', ...queueLines(), ...mode.live, ...statusRow(), ...promptBox()])
    if (mode.kind === 'menu') {
      const { header, options, cursor, numbered, hint } = mode
      return draw([
        ...history.slice(-(rows - 16)),
        rule(),
        ...header.map((h) => `  ${h}`),
        ...options.map((o, i) => (numbered ? `  ${i === cursor ? '❯' : ' '} ${i + 1}. ${o}` : `  ${i === cursor ? '❯' : ' '} ${o}`)),
        ...(mode.above ? [`  ↑ ${mode.above} more lines`] : ['']),
        `  ${hint}`
      ])
    }
    if (mode.kind === 'form') return draw([...history.slice(-(rows - 22)), rule(), ...formLines()])
    if (mode.kind === 'question') {
      // AskUserQuestion, formato de Claude Code 2.1.332: "Type something." se escribe en la misma línea y
      // "Chat about this" va debajo de otra línea divisoria.
      const q = mode
      const opt = (i, label, desc) => [`${q.cursor === i ? '❯' : ' '} ${i + 1}. ${label}`, ...(desc ? [`     ${desc}`] : [])]
      const typed = q.text ? q.text : 'Type something.'
      return draw([
        ...history.slice(-(rows - 18)),
        rule(),
        ' ☐ Color ',
        '',
        'Which color do you want?',
        '',
        ...opt(0, 'Red', 'Warm'),
        ...opt(1, 'Blue', 'Cool'),
        ...opt(2, typed),
        rule(),
        ...opt(3, 'Chat about this'),
        '',
        `Enter to select · ↑/↓ to navigate${q.cursor === 2 ? ' · ctrl+g to edit in VS Code' : ''} · Esc to cancel`
      ])
    }
    if (mode.kind === 'multi') {
      // AskUserQuestion con selección múltiple, formato de Claude Code 2.1.334: la fila "Submit" no tiene número y
      // va entre "Type something" y la línea divisoria de "Chat about this".
      const q = mode
      const c = (i) => (q.cursor === i ? '❯' : ' ')
      const box = (i) => (q.checked.has(i) ? '[✔]' : '[ ]')
      return draw([
        ...history.slice(-(rows - 20)),
        rule(),
        `←  ${q.checked.size ? '☒' : '☐'} Scope  ✔ Submit  →`,
        '',
        'Which areas should the doc cover?',
        '',
        `${c(0)} 1. ${box(0)} Accounts`,
        '         Which account runs what',
        `${c(1)} 2. ${box(1)} Architecture`,
        '         Load balancer, functions and containers',
        `${c(2)} 3. [ ] Type something`,
        `${c(3)}    Submit`,
        rule(),
        `${c(4)} 4. Chat about this`,
        '',
        `Enter to select · ↑/↓ to navigate${q.cursor >= 2 && q.cursor <= 3 ? ' · ctrl+g to edit in VS Code' : ''} · Esc to cancel`
      ])
    }
    if (mode.kind === 'panel') return drawPanel()
  }

  // ---- panel de un comando (/config), formato de Claude Code 2.1.332 ----
  const TABS = ['Status', 'Config', 'Usage']
  function drawPanel() {
    const p = mode
    const tabs = '  Settings  ' + TABS.map((t, i) => (i === p.tab ? `\x1b[7m ${t} \x1b[27m` : ` ${t} `)).join(' ')
    const out = [...history.slice(-(rows - 20)), '', '▔'.repeat(cols), tabs, '']
    let focus = -1
    if (TABS[p.tab] === 'Config') {
      out.push('  ╭' + '─'.repeat(40) + '╮', `  │ ⌕ ${p.search || 'Search settings…'}`.padEnd(43) + '│', '  ╰' + '─'.repeat(40) + '╯')
      p.items.forEach((it, i) => {
        if (it.note) return out.push(`    ${it.label}`)
        if (i === p.cursor) focus = out.length
        out.push(`  ${i === p.cursor ? '❯' : ' '} ${it.label.padEnd(36)}${it.on ? 'on' : 'off'}`)
      })
      out.push('', '  ↑/↓ to navigate · Space to toggle · / to search · Esc to close')
    } else {
      out.push(`  ${TABS[p.tab]} tab`, '  Version:   fake', '', '  ←/→ to switch · Esc to close')
    }
    draw(out, focus)
  }

  function panelKey(k) {
    const p = mode
    const selectable = p.items.map((it, i) => (it.note ? -1 : i)).filter((i) => i >= 0)
    const at = selectable.indexOf(p.cursor)
    if (k === 'esc') {
      log({ ev: 'panel', action: 'close', items: Object.fromEntries(p.items.filter((i) => !i.note).map((i) => [i.label, i.on])) })
      history.push('  ⎿  Status dialog dismissed')
      mode = { kind: 'prompt' }
      busy = false
      return render()
    }
    if (k === 'tab') p.tab = (p.tab + 1) % TABS.length
    else if (k === 'right') p.tab = Math.min(TABS.length - 1, p.tab + 1)
    else if (k === 'left') p.tab = Math.max(0, p.tab - 1)
    else if (TABS[p.tab] !== 'Config') return render()
    else if (k === 'down' && at + 1 < selectable.length) p.cursor = selectable[at + 1]
    else if (k === 'up' && at > 0) p.cursor = selectable[at - 1]
    else if (k === 'space') {
      p.items[p.cursor].on = !p.items[p.cursor].on
      log({ ev: 'panel', action: 'toggle', item: p.items[p.cursor].label, on: p.items[p.cursor].on })
    } else if (k === 'backspace') p.search = (p.search ?? '').slice(0, -1)
    else if (k.text) p.search = (p.search ?? '') + k.text
    log({ ev: 'panel', action: 'key', tab: TABS[p.tab], cursor: p.items[p.cursor]?.label, search: p.search ?? '' })
    render()
  }

  // ---- formulario MCP (mismo formato que Claude Code 2.1.332) ----
  function formLines() {
    const f = mode
    const out = ['  MCP server “fake” requests your input', '', '  ⚠ DESTRUCTIVE OPERATION WARNING: The tool may delete things.', '  This operation could permanently alter resources.', '']
    f.fields.forEach((fd, i) => {
      const focused = f.focus === i
      const has = fd.value !== undefined && fd.value !== ''
      const mark = has ? '✔' : fd.required ? '*' : ' '
      let value
      if (fd.type === 'enum') value = focused ? (f.expanded ? '▾' : `▸ ${has ? fd.value : 'not set'}`) : has ? fd.value : 'not set'
      else if (fd.type === 'bool') value = has ? (fd.value ? '☒' : '☐') : focused ? '☐' : 'not set'
      else value = has ? fd.value : focused ? 'Type something…' : 'not set'
      out.push(`  ${focused ? '❯' : ' '} ${mark} ${fd.title}: ${value}`)
      if (focused && f.expanded) fd.choices.forEach((c, j) => out.push(`        ${f.choice === j ? '❯' : ' '} ${fd.value === c ? '◉' : '◯'} ${c}`))
      if (fd.desc) out.push(`        ${fd.desc}`)
    })
    out.push('', `  ${f.focus === 'accept' ? '❯' : ' '} Accept  ${f.focus === 'decline' ? '❯' : ' '} Decline`, '')
    out.push(f.expanded ? '  Esc to cancel · ↑/↓ to navigate · Space to select' : '  Esc to cancel · ↑/↓ to navigate · → to expand')
    return out
  }

  function formKey(k) {
    const f = mode
    const idx = typeof f.focus === 'number' ? f.focus : f.fields.length
    const fd = f.fields[f.focus]
    if (f.expanded) {
      if (k === 'up') f.choice = Math.max(0, f.choice - 1)
      else if (k === 'down') f.choice = Math.min(fd.choices.length - 1, f.choice + 1)
      else if (k === 'left') f.expanded = false
      else if (k === 'space') {
        fd.value = fd.choices[f.choice]
        f.expanded = false
      } else if (k === 'enter') {
        fd.value = fd.choices[f.choice]
        f.expanded = false
        f.focus = idx + 1 < f.fields.length ? idx + 1 : 'accept'
      }
      return render()
    }
    if (k === 'up') f.focus = idx === 0 ? 0 : idx - 1
    else if (k === 'down') f.focus = idx + 1 < f.fields.length ? idx + 1 : 'accept'
    else if ((k === 'left' || k === 'right') && typeof f.focus !== 'number') f.focus = f.focus === 'accept' ? 'decline' : 'accept'
    else if (k === 'right' && fd?.type === 'enum') {
      f.expanded = true
      f.choice = Math.max(0, fd.choices.indexOf(fd.value))
    } else if (k === 'space' && fd?.type === 'bool') fd.value = !fd.value
    else if (k === 'enter') {
      if (f.focus === 'accept' || f.focus === 'decline') return finishForm(f.focus)
      f.focus = idx + 1 < f.fields.length ? idx + 1 : 'accept'
    } else if (k.text && fd?.type === 'text') fd.value = (fd.value ?? '') + k.text
    else if (k === 'backspace' && fd?.type === 'text') fd.value = (fd.value ?? '').slice(0, -1)
    render()
  }

  function finishForm(action) {
    const content = Object.fromEntries(mode.fields.map((f) => [f.name, f.value]))
    log({ ev: 'form', action, content })
    history.push(`● Form ${action}: ${JSON.stringify(content)}`)
    assistant([{ type: 'text', text: `Form ${action}: ${JSON.stringify(content)}` }])
    endTurn()
  }

  // ---- turnos ----
  // Background subagents still running after the turn (the Stop hook reports them).
  let background = []
  // Ids of the background tasks still writing their output.
  const running = new Set()
  function endTurn() {
    mode = { kind: 'prompt' }
    busy = false
    write({ type: 'system', subtype: 'turn_duration', durationMs: 3200, isMeta: true })
    hook('Stop', JSON.stringify({ hook_event_name: 'Stop', background_tasks: background }))
    if (queue.length) return void takeQueue()
    render()
  }

  // The queued messages go together in one turn; the answer is the one of the last.
  function takeQueue() {
    const list = queue.splice(0)
    for (const t of list.slice(0, -1)) {
      history.push(`❯ ${t}`)
      user(t)
    }
    return submit(list.at(-1))
  }

  async function submit(text) {
    log({ ev: 'prompt', text })
    if (text.trim() === '/clear') {
      input = ''
      sessionId = randomUUID()
      transcript = join(dir, `${sessionId}.jsonl`)
      hook('SessionStart', JSON.stringify({ hook_event_name: 'SessionStart', session_id: sessionId, transcript_path: transcript, source: 'clear' }))
      write({ type: 'system', subtype: 'local_command', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>', isMeta: true })
      history.splice(0, history.length, '● Fake Claude ready.')
      log({ ev: 'cleared', sessionId })
      return render()
    }
    input = ''
    history.push(`❯ ${text}`)
    const before = parent
    user(text)
    hook('UserPromptSubmit', JSON.stringify({ prompt: text }))
    busy = true
    const cmd = text.trim()
    // Desde ahora hay una actualización instalada: el aviso queda en pantalla hasta reiniciar la sesión.
    if (cmd === 'update') {
      updated = true
      return work()
    }
    if (cmd === 'work') return work()
    if (cmd.startsWith('slow')) return slow(text, before)
    // A command that eats memory: the kernel kills it at the limit of the session. It stops by itself at 900 MB.
    if (cmd === 'hog') {
      await new Promise((done) => spawn(process.execPath, ['-e', 'const b=[];const t=setInterval(()=>{b.push(Buffer.alloc(3e7,1));if(b.length>30)clearInterval(t)},30)'], { stdio: 'ignore' }).on('exit', (code, signal) => (log({ ev: 'hog', code, signal }), done())))
      assistant([{ type: 'text', text: 'The command was killed.' }])
      return endTurn()
    }
    if (cmd === 'fail') {
      assistant([{ type: 'text', text: 'API Error: 400 lab error' }])
      history.push('● API Error: 400 lab error')
      mode = { kind: 'prompt' }
      busy = false
      hook('StopFailure', JSON.stringify({ hook_event_name: 'StopFailure', error: 'unknown' }))
      return render()
    }
    // Two background subagents: they start, and the turn ends while they still run.
    if (cmd === 'agents') {
      background = [1, 2].map((i) => ({ id: `agent-${i}`, type: 'subagent', status: 'running', description: `Background check ${i}`, agent_type: 'general-purpose' }))
      for (const a of background) hook('SubagentStart', JSON.stringify({ hook_event_name: 'SubagentStart', agent_id: a.id, agent_type: a.agent_type }))
      assistant([{ type: 'text', text: 'Two subagents are checking in the background.' }])
      history.push('● Two subagents are checking in the background.')
      return endTurn()
    }
    // Registers a monitor the way the system prompt asks: one "name<TAB>command" line in $BETOOLS_MONITORS.
    if (cmd === 'monitor') {
      appendFileSync(process.env.BETOOLS_MONITORS, 'progress\tfor i in 1 2 3; do echo tick-$i; done; echo monitor-finished\n')
      assistant([{ type: 'text', text: 'The progress monitor is in the Monitors tab.' }])
      history.push('● The progress monitor is in the Monitors tab.')
      return endTurn()
    }
    // A second monitor that keeps running.
    if (cmd === 'monitor-watch') {
      appendFileSync(process.env.BETOOLS_MONITORS, 'deploy watch\twhile :; do echo "rollout: 3/4 pods ready"; sleep 1; done\n')
      assistant([{ type: 'text', text: 'Added a deploy watch.' }])
      return endTurn()
    }
    // Background tasks as Claude Code leaves them in the transcript: the tool's result says where the output goes, the
    // output grows while it runs, and a <task-notification> says how it ended.
    //   bg <id> <description…>   starts one (Bash run_in_background) that writes "<id> step N" every 300 ms
    //   bgagent <id> <description…>   the same, as a background subagent
    //   bgqueue <id> <status>   ends it while Claude works: only the queue says it, not the conversation
    //   bgend <id> <status> [minutes ago]   ends it with that status, its notification dated that long ago
    const bg = /^(bg|bgagent) (\S+) (.+)$/.exec(cmd)
    if (bg) {
      const [, kind, id, desc] = bg
      const file = join(homedir(), `${id}.output`)
      // A subagent's file is its transcript: one JSON entry per line, all of them side chain.
      const entry = (type, content) => JSON.stringify({ isSidechain: true, agentId: id, uuid: randomUUID(), type, timestamp: new Date().toISOString(), message: { id: 'msg_' + randomUUID(), role: type, content } }) + '\n'
      if (kind === 'bgagent')
        appendFileSync(file, entry('user', 'Check the login module') + entry('assistant', [{ type: 'text', text: 'I will **read** it first.' }]) + entry('assistant', [{ type: 'tool_use', id: 'toolu_sub', name: 'Bash', input: { command: 'cat login.ts' } }]))
      else appendFileSync(file, `${id} started\n`)
      let n = 0
      const timer = setInterval(() => (running.has(id) ? appendFileSync(file, kind === 'bgagent' ? entry('assistant', [{ type: 'text', text: `${id} step ${++n}` }]) : `${id} step ${++n}\n`) : clearInterval(timer)), 300)
      running.add(id)
      const toolId = 'toolu_' + randomUUID().replace(/-/g, '')
      if (kind === 'bg') {
        assistant([{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: `./long-job.sh ${id}`, description: desc, run_in_background: true } }])
        // Like Claude Code: the result text says where the output goes, and toolUseResult has an empty stdout.
        user([{ type: 'tool_result', tool_use_id: toolId, content: `Command running in background with ID: ${id}. Output is being written to: ${file}. You will be notified when it completes.` }], { toolUseResult: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: id } })
      } else {
        assistant([{ type: 'tool_use', id: toolId, name: 'Agent', input: { description: desc, prompt: 'Check it', subagent_type: 'general-purpose', run_in_background: true } }])
        user([{ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text: `Async agent launched successfully. (This tool result is internal metadata, including the agentId below.)\nagentId: ${id} (internal ID)\nThe agent is working in the background.\noutput_file: ${file}\nDo NOT read this file.` }] }], { toolUseResult: { status: 'async_launched', agentId: id, description: desc, outputFile: file } })
      }
      assistant([{ type: 'text', text: `Started ${id} in the background.` }])
      history.push(`● Started ${id} in the background.`)
      return endTurn()
    }
    const bgEnd = /^bgend (\S+) (\S+)(?: (\d+))?$/.exec(cmd)
    if (bgEnd) {
      const [, id, status, ago] = bgEnd
      running.delete(id)
      appendFileSync(join(homedir(), `${id}.output`), `${id} ${status}\n`)
      const when = new Date(Date.now() - Number(ago ?? 0) * 60_000).toISOString()
      appendFileSync(transcript, JSON.stringify({ sessionId, cwd: process.cwd(), timestamp: when, type: 'user', message: { role: 'user', content: `<task-notification>\n<task-id>${id}</task-id>\n<output-file>${join(homedir(), id + '.output')}</output-file>\n<status>${status}</status>\n<summary>Background task ${id} ${status}</summary>\n</task-notification>` } }) + '\n')
      assistant([{ type: 'text', text: `${id} ended: ${status}.` }])
      return endTurn()
    }
    const bgQueue = /^bgqueue (\S+) (\S+)$/.exec(cmd)
    if (bgQueue) {
      const [, id, status] = bgQueue
      running.delete(id)
      appendFileSync(transcript, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId, content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>Background task ${id} ${status}</summary>\n</task-notification>` }) + '\n')
      assistant([{ type: 'text', text: 'Still working.' }])
      return endTurn()
    }
    if (cmd === 'agents-done') {
      for (const a of background) hook('SubagentStop', JSON.stringify({ hook_event_name: 'SubagentStop', agent_id: a.id, agent_type: a.agent_type }))
      background = []
      assistant([{ type: 'text', text: 'The subagents finished.' }])
      history.push('● The subagents finished.')
      return endTurn()
    }
    if (cmd === 'stream') return stream()
    if (cmd === 'ask') {
      hook('Notification', JSON.stringify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }))
      // Permiso de Claude Code 2.1.332: Tab sobre Yes/No agrega texto ("No, and tell Claude what to do differently").
      mode = { kind: 'menu', id: 'ask', numbered: true, cursor: 0, header: ['Bash command', '', '  rm -rf build', '', 'Do you want to proceed?'], options: ['Yes', "Yes, and don't ask again", 'No'], hint: 'Esc to cancel · Tab to amend', amend: null }
      return render()
    }
    if (cmd === 'questions') {
      mode = { kind: 'multi', cursor: 0, checked: new Set() }
      return render()
    }
    if (cmd === 'askbash') {
      // Permiso de Bash de Claude Code 2.1.334: el comando entre dos líneas "╌", cada línea con "│ " adelante.
      hook('Notification', JSON.stringify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }))
      const dash = '╌'.repeat(70)
      mode = {
        kind: 'menu', id: 'askbash', numbered: true, cursor: 0,
        header: [
          'Bash command',
          'Tip: auto mode handles these prompts for you — choose "switch to auto mode" below',
          'Print the demo config',
          dash,
          "│ cd /tmp/acme-demo && python3 - <<'EOF'",
          "│ p = 'config.txt'",
          '│ print(open(p).read())  # show it',
          '│ EOF',
          '│ echo "done" | tee /tmp/acme-demo/out.log 2>&1',
          dash,
          'This command requires approval',
          'Do you want to proceed?'
        ],
        options: ['Yes', 'Yes, and allow /tmp/acme-demo access and python3 - commands', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'],
        hint: 'Esc to cancel · Tab to amend', amend: null
      }
      return render()
    }
    // A command too long for the screen: Claude Code cuts its top (title and opening "╌╌╌" line) and says how many
    // lines are above.
    if (cmd === 'askcut') {
      hook('Notification', JSON.stringify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }))
      mode = {
        kind: 'menu', id: 'askcut', numbered: true, cursor: 0, above: 31,
        header: [
          '│ | Daily window (N) | 7 days |',
          '│ | Latency | 1 day |',
          '│',
          '│ Why: the 7-day window covers 99.7 % of the changes.',
          '│ cd /tmp/acme-demo && python3 render.py report.md report.pdf',
          '│   && rm -f out/*; pdftoppm -r 60 -png report.pdf out/x',
          '╌'.repeat(70),
          "│ Dangerous rm operation on 'out/*': Claude Code can't follow the directory changes in this command",
          '',
          'Do you want to proceed?'
        ],
        options: ['Yes', 'No'],
        hint: 'tab to amend · ctrl+x r to report unwanted prompt · esc to cancel', amend: null
      }
      return render()
    }
    if (cmd === 'question') {
      mode = { kind: 'question', cursor: 0, text: '' }
      return render()
    }
    if (cmd === '/config') {
      mode = {
        kind: 'panel',
        tab: 1,
        cursor: 0,
        items: [
          { label: 'Auto-compact', on: true },
          { label: 'Show tips', on: true },
          { label: "Thinking can't be turned off", note: true },
          { label: 'Verbose output', on: false },
          { label: 'Reduce motion', on: false }
        ]
      }
      return render()
    }
    if (cmd === 'mcp') {
      mode = { kind: 'menu', id: 'mcp', numbered: false, cursor: 2, header: ['New MCP server found in this project: fake', '', 'MCP servers may execute code or access system resources.'], options: ['Use this MCP server', 'Use this and all future MCP servers in this project', 'Continue without using this MCP server'], hint: 'Enter to confirm · Esc to reject' }
      return render()
    }
    if (cmd === 'form') {
      hook('Notification', JSON.stringify({ notification_type: 'elicitation_dialog' }))
      mode = {
        kind: 'form',
        focus: 0,
        expanded: false,
        choice: 0,
        fields: [
          { name: 'decision', title: 'Decision', type: 'enum', choices: ['Approve', 'Reject'], required: true, desc: 'Approve or reject this operation.' },
          { name: 'confirm', title: 'Confirm', type: 'bool', desc: 'Are you sure?' },
          { name: 'name', title: 'Name', type: 'text' }
        ]
      }
      return render()
    }
    // "read <ruta> [<ruta>]": Claude lee el segundo con cat desde Bash y después el primero con Read (tarda 2,5 s).
    if (cmd.startsWith('read ')) {
      const [, first, second] = cmd.split(/\s+/)
      busy = true
      void (async () => {
        if (second) {
          const r2 = 'toolu_' + randomUUID().replace(/-/g, '')
          assistant([{ type: 'tool_use', id: r2, name: 'Bash', input: { command: `cat ${second}`, description: 'Read the notes' } }])
          await sleep(300)
          user([{ type: 'tool_result', tool_use_id: r2, content: 'notes' }], { toolUseResult: { stdout: 'notes', stderr: '', interrupted: false } })
        }
        const r1 = 'toolu_' + randomUUID().replace(/-/g, '')
        assistant([{ type: 'tool_use', id: r1, name: 'Read', input: { file_path: first.startsWith('/') ? first : join(process.cwd(), first) } }])
        await sleep(2500)
        user([{ type: 'tool_result', tool_use_id: r1, content: '1\tx = 1' }])
        history.push('● Read them.')
        assistant([{ type: 'text', text: 'Read them.' }])
        endTurn()
      })()
      return
    }
    if (cmd === 'copy') {
      const b64 = Buffer.from('copied from fake claude ✓', 'utf8').toString('base64')
      process.stdout.write(`\x1b]52;c;${b64}\x07`)
      history.push('● Copied to clipboard.')
      assistant([{ type: 'text', text: 'Copied to clipboard.' }])
      return endTurn()
    }
    if (cmd === 'long') {
      for (let i = 1; i <= 60; i++) assistant([{ type: 'text', text: `Long answer ${i}.\n\n${'Lorem ipsum dolor sit amet. '.repeat(12)}` }])
      history.push('● Wrote 60 answers.')
      return endTurn()
    }
    // Pedido de traspaso de betools: responde con la línea de título que pide.
    const reply = (text.includes('[betools handoff') ? 'Title: healthz probe\n\n' : '') + `Echo: ${text}`
    history.push(`● ${reply}`)
    assistant([{ type: 'text', text: reply }])
    endTurn()
  }

  async function slow(text, before) {
    interrupted = false
    for (let s = 0; s < 60 && !interrupted; s++) {
      mode = { kind: 'working', live: ['✻ Doodling…'] }
      render()
      await sleep(200)
    }
    mode = { kind: 'prompt' }
    busy = false
    if (!interrupted) {
      assistant([{ type: 'text', text: 'Slow reply.' }])
      return endTurn()
    }
    if (queue.length) {
      user([{ type: 'text', text: '[Request interrupted by user]' }])
      history.push('  ⎿  Interrupted · What should Claude do instead?')
      return takeQueue()
    }
    // The next message takes the place of this one, except after the first of the session, that hangs from it.
    parent = before ?? parent
    // Nothing is written: the message goes back to the prompt box and leaves the screen.
    history.splice(history.lastIndexOf(`❯ ${text}`), 1)
    input = text
    render()
  }

  async function work() {
    interrupted = false
    const todo = (done) => ['  ⎿  ' + (done > 0 ? '☒' : '☐') + ' Read the code', '     ' + (done > 1 ? '☒' : '☐') + ' Run the tests', '', '  ● Explore(Find components) · 3 tool uses']
    const toolId = 'toolu_' + randomUUID().replace(/-/g, '')
    for (let s = 0; s < 6 && !interrupted; s++) {
      mode = { kind: 'working', live: [`✻ Pondering… (${s}s · ↓ ${s * 100} tokens · esc to interrupt)`, ...todo(s > 2 ? (s > 4 ? 2 : 1) : 0), '  ⎿  Tip: Use /btw to ask a side question'] }
      render()
      if (s === 1) {
        assistant([{ type: 'thinking', thinking: 'I should run the tests first.' }])
        assistant([{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }])
      }
      if (s === 4) user([{ type: 'tool_result', tool_use_id: toolId, content: 'ok' }], { toolUseResult: { stdout: '42 tests passed', stderr: '', interrupted: false } })
      await sleep(500)
    }
    if (interrupted) {
      user([{ type: 'text', text: '[Request interrupted by user]' }])
      history.push('  ⎿  Interrupted · What should Claude do instead?')
      mode = { kind: 'prompt' }
      busy = false
      if (queue.length) return takeQueue()
      return render()
    }
    history.push('● All 42 tests pass.')
    assistant([{ type: 'text', text: 'All **42 tests** pass.\n\n```sh\nnpm test\nnpm run e2e\n```' }])
    endTurn()
  }

  // Como Claude Code 2.1.335 al escribir la respuesta: primero la línea de actividad y, mientras el texto sale en
  // cascada, la CLI la saca (solo se ve el texto que va llegando) hasta que termina el turno.
  async function stream() {
    for (let s = 0; s < 2; s++) {
      mode = { kind: 'working', live: [`✻ Leavening… (${s}s · ↓ ${s * 100} tokens · esc to interrupt)`] }
      render()
      await sleep(500)
    }
    const out = []
    for (let i = 1; i <= 6; i++) {
      out.push(`${i}. Lighthouse fact ${i}.`)
      mode = { kind: 'working', live: ['● ' + out[0], ...out.slice(1).map((l) => '  ' + l)] }
      render()
      await sleep(500)
    }
    history.push('● ' + out.join(' '))
    assistant([{ type: 'text', text: out.join('\n') }])
    endTurn()
  }

  // ---- teclado ----
  function key(k) {
    if (mode.kind === 'multi') {
      const q = mode
      if (k === 'up') q.cursor = Math.max(0, q.cursor - 1)
      else if (k === 'down') q.cursor = Math.min(4, q.cursor + 1)
      else if (k === 'esc') {
        log({ ev: 'question', answer: null, declined: true })
        return endTurn()
      } else if ((k === 'space' || k === 'enter') && q.cursor < 2) {
        if (q.checked.has(q.cursor)) q.checked.delete(q.cursor)
        else q.checked.add(q.cursor)
      } else if (k === 'enter' && q.cursor === 3) {
        const answer = [...q.checked].sort().map((i) => ['Accounts', 'Architecture'][i])
        log({ ev: 'question', answer })
        history.push(`● Answered: ${answer.join(', ')}`)
        assistant([{ type: 'text', text: `Answer: ${answer.join(', ')}` }])
        return endTurn()
      }
      return render()
    }
    if (mode.kind === 'question') {
      const q = mode
      if (k === 'up') q.cursor = Math.max(0, q.cursor - 1)
      else if (k === 'down') q.cursor = Math.min(3, q.cursor + 1)
      else if (k === 'esc') {
        log({ ev: 'question', answer: null, declined: true })
        history.push('● User declined to answer questions')
        return endTurn()
      } else if (k === 'enter') {
        // Como Claude Code: Enter en "Type something." vacío rechaza la pregunta.
        const answer = q.cursor === 2 ? q.text || null : ['Red', 'Blue', null, 'chat'][q.cursor]
        log({ ev: 'question', answer, declined: answer === null })
        history.push(answer === null ? '● Declined to answer Claude\'s questions' : `● Answered: ${answer}`)
        assistant([{ type: 'text', text: answer === null ? 'Declined.' : `Answer: ${answer}` }])
        return endTurn()
      } else if (q.cursor === 2 && k === 'backspace') q.text = q.text.slice(0, -1)
      else if (q.cursor === 2 && (k.text || k === 'space')) q.text += k.text ?? ' '
      return render()
    }
    if (mode.kind === 'panel') return panelKey(k)
    if (mode.kind === 'menu') {
      const m = mode
      if (m.amend !== null && m.amend !== undefined) {
        // Escribiendo en "No, and tell Claude…": el texto va a la opción; Enter confirma con ese texto.
        if (k === 'enter') {
          log({ ev: 'menu', id: m.id, choice: m.options[m.cursor], feedback: m.amend })
          history.push(`● You chose: ${m.options[m.cursor]} (${m.amend})`)
          return endTurn()
        }
        if (k === 'backspace') m.amend = m.amend.slice(0, -1)
        else if (k.text || k === 'space') m.amend += k.text ?? ' '
        else if (k === 'esc') m.amend = null
        else if (k === 'tab') m.amend = null
        if (m.amend !== null) m.options[m.cursor] = m.amend ? `${m.options[m.cursor].split(',')[0]}, ${m.amend}` : `${m.options[m.cursor].split(',')[0]}, and tell Claude what to do differently`
        return render()
      }
      if (k === 'tab' && m.hint.includes('Tab to amend') && /^(Yes|No)$/.test(m.options[m.cursor])) {
        m.amend = ''
        m.options[m.cursor] = `${m.options[m.cursor]}, and tell Claude what to do differently`
        return render()
      }
      if (k === 'up') m.cursor = (m.cursor + m.options.length - 1) % m.options.length
      else if (k === 'down') m.cursor = (m.cursor + 1) % m.options.length
      else if (k.text && /^[1-9]$/.test(k.text) && m.numbered) m.cursor = Math.min(m.options.length - 1, Number(k.text) - 1)
      else if (k === 'esc') {
        log({ ev: 'menu', id: m.id, choice: null })
        history.push('● Cancelled.')
        return endTurn()
      }
      if (k === 'enter' || (k.text && /^[1-9]$/.test(k.text) && m.numbered)) {
        log({ ev: 'menu', id: m.id, choice: m.options[m.cursor] })
        history.push(`● You chose: ${m.options[m.cursor]}`)
        assistant([{ type: 'text', text: `You chose: ${m.options[m.cursor]}` }])
        return endTurn()
      }
      return render()
    }
    if (mode.kind === 'form') {
      if (k === 'esc') {
        log({ ev: 'form', action: 'cancel' })
        return endTurn()
      }
      return formKey(k)
    }
    if (mode.kind === 'working') {
      if (k === 'esc') interrupted = true
      else if (k === 'enter' && input.trim() && !input.endsWith('\\')) {
        queue.push(input.trim())
        log({ ev: 'queued', text: input.trim() })
        input = ''
      } else if (k === 'send-now') {
        if (input.trim()) queue.push(input.trim())
        input = ''
        interrupted = queue.length > 0
      } else return edit(k)
      return render()
    }
    if (k === 'enter' || k === 'send-now') {
      // A backslash before Enter is a line break.
      if (input.endsWith('\\')) {
        input = input.slice(0, -1) + '\n'
        return render()
      }
      if (input.trim() && !busy) void submit(input.trim())
      return
    }
    return edit(k)
  }

  function edit(k) {
    // A lone "?" typed in the empty box opens the shortcuts.
    if (k.text === '?' && !input && !k.pasted) return
    if (k === 'clear') input = ''
    else if (k === 'space') input += ' '
    else if (k === 'backspace') input = input.slice(0, -1)
    else if (k.text) input += k.text
    render()
  }

  const KEYS = { '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left', '\r': 'enter', '\x7f': 'backspace', ' ': 'space', '\x1b': 'esc', '\t': 'tab', '\x15': 'clear', '\x13': 'send-now' }
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  // Como una terminal real, varias teclas pueden llegar juntas en un mismo bloque: se separan en secuencias.
  const TOKEN = /\x1b\[200~[\s\S]*?\x1b\[201~|\x1b\[[0-9;]*[A-Za-z~]|\x1b|\r|\x7f|\t|\x03|\x13|\x15|\x18|[^\x1b\r\x7f\t\x03\x13\x15\x18]+/g
  process.stdin.on('data', (data) => {
    log({ ev: 'input', data })
    for (const tok of data.match(TOKEN) ?? []) onToken(tok)
  })
  function onToken(data) {
    if (data === '\x18') return
    if (data === '\x03') return log({ ev: 'ctrl-c' })
    // Pegado (bracketed paste): llega como texto.
    const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)
    if (pasted) return key({ text: pasted[1], pasted: true })
    if (KEYS[data]) return key(mode.kind === 'prompt' && data === ' ' ? { text: ' ' } : KEYS[data])
    if (data === ' ' && mode.kind === 'form') return key('space')
    key({ text: data })
  }

  hook('SessionStart', JSON.stringify({ hook_event_name: 'SessionStart', session_id: sessionId, transcript_path: transcript, source: flag('--resume') ? 'resume' : 'startup' }))
  // Como Claude Code: una sesión nueva con --name guarda ese nombre en el historial, igual que /rename.
  const name = flag('--name')
  if (name && !flag('--resume')) {
    write({ type: 'custom-title', customTitle: name })
    write({ type: 'agent-name', agentName: name })
  }
  write({ type: 'system', subtype: 'informational', content: 'Fake session started', isMeta: true, level: 'notice' })
  render()
}

import { type Locator, _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// La app real (out/, compilada por `npm run test:e2e`) con un "claude" falso (fake-claude.mjs) que dibuja
// pantallas con el formato de Claude Code, corre los hooks de estado y escribe el transcript. Cada prueba usa un
// HOME, una carpeta de datos de la app y una sesión propios: no toca el ~/.claude real ni llama a ningún modelo.

const ROOT = resolve(import.meta.dirname, '../..')
const FAKE = join(import.meta.dirname, 'fake-claude.mjs')
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string

interface Ctx {
  app: ElectronApplication
  page: Page
  home: string
  cwd: string
  id: string
  log: string
}

// Transcript inicial: herramienta con resultado, herramienta con error, edición, razonamiento, avisos y un
// bloque de código.
function seed(id: string, cwd: string): string {
  const at = (s: number) => new Date(Date.UTC(2026, 10, 25, 12, 0, s)).toISOString()
  const base = { sessionId: id, cwd }
  const lines = [
    { type: 'user', message: { role: 'user', content: 'Revisa el proyecto' }, timestamp: at(0) },
    { type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-fake-1', content: [{ type: 'thinking', thinking: 'Primero miro los archivos.' }] }, timestamp: at(1) },
    { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ok', name: 'Bash', input: { command: 'ls -la', description: 'List files' } }] }, timestamp: at(2) },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_ok', content: 'README.md\nsrc' }] }, toolUseResult: { stdout: 'README.md\nsrc', stderr: '' }, timestamp: at(3) },
    { type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_err', name: 'Bash', input: { command: 'cat nope.txt' } }] }, timestamp: at(4) },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_err', is_error: true, content: 'cat: nope.txt: No such file or directory' }] }, timestamp: at(5) },
    { type: 'assistant', message: { id: 'm3', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_edit', name: 'Edit', input: { file_path: join(cwd, 'README.md'), old_string: 'hola', new_string: 'chau' } }] }, timestamp: at(6) },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit', content: 'The file has been updated.' }] }, timestamp: at(7) },
    { type: 'assistant', message: { id: 'm4', role: 'assistant', content: [{ type: 'text', text: 'Listo, ver [OPS-123](https://acme.example/browse/OPS-123). Corre esto:\n\n```sql\nSELECT 1;\nSELECT 2;\n```' }] }, timestamp: at(8) },
    { type: 'system', subtype: 'turn_duration', durationMs: 75_000, isMeta: true, timestamp: at(9) },
    { type: 'system', subtype: 'away_summary', content: 'Revisaste el proyecto. (turn off recaps in /config)', timestamp: at(10) },
    { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "Build" completed (exit code 0)</summary>\n</task-notification>' }, timestamp: at(11) }
  ]
  return lines.map((l) => JSON.stringify({ ...base, ...l })).join('\n') + '\n'
}

interface LaunchOpts {
  signedOut?: boolean
  // Otra carpeta de trabajo y otra conversación inicial.
  cwd?: string
  transcript?: (id: string) => object[]
  // Dos carpetas: Acme con tres sesiones (la primera es la de la prueba) e Initech con una.
  sidebar?: boolean
  history?: boolean
  // Carpeta que contiene el proyecto (path = cwd) con sus variables, y variables propias de la sesión.
  folderEnv?: Record<string, string>
  sessionEnv?: Record<string, string>
  // Archivos del proyecto que existen antes de abrir la app (nombre relativo al cwd → contenido).
  files?: Record<string, string>
  // Comandos guardados de la carpeta (la crea si no hay folderEnv) y globales.
  folderCommands?: { id: string; name: string; command: string }[]
  globalCommands?: { id: string; name: string; command: string }[]
  // Electron's --password-store: "basic" keeps the test off the system keyring (encrypted values are then refused).
  passwordStore?: string
  memoryLimitGb?: number
  // Name of the test session (default "e2e").
  sessionName?: string
}

const plainVars = (vars: Record<string, string>) =>
  Object.entries(vars).map(([name, value]) => ({ name, source: { kind: 'plain', value }, updatedAt: '2026-11-25T00:00:00.000Z' }))

async function launch(opts: LaunchOpts = {}): Promise<Ctx> {
  const root = mkdtempSync(join(tmpdir(), 'betools-e2e-'))
  const home = join(root, 'home')
  const cwd = opts.cwd ?? join(root, 'project')
  const ud = join(root, 'userdata')
  const log = join(root, 'fake.log')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  mkdirSync(ud, { recursive: true })
  for (const [name, text] of Object.entries(opts.files ?? {})) writeFileSync(join(cwd, name), text)
  writeFileSync(log, '')
  if (opts.signedOut) writeFileSync(join(home, '.fake-signed-out'), '')
  const id = randomUUID()
  const now = new Date().toISOString()
  const folders =
    opts.folderEnv || opts.folderCommands
      ? [{ id: 'f1', name: 'Client', color: '#5b8def', path: cwd, env: plainVars(opts.folderEnv ?? {}), commands: opts.folderCommands ?? [] }]
      : []
  const session = { id, name: opts.sessionName ?? 'e2e', cwd, createdAt: now, lastActiveAt: now, ...(opts.sessionEnv ? { env: plainVars(opts.sessionEnv) } : {}) }
  const sessions = [session]
  if (opts.sidebar) {
    session.name = 'one'
    const dir = (name: string) => {
      const d = join(root, name)
      mkdirSync(d, { recursive: true })
      return d
    }
    folders.push({ id: 'f1', name: 'Acme', color: '#61afef', path: cwd, env: [], commands: [] }, { id: 'f2', name: 'Initech', color: '#d97757', path: dir('initech'), env: [], commands: [] })
    for (const [name, at] of [['two', 'project/two'], ['three', 'project/three'], ['other', 'initech']]) sessions.push({ ...session, id: randomUUID(), name, cwd: dir(at) })
  }
  writeFileSync(join(ud, 'sessions.json'), JSON.stringify({ folders, sessions, selectedId: id, commands: opts.globalCommands ?? [] }))
  writeFileSync(join(ud, 'settings.json'), JSON.stringify({ closeToTray: false, autostart: false, notifications: false, eagerStart: false, remoteControl: false, ...(opts.memoryLimitGb ? { memoryLimitGb: opts.memoryLimitGb } : {}) }))
  if (opts.history !== false) {
    const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${id}.jsonl`), opts.transcript ? opts.transcript(id).map((l) => JSON.stringify(l)).join('\n') + '\n' : seed(id, cwd))
  }
  return start({ home, cwd, id, log, ud, passwordStore: opts.passwordStore })
}

async function start(c: { home: string; cwd: string; id: string; log: string; ud: string; passwordStore?: string }): Promise<Ctx> {
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${c.ud}`, ...(c.passwordStore ? [`--password-store=${c.passwordStore}`] : [])],
    cwd: ROOT,
    env: { ...process.env, HOME: c.home, CLAWHIP_CLAUDE_BIN: FAKE, FAKE_LOG: c.log, ELECTRON_ENABLE_LOGGING: '0' } as Record<string, string>
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.tabbar, .signin')
  return { app, page, home: c.home, cwd: c.cwd, id: c.id, log: c.log }
}

// Cierra la app y la vuelve a abrir con los mismos datos (como reiniciar betools).
async function restartApp(c: Ctx): Promise<Ctx> {
  await c.app.close()
  return start({ ...c, ud: join(c.home, '..', 'userdata') })
}

const events = (ctx: Ctx) =>
  readFileSync(ctx.log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))

const tab = (page: Page, name: 'Rendered' | 'Terminal' | 'CLI') => page.locator('.tabbar .tab', { hasText: new RegExp(`^${name}$`) }).click()
const composer = (page: Page) => page.locator('.composer textarea')

async function prompt(ctx: Ctx, text: string) {
  // El proceso de Claude ya arrancó (dibujó el prompt) antes de mandar.
  await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
  await composer(ctx.page).fill(text)
  await composer(ctx.page).press('Enter')
  await expect.poll(() => events(ctx).some((e) => e.ev === 'prompt' && e.text === text)).toBe(true)
}

let ctx: Ctx
test.afterEach(async () => {
  await ctx?.app.close().catch(() => {})
  if (ctx) rmSync(join(ctx.home, '..'), { recursive: true, force: true })
})

test('shows the installed version in the header', async () => {
  ctx = await launch()
  await expect(ctx.page.locator('.brand-version')).toHaveText(`v${VERSION}`)
})

test('starts Claude with --resume and the status hooks of betools', async () => {
  ctx = await launch()
  await expect.poll(() => events(ctx).find((e) => e.ev === 'start')).toBeTruthy()
  const start = events(ctx).find((e) => e.ev === 'start')
  expect(start.args).toEqual(expect.arrayContaining(['--resume', ctx.id, '--settings']))
  expect(start.statusFile).toBe(true)
  // En reposo la barra lateral no muestra estado (solo trabajando, esperando o terminado).
  await expect(ctx.page.locator('.sidebar')).toBeVisible()
  await expect(ctx.page.locator('.sidebar .status')).toHaveCount(0)
})

test('starts a new session with --session-id when there is no transcript', async () => {
  ctx = await launch({ history: false })
  await expect.poll(() => events(ctx).find((e) => e.ev === 'start')?.args).toEqual(expect.arrayContaining(['--session-id', ctx.id]))
})

// Confirmación con la interfaz de betools (no la del sistema): comprueba el texto y acepta.
async function confirmUi(p: Page, text: string | RegExp): Promise<void> {
  const d = p.locator('.modal.confirm')
  await expect(d).toContainText(text)
  await d.locator('.actions button').last().click()
}

const GIF = 'R0lGODlhQAHIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAQAHIAAAI/wABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTql3Ltq3bt3Djyp1Lt67du3jz6t3Lt6/fv4ADCx5MuLDhw4gTK17MuLHjx5AjS55MubLly5gza97MubPnz6BDix5NurTp06hTq17NurXr17Bjy55Nu7bt27hz697Nu7fv38CDCx9OvLjx48iTK1/OvLnz59CjS59Ovbr169iza9/Ovbv37+DDi6MfT768+fPo06tfz769+/fw48ufT7++/fv48+vfz7+///8ABijggAQWaOCBCCao4IIMNujggxBGKOGEFFZo4YUYZqjhhhx26OGHIIYo4ogklmjiiSimqOKKLLbo4oswxijjjDTWaOONOOao44489ujjj0AGKeSQRBZp5JFIJqnkkkw26eSTUEYp5ZRUVmnllVhmqeWWXHbp5ZdghinmmGSWGVZAACH5BAEUAAEALAAAAABAAcgAgQAA/wAAAAAAAAAAAAj/AAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWLGDNq3Mixo8ePIEOKHEmypMmTKFOqXMmypcuXMGPKnEmzps2bOHPq3Mmzp8+fQIMKHUq0qNGjSJMqXcq0qdOnUKNKnUq1qtWrWLNq3cq1q9evYMOKHUu2rNmzaNOqXcu2rdu3cOPKnUu3rt27ePPq3cu3r9+/gAMLHky4sOHDiBMrXsy4sePHkCNLnky5suXLmDNr3sy5s+fPoEOLHk26tOnTqFOrXs26tevXsGPLnk27tu3buHPr3s27t+/fwIMLH068uPHjyJMrX868ufPn0KNLn069uvXr2LNr3869u/fv4MOLox9Pvrz58+jTq1/Pvr379/Djy59Pv779+/jz69/Pv7///wAGKOCABBZo4IEIJqjgggw26OCDEEYo4YQUVmjhhRhmqOGGHHbo4YcghijiiCSWaOKJKKao4oostujiizDGKOOMNNZo44045qjjjjz26OOPQAYp5JBEFmnkkUgmqeSSTDbp5JNQRinllFRWaeWVWGap5ZZcdunll2CGKeaYZJYZVkAAOw=='

test.describe('Rendered: history from the transcript', () => {
  test('shows tools with their result, errors, edits, thinking and notices', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect(p.locator('.msg.user').first()).toContainText('Revisa el proyecto')
    await expect(p.locator('.tool-row')).toHaveCount(3)
    await expect(p.locator('.tool-row.error')).toHaveCount(1)
    await expect(p.locator('.msg.tools summary').first()).toContainText('1 failed')

    // Se despliega el grupo y cada herramienta.
    await p.locator('.msg.tools > summary').first().click()
    const ok = p.locator('.tool-row.ok').first()
    await ok.locator('summary').click()
    await expect(ok.locator('.tool-input')).toHaveText('# List files\nls -la')
    await expect(ok.locator('.tool-result')).toHaveText('README.md\nsrc')
    const err = p.locator('.tool-row.error')
    await err.locator('summary').click()
    await expect(err.locator('.tool-result.error')).toContainText('No such file')

    const edit = p.locator('.tool-row', { hasText: 'Edit' })
    await edit.locator('summary').click()
    await expect(edit.locator('.tool-diff .del')).toHaveText('- hola\n')
    await expect(edit.locator('.tool-diff .add')).toHaveText('+ chau\n')

    await expect(p.locator('.msg.thinking summary')).toHaveText('✻ Thinking')
    await expect(p.locator('.msg.notice.done', { hasText: 'Worked for 1m 15s' })).toBeVisible()
    await expect(p.locator('.msg.notice.info', { hasText: 'Recap: Revisaste el proyecto.' })).not.toContainText('turn off recaps')
    await expect(p.locator('.msg.notice.done', { hasText: 'Background command "Build" completed' })).toBeVisible()
  })

  test('code blocks are one block: no border or background per line', async () => {
    ctx = await launch()
    const code = ctx.page.locator('.md pre code').first()
    await expect(code).toContainText('SELECT 1;')
    const style = await code.evaluate((el) => ({ shadow: getComputedStyle(el).boxShadow, bg: getComputedStyle(el).backgroundColor }))
    expect(style).toEqual({ shadow: 'none', bg: 'rgba(0, 0, 0, 0)' })
  })
})

test('right-clicking a link in Rendered opens a menu to open or copy that link', async () => {
  ctx = await launch()
  // El menú nativo no se puede leer, y abierto toma el teclado de la pantalla (y de las otras pruebas en paralelo):
  // se reemplaza popup() por uno que guarda el menú.
  await ctx.app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (this: Electron.Menu) {
      ;(globalThis as unknown as { ctxMenu?: Electron.Menu }).ctxMenu = this
    }
  })
  await ctx.page.locator('.md a', { hasText: 'OPS-123' }).click({ button: 'right' })
  await expect
    .poll(() =>
      ctx.app.evaluate(() =>
        (globalThis as unknown as { ctxMenu?: Electron.Menu }).ctxMenu?.items.map((i) => (i.type === 'separator' ? '---' : i.label))
      )
    )
    .toEqual(['Open link', 'Copy link'])

  // "Copy link" copia la URL del link, no su texto.
  const copied = await ctx.app.evaluate(({ clipboard }) => {
    clipboard.writeText('')
    const menu = (globalThis as unknown as { ctxMenu: Electron.Menu }).ctxMenu
    const item = menu.items.find((i) => i.label === 'Copy link')!
    item.click()
    return clipboard.readText()
  })
  expect(copied).toBe('https://acme.example/browse/OPS-123')
})

test.describe('Rendered: live work', () => {
  test('a prompt shows activity, the live pane and the running tool, then the reply and status done', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'work')
    await expect(p.locator('.msg.user', { hasText: 'work' })).toBeVisible()
    await expect(p.locator('.activity-label')).toHaveText('Pondering…')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'activity.png') })
    await expect(p.locator('.live-pane')).toContainText('Read the code')
    await expect(p.locator('.live-pane')).toContainText('Explore(Find components)')
    await expect(p.locator('.live-pane')).not.toContainText('Tip:')
    await expect(p.locator('.cli-footer')).toContainText('auto mode on')
    await expect(p.locator('.status.working').first()).toBeVisible()
    await expect(p.locator('.tool-row.running')).toHaveCount(1)
    await expect(p.locator('.tool-row.running')).toHaveCount(0, { timeout: 15_000 })
    await expect(p.locator('.msg.assistant').last()).toContainText('All 42 tests pass.')
    await expect(p.locator('.activity')).toHaveCount(0)
    await expect(p.locator('.live-pane')).toHaveCount(0)
    expect(events(ctx).filter((e) => e.ev === 'hook').map((e) => e.event)).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop'])
  })

  test('a session whose turn ended but that waits for subagents shows it, and is not announced as done', async () => {
    ctx = await launch()
    const p = ctx.page
    const row = p.locator('.session').first()
    await prompt(ctx, 'agents')
    await expect(p.locator('.msg.assistant').last()).toContainText('Two subagents are checking in the background.')
    await expect(row.locator('.status.subagents')).toHaveText('2 subagents running')
    await expect(row.locator('.dot')).toHaveClass(/working/)
    await expect(row.locator('.status.done')).toHaveCount(0)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'subagents.png') })
    await prompt(ctx, 'agents-done')
    await expect(p.locator('.msg.assistant').last()).toContainText('The subagents finished.')
    await expect(row.locator('.status.subagents')).toHaveCount(0)
    await expect(row.locator('.dot')).not.toHaveClass(/working/)
  })

  test('a monitor Claude registers shows up in the Monitors tab and runs there, until it is removed', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect(p.locator('.tabbar .tab', { hasText: 'Monitors' })).toHaveCount(0)
    await prompt(ctx, 'monitor')
    // Claude is told where to register monitors.
    const start = events(ctx).find((e) => e.ev === 'start') as { args: string[] }
    expect(start.args[start.args.indexOf('--append-system-prompt') + 1]).toContain('$BETOOLS_MONITORS')
    const tab = p.locator('.tabbar .tab', { hasText: 'Monitors' })
    await expect(tab).toContainText('1', { timeout: 5000 })
    await tab.click()
    const on = p.locator('.monitors-bar .mon-name')
    await expect(on).toHaveText('progress')
    await expect(on).toHaveAttribute('title', /echo tick-\$i/)
    await expect(p.locator('.monitors .terminal-wrap:visible .xterm-rows')).toContainText('monitor-finished', { timeout: 15_000 })
    await expect(p.locator('.monitors .exit-banner')).toContainText('The monitor ended (code 0)')
    // Its tab says it finished.
    await expect(p.locator('.monitors-bar .mon-dot')).toHaveClass(/done/)
    await expect(p.locator('.monitors-bar .mon-state')).toHaveText('Finished')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'monitors.png') })
    await p.locator('.monitors-bar button', { hasText: 'Remove' }).click()
    await expect(tab).toHaveCount(0)
    await expect(p.locator('.tabbar .tab.on')).toHaveText('Rendered')
  })

  test('a background command of Claude shows up in Monitors by itself, follows its output, and says when it finished', async () => {
    ctx = await launch()
    const p = ctx.page
    const tab = p.locator('.tabbar .tab', { hasText: 'Monitors' })
    await expect(tab).toHaveCount(0)
    await prompt(ctx, 'bg build01 Build the app')
    await expect(tab).toContainText('1', { timeout: 8000 })
    await tab.click()
    const on = p.locator('.monitors-bar .mon-name')
    await expect(on).toHaveText('Build the app')
    await expect(on).toHaveAttribute('title', /Background task of Claude Code/)
    await expect(p.locator('.monitors-bar .mon-dot')).toHaveClass(/running/)
    await expect(p.locator('.monitors-bar .mon-state')).toHaveText('Running')
    // The output grows while it runs, and the terminal follows it.
    const term = p.locator('.monitors .terminal-wrap:visible .xterm-rows')
    await expect(term).toContainText('build01 started', { timeout: 10_000 })
    await expect(term).toContainText('build01 step 4', { timeout: 10_000 })
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'monitors-auto.png') })
    await p.locator('.tabbar .tab', { hasText: /^Rendered$/ }).click()
    await prompt(ctx, 'bgend build01 completed')
    await tab.click()
    await expect(p.locator('.monitors-bar .mon-state')).toHaveText('Finished', { timeout: 8000 })
    await expect(p.locator('.monitors-bar .mon-dot')).toHaveClass(/done/)
    await expect(term).toContainText('build01 completed', { timeout: 10_000 })
  })

  test('several background tasks at once, failed ones and subagents; Remove hides one for good, also after a restart', async () => {
    ctx = await launch()
    let p = ctx.page
    const tab = () => p.locator('.tabbar .tab', { hasText: 'Monitors' })
    const rows = () => p.locator('.mon-list [role="tab"]')
    const names = () => p.locator('.mon-list .mon-name')
    await prompt(ctx, 'bg task0001 Run the tests')
    await prompt(ctx, 'bgagent ag01 Review the module')
    await prompt(ctx, 'bg task0002 Deploy to staging')
    await expect(tab()).toContainText('3', { timeout: 8000 })
    await tab().click()
    await expect(names()).toHaveText(['Run the tests', 'Review the module', 'Deploy to staging'])
    await p.locator('.tabbar .tab', { hasText: /^Rendered$/ }).click()
    await prompt(ctx, 'bgend task0001 failed')
    await tab().click()
    await expect(rows().filter({ hasText: 'Run the tests' }).locator('.mon-dot')).toHaveClass(/failed/, { timeout: 8000 })
    await rows().filter({ hasText: 'Review the module' }).click()
    // A subagent reads as its chat, growing, not as the raw JSON of its transcript.
    const chat = p.locator('.monitors .agent-chat:visible')
    await expect(chat.locator('.msg.user')).toContainText('Task from Claude')
    await expect(chat.locator('.msg.user')).toContainText('Check the login module')
    await expect(chat.locator('.msg.assistant strong').first()).toHaveText('read')
    await expect(chat.locator('.tool-row, .tools').first()).toContainText('cat login.ts')
    await expect(chat).toContainText('ag01 step', { timeout: 10_000 })
    await expect(chat).not.toContainText('isSidechain')
    await expect(p.locator('.monitors .terminal-wrap:visible')).toHaveCount(0)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'agent-chat.png') })
    await p.locator('.monitors-bar button', { hasText: 'Remove' }).click()
    await expect(names()).toHaveText(['Run the tests', 'Deploy to staging'])
    // The removed one does not come back when the app reads the conversation again.
    ctx = await restartApp(ctx)
    p = ctx.page
    await expect(tab()).toContainText('2', { timeout: 10_000 })
    await tab().click()
    await expect(names()).toHaveText(['Run the tests', 'Deploy to staging'])
    await expect(rows().filter({ hasText: 'Run the tests' }).locator('.mon-dot')).toHaveClass(/failed/)
  })

  test('a task that ended more than 30 minutes ago leaves; Claude\'s own monitors stay first', async () => {
    ctx = await launch()
    const p = ctx.page
    const tab = p.locator('.tabbar .tab', { hasText: 'Monitors' })
    await prompt(ctx, 'monitor')
    await prompt(ctx, 'bg oldjob01 Old job')
    await expect(tab).toContainText('2', { timeout: 8000 })
    await tab.click()
    await expect(p.locator('.mon-list .mon-name')).toHaveText(['progress', 'Old job'])
    await p.locator('.tabbar .tab', { hasText: /^Rendered$/ }).click()
    await prompt(ctx, 'bgend oldjob01 completed 45')
    await tab.click()
    await expect(p.locator('.monitors-bar .mon-name')).toHaveText('progress', { timeout: 8000 })
    await expect(p.locator('.mon-list')).toHaveCount(0)
    await expect(tab).toContainText('1')
  })

  test('many monitors show in a list that scrolls and follows the arrows; an end that only the queue has shows too', async () => {
    ctx = await launch()
    const p = ctx.page
    const count = 14
    for (let i = 1; i <= count; i++) await prompt(ctx, `bg many${String(i).padStart(2, '0')} Job ${i} with a name long enough to need more than one line in the list`)
    const tab = p.locator('.tabbar .tab', { hasText: 'Monitors' })
    await expect(tab).toContainText(String(count), { timeout: 10_000 })
    await prompt(ctx, 'bgqueue many02 failed')
    await tab.click()
    const list = p.locator('.mon-list')
    const rows = list.locator('[role="tab"]')
    await expect(rows).toHaveCount(count)
    await expect(rows.nth(1).locator('.mon-state')).toHaveText('Failed', { timeout: 8000 })
    await expect(rows.nth(0).locator('.mon-state')).toHaveText('Running')
    expect(await list.evaluate((el) => [el.scrollHeight > el.clientHeight, el.scrollWidth <= el.clientWidth])).toEqual([true, true])
    await expect(rows.nth(count - 1)).not.toBeInViewport()
    await rows.nth(0).click()
    await p.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
    // The terminal of the chosen one does not take the focus from the list.
    await expect(rows.nth(1)).toBeFocused()
    await p.keyboard.press('End')
    await expect(rows.nth(count - 1)).toBeFocused()
    await expect(rows.nth(count - 1)).toBeInViewport()
    await expect(p.locator('.monitors-bar .mon-name')).toContainText(`Job ${count} `)
    await p.keyboard.press('Home')
    await expect(rows.nth(0)).toBeFocused()
  })

  test('a permission whose long command does not fit shows the end of it as a block, with the question and options in view', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'askcut')
    const panel = p.locator('.menu-panel')
    await expect(panel.locator('.menu-question')).toHaveText('Do you want to proceed?')
    await expect(panel.locator('.menu-command')).toHaveCount(1)
    await expect(panel.locator('.menu-command-cut')).toContainText('the CLI tab has all of it')
    await expect(panel.locator('.menu-command pre')).toContainText('rm -f out/*')
    await expect(panel.locator('.menu-command pre')).not.toContainText('│')
    await expect(panel.locator('.menu-label')).toContainText('Dangerous rm operation')
    // The options are on screen, not below a long column of text.
    const yes = panel.locator('.menu-option', { hasText: 'Yes' })
    await expect(yes).toBeInViewport()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'permission-cut.png') })
    await yes.click()
    await expect.poll(() => events(ctx).some((e) => e.ev === 'menu' && e.id === 'askcut' && e.choice === 'Yes')).toBe(true)
  })

  test('Esc interrupts Claude from Rendered', async () => {
    ctx = await launch()
    await prompt(ctx, 'work')
    await expect(ctx.page.locator('.activity-label')).toHaveText('Pondering…')
    await ctx.page.keyboard.press('Escape')
    await expect.poll(() => events(ctx).some((e) => e.ev === 'input' && e.data === '\x1b')).toBe(true)
    await expect(ctx.page.locator('.msg.summary', { hasText: 'Interrupted by user' })).toBeVisible()
  })
  test('Esc with Find open closes Find first, wherever the focus is; the next Esc interrupts Claude', async () => {
    ctx = await launch()
    const p = ctx.page
    const escSent = () => events(ctx).some((e) => e.ev === 'input' && e.data === '\x1b')
    await prompt(ctx, 'work')
    await expect(p.locator('.activity-label')).toHaveText('Pondering…')
    await p.keyboard.press('Control+f')
    await p.keyboard.type('work')
    await expect(p.locator('.find-bar')).toBeVisible()
    // The focus moves to the message box: Esc there still closes Find and does not reach Claude.
    await composer(p).click()
    await p.keyboard.press('Escape')
    await expect(p.locator('.find-bar')).toHaveCount(0)
    await p.waitForTimeout(300)
    expect(escSent()).toBe(false)
    await p.keyboard.press('Escape')
    await expect.poll(escSent).toBe(true)
  })
  test('Esc with the Commands menu or the Variables dialog open closes it and does not interrupt Claude', async () => {
    ctx = await launch({ folderCommands: [{ id: 'c1', name: 'Login', command: 'aws sso login' }] })
    const p = ctx.page
    const escSent = () => events(ctx).some((e) => e.ev === 'input' && e.data === '\x1b')
    await prompt(ctx, 'work')
    await expect(p.locator('.activity-label')).toHaveText('Pondering…')
    await p.locator('.composer-tools .kebab > button').click()
    await expect(p.locator('.composer-tools .kebab .menu')).toBeVisible()
    await p.keyboard.press('Escape')
    await expect(p.locator('.composer-tools .kebab .menu')).toHaveCount(0)
    await p.locator('.composer-tools [data-testid="tools-variables"]').click()
    await expect(p.locator('.modal')).toBeVisible()
    await p.keyboard.press('Escape')
    await expect(p.locator('.modal')).toHaveCount(0)
    await p.waitForTimeout(300)
    expect(escSent()).toBe(false)
    // In the Terminal tab too: the icon menu closes and the key does not reach Claude.
    await p.locator('.tabbar .tab', { hasText: 'Terminal' }).click()
    await p.locator('.tb-icons .kebab > button').click()
    await expect(p.locator('.tb-icons .kebab .menu')).toBeVisible()
    await p.keyboard.press('Escape')
    await expect(p.locator('.tb-icons .kebab .menu')).toHaveCount(0)
    await p.waitForTimeout(300)
    expect(escSent()).toBe(false)
    // With nothing open, Esc still interrupts: see 'Esc interrupts Claude from Rendered'.
  })
})

test.describe('Rendered: dialogs', () => {
  test('numbered permission menu: status waiting and choosing an option by click', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'ask')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(3)
    await expect(p.locator('.menu-panel')).toContainText('rm -rf build')
    await expect(p.locator('.status.waiting').first()).toBeVisible()
    await p.locator('.menu-panel .menu-option', { hasText: "don't ask again" }).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'menu')?.choice).toBe("Yes, and don't ask again")
    await expect(p.locator('.menu-panel')).toHaveCount(0)
  })

  test('numbered permission menu: digit keys choose from the composer', async () => {
    ctx = await launch()
    await prompt(ctx, 'ask')
    await expect(ctx.page.locator('.menu-panel .menu-option')).toHaveCount(3)
    await composer(ctx.page).press('3')
    await expect.poll(() => events(ctx).find((e) => e.ev === 'menu')?.choice).toBe('No')
  })

  test('permission menu: a written answer rejects with that feedback (No + Tab), never approves', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'ask')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(3)
    await expect(composer(p)).toHaveAttribute('placeholder', /answers No/)
    await composer(p).fill('usa otro directorio')
    await composer(p).press('Enter')
    await expect.poll(() => events(ctx).find((e) => e.ev === 'menu')).toMatchObject({ choice: 'No, usa otro directorio', feedback: 'usa otro directorio' })
  })

  test('AskUserQuestion: every option is shown, including "Chat about this" below the divider', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'question')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(4)
    await expect(p.locator('.menu-panel .menu-question')).toHaveText('Which color do you want?')
    await expect(p.locator('.menu-panel .menu-option').nth(2)).toContainText('write below')
  })

  test('AskUserQuestion: clicking "Type something." does not reject the question; the answer goes there', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'question')
    await p.locator('.menu-panel .menu-option', { hasText: 'Type something.' }).click()
    await expect(composer(p)).toBeFocused()
    await expect(p.locator('.menu-panel .menu-option.on')).toContainText('Type something.')
    // Antes se mandaba Enter y Claude Code lo tomaba como "Declined to answer".
    expect(events(ctx).some((e) => e.ev === 'question')).toBe(false)
    await composer(p).fill('verde agua')
    await composer(p).press('Enter')
    await expect.poll(() => events(ctx).find((e) => e.ev === "question")).toMatchObject({ answer: "verde agua", declined: false })
  })

  test('AskUserQuestion: writing without choosing first also answers in "Type something."', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'question')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(4)
    await composer(p).press('3')
    expect(events(ctx).some((e) => e.ev === 'question')).toBe(false)
    await composer(p).fill('amarillo')
    await composer(p).press('Enter')
    await expect.poll(() => events(ctx).find((e) => e.ev === 'question')?.answer).toBe('amarillo')
  })

  test('arrows move the cursor of a dialog even after clicking in the panel', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'askbash')
    const opts = p.locator('.menu-panel .menu-option')
    await expect(opts).toHaveCount(4)
    const on = () => opts.evaluateAll((els) => els.findIndex((e) => e.classList.contains('on')))
    await p.keyboard.press('ArrowDown')
    await expect.poll(on).toBe(1)
    // Un clic en la pregunta o en el comando saca el foco de la caja: las flechas siguen andando.
    await p.locator('.menu-panel .menu-question').click()
    await p.keyboard.press('ArrowDown')
    await expect.poll(on).toBe(2)
    await p.locator('.menu-panel .menu-command pre').click()
    await p.keyboard.press('ArrowUp')
    await expect.poll(on).toBe(1)
    // Y el foco vuelve a la caja.
    await expect(p.locator('.composer textarea')).toBeFocused()
    await p.locator('.menu-panel .menu-question').click()
    await p.keyboard.press('Escape')
    await expect(p.locator('.menu-panel')).toHaveCount(0)
  })

  test('multi-select question: Submit shows as an option, the options stay when the cursor is on it, and it sends', async () => {
    ctx = await launch()
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    await prompt(ctx, 'questions')
    const opts = p.locator('.menu-panel .menu-option')
    await expect(opts).toHaveCount(5)
    await expect(opts.nth(3)).toContainText('Submit')
    await expect(opts.nth(2)).not.toContainText('Submit')
    await opts.nth(0).click()
    await opts.nth(1).click()
    await expect(opts.nth(0).locator('.menu-check.on')).toHaveCount(1)
    await expect(opts.nth(1).locator('.menu-check.on')).toHaveCount(1)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'menu-question.png') })
    // Con el cursor en Submit (con las flechas) las opciones siguen ahí.
    await p.locator('.menu-keys button[title="Down"]').click()
    await p.locator('.menu-keys button[title="Down"]').click()
    await expect(opts.nth(3)).toHaveClass(/\bon\b/)
    await expect(opts).toHaveCount(5)
    await opts.nth(3).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'question')?.answer).toEqual(['Accounts', 'Architecture'])
  })

  test('Bash permission: the command shows as one code block (no │ or ╌), with its kind, the tip apart, and Copy', async () => {
    ctx = await launch()
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    await prompt(ctx, 'askbash')
    const panel = p.locator('.menu-panel')
    await expect(panel.locator('.menu-kind')).toHaveText('Bash command')
    await expect(panel.locator('.menu-tip')).toContainText('auto mode handles these prompts')
    const code = panel.locator('.menu-command pre')
    await expect(code).toHaveText("cd /tmp/acme-demo && python3 - <<'EOF'\np = 'config.txt'\nprint(open(p).read())  # show it\nEOF\necho \"done\" | tee /tmp/acme-demo/out.log 2>&1")
    await expect(panel.locator('.menu-command-bar')).toContainText('Bash')
    await expect(code.locator('.tok-comment')).toHaveText('# show it')
    await expect(panel).not.toContainText('╌')
    await expect(panel).not.toContainText('│')
    await expect(panel.locator('.menu-question')).toHaveText('Do you want to proceed?')
    await expect(panel.locator('.menu-option')).toHaveCount(4)
    await expect(panel.locator('.menu-option').first()).toHaveClass(/o-yes/)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'menu-bash.png') })
    await panel.locator('.menu-command-copy').click()
    await expect(panel.locator('.menu-command-copy')).toHaveText('Copied')
  })

  test('a menu without a text answer does not send typed text (no option gets confirmed)', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'mcp')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(3)
    await composer(p).fill('hola')
    await composer(p).press('Enter')
    await expect(p.locator('.composer-flash')).toContainText('no text answer')
    await p.waitForTimeout(400)
    expect(events(ctx).some((e) => e.ev === 'menu')).toBe(false)
    await expect(composer(p)).toHaveValue('hola')
  })

  test('menu without numbers ("New MCP server found") is clickable', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'mcp')
    await expect(p.locator('.menu-panel .menu-option')).toHaveCount(3)
    await expect(p.locator('.menu-panel .menu-option.on')).toContainText('Continue without')
    await p.locator('.menu-panel .menu-option', { hasText: /^1Use this MCP server$/ }).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'menu')?.choice).toBe('Use this MCP server')
  })

  test('MCP form: choose, toggle, type and accept', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'form')
    const fields = p.locator('.form-field > .menu-option')
    await expect(fields).toHaveCount(3)
    await expect(p.locator('.menu-panel .menu-question')).toHaveText('MCP server “fake” requests your input')
    await fields.nth(0).click() // despliega
    await expect(p.locator('.form-choices .menu-option')).toHaveCount(2)
    await p.locator('.form-choices .menu-option', { hasText: 'Reject' }).click()
    await expect(fields.nth(0)).toContainText('Reject')
    await fields.nth(1).click() // foco
    await expect(fields.nth(1)).toContainText('No')
    await fields.nth(1).click() // alterna
    await expect(fields.nth(1)).toContainText('Yes')
    await fields.nth(2).click()
    await expect(fields.nth(2)).toContainText('type below')
    await composer(p).fill('hola mundo')
    await composer(p).press('Enter')
    await expect(fields.nth(2)).toContainText('hola mundo')
    await p.locator('.menu-keys button', { hasText: 'Accept' }).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'form')).toEqual(
      expect.objectContaining({ action: 'accept', content: { decision: 'Reject', confirm: true, name: 'hola mundo' } })
    )
  })

  test('MCP form: decline from the first field', async () => {
    ctx = await launch()
    await prompt(ctx, 'form')
    await expect(ctx.page.locator('.form-field')).toHaveCount(3)
    await ctx.page.locator('.menu-keys button', { hasText: 'Decline' }).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'form')?.action).toBe('decline')
  })
})

test('slash autocomplete: Claude Code commands at once, init skills after, hidden ones never', async () => {
  ctx = await launch()
  const p = ctx.page
  await composer(p).fill('/')
  await expect(p.locator('.slash-item').first()).toBeVisible({ timeout: 2000 })
  await composer(p).fill('/res')
  await expect(p.locator('.slash-name').first()).toHaveText('/resume')
  await composer(p).fill('/fake-init')
  await expect(p.locator('.slash-name').first()).toHaveText('/fake-init-skill')
  await composer(p).fill('/workflow-launch')
  await expect(p.locator('.slash-item')).toHaveCount(0)
  await composer(p).fill('/')
  const names = await p.locator('.slash-name').allInnerTexts()
  expect(names).not.toContain('/__hidden')
  expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names)
  // La sonda de comandos nunca puede llegar a la API.
  expect(events(ctx).filter((e) => e.ev === 'probe').every((e) => e.baseUrl === 'http://127.0.0.1:9')).toBe(true)
})

test('slash autocomplete also in the middle of a message, completing only that word', async () => {
  ctx = await launch()
  const p = ctx.page
  const c = composer(p)
  // Lista completa (las skills llegan después de los comandos base y la reordenan).
  await c.fill('/fake-init')
  await expect(p.locator('.slash-name').first()).toHaveText('/fake-init-skill')
  await c.fill('please run ')
  await c.pressSequentially('/res')
  await expect(p.locator('.slash-name').first()).toHaveText('/resume')
  await c.press('Tab')
  await expect(c).toHaveValue('please run /resume ')
  await c.pressSequentially('then')
  await expect(p.locator('.slash-item')).toHaveCount(0)
  await expect(c).toHaveValue('please run /resume then')
})

test('Rendered stays at the bottom after switching tabs', async () => {
  ctx = await launch()
  const p = ctx.page
  await prompt(ctx, 'long')
  await expect(p.locator('.msg.assistant', { hasText: 'Long answer 60.' })).toBeVisible()
  const gap = () => p.locator('.conversation').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  await expect.poll(gap).toBeLessThan(5)
  for (const other of ['CLI', 'Terminal', 'CLI'] as const) {
    await tab(p, other)
    await p.waitForTimeout(500)
    await tab(p, 'Rendered')
    await expect.poll(gap).toBeLessThan(5)
  }
})

test('the ⋮ menus of the sidebar open whole, inside the window', async () => {
  ctx = await launch({ folderEnv: { AWS_PROFILE: 'acme-dev' } })
  const p = ctx.page
  const inside = async () => {
    const menu = p.locator('.menu')
    await expect(menu).toBeVisible()
    const box = (await menu.boundingBox())!
    const vp = p.viewportSize() ?? (await p.evaluate(() => ({ width: innerWidth, height: innerHeight })))
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width)
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
    // Nada lo tapa ni lo recorta: el punto de cada esquina es el menú.
    const corners = await menu.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [
        [r.left + 3, r.top + 3],
        [r.right - 3, r.top + 3],
        [r.left + 3, r.bottom - 3],
        [r.right - 3, r.bottom - 3]
      ].map(([x, y]) => el.contains(document.elementFromPoint(x, y)))
    })
    expect(corners).toEqual([true, true, true, true])
  }
  await p.locator('.group-header').first().hover()
  await p.locator('.folder-actions .kebab > button').first().click()
  await inside()
  await expect(p.locator('.menu .menu-item', { hasText: 'Delete folder' })).toBeVisible()
})

test.describe('Images in Rendered', () => {
  // PNG de 1×1 (fijo, sin datos reales).
  const MP4 = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAO8bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAwt0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAADIAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAIAAABAAAAAAKDbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAUABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACLm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAe5zdGJsAAAAwnN0c2QAAAAAAAAAAQAAALJhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAAyABIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOGF2Y0MBZAAV/+EAG2dkABWscgRBQb+XARAAAAMAEAAAAwFA8WLYRgEABmjoQ48si/34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAARSAAAEUgAAAAYc3R0cwAAAAAAAAABAAAAFAAABAAAAAAYc3RzcwAAAAAAAAACAAAAAQAAAAsAAABgY3R0cwAAAAAAAAAKAAAAAQAACAAAAAABAAAoAAAAAAEAABAAAAAAAwAAAAAAAAAEAAAEAAAAAAEAAAgAAAAAAQAAKAAAAAABAAAQAAAAAAMAAAAAAAAABAAABAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAABQAAAABAAAAZHN0c3oAAAAAAAAAAAAAABQAAAL5AAAAEQAAAA8AAAAPAAAADwAAAA8AAAAPAAAADwAAAA8AAAAPAAAARwAAABEAAAAPAAAADwAAAA8AAAAPAAAADwAAAA8AAAAPAAAADwAAABRzdGNvAAAAAAAAAAEAAAPsAAAAPXVkdGEAAAA1bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhmcmVlAAAEWm1kYXQAAAKwBgX//6zcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MTYgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDEzMyBtZT11bWggc3VibWU9MTAgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0yNCBjaHJvbWFfbWU9MSB0cmVsbGlzPTIgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz02IGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9OCBiX3B5cmFtaWQ9MiBiX2FkYXB0PTIgYl9iaWFzPTAgZGlyZWN0PTMgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0xMCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTYwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAEFliIEAAj/+5+P8CmsrEcS/TVAozem13Ki6NeHVxiFPILozGR/X1AAXvEqxfVt9ODyX+BRQAAEKCITNbKZLN4sP6QAAAA1BmgktiG///qeEAAJuAAAAC0GeEIcQQ/8AADKhAAAACwGeGCaIb/8AAN6AAAAACwGeGEaIb/8AAN6BAAAACwGeGGaIb/8AAN6BAAAACwGeGK1Ib/8AAN6BAAAACwGeGM1Ib/8AAN6BAAAACwGeGO1Ib/8AAN6AAAAACwGeGQ1Ib/8AAN6AAAAAQ2WIgIAAp//+7Np+BTcMVvn10yG94AC3K6mnpiZ2Lm+kpHAEHGeuz1gAR/we/nrQJMmWe1Aj4AABTgm1lgITKa8WH9EAAAANQZoJLYhv//6nhAACbgAAAAtBnhCHEEP/AAAyoAAAAAsBnhgmiG//AADegQAAAAsBnhhGiG//AADegQAAAAsBnhhmiG//AADegQAAAAsBnhitSG//AADegAAAAAsBnhjNSG//AADegAAAAAsBnhjtSG//AADegQAAAAsBnhkNSG//AADegA=='
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  const pastes = (c: Ctx) =>
    events(c)
      .filter((e) => e.ev === 'input')
      .map((e) => e.data as string)
      .join('')

  test('a pasted or chosen image shows as a thumbnail and is sent as a pasted file path before the text', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
    // Pegar una imagen (como una captura en el portapapeles).
    await composer(p).focus()
    await composer(p).evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG)
    // Elegir otra con el botón Image.
    await p.locator('.composer input[type=file]').setInputFiles({ name: 'diagram.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
    await expect(p.locator('.composer .thumb img')).toHaveCount(2)
    // The preview really draws (a blob: URL the page policy must allow), it is not a broken image.
    await expect.poll(() => p.locator('.composer .thumb img').first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
    // Se puede quitar una.
    await p.locator('.composer .thumb-remove').first().click()
    await expect(p.locator('.composer .thumb img')).toHaveCount(1)

    await composer(p).fill('what is this')
    await composer(p).press('Enter')
    await expect.poll(() => pastes(ctx)).toMatch(/\x1b\[200~[^\x1b]*attachments[/\\][0-9a-f-]+\.png\x1b\[201~ what is this\r/)
    const path = /\x1b\[200~([^\x1b]*attachments[^\x1b]*\.png)\x1b\[201~/.exec(pastes(ctx))![1]
    expect(readFileSync(path).toString('base64')).toBe(PNG)
    await expect(p.locator('.composer .thumb')).toHaveCount(0)
  })

  test('a pasted image stays in the message box after switching tabs and coming back', async () => {
    ctx = await launch()
    const p = ctx.page
    await composer(p).focus()
    await composer(p).evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG)
    await composer(p).fill('look at this')
    await expect(p.locator('.composer .thumb img')).toHaveCount(1)
    await tab(p, 'Terminal')
    await expect(p.locator('.composer')).toHaveCount(0)
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await expect(composer(p)).toHaveValue('look at this')
    await expect(p.locator('.composer .thumb img')).toHaveCount(1)
  })

  test("a local image in Claude's reply (![](path)) shows in the conversation and opens large", async () => {
    ctx = await launch({ history: false })
    // Una captura de verdad (la de 1×1 es muy chica para hacerle click).
    const png = join(ctx.cwd, 'shot.png')
    writeFileSync(png, readFileSync(join(ROOT, 'docs', 'screenshots', 'panel.png')))
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const line = {
      type: 'assistant',
      sessionId: ctx.id,
      cwd: ctx.cwd,
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      message: { id: 'msg_img', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: `Here it is:\n\n![The panel](${png})\n\n![Gone](${join(ctx.cwd, 'nope.png')})` }] }
    }
    writeFileSync(join(dir, `${ctx.id}.jsonl`), JSON.stringify(line) + '\n')
    const p = ctx.page
    const img = p.locator('.msg.assistant .md-local-img img')
    await expect(img).toHaveAttribute('src', /^data:image\/png;base64,iVBOR/, { timeout: 5000 })
    await expect(p.locator('.msg.assistant .md-img-caption')).toHaveText('The panel')
    await expect(p.locator('.msg.assistant .md-local-img.missing')).toContainText('Image not available')
    await img.click()
    await expect(p.locator('.lightbox img')).toBeVisible()
    await p.keyboard.press('Escape')
    await expect(p.locator('.lightbox')).toHaveCount(0)
    // El Esc no llegó a Claude.
    expect(events(ctx).some((e) => e.ev === 'input' && e.data === '\x1b')).toBe(false)
  })

  test('files Claude sends show in the conversation: an animated GIF moves, and opens in a tab', async () => {
    ctx = await launch({ history: false })
    // Two frames of 320×200, red and blue, 200 ms each, forever.
    const gif = join(ctx.cwd, 'walk.gif')
    writeFileSync(gif, Buffer.from(GIF, 'base64'))
    writeFileSync(join(ctx.cwd, 'report.pdf'), 'x')
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const base = { sessionId: ctx.id, cwd: ctx.cwd, timestamp: new Date().toISOString() }
    const files = [gif, 'report.pdf', 'gone.png']
    const lines = [
      { ...base, type: 'assistant', uuid: randomUUID(), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 's1', name: 'SendUserFile', input: { files, caption: 'The walk cycle', status: 'normal', display: 'render' } }] } },
      { ...base, type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: 'sent' }] } }
    ]
    writeFileSync(join(dir, `${ctx.id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const p = ctx.page
    const sent = p.locator('.msg.sent')
    await expect(sent).toContainText('Claude sent you 3 files')
    await expect(sent).toContainText('The walk cycle')
    await expect(sent.locator('.sent-name')).toHaveText(['walk.gif', 'report.pdf', 'gone.png'])
    await expect(sent).toContainText('The file no longer exists')
    const moves = async (img: Locator) => {
      // Its own size, on a window whose zoom is not always 100%.
      await expect.poll(async () => (await img.boundingBox())?.width ?? 0).toBeGreaterThan(280)
      const seen = new Set<string>()
      await expect.poll(async () => seen.add((await img.screenshot({ animations: 'allow' })).toString('base64')).size, { intervals: [130] }).toBeGreaterThan(1)
    }
    await moves(sent.locator('img'))
    await sent.locator('img').click()
    await moves(p.locator('.img-view .img-pic'))
  })

  test('a video Claude sends plays in the conversation, can be moved along, and Esc in full screen does not reach Claude', async () => {
    ctx = await launch({ history: false })
    // Two seconds of 320×200: red, then blue.
    writeFileSync(join(ctx.cwd, 'walk 1.mp4'), Buffer.from(MP4, 'base64'))
    writeFileSync(join(ctx.cwd, 'broken.mp4'), 'not a video')
    const p = ctx.page
    await prompt(ctx, 'slow 60')
    await expect(p.locator('.activity')).toBeVisible()
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const base = { sessionId: ctx.id, cwd: ctx.cwd, timestamp: new Date().toISOString() }
    const lines = [
      { ...base, type: 'assistant', uuid: randomUUID(), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 's1', name: 'SendUserFile', input: { files: ['walk 1.mp4', 'broken.mp4', 'gone.mp4'], status: 'normal' } }] } },
      { ...base, type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: 'sent' }] } }
    ]
    writeFileSync(join(dir, `${ctx.id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { flag: 'a' })
    const files = p.locator('.msg.sent .sent-file')
    await expect(files.nth(1)).toContainText('Cannot be played here')
    await expect(files.nth(2)).toContainText('The file no longer exists')
    const video = files.nth(0).locator('video')
    const state = () => video.evaluate((v: HTMLVideoElement) => ({ at: v.currentTime, length: v.duration, w: v.videoWidth, ended: v.ended }))
    await expect.poll(async () => (await state()).length).toBeCloseTo(2, 0)
    expect((await state()).w).toBe(320)
    await video.evaluate((v: HTMLVideoElement) => {
      v.currentTime = 1.5
      return v.play()
    })
    await expect.poll(async () => (await state()).ended).toBe(true)
    await p.evaluate(() => document.addEventListener('fullscreenchange', () => ((window as any).fs = !!document.fullscreenElement)))
    // Asked from a real click, as the button of the player.
    await video.evaluate((v: HTMLVideoElement) => v.addEventListener('click', () => void v.requestFullscreen(), { once: true }))
    await video.click({ position: { x: 40, y: 40 } })
    await expect.poll(() => p.evaluate(() => (window as any).fs)).toBe(true)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(300)
    expect(events(ctx).some((e) => e.ev === 'input' && e.data === '\x1b')).toBe(false)
  })

  test('images in your messages show as thumbnails and open large', async () => {
    ctx = await launch({ history: false })
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const line = {
      type: 'user',
      sessionId: ctx.id,
      cwd: ctx.cwd,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: '[Image #1] what color is this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }
    }
    writeFileSync(join(dir, `${ctx.id}.jsonl`), JSON.stringify(line) + '\n')
    const p = ctx.page
    const img = p.locator('.msg.user .thumb img')
    await expect(img).toHaveAttribute('src', /^data:image\/png;base64,iVBOR/, { timeout: 5000 })
    await img.click()
    await expect(p.locator('.lightbox img')).toBeVisible()
    await p.keyboard.press('Escape')
    await expect(p.locator('.lightbox')).toHaveCount(0)
  })
})

test.describe('Files panel', () => {
  test('shows the folder tree with git changes, opens files, searches and follows changes on disk', async () => {
    ctx = await launch()
    const p = ctx.page
    const g = (...args: string[]) => execFileSync('git', ['-C', ctx.cwd, ...args], { stdio: 'pipe' })
    mkdirSync(join(ctx.cwd, 'modules', 'eks'), { recursive: true })
    writeFileSync(join(ctx.cwd, 'modules', 'eks', 'main.tf'), 'resource "aws_s3_bucket" "logs" {\n  bucket = "acme-logs"\n}\n')
    writeFileSync(join(ctx.cwd, 'NOTES.md'), '# Notes\n')
    writeFileSync(join(ctx.cwd, '.gitignore'), '.terraform/\n')
    mkdirSync(join(ctx.cwd, '.terraform'))
    g('init', '-q', '-b', 'main')
    g('-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'add', '.')
    g('-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-q', '-m', 'init')
    writeFileSync(join(ctx.cwd, 'modules', 'eks', 'main.tf'), 'resource "aws_s3_bucket" "logs" {\n  bucket = "acme-logs"\n  # versioned\n}\n')

    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    const files = p.locator('aside.files')
    await expect(files.locator('.files-branch')).toContainText('main')
    await expect(files.locator('.files-branch')).toContainText('+1')
    const row = (name: string) => files.locator('.file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) })
    await expect(row('modules')).toHaveClass(/s-M/)
    await expect(row('.terraform')).toHaveClass(/ignored/)
    await expect(files.locator('.file-row .file-name', { hasText: /^\.git$/ })).toHaveCount(0)
    // Las carpetas se abren de a una.
    await row('modules').click()
    await row('eks').click()
    await expect(row('main.tf')).toHaveClass(/s-M/)
    await expect(row('main.tf').locator('.file-changes')).toContainText('+1')
    // Un archivo que no es Markdown se abre en el editor de código, con colores.
    await row('main.tf').click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText('main.tf')
    await expect(p.locator('.tabbar .doc-tab.on .doc-icon')).toHaveText('TF')
    await expect(p.locator('.code-view .code-lang')).toHaveValue('hcl')
    await expect(p.locator('.code-view .view-lines')).toContainText('# versioned')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-panel.png') })
    // Un .md, en el visor de documentos.
    await row('NOTES.md').click()
    await expect(p.locator('.doc-wrap article.doc h1')).toHaveText('Notes')
    // Un archivo nuevo en disco aparece solo (sin seguir: U).
    writeFileSync(join(ctx.cwd, 'modules', 'eks', 'variables.tf'), 'variable "region" {}\n')
    await expect(row('variables.tf')).toHaveClass(/s-U/, { timeout: 5000 })
    // Búsqueda por nombre; Enter abre el primero.
    await files.locator('.files-search').fill('variab')
    await expect(files.locator('.file-row.found')).toHaveCount(1)
    await files.locator('.files-search').press('Enter')
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText('variables.tf')
    await files.locator('.files-search').press('Escape')
    await expect(files.locator('.file-row.found')).toHaveCount(0)
    // Click derecho: menú con las acciones; Esc lo cierra.
    await row('main.tf').click({ button: 'right' })
    await expect(files.locator('.file-menu .menu-item')).toHaveText(['Open', 'Open diff', 'Open in editor', 'Copy path', 'Copy relative path', 'Show in folder'])
    await p.keyboard.press('Escape')
    await expect(files.locator('.file-menu')).toHaveCount(0)
    // La pestaña del panel y las carpetas abiertas se recuerdan.
    await p.locator('.panel-tabs button', { hasText: 'Artifacts' }).click()
    await expect(p.locator('.artifact-list')).toBeVisible()
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await expect(row('main.tf')).toBeVisible()
  })
})

test.describe('Files panel: session changes', () => {
  test('outside git, new, edited and deleted files show with their color, label and time; Changes and Clear', async () => {
    ctx = await launch({ files: { 'notes.md': '# Notes\n', 'old.txt': 'bye\n' } })
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      // Capturas al 100 % y a 1600×900 (con el zoom por defecto la captura sale recortada).
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    mkdirSync(join(ctx.cwd, 'infra'))
    writeFileSync(join(ctx.cwd, 'infra', 'keep.tf'), 'x = 1\n')
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    const files = p.locator('aside.files')
    // La foto se toma al abrir el panel: todavía no hay cambios.
    await expect(files.locator('.files-summary')).toContainText('No changes since opened')
    const row = (name: string) => files.locator('.file-tree .file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) })

    writeFileSync(join(ctx.cwd, 'plan.md'), '# Plan\n')
    writeFileSync(join(ctx.cwd, 'notes.md'), '# Notes\n\nMore.\n')
    rmSync(join(ctx.cwd, 'old.txt'))
    // Una carpeta cerrada: lo de adentro se resume en la carpeta.
    writeFileSync(join(ctx.cwd, 'infra', 'new.tf'), 'y = 2\n')
    rmSync(join(ctx.cwd, 'infra', 'keep.tf'))

    await expect(row('plan.md')).toHaveClass(/c-created/, { timeout: 8000 })
    await expect(row('plan.md').locator('.chg-pill')).toHaveText('New')
    await expect(row('plan.md').locator('.chg-ago')).toHaveText('now')
    await expect(row('notes.md')).toHaveClass(/c-modified/)
    await expect(row('notes.md').locator('.chg-pill')).toHaveText('Edited')
    // Lo borrado sigue en el árbol, tachado.
    await expect(row('old.txt')).toHaveClass(/c-deleted/)
    await expect(row('old.txt').locator('.chg-pill')).toHaveText('Deleted')
    await expect(row('infra').locator('.chg-counts')).toHaveText('+1−1')
    await expect(files.locator('.files-summary')).toHaveText('2 new · 1 edited · 2 deleted')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-changes-tree.png') })
    // Dentro de la carpeta: el nuevo y el borrado.
    await row('infra').click()
    await expect(row('new.tf')).toHaveClass(/c-created/)
    await expect(row('keep.tf')).toHaveClass(/c-deleted/)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-changes-tree-open.png') })
    if (process.env.E2E_SHOTS) {
      // Unos segundos después, sin el destello: cómo queda.
      await p.waitForTimeout(4500)
      await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-changes-rest.png') })
    }

    // Solo los cambios, agrupados.
    await files.locator('.files-root-row button', { hasText: 'Activity' }).click()
    await expect(files.locator('.changes-head')).toHaveText(['New · 2', 'Edited · 1', 'Deleted · 2'])
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-changes-list.png') })
    await files.locator('.changes-list .file-row', { hasText: 'plan.md' }).click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText('plan.md')

    // Clear: todo visto; lo borrado deja de mostrarse.
    await files.locator('.files-root-row button', { hasText: 'Clear' }).click()
    await expect(files.locator('.files-summary')).toContainText('No changes since opened')
    await expect(row('old.txt')).toHaveCount(0)
    await expect(row('plan.md')).not.toHaveClass(/c-created/)
  })
})

test.describe('Files panel: what Claude is doing', () => {
  test('a file Claude reads opens its folders and shows Reading; files outside the session folder show too', async () => {
    ctx = await launch({ files: { 'README.md': '# Readme\n' } })
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    mkdirSync(join(ctx.cwd, 'infra', 'modules', 'eks'), { recursive: true })
    writeFileSync(join(ctx.cwd, 'infra', 'modules', 'eks', 'main.tf'), 'x = 1\n')
    const outside = join(dirname(ctx.cwd), 'acme-shared')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'notes.md'), '# Shared\n')
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    const files = p.locator('aside.files')
    const row = (name: string) => files.locator('.file-tree .file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) })
    await expect(row('infra')).toBeVisible()
    await expect(row('main.tf')).toHaveCount(0)

    await prompt(ctx, `read infra/modules/eks/main.tf ${join(outside, 'notes.md')}`)
    // Mientras lo lee: las carpetas se abren hasta el archivo, que se marca en vivo.
    await expect(row('main.tf')).toHaveClass(/live/, { timeout: 8000 })
    await expect(row('main.tf').locator('.act-live')).toHaveText('Reading')
    await expect(files.locator('.files-live-item').first()).toContainText('infra/modules/eks/main.tf')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-reading.png') })
    // Fuera de la carpeta de la sesión: su propio árbol, solo con lo que tocó.
    const out = files.locator('.files-outside')
    await expect(out.locator('.file-row', { hasText: 'notes.md' })).toBeVisible({ timeout: 8000 })
    await expect(out.locator('.changes-head')).toContainText('Outside')
    // Después: queda "Read", y en Activity aparece en "Read by Claude".
    await expect(row('main.tf').locator('.act-tag')).toHaveText('Read', { timeout: 8000 })
    if (process.env.E2E_SHOTS) {
      await p.waitForTimeout(3000)
      await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-read-after.png') })
    }
    await files.locator('.files-root-row button', { hasText: 'Activity' }).click()
    await expect(files.locator('.changes-head.k-read')).toHaveText('Read by Claude · 2')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'files-activity.png') })
  })
})

test.describe('Artifacts panel', () => {
  test('the search box finds documents by name or folder, word by word; Enter opens the first, Esc clears', async () => {
    const work = join(mkdtempSync(join(tmpdir(), 'betools-art-')), 'project')
    const files = ['docs/runbook.md', 'docs/platform/architecture.md', 'docs/platform/data-model.md', 'notes/weekly.md', 'src/server.ts', 'src/routes/health.ts']
    const at = '2026-12-10T10:00:00Z'
    for (const f of files) mkdirSync(join(work, f, '..'), { recursive: true })
    ctx = await launch({
      cwd: work,
      files: Object.fromEntries(files.map((f) => [f, `# ${f}\n`])),
      transcript: (id) => [
        { type: 'user', cwd: work, sessionId: id, timestamp: at, message: { role: 'user', content: 'Write the docs' } },
        ...files.flatMap((f, i) => [
          { type: 'assistant', cwd: work, sessionId: id, timestamp: at, message: { id: `m${i}`, role: 'assistant', content: [{ type: 'tool_use', id: `w${i}`, name: 'Write', input: { file_path: join(work, f), content: 'x' } }] } },
          { type: 'user', cwd: work, sessionId: id, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `w${i}`, content: 'ok' }] } }
        ])
      ]
    })
    const p = ctx.page
    const names = () => p.locator('.artifact .artifact-name')
    const search = p.getByLabel('Search documents')
    await expect(names()).toHaveCount(4)
    // By name.
    await search.fill('arch')
    await expect(names()).toHaveText(['architecture.md'])
    // By folder, and two words that have to be both there (any case).
    await search.fill('PLATFORM')
    await expect(names()).toHaveCount(2)
    await search.fill('platform model')
    await expect(names()).toHaveText(['data-model.md'])
    // Nothing matches: it says so and offers to clear.
    await search.fill('zzz')
    await expect(p.locator('.artifacts .empty-state')).toContainText('Nothing matches')
    await p.locator('.artifacts button', { hasText: 'Clear the search' }).click()
    await expect(names()).toHaveCount(4)
    // In All it searches every file.
    await p.locator('.artifacts .artifact-tabs button', { hasText: 'All' }).click()
    const all = p.getByLabel('Search files')
    await all.fill('health')
    await expect(names()).toHaveText(['health.ts'])
    // Esc clears; Enter opens the first that matches.
    await all.press('Escape')
    await expect(all).toHaveValue('')
    await p.locator('.artifacts .artifact-tabs button', { hasText: 'Documents' }).click()
    await p.getByLabel('Search documents').fill('runbook')
    await p.getByLabel('Search documents').press('Enter')
    await expect(p.locator('.tabbar .doc-tab', { hasText: 'runbook.md' })).toHaveClass(/on/)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'artifacts-search.png') })
  })

  test('rows keep their size on hover (actions float), say what Claude did, and group by day', async () => {
    ctx = await launch({ files: { 'README.md': '# Readme\n' } })
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    const row = p.locator('.artifact', { hasText: 'README.md' })
    await expect(row.locator('.chg-pill')).toHaveAttribute('title', 'Edited')
    await expect(p.locator('.artifact-group-label').first()).toHaveText(/Today|Yesterday|Earlier/)
    const before = await row.boundingBox()
    await row.hover()
    await expect(row.locator('.artifact-actions')).toHaveCSS('opacity', '1')
    const after = await row.boundingBox()
    expect(after!.height).toBe(before!.height)
    expect(after!.width).toBe(before!.width)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'artifacts-hover.png') })
    await p.locator('.artifacts .artifact-tabs button', { hasText: 'All' }).click()
    if (process.env.E2E_SHOTS) {
      await p.mouse.move(700, 600)
      await p.waitForTimeout(300)
      await p.screenshot({ path: join(process.env.E2E_SHOTS, 'artifacts-all.png') })
    }
  })
})

test.describe('Rendered scroll', () => {
  test('coming back from the CLI tab it stays at the end even if the content grows right after', async () => {
    ctx = await launch({ history: false })
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const at = Date.now()
    const lines = Array.from({ length: 40 }, (_, i) => ({
      type: i % 2 ? 'assistant' : 'user',
      sessionId: ctx.id,
      cwd: ctx.cwd,
      uuid: randomUUID(),
      timestamp: new Date(at + i * 1000).toISOString(),
      message: i % 2 ? { role: 'assistant', content: [{ type: 'text', text: `Reply ${i}\n\n${'Some long text. '.repeat(30)}` }] } : { role: 'user', content: `Question ${i}` }
    }))
    writeFileSync(join(dir, `${ctx.id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const p = ctx.page
    await expect(p.locator('.msg.assistant').last()).toContainText('Reply 39', { timeout: 5000 })
    const gap = () => p.locator('.conversation').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
    await expect.poll(gap).toBeLessThan(5)
    // Al volver, el Rendered baja al final; si algo crece antes de que llegue el evento de scroll de ese salto
    // (una vista previa, una imagen), el evento lo veía "lejos del final" y dejaba de seguirlo.
    await tab(p, 'CLI')
    await p.evaluate(
      () =>
        new Promise<void>((done) => {
          // Apenas aparece la conversación (ya montada y bajada al final), antes del siguiente cuadro, crece.
          const mo = new MutationObserver(() => {
            const inner = document.querySelector('.conversation-inner')
            if (!inner) return
            mo.disconnect()
            const grow = document.createElement('div')
            grow.style.height = '600px'
            inner.appendChild(grow)
            done()
          })
          mo.observe(document.body, { childList: true, subtree: true })
          ;[...document.querySelectorAll<HTMLElement>('.tabbar .tab')].find((b) => b.textContent === 'Rendered')!.click()
        })
    )
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))))
    await expect.poll(gap).toBeLessThan(5)
    // Subir a mano sigue soltando el final.
    await p.locator('.conversation').evaluate((el) => el.scrollBy(0, -400))
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await p.locator('.conversation-inner').evaluate((el) => el.appendChild(Object.assign(document.createElement('div'), { style: 'height:300px' })))
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await gap()).toBeGreaterThan(300)
    // Y al ir y volver de la CLI queda donde estaba, no arriba de todo. (Sin los bloques de prueba, que no
    // vuelven al montarse de nuevo.)
    await p.locator('.conversation').evaluate((el) => {
      el.querySelectorAll('.conversation-inner > div:not([class])').forEach((d) => d.remove())
      el.scrollTop = 1500
    })
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const top = await p.locator('.conversation').evaluate((el) => el.scrollTop)
    expect(top).toBe(1500)
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await expect.poll(() => p.locator('.conversation').evaluate((el) => el.scrollTop)).toBeGreaterThan(top - 5)
    expect(await p.locator('.conversation').evaluate((el) => el.scrollTop)).toBeLessThan(top + 5)
  })

  test('coming back from another tab you are at the message you were reading, with images above and new messages', async () => {
    ctx = await launch({ history: false })
    const dir = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${ctx.id}.jsonl`)
    const at = Date.now()
    const line = (i: number, type: string, content: unknown) =>
      JSON.stringify({ type, sessionId: ctx.id, cwd: ctx.cwd, uuid: randomUUID(), timestamp: new Date(at + i * 1000).toISOString(), message: { id: `m${i}`, role: type, content } }) + '\n'
    const reply = (i: number) => line(i, 'assistant', [{ type: 'text', text: `Reply ${i}. ${'Some long text. '.repeat(30)}` }])
    // More than a page of messages, then images (no height until they load), then what you read, close to the end.
    const names = Array.from({ length: 6 }, (_, i) => `shot-${i}.gif`)
    for (const n of names) writeFileSync(join(ctx.cwd, n), Buffer.from(GIF, 'base64'))
    let text = ''
    for (let i = 0; i < 230; i++) text += i % 2 ? reply(i) : line(i, 'user', `Question ${i}`)
    names.forEach((n, i) => {
      text += line(300 + i, 'assistant', [{ type: 'tool_use', id: `s${i}`, name: 'SendUserFile', input: { files: [n], status: 'normal' } }])
      text += line(300 + i, 'user', [{ type: 'tool_result', tool_use_id: `s${i}`, content: 'sent' }])
    })
    for (let i = 400; i < 408; i++) text += line(i, 'user', `Question ${i}`) + reply(i)
    writeFileSync(file, text)
    const p = ctx.page
    const conv = p.locator('.conversation')
    await expect(p.locator('.sent-file img')).toHaveCount(6, { timeout: 10000 })
    const gap = () => conv.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
    await expect.poll(gap).toBeLessThan(5)
    const frames = () => p.evaluate(() => new Promise((r) => setTimeout(r, 400)))
    // How far a message is from the top of the view.
    const place = (t: string) =>
      conv.evaluate((el, t) => {
        const m = [...el.querySelectorAll('.msg')].find((x) => x.textContent!.includes(t))
        return m ? Math.round(m.getBoundingClientRect().top - el.getBoundingClientRect().top) : null
      }, t)
    const read = async (t: string) => {
      await conv.evaluate((el, t) => {
        const m = [...el.querySelectorAll<HTMLElement>('.msg')].find((x) => x.textContent!.includes(t))!
        el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top + 20
      }, t)
      await frames()
      return (await place(t))!
    }
    const same = async (t: string, was: number) => {
      await frames()
      expect(Math.abs((await place(t))! - was)).toBeLessThan(4)
    }
    let was = await read('Reply 402.')
    expect(await gap()).toBeGreaterThan(60)
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await same('Reply 402.', was)
    // Again without scrolling in between, with new messages meanwhile: they push the oldest ones out of the page.
    await tab(p, 'CLI')
    let more = ''
    for (let i = 500; i < 520; i++) more += line(i, 'user', `Question ${i}`) + reply(i)
    writeFileSync(file, more, { flag: 'a' })
    await p.waitForTimeout(1500)
    await tab(p, 'Rendered')
    await expect(p.locator('.msg', { hasText: 'Reply 519.' })).toHaveCount(1)
    await same('Reply 402.', was)
    // Among the messages shown with "Show earlier messages".
    await p.locator('.earlier').click()
    await expect(p.locator('.earlier')).toHaveCount(0)
    was = await read('Reply 21.')
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await same('Reply 21.', was)
    // At the end it still follows the end.
    await conv.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await frames()
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await frames()
    expect(await gap()).toBeLessThan(5)
  })
})

test.describe('Memory', () => {
  const scopes = () => {
    try {
      execFileSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', '-p', 'OOMPolicy=continue', 'true'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  const groupOf = (pid: number) => readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').pop()!

  test('a command that runs out of memory is stopped alone: the session goes on, and says it', async () => {
    test.skip(!scopes(), 'needs a systemd user manager')
    ctx = await launch({ memoryLimitGb: 0.5 })
    const p = ctx.page
    await prompt(ctx, 'hog')
    await expect(p.locator('.memory-bar')).toContainText('was stopped for using too much memory (', { timeout: 20000 })
    await expect(p.locator('.memory-bar')).toContainText('It reached the memory limit per session')
    // The notice can come before the fake Claude logs how its command ended.
    await expect.poll(() => events(ctx).find((e) => e.ev === 'hog')?.signal).toBe('SIGKILL')
    await expect(p.locator('.msg.assistant').last()).toContainText('The command was killed')
    await prompt(ctx, 'hello')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'memory.png') })
    await p.locator('.memory-bar button').click()
    await expect(p.locator('.memory-bar')).toHaveCount(0)
    // Claude and the shell are out of the group of the app, each in its own.
    const app = groupOf(ctx.app.process().pid!)
    const claude = groupOf(events(ctx).find((e) => e.ev === 'start').pid)
    expect(claude).toMatch(/^betools-session-\w+\.scope$/)
    expect(claude).not.toBe(app)
    await p.locator('.tabbar .tab', { hasText: /^(Shell|Terminal)$/ }).click()
    const out = join(ctx.cwd, 'group')
    await expect(async () => {
      await p.keyboard.type(`cat /proc/self/cgroup > '${out}'\n`)
      await expect.poll(() => existsSync(out) && readFileSync(out, 'utf8').length > 0, { timeout: 2000 }).toBe(true)
    }).toPass({ timeout: 15000 })
    const shell = readFileSync(out, 'utf8').trim().split('/').pop()!
    expect(shell).toMatch(/^betools-session-\w+\.scope$/)
    expect(shell).not.toBe(claude)
  })

  test('the memory limit is set in Settings, and a wrong value is not saved', async () => {
    ctx = await launch({ memoryLimitGb: 12 })
    const p = ctx.page
    const saved = () => JSON.parse(readFileSync(join(ctx.home, '..', 'userdata', 'settings.json'), 'utf8')).memoryLimitGb
    await p.locator('header button', { hasText: 'Settings' }).click()
    const input = p.getByTestId('setting-memoryLimitGb')
    await expect(input).toHaveValue('12')
    await input.fill('8')
    await input.press('Enter')
    await expect.poll(saved).toBe(8)
    await input.fill('-3')
    await input.press('Enter')
    await expect(input).toHaveValue('8')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'memory-settings.png') })
    await input.fill('0')
    await input.press('Enter')
    await expect.poll(saved).toBe(0)
  })
})

// Behaviour captured from Claude Code 2.1.356.
test.describe('Cancelling messages', () => {
  const idle = (p: Page) => expect(p.locator('.session .dot').first()).toHaveClass(/idle/)
  const mine = (p: Page, t: string) => p.locator('.msg.user', { hasText: t })

  test('a message cancelled before any reply goes back to the box, leaves the conversation, and the session is idle', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'slow first\nsecond line')
    await expect(mine(p, 'slow first')).toBeVisible()
    await expect(p.locator('.activity')).toBeVisible()
    await composer(p).press('Escape')
    await expect(composer(p)).toHaveValue('slow first\nsecond line')
    await expect(mine(p, 'slow first')).toHaveCount(0)
    await expect(p.locator('.activity')).toHaveCount(0)
    await idle(p)
    // Nothing is left in Claude's prompt: the next message goes alone.
    await expect(p.locator('.cli-pending')).toHaveCount(0)
    await prompt(ctx, 'hello')
    await expect(p.locator('.msg.assistant').last()).toContainText('Echo: hello')
    await expect(mine(p, 'slow first')).toHaveCount(0)
  })

  test('the first message of a session, cancelled, does not come back after restarting the app', async () => {
    ctx = await launch()
    await prompt(ctx, 'slow first')
    await expect(ctx.page.locator('.activity')).toBeVisible()
    await composer(ctx.page).press('Escape')
    await expect(composer(ctx.page)).toHaveValue('slow first')
    await prompt(ctx, 'hello')
    await expect(ctx.page.locator('.msg.assistant').last()).toContainText('Echo: hello')
    ctx = await restartApp(ctx)
    await expect(mine(ctx.page, 'hello').first()).toBeVisible()
    await expect(mine(ctx.page, 'slow first')).toHaveCount(0)
  })

  test('a menu of Claude hides the "writing" line; a short paste shows open and a long one folded', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'ask')
    await expect(p.locator('.menu-panel')).toBeVisible()
    await expect(p.locator('.activity')).toHaveCount(0)
    await p.keyboard.press('Escape')
    await expect(p.locator('.menu-panel')).toHaveCount(0)
    const block = (n: number) => `<pasted_content id="p${n}">\n${Array.from({ length: n }, (_, i) => `row ${i}`).join('\n')}\n</pasted_content>`
    await prompt(ctx, block(5))
    await expect(p.locator('details.paste').last()).toHaveAttribute('open', '')
    await prompt(ctx, block(40))
    await expect(p.locator('details.paste')).toHaveCount(2)
    await expect(p.locator('details.paste').last()).not.toHaveAttribute('open', '')
  })

  test('what you were writing stays, after the cancelled message', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'slow first')
    await expect(p.locator('.activity')).toBeVisible()
    await composer(p).fill('a draft')
    await composer(p).press('Escape')
    await expect(composer(p)).toHaveValue('slow first\n\na draft')
  })

  test('Esc right after Enter also cancels', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'hello')
    await expect(p.locator('.msg.assistant').last()).toContainText('Echo: hello')
    for (const wait of [0, 300]) {
      await composer(p).fill('slow quick')
      await composer(p).press('Enter')
      await p.waitForTimeout(wait)
      await composer(p).press('Escape')
      await expect(composer(p)).toHaveValue('slow quick')
      await expect(mine(p, 'slow quick')).toHaveCount(0)
      await expect(p.locator('.session .dot').first()).not.toHaveClass(/working/)
      await composer(p).fill('')
    }
  })

  test('Esc with messages in the queue: Claude goes on with them, the session keeps working, and Esc stops it again', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'slow base')
    await expect(p.locator('.activity')).toBeVisible()
    // Until the transcript has the first one, it can show as queued too.
    await expect(mine(p, 'slow base')).toHaveCount(1)
    await composer(p).fill('slow queued')
    await composer(p).press('Enter')
    await expect(p.locator('.msg.queued')).toContainText('slow queued')
    // Claude's own hint in the prompt box is not text of yours.
    await p.waitForTimeout(1200)
    await expect(p.locator('.cli-pending')).toHaveCount(0)
    await tab(p, 'CLI')
    await tab(p, 'Rendered')
    await expect(composer(p)).toHaveValue('')
    await composer(p).press('Escape')
    await expect(p.locator('.msg.summary').last()).toContainText('Interrupted')
    await expect(p.locator('.msg.user').last()).toContainText('slow queued')
    await p.waitForTimeout(1000)
    await expect(p.locator('.session .dot').first()).toHaveClass(/working/)
    await composer(p).press('Escape')
    await expect(composer(p)).toHaveValue('slow queued')
    await idle(p)
  })

  test('a turn that ends with an API error does not stay working', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'fail')
    await expect(p.locator('.msg.assistant').last()).toContainText('API Error')
    await expect(p.locator('.activity')).toHaveCount(0)
    await expect(p.locator('.session .dot').first()).not.toHaveClass(/working/)
  })

  test('messages Claude Code would take as keys are sent whole', async () => {
    ctx = await launch()
    const p = ctx.page
    for (const t of ['?', 'ends with a backslash\\', 'tab\there', 'one\ntwo\nthree\nfour']) {
      await composer(p).fill(t)
      await composer(p).press('Enter')
      await expect.poll(() => events(ctx).filter((e) => e.ev === 'prompt').at(-1)?.text).toBe(t)
      await expect(p.locator('.session .dot').first()).not.toHaveClass(/working/)
    }
  })
})

test.describe('Send now (skip the queue)', () => {
  const typed = (c: Ctx) =>
    events(c)
      .filter((e) => e.ev === 'input')
      .map((e) => e.data as string)
      .join('')

  test('while Claude works, Ctrl+Enter and Send now send with the send-now chord instead of Enter', async () => {
    ctx = await launch({})
    const p = ctx.page
    await prompt(ctx, 'work')
    await expect(p.locator('.sidebar .session .status.working')).toBeVisible()
    await expect(p.locator('.composer-hint')).toContainText('send now')
    const before = typed(ctx).length
    await composer(p).fill('slow urgent fix')
    await composer(p).press('Control+Enter')
    await expect.poll(() => typed(ctx).slice(before)).toBe('slow urgent fix\x18\x13')
    await expect(composer(p)).toHaveValue('')
    // El botón hace lo mismo (Claude sigue con el mensaje anterior).
    await expect(p.locator('.msg.user').last()).toContainText('slow urgent fix')
    const mid = typed(ctx).length
    await composer(p).fill('another one')
    await p.locator('.composer button', { hasText: 'Send now' }).click()
    await expect.poll(() => typed(ctx).slice(mid)).toBe('another one\x18\x13')
  })

  test('the CLI tab: Ctrl+Enter sends the send-now chord and Shift+Enter a new line', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
    await tab(p, 'CLI')
    await expect(p.locator('.terminal-wrap:visible .xterm-screen')).toBeVisible()
    await p.locator('.terminal-wrap:visible .xterm-screen').click()
    const before = typed(ctx).length
    await p.keyboard.press('Shift+Enter')
    await p.keyboard.press('Control+Enter')
    await expect.poll(() => typed(ctx).slice(before)).toBe('\n\x18\x13')
  })
})

test.describe('Sign-in', () => {
  const starts = (c: Ctx) => events(c).filter((e) => e.ev === 'start').length
  const signIn = async (p: Page, code: string) => {
    await p.getByTestId('signin').click()
    await p.locator('.signin-code input').fill(code)
    await p.keyboard.press('Enter')
  }

  test('without a Claude session nothing starts until you sign in', async () => {
    ctx = await launch({ signedOut: true })
    const p = ctx.page
    await expect(p.locator('.signin h1')).toHaveText('Sign in to Claude')
    await expect(p.getByTestId('signin')).toBeFocused()
    await p.waitForTimeout(500)
    await expect(p.locator('.app')).toHaveCount(0)
    expect(starts(ctx)).toBe(0)
    // A rejected code says why and lets you try again.
    await signIn(p, 'bad')
    await expect(p.locator('.signin-error')).toContainText("wasn't accepted")
    await signIn(p, 'good-code')
    await expect(p.locator('.tabbar')).toBeVisible()
    await expect(p.locator('.signin')).toHaveCount(0)
    await expect.poll(() => starts(ctx)).toBe(1)
  })

  test('losing the Claude session covers the app and keeps the sessions open', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => starts(ctx)).toBe(1)
    writeFileSync(join(ctx.home, '.fake-signed-out'), '')
    writeFileSync(join(ctx.home, '.claude', '.credentials.json'), '{}')
    await expect(p.locator('.signin h1')).toHaveText('Your Claude session ended')
    // Esc does not close it, and nothing behind it can be used.
    await p.keyboard.press('Escape')
    await expect(p.locator('.signin')).toBeVisible()
    expect(await p.locator('.app').evaluate((el) => !!el.closest('[inert]'))).toBe(true)
    await signIn(p, 'good-code')
    await expect(p.locator('.signin')).toHaveCount(0)
    expect(starts(ctx)).toBe(1)
  })
})

test.describe('/clear', () => {
  test('Rendered follows the new Claude session after /clear, and a restart resumes that one', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'work')
    await expect(p.locator('.msg.assistant').last()).toContainText('All 42 tests pass.', { timeout: 15_000 })
    await prompt(ctx, '/clear')
    await expect.poll(() => events(ctx).find((e) => e.ev === 'cleared')).toBeTruthy()
    const newId = (events(ctx).find((e) => e.ev === 'cleared') as { sessionId: string }).sessionId
    // The old conversation goes away and the new one shows up.
    await expect(p.locator('.msg.assistant', { hasText: 'All 42 tests pass.' })).toHaveCount(0)
    await expect(p.locator('.msg.user', { hasText: 'work' })).toHaveCount(0)
    await prompt(ctx, 'update')
    await expect(p.locator('.msg.user', { hasText: 'update' })).toBeVisible()
    await expect(p.locator('.msg.assistant').last()).toContainText('All 42 tests pass.', { timeout: 15_000 })
    // A restart resumes the session after /clear, not the one before.
    const n = events(ctx).filter((e) => e.ev === 'start').length
    await p.locator('.update-bar button', { hasText: /^Restart/ }).click()
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'start').length, { timeout: 15_000 }).toBe(n + 1)
    const last = events(ctx).filter((e) => e.ev === 'start').at(-1) as { args: string[] }
    expect(last.args).toEqual(expect.arrayContaining(['--resume', newId]))
    await expect(p.locator('.msg.user', { hasText: 'update' })).toBeVisible()
    await expect(p.locator('.msg.user', { hasText: 'work' })).toHaveCount(0)
  })
})

test.describe('Update notice of Claude Code', () => {
  test('is a strip with its own button, not live progress, and restarts when Claude finishes', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'update')
    await expect(p.locator('.update-bar')).toContainText('Claude Code was updated')
    await expect(p.locator('.live-task').first()).toContainText('Read the code')
    await expect(p.locator('.live-pane')).not.toContainText(/medium|Update installed/)
    const n = events(ctx).filter((e) => e.ev === 'start').length
    await p.locator('.update-bar button', { hasText: 'Restart when done' }).click()
    await expect(p.locator('.update-bar')).toHaveCount(0)
    // It waits for the turn to end.
    expect(events(ctx).filter((e) => e.ev === 'start').length).toBe(n)
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'start').length, { timeout: 15_000 }).toBe(n + 1)
  })

  test('Later hides it for that session', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, 'update')
    await p.locator('.update-bar button', { hasText: 'Later' }).click()
    await expect(p.locator('.activity')).toHaveCount(0, { timeout: 15_000 })
    await expect(p.locator('.update-bar')).toHaveCount(0)
  })
})

test('a question stays open with the cursor on its last option', async () => {
  ctx = await launch()
  const p = ctx.page
  await prompt(ctx, 'question')
  await expect(p.locator('.menu-option')).toHaveCount(4)
  for (let i = 0; i < 3; i++) await p.locator('.menu-keys .key[title="Down"]').click()
  await expect(p.locator('.menu-option.on')).toContainText('Chat about this')
  await expect(p.locator('.cli-pending')).toHaveCount(0)
})

test('menus open in place: Commands at any chat zoom, Zoom over the panel resizer', async () => {
  ctx = await launch()
  const p = ctx.page
  for (const zoom of ['0.75', '1', '1.5']) {
    await p.evaluate((z) => localStorage.setItem('zoomChat', z), zoom)
    await p.reload()
    await p.locator('.composer-tools .kebab > button').click()
    const [b, m] = await p.evaluate(() =>
      ['.composer-tools .kebab > button', '.composer-tools .kebab .menu'].map((q) => document.querySelector(q)!.getBoundingClientRect().toJSON())
    )
    expect(b.top - m.bottom, `gap at ${zoom}`).toBeGreaterThanOrEqual(0)
    expect(b.top - m.bottom, `gap at ${zoom}`).toBeLessThan(5)
    expect(Math.abs(b.right - m.right), `right edge at ${zoom}`).toBeLessThan(2)
    await p.keyboard.press('Escape')
  }
  await p.locator('.page-actions .kebab > button').first().click()
  const covered = await p.locator('.zoom-menu').evaluate((menu) => {
    const r = menu.getBoundingClientRect()
    const lines = [...document.querySelectorAll('.resizer')].map((l) => l.getBoundingClientRect()).filter((l) => l.left > r.left && l.right < r.right)
    return lines.map((l) => menu.parentElement!.contains(document.elementFromPoint(l.left + l.width / 2, r.top + r.height / 2)))
  })
  expect(covered).not.toContain(false)
})

test.describe('Keyboard and narrow columns', () => {
  test('dialogs take the focus, keep it with Tab and give it back', async () => {
    ctx = await launch({ sidebar: true })
    const p = ctx.page
    const inside = () => p.evaluate(() => !!document.activeElement?.closest('.modal'))
    const opener = () => p.evaluate(() => document.activeElement?.textContent?.trim() ?? '')
    const cases: [string, () => Promise<void>][] = [
      ['Settings', () => p.getByTestId('open-settings').click()],
      ['New folder', () => p.locator('.page-actions button', { hasText: 'New folder' }).click()],
      ['Import session', () => p.locator('.page-actions button', { hasText: 'Import session' }).click()],
      ['New session', () => p.locator('.sidebar button', { hasText: 'New session' }).first().click()],
      ['Variables', () => p.getByTestId('tools-variables').click()],
      [
        'Commands',
        async () => {
          await p.locator('.composer-tools .kebab > button').click()
          await p.locator('.menu-item', { hasText: 'Edit commands' }).click()
        }
      ]
    ]
    for (const [name, open] of cases) {
      await open()
      await expect(p.locator('.modal[role="dialog"]')).toBeVisible()
      for (let i = 0; i < 20; i++) {
        expect(await inside(), `${name}, Tab ${i}`).toBe(true)
        await p.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab')
      }
      await p.keyboard.press('Escape')
      await expect(p.locator('.modal')).toHaveCount(0)
      await expect.poll(opener, { message: name }).toContain(name)
    }
  })

  test('the sessions and the files are walked with the arrows', async () => {
    ctx = await launch({ sidebar: true })
    const p = ctx.page
    const at = () => p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? '')
    await p.locator('.session.selected').focus()
    await p.keyboard.press('ArrowDown')
    expect(await at()).toContain('two')
    await p.keyboard.press('Enter')
    await expect(p.locator('.session.selected .summary')).toHaveText('two')
    await p.locator('.session.selected').focus()
    await p.keyboard.press('ArrowLeft')
    expect(await at()).toBe('Acme, 3 sessions')
    await p.keyboard.press('ArrowLeft')
    await expect(p.locator('.session .summary')).toHaveText(['other'])
    await p.keyboard.press('ArrowRight')
    await expect(p.locator('.session')).toHaveCount(4)
    await p.locator('.session').first().click()
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await p.locator('.file-tree [role="treeitem"][tabindex="0"]').first().focus()
    const before = await p.locator('.file-row').count()
    await p.keyboard.press('End')
    await p.keyboard.press('Home')
    expect(await p.evaluate(() => document.activeElement?.classList.contains('file-row'))).toBe(true)
    expect(await p.locator('.file-row').count()).toBe(before)
  })

  test('the message box and the status bar fit in a narrow window', async () => {
    ctx = await launch()
    const p = ctx.page
    for (const width of [1500, 1000, 800]) {
      await ctx.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: w, height: 800 }), width)
      await p.waitForTimeout(300)
      const r = await p.evaluate(() => {
        const box = (q: string) => document.querySelector(q)!.getBoundingClientRect()
        const c = box('.composer')
        const send = box('.composer-actions .primary')
        const bar = box('.statusbar')
        const parts = [...document.querySelectorAll('.statusbar > *')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0)
        return { sendIn: send.right <= c.right && send.left >= c.left, actions: box('.composer-actions').height, overlap: parts.some((b, i) => i > 0 && b.left < parts[i - 1].right), cut: parts.some((b) => b.right > bar.right + 1) }
      })
      expect(r, `${width}px`).toMatchObject({ sendIn: true, overlap: false, cut: false })
      // In the narrowest one the buttons take two lines.
      expect(r.actions, `${width}px`).toBeLessThan(width > 800 ? 60 : 110)
    }
  })
})

test.describe('Git tab', () => {
  test('shows the PRs, commits and changes of the session and opens them in the browser', async () => {
    const root = mkdtempSync(join(tmpdir(), 'betools-git-'))
    const work = join(root, 'api-gateway')
    const bare = join(root, 'api.git')
    const bin = join(root, 'bin')
    mkdirSync(work)
    mkdirSync(bin)
    const git = (cwd: string, ...a: string[]) =>
      execFileSync('git', ['-c', 'user.email=me@acme.example', '-c', 'user.name=Me', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe' })
    const commit = (file: string, msg: string) => {
      writeFileSync(join(work, file), 'one\ntwo\n')
      git(work, 'add', '-A')
      git(work, 'commit', '-qm', msg)
    }
    git(root, 'init', '-q', '--bare', '-b', 'main', bare)
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'remote', 'add', 'origin', bare)
    commit('server.ts', 'First')
    git(work, 'push', '-qu', 'origin', 'main')
    git(work, 'switch', '-qc', 'feat/healthz')
    commit('health.ts', 'Add the route')
    git(work, 'push', '-qu', 'origin', 'feat/healthz')
    git(work, 'remote', 'set-url', 'origin', 'git@github.com:acme/api-gateway.git')
    commit('health.test.ts', 'Add the tests')
    writeFileSync(join(work, 'server.ts'), 'one\nchanged\n')
    // gh falso: conoce el PR 142 y nada más.
    const pull = 'https://github.com/acme/api-gateway/pull/142'
    const pr = JSON.stringify({ number: 142, url: pull, title: 'Health check', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [{ conclusion: 'FAILURE' }] })
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in\n"pr list"*) echo '[${pr}]';;\n"pr view ${pull}"*) echo '${pr}';;\n*) exit 1;;\nesac\n`, { mode: 0o755 })
    // Sin sesión en los otros: no se usan los reales de esta máquina.
    for (const c of ['az', 'glab']) writeFileSync(join(bin, c), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const azure = 'https://dev.azure.com/acme/Core/_git/infra/pullrequest/57'
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      ctx = await launch({
        cwd: work,
        transcript: (id) => [
          { type: 'pr-link', sessionId: id, prNumber: 57, prUrl: azure, prRepository: 'Core/infra', timestamp: '2026-12-10T10:00:00Z' },
          { type: 'user', cwd: work, timestamp: '2026-12-10T10:00:00Z', message: { role: 'user', content: 'Add a health check' } }
        ]
      })
    } finally {
      process.env.PATH = path
    }
    const p = ctx.page
    await ctx.app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { opened: string[] }
      g.opened = []
      shell.openExternal = async (u: string) => void g.opened.push(u)
    })
    const opened = () => ctx.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
    await p.locator('.panel-tabs button', { hasText: 'Git' }).click()
    // El PR de la rama lo encuentra gh; el de Azure sale de la conversación, sin estado.
    await expect(p.locator('.git-pr')).toHaveCount(2)
    await expect(p.locator('.git-pr', { hasText: 'Health check' })).toContainText(/Open\s*Checks fail/)
    await expect(p.locator('.git-pr', { hasText: '#57' }).locator('.git-title')).toHaveText('Pull request #57')
    await expect(p.locator('.git-pr', { hasText: '#57' }).locator('.git-tags')).toHaveCount(0)
    await expect(p.locator('.git-branch')).toContainText('feat/healthz → main')
    await expect(p.locator('.git-note')).toHaveText('1 commit not pushed, as of the last fetch')
    await expect(p.locator('.git-row', { hasText: 'Add the tests' })).toBeDisabled()
    await p.locator('.git-pr', { hasText: '#57' }).click()
    await p.locator('.git-row', { hasText: 'Add the route' }).click()
    await p.locator('.git-repo-head button').click()
    await expect.poll(opened).toEqual([
      azure,
      expect.stringMatching(/^https:\/\/github\.com\/acme\/api-gateway\/commit\/[0-9a-f]{40}$/),
      'https://github.com/acme/api-gateway/compare/main...feat/healthz'
    ])
    await p.locator('.git-file', { hasText: 'server.ts' }).click()
    await expect(p.locator('.code-diffbar')).toBeVisible({ timeout: 15_000 })
    rmSync(root, { recursive: true, force: true })
  })
})

test('the Git tab notices commits made elsewhere, and a slow reading does not replace a newer one', async () => {
  const work = mkdtempSync(join(tmpdir(), 'betools-git-'))
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=me@acme.example', '-c', 'user.name=Me', '-c', 'commit.gpgsign=false', ...a], { cwd: work, stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'me@acme.example')
  ctx = await launch({ cwd: work })
  const p = ctx.page
  await p.locator('.panel-tabs button', { hasText: 'Git' }).click()
  await expect(p.locator('.git-repo')).toBeVisible()
  await p.waitForTimeout(1200)
  // Como desde la pestaña Terminal: sin ningún mensaje en la conversación ni cambio de foco.
  git('commit', '-q', '--allow-empty', '-m', 'Made in the terminal')
  await expect(p.locator('.git-row', { hasText: 'Made in the terminal' })).toBeVisible({ timeout: 5000 })
  // La primera lectura tarda y trae datos viejos; la segunda llega antes.
  await ctx.app.evaluate(({ ipcMain }) => {
    let n = 0
    const repo = (branch: string) => ({ root: '/acme/api', branch, base: '', web: null, branchUrl: null, compareUrl: null, unpushedSure: true, add: 0, del: 0, commits: [], files: [] })
    ipcMain.removeHandler('git:repos')
    ipcMain.handle('git:repos', async () => {
      const first = ++n === 1
      await new Promise((r) => setTimeout(r, first ? 1500 : 50))
      return [repo(first ? 'old' : 'new')]
    })
  })
  const refresh = p.locator('.git-panel button[title="Refresh"]')
  await refresh.click()
  await refresh.click()
  await expect(p.locator('.git-branch')).toContainText('new')
  await p.waitForTimeout(1800)
  await expect(p.locator('.git-branch')).toContainText('new')
  rmSync(work, { recursive: true, force: true })
})

test('sessions and folders are reordered by dragging, and the order is kept', async () => {
  ctx = await launch({ sidebar: true })
  let p = ctx.page
  const names = () => p.locator('.session .summary').allInnerTexts()
  const folders = () => p.locator('.group-name').allTextContents()
  expect(await names()).toEqual(['one', 'two', 'three', 'other'])
  await p.locator('.session').nth(2).dragTo(p.locator('.session').nth(0), { targetPosition: { x: 60, y: 4 } })
  expect(await names()).toEqual(['three', 'one', 'two', 'other'])
  // Not to another folder: that is done from the menu of the session.
  await p.locator('.session').nth(0).dragTo(p.locator('.session').nth(3))
  expect(await names()).toEqual(['three', 'one', 'two', 'other'])
  await p.locator('.group-header').nth(1).dragTo(p.locator('.group-header').nth(0), { targetPosition: { x: 60, y: 2 } })
  expect(await folders()).toEqual(['Initech', 'Acme'])
  // Con el teclado, la sesión elegida ("one").
  await p.keyboard.press('Alt+Shift+ArrowUp')
  await expect.poll(names).toEqual(['other', 'one', 'three', 'two'])
  ctx = await restartApp(ctx)
  p = ctx.page
  expect(await folders()).toEqual(['Initech', 'Acme'])
  expect(await names()).toEqual(['other', 'one', 'three', 'two'])
})

test('a new session stays in the folder it was created from, and the session menu moves it to another, also after a restart', async () => {
  ctx = await launch({ sidebar: true })
  let p = ctx.page
  const inFolder = (name: string) => p.locator('.group', { has: p.locator('.group-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.session .summary')
  await expect(inFolder('Initech')).toHaveText(['other'])
  // Created from Initech, with a directory that is inside Acme's path.
  await p.locator('.group-header', { hasText: 'Initech' }).hover()
  await p.locator('button[title="New session in Initech"]').click()
  await p.locator('.modal input').nth(0).fill('nested one')
  await p.locator('.modal input').nth(1).fill(ctx.cwd)
  await p.locator('.modal button', { hasText: 'Create' }).click()
  await expect(inFolder('Initech')).toHaveText(['other', 'nested one'])
  const row = p.locator('.session', { hasText: 'nested one' })
  await row.hover()
  await row.locator('.session-menu .kebab > button').click()
  // Its own folder is not offered.
  await expect(p.locator('.menu .menu-item')).toHaveText(['Acme'])
  await p.locator('.menu .menu-item', { hasText: 'Acme' }).click()
  await expect(inFolder('Initech')).toHaveText(['other'])
  await expect(inFolder('Acme')).toContainText(['nested one'])
  // And one that goes by its path.
  const two = p.locator('.session', { hasText: 'two' })
  await two.hover()
  await two.locator('.session-menu .kebab > button').click()
  await p.locator('.menu .menu-item', { hasText: 'Initech' }).click()
  await expect(inFolder('Initech')).toContainText(['two'])
  ctx = await restartApp(ctx)
  p = ctx.page
  await expect(inFolder('Initech')).toContainText(['two'])
  await expect(inFolder('Acme')).toContainText(['nested one'])
})

test('very long names are cut and stay inside the sidebar and the header', async () => {
  const long = 'averyveryverylongnamewithoutspaces'.repeat(8)
  ctx = await launch({ sidebar: true, sessionName: long })
  await ctx.app.close()
  const store = join(ctx.home, '..', 'userdata', 'sessions.json')
  const st = JSON.parse(readFileSync(store, 'utf8'))
  st.folders[0].name = long
  st.sessions.find((s: { id: string }) => s.id === ctx.id).name = `${long} ${long}`
  writeFileSync(store, JSON.stringify(st))
  ctx = await start({ ...ctx, ud: join(ctx.home, '..', 'userdata') })
  const p = ctx.page
  await expect(p.locator('.session .summary').first()).toContainText('averyvery')
  await p.locator('.group-header').first().hover()
  const out = await p.evaluate(() => {
    const bar = document.querySelector('.sidebar')!.getBoundingClientRect()
    return [...document.querySelectorAll('.sidebar .group-header, .sidebar .folder-actions button, .sidebar .session, .sidebar .session button, .sidebar .summary')]
      .filter((el) => el.getBoundingClientRect().right > bar.right + 1)
      .map((el) => el.className)
  })
  expect(out).toEqual([])
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  // The title in two lines at most, not a dozen.
  expect((await p.locator('.session').first().boundingBox())!.height).toBeLessThan(110)
  await expect(p.locator('.group-header').first()).toHaveAttribute('title', new RegExp(long))
})

test.describe('Saved commands', () => {
  const store = (c: Ctx) => JSON.parse(readFileSync(join(c.home, '..', 'userdata', 'sessions.json'), 'utf8'))

  test('the menu offers folder and global commands and runs them in the Terminal tab', async () => {
    ctx = await launch({
      folderCommands: [{ id: 'c1', name: 'Folder hello', command: 'echo e2e-folder-ran' }],
      globalCommands: [{ id: 'g1', name: 'Global hello', command: 'echo e2e-global-ran' }]
    })
    const p = ctx.page
    await p.locator('.composer-tools .kebab button', { hasText: 'Commands' }).click()
    await expect(p.locator('.menu .menu-heading')).toHaveText(['Client', 'Global'])
    // Al pie de la ventana el menú se abre hacia arriba: abajo lo puede tapar la barra de tareas.
    const btnBox = await p.locator('.composer-tools .kebab > button').boundingBox()
    const menuBox = await p.locator('.composer-tools .kebab .menu').boundingBox()
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(btnBox!.y)
    // El atajo Ctrl+1…9 ya no se muestra al lado de cada sesión.
    await expect(p.locator('.sidebar .shortcut')).toHaveCount(0)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'commands-menu.png') })
    await p.locator('.menu-item', { hasText: 'Global hello' }).click()
    await expect(p.locator('.tabbar .tab.on')).toHaveText('Terminal')
    await expect(p.locator('.terminal-wrap:visible .xterm-rows')).toContainText('e2e-global-ran', { timeout: 15_000 })
  })

  test('commands move between the folder and global and are saved together', async () => {
    ctx = await launch({ folderCommands: [{ id: 'c1', name: 'Login', command: 'aws sso login' }] })
    const p = ctx.page
    await p.locator('.composer-tools .kebab button', { hasText: 'Commands' }).click()
    await p.locator('.menu-item', { hasText: 'Edit commands…' }).click()
    const sections = p.locator('.modal .cmd-section')
    await expect(sections.locator('h3')).toHaveText([/^Client/, /^Global/])
    await sections.nth(0).locator('li', { has: p.locator('input[value="Login"]') }).locator('select').selectOption({ label: 'Global' })
    await expect(sections.nth(1).locator('input[value="Login"]')).toHaveCount(1)
    await expect(sections.nth(0).locator('.empty-state')).toBeVisible()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'commands-dialog.png') })
    await sections.nth(1).locator('.cmd-add').click()
    await sections.nth(1).locator('li').last().locator('input').first().fill('Who')
    await sections.nth(1).locator('li').last().locator('input.mono').fill('whoami')
    await p.locator('.modal button.primary', { hasText: 'Save' }).click()
    await expect(p.locator('.modal')).toHaveCount(0)
    const st = store(ctx)
    expect(st.folders[0].commands).toEqual([])
    expect(st.commands.map((c: { name: string; command: string }) => [c.name, c.command])).toEqual([
      ['Login', 'aws sso login'],
      ['Who', 'whoami']
    ])
  })
})

test.describe('Find (Ctrl+F)', () => {
  const bar = (p: Page) => p.locator('.find-bar')
  const count = (p: Page) => p.locator('.find-count')
  const highlights = (p: Page) =>
    p.evaluate(() => {
      const reg = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights
      return { all: reg.get('find-match')?.size ?? 0, current: reg.get('find-current')?.toString() ? reg.get('find-current')!.size : 0 }
    })

  test('Rendered: finds in the conversation (not in tool calls), Enter moves, Esc closes without reaching Claude; not on the CLI tab', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect(p.locator('.msg.assistant')).toContainText('SELECT 1')
    await p.keyboard.press('Control+f')
    await expect(bar(p).locator('input')).toBeFocused()
    await p.keyboard.type('select')
    await expect(count(p)).toHaveText('1/2')
    expect(await highlights(p)).toEqual({ all: 2, current: 1 })
    await p.keyboard.press('Enter')
    await expect(count(p)).toHaveText('2/2')
    await p.keyboard.press('Shift+Enter')
    await expect(count(p)).toHaveText('1/2')
    await bar(p).locator('input').fill('no-such-text')
    await expect(count(p)).toHaveText('No results')
    // Las herramientas de Claude (comandos y resultados) no se buscan, aunque estén desplegadas.
    await p.locator('.msg.tools summary').first().click()
    await expect(p.locator('.msg.tools').first()).toContainText('nope.txt')
    await bar(p).locator('input').fill('nope.txt')
    await expect(count(p)).toHaveText('No results')
    await bar(p).locator('input').fill('ls -la')
    await expect(count(p)).toHaveText('No results')
    // Ni Enter ni Esc del buscador llegan a Claude.
    await p.keyboard.press('Escape')
    await expect(bar(p)).toHaveCount(0)
    expect(await highlights(p)).toEqual({ all: 0, current: 0 })
    expect(events(ctx).filter((e) => e.ev === 'input' && /\x1b|\r/.test(String(e.data)))).toEqual([])
    // En la pestaña CLI, Ctrl+F es de la terminal.
    await tab(p, 'CLI')
    await p.keyboard.press('Control+f')
    await expect(bar(p)).toHaveCount(0)
  })

  test('Markdown: finds in the view, in Visual editing and in the Source editor', async () => {
    ctx = await launch({ files: { 'README.md': '# Notas\n\nuno **dos** tres\n\n- dos\n- cuatro\n' } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    await expect(p.locator('.doc h1')).toHaveText('Notas')
    await p.keyboard.press('Control+f')
    await p.keyboard.type('dos')
    await expect(count(p)).toHaveText('1/2')
    expect((await highlights(p)).all).toBe(2)

    // Editando en Visual: la barra sigue abierta (se vuelve a buscar en el editor).
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await expect(p.locator('.rich-md')).toBeVisible()
    await p.keyboard.press('Control+f')
    await expect(bar(p).locator('input')).toHaveValue('dos')
    await expect(count(p)).toHaveText('1/2')

    // Source: las coincidencias se recorren en el texto fuente (pintadas detrás) y se marcan en la vista previa.
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    await p.keyboard.press('Control+f')
    await p.locator('.find-bar input').fill('dos')
    await expect(count(p)).toHaveText('1/2')
    await expect(p.locator('.doc-editor-mirror mark')).toHaveCount(2)
    await expect(p.locator('.doc-editor-mirror mark.cur')).toHaveText('dos')
    expect((await highlights(p)).all).toBe(2)
    await p.keyboard.press('Enter')
    await expect(count(p)).toHaveText('2/2')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'find-source.png') })
    // Esc deja seleccionada la coincidencia en el editor, para seguir editando ahí.
    await p.keyboard.press('Escape')
    await expect(bar(p)).toHaveCount(0)
    await expect(p.locator('.doc-editor-mirror mark')).toHaveCount(0)
    const sel = await p.locator('textarea.doc-editor').evaluate((el: HTMLTextAreaElement) => [document.activeElement === el, el.value.slice(el.selectionStart, el.selectionEnd), el.selectionStart])
    expect(sel).toEqual([true, 'dos', '# Notas\n\nuno **dos** tres\n\n- '.length])
  })
})

test.describe('copy in the terminal', () => {
  // Portapapeles en memoria dentro de la app de prueba: las pruebas nunca tocan el portapapeles real del sistema
  // (el de la persona que las corre). Reemplaza los canales clipboard:read/write del proceso principal.
  const fakeClipboard = (c: Ctx, initial: string) =>
    c.app.evaluate(({ ipcMain }, text) => {
      const g = globalThis as { __clip?: string }
      g.__clip = text
      ipcMain.removeHandler('clipboard:read')
      ipcMain.removeHandler('clipboard:write')
      ipcMain.handle('clipboard:read', () => g.__clip ?? '')
      ipcMain.handle('clipboard:write', (_e, t: string) => {
        g.__clip = t
      })
    }, initial)
  const clipboard = (c: Ctx) => c.app.evaluate(() => (globalThis as { __clip?: string }).__clip)

  test('OSC 52 from Claude Code reaches the clipboard', async () => {
    ctx = await launch()
    await fakeClipboard(ctx, 'before')
    await prompt(ctx, 'copy')
    await expect.poll(() => clipboard(ctx)).toBe('copied from fake claude ✓')
  })

  test('Ctrl+Shift+C copies the selection; Ctrl+C always goes to the process', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
    await tab(p, 'CLI')
    const screen = p.locator('.terminal-wrap:visible .xterm-screen')
    await expect(screen).toBeVisible()
    await fakeClipboard(ctx, 'before')
    // Selección con el mouse sobre la primera línea ("● Fake Claude ready.").
    const box = (await screen.boundingBox())!
    await p.mouse.move(box.x + 2, box.y + 6)
    await p.mouse.down()
    await p.mouse.move(box.x + 160, box.y + 6, { steps: 8 })
    await p.mouse.up()
    await p.keyboard.press('Control+Shift+C')
    await expect.poll(() => clipboard(ctx)).toContain('Fake Claude')
    await fakeClipboard(ctx, 'unchanged')
    await p.keyboard.press('Control+C')
    await expect.poll(() => events(ctx).some((e) => e.ev === 'ctrl-c')).toBe(true)
    expect(await clipboard(ctx)).toBe('unchanged')
  })

  test('Ctrl+Shift+V pastes once (the browser paste does not run as well)', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
    await tab(p, 'CLI')
    await expect(p.locator('.terminal-wrap:visible .xterm-screen')).toBeVisible()
    await fakeClipboard(ctx, 'pasted-once')
    // Si el atajo no se cancela, Chromium dispara además su "pegar como texto" y xterm pega otra vez.
    await p.evaluate(() => {
      const w = window as { __shiftV?: boolean[] }
      w.__shiftV = []
      window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') w.__shiftV!.push(e.defaultPrevented)
      })
    })
    await p.keyboard.press('Control+Shift+V')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'input' && String(e.data).includes('pasted-once')).length).toBe(1)
    expect(await p.evaluate(() => (window as { __shiftV?: boolean[] }).__shiftV)).toEqual([true])
  })
})

test.describe('Rendered: command panels (/config, /usage…)', () => {
  test('shows the panel and moves, toggles, switches tabs, searches and closes from Rendered', async () => {
    ctx = await launch()
    const p = ctx.page
    await prompt(ctx, '/config')
    const panel = p.locator('.tui-panel')
    await expect(panel).toBeVisible()
    // Interfaz: buscador, ajustes con su estado y pestañas, en lugar del texto de la terminal.
    await expect(panel.locator('.pui-item', { hasText: 'Auto-compact' })).toHaveClass(/on/)
    await expect(panel.locator('.pui-search')).toContainText('Search settings')
    await expect(panel.locator('.pui-item', { hasText: 'Verbose output' }).locator('.pui-toggle')).toHaveText('Off')
    // Sin la conversación de arriba.
    await expect(panel).not.toContainText('Fake Claude ready')
    await expect(composer(p)).toBeFocused()

    // Clic en una fila: el cursor va ahí, salteando la línea que no se puede elegir.
    await panel.locator('.pui-item', { hasText: 'Verbose output' }).click()
    await expect(panel.locator('.pui-item.on')).toContainText('Verbose output')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'panel').at(-1)?.cursor).toBe('Verbose output')

    // Atajo de la línea de ayuda ("Space to toggle").
    await panel.locator('.menu-keys .key', { hasText: 'toggle' }).click()
    await expect.poll(() => events(ctx).find((e) => e.ev === 'panel' && e.action === 'toggle')).toMatchObject({ item: 'Verbose output', on: true })

    // Doble clic: mueve y confirma (Enter).
    const enters = () => events(ctx).filter((e) => e.ev === 'input' && e.data === '\r').length
    const before = enters()
    await panel.locator('.pui-item', { hasText: 'Show tips' }).dblclick()
    await expect(panel.locator('.pui-item.on')).toContainText('Show tips')
    await expect.poll(enters).toBe(before + 1)

    // El teclado va al panel: el buscador recibe lo escrito.
    await composer(p).focus()
    await p.keyboard.type('verb')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'panel').at(-1)?.search).toBe('verb')
    await expect(composer(p)).toHaveValue('')

    // Clic en una pestaña.
    await panel.locator('.pui-tabs button', { hasText: 'Usage' }).click()
    await expect(panel).toContainText('Usage tab')
    await expect(panel.locator('.pui-tabs button.on')).toHaveText('Usage')

    // Vista de terminal, como la dibuja Claude Code (se recuerda).
    await panel.locator('button', { hasText: 'Terminal view' }).click()
    await expect(panel.locator('.tui-row', { hasText: 'Usage tab' })).toBeVisible()
    await panel.locator('button', { hasText: 'Interface view' }).click()
    await expect(panel.locator('.pui')).toBeVisible()

    // Esc cierra el panel y vuelve la caja normal.
    await p.keyboard.press('Escape')
    await expect.poll(() => events(ctx).find((e) => e.ev === 'panel' && e.action === 'close')?.items).toMatchObject({ 'Verbose output': true })
    await expect(panel).toHaveCount(0)
  })

  test('Shift+Tab and the mode in the footer cycle the permission mode', async () => {
    ctx = await launch()
    const p = ctx.page
    await expect.poll(() => events(ctx).some((e) => e.ev === 'hook' && e.event === 'SessionStart')).toBe(true)
    await composer(p).focus()
    await p.keyboard.press('Shift+Tab')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'input' && e.data === '\x1b[Z').length).toBe(1)
    await p.locator('.cli-footer .cli-mode').click()
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'input' && e.data === '\x1b[Z').length).toBe(2)

    // También con el foco fuera de la caja (después de hacer click en la conversación o en un botón de ella).
    await p.locator('.msg.user').first().click()
    await p.keyboard.press('Shift+Tab')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'input' && e.data === '\x1b[Z').length).toBe(3)
    await p.locator('.msg.tools > summary').first().click()
    await p.keyboard.press('Shift+Tab')
    await expect.poll(() => events(ctx).filter((e) => e.ev === 'input' && e.data === '\x1b[Z').length).toBe(4)

    // Con otra pestaña de la sesión a la vista, Rendered no lo toma.
    await tab(p, 'Terminal')
    await p.locator('body').press('Shift+Tab')
    await tab(p, 'Rendered')
    await p.waitForTimeout(300)
    expect(events(ctx).filter((e) => e.ev === 'input' && e.data === '\x1b[Z').length).toBe(4)
  })
})

test.describe('Variables and Commands placement', () => {
  test('Rendered: chips in the composer footer (with the variable count), nothing in the tab bar', async () => {
    ctx = await launch({
      folderEnv: { E2E_FOLDER: 'from-folder' },
      sessionEnv: { E2E_SESSION: 'from-session' },
      globalCommands: [{ id: 'g1', name: 'Global hello', command: 'echo e2e-global-ran' }]
    })
    const p = ctx.page
    const tools = p.locator('.composer .composer-actions .composer-tools')
    await expect(tools.locator('button', { hasText: /^Variables/ })).toBeVisible()
    await expect(tools.locator('.kebab button', { hasText: 'Commands' })).toBeVisible()
    await expect(tools.locator('.cnt')).toHaveText('2')
    await expect(p.locator('.tabbar .tb-action')).toHaveCount(0)
    // They sit to the left of Image and Send.
    const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!
    expect((await box(tools)).x).toBeLessThan((await box(p.locator('.composer-actions button', { hasText: /^Image$/ }))).x)
    await tools.locator('button', { hasText: /^Variables/ }).click()
    await expect(p.locator('.modal h2')).toContainText('Variables for')
  })

  test('other tabs: two icon-only buttons at the end of the tab bar, still working', async () => {
    ctx = await launch({
      sessionEnv: { E2E_SESSION: 'from-session' },
      globalCommands: [{ id: 'g1', name: 'Global hello', command: 'echo e2e-global-ran' }]
    })
    const p = ctx.page
    await tab(p, 'Terminal')
    const icons = p.locator('.tabbar .tb-action.tb-icon-only')
    await expect(icons).toHaveCount(2)
    await expect(p.locator('.composer-tools')).toBeHidden()
    for (const b of await icons.all()) await expect(b).toHaveText('')
    await expect(p.locator('.tabbar button[title="Variables"]')).toBeVisible()
    await expect(p.locator('.tabbar .kebab button[title="Commands"]')).toBeVisible()
    // Variables opens the dialog from the Terminal tab.
    await p.locator('.tabbar button[title="Variables"]').click()
    await expect(p.locator('.modal h2')).toContainText('Variables for')
    await p.locator('.modal button', { hasText: /^Close$/ }).click()
    // Commands runs into the terminal.
    await p.locator('.tabbar .kebab button[title="Commands"]').click()
    await p.locator('.menu-item', { hasText: 'Global hello' }).click()
    await expect(p.locator('.terminal-wrap:visible .xterm-rows')).toContainText('e2e-global-ran', { timeout: 15_000 })
    // The CLI tab has them too; Rendered goes back to the chips.
    await tab(p, 'CLI')
    await expect(p.locator('.tabbar .tb-action.tb-icon-only')).toHaveCount(2)
    await tab(p, 'Rendered')
    await expect(p.locator('.tabbar .tb-action')).toHaveCount(0)
    await expect(p.locator('.composer-tools')).toBeVisible()
  })
})

test.describe('Theme', () => {
  const userData = (c: Ctx) => join(c.home, '..', 'userdata', 'settings.json')

  test('Industrial dark is the default; switching to Industrial light in Settings applies at once and persists', async () => {
    ctx = await launch()
    let p = ctx.page
    const html = () => p.locator('html')
    await expect(html()).toHaveClass(/theme-industrial/)
    await expect(html()).not.toHaveClass(/theme-light/)
    expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(20, 20, 19)')
    expect(await p.evaluate(() => getComputedStyle(document.querySelector('.summary')!).fontFamily)).toContain('IBM Plex Sans')
    // The bundled font files really load (no network involved).
    await expect
      .poll(() => p.evaluate(async () => {
        await document.fonts.load('400 13px "IBM Plex Sans"')
        await document.fonts.load('400 12px "IBM Plex Mono"')
        return [...document.fonts].filter((f) => /IBM Plex (Sans|Mono)/.test(f.family) && f.status === 'loaded').length
      }))
      .toBeGreaterThanOrEqual(2)
    await p.getByTestId('open-settings').click()
    await expect(p.getByTestId('theme-industrial')).toHaveAttribute('aria-checked', 'true')
    await p.getByTestId('theme-industrial-light').click()
    await expect(html()).toHaveClass(/theme-light/)
    expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(244, 243, 239)')
    await expect.poll(() => JSON.parse(readFileSync(userData(ctx), 'utf8')).theme).toBe('industrial-light')
    await p.keyboard.press('Escape')
    await expect(p.locator('.settings-dialog')).toHaveCount(0)
    // Restart: it stays.
    ctx = await restartApp(ctx)
    p = ctx.page
    await expect(html()).toHaveClass(/theme-light/)
    // The same panel opens from the gear in the sessions panel.
    await p.locator('.sidebar button[title="Settings"]').click()
    await expect(p.getByTestId('theme-industrial-light')).toHaveAttribute('aria-checked', 'true')
    // Back to Industrial dark.
    await p.getByTestId('theme-industrial').click()
    await expect(html()).not.toHaveClass(/theme-light/)
    await expect.poll(() => JSON.parse(readFileSync(userData(ctx), 'utf8')).theme).toBe('industrial')
    // Who had Classic (removed in 0.28) gets Industrial dark.
    await p.evaluate(() => localStorage.setItem('betools.theme', 'classic'))
    await ctx.app.close()
    writeFileSync(userData(ctx), JSON.stringify({ ...JSON.parse(readFileSync(userData(ctx), 'utf8')), theme: 'classic' }))
    ctx = await start({ ...ctx, ud: join(ctx.home, '..', 'userdata') })
    await expect(ctx.page.locator('html')).toHaveClass('theme-industrial')
    await ctx.page.getByTestId('open-settings').click()
    await expect(ctx.page.getByTestId('theme-industrial')).toHaveAttribute('aria-checked', 'true')
  })
  test('Industrial light applies at once, keeps the terminal dark and persists', async () => {
    ctx = await launch()
    let p = ctx.page
    const html = () => p.locator('html')
    await p.getByTestId('open-settings').click()
    await p.getByTestId('theme-industrial-light').click()
    await expect(html()).toHaveClass(/theme-industrial/)
    await expect(html()).toHaveClass(/theme-light/)
    expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(244, 243, 239)')
    await expect.poll(() => JSON.parse(readFileSync(userData(ctx), 'utf8')).theme).toBe('industrial-light')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'light-settings.png') })
    await p.keyboard.press('Escape')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'light-rendered.png') })
    await p.locator('.tabbar .tab', { hasText: 'Terminal' }).click()
    const termBg = await p.locator('.terminal-wrap:visible .xterm-viewport').evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(termBg).toBe('rgb(27, 27, 25)')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'light-terminal.png') })
    ctx = await restartApp(ctx)
    p = ctx.page
    await expect(html()).toHaveClass(/theme-light/)
  })

  test('text colors meet WCAG AA contrast (4.5:1) in Industrial dark and light', async () => {
    ctx = await launch()
    const p = ctx.page
    const ratios = () =>
      p.evaluate(() => {
        const css = getComputedStyle(document.documentElement)
        const hex = (n: string) => css.getPropertyValue(n).trim()
        const lum = (h: string) => {
          const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        }
        const cr = (a: string, b: string) => {
          const [x, y] = [lum(hex(a)), lum(hex(b))].sort((m, n) => n - m)
          return (x + 0.05) / (y + 0.05)
        }
        const out: Record<string, number> = {}
        for (const fg of ['--text', '--text-2', '--muted', '--link', '--sig', '--waiting', '--ok', '--danger'])
          out[fg] = Math.min(cr(fg, '--page'), cr(fg, '--card'), cr(fg, '--card-2'))
        out['--faint'] = Math.min(cr('--faint', '--page'), cr('--faint', '--card'))
        return out
      })
    for (const theme of ['industrial', 'industrial-light'] as const) {
      await p.evaluate((t) => localStorage.setItem('betools.theme', t), theme)
      await p.reload()
      await p.waitForSelector('.tabbar')
      for (const [name, ratio] of Object.entries(await ratios())) expect(ratio, `${theme} ${name}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('ticket and folder tags read with any folder color', async () => {
    ctx = await launch({ sidebar: true })
    const p = ctx.page
    for (const theme of ['industrial', 'industrial-light']) {
      await p.evaluate((t) => localStorage.setItem('betools.theme', t), theme)
      const low = await p.evaluate((light) => {
        document.documentElement.classList.toggle('theme-light', light)
        const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        // Painted over the real background: works with any color format and with transparency.
        const paint = (...colors: string[]) => {
          for (const c of colors) {
            cv.fillStyle = c
            cv.fillRect(0, 0, 1, 1)
          }
          return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3)
        }
        const lum = (c: number[]) => {
          const v = c.map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
          return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
        }
        const host = document.querySelector<HTMLElement>('.session')!
        const base = getComputedStyle(document.querySelector('.sidebar')!).backgroundColor
        const bad: string[] = []
        for (const color of ['#d97757', '#61afef', '#4fbf7f', '#c678dd', '#e5c07b', '#e06c75', '#56b6c2', '#f0a6ca', '#101040', '#fffde0'])
          for (const cls of ['ticket', 'folder-tag']) {
            const el = document.createElement('span')
            el.className = cls
            el.style.setProperty('--fc', color)
            host.append(el)
            const s = getComputedStyle(el)
            const [a, b] = [lum(paint(base, s.backgroundColor, s.color)), lum(paint(base, s.backgroundColor))].sort((m, n) => n - m)
            const ratio = (a + 0.05) / (b + 0.05)
            if (ratio < 4.5) bad.push(`${cls} ${color} ${ratio.toFixed(2)}`)
            el.remove()
          }
        return bad
      }, theme === 'industrial-light')
      expect(low, theme).toEqual([])
    }
  })

  test('keyboard focus shows the blue ring; with reduced motion the live pulses stop', async () => {
    ctx = await launch()
    const p = ctx.page
    await p.locator('.tabbar .tab', { hasText: 'Terminal' }).focus()
    await p.keyboard.press('Shift+Tab')
    await p.keyboard.press('Tab')
    const ring = await p.evaluate(() => {
      const el = document.activeElement as HTMLElement
      const s = getComputedStyle(el)
      const link = getComputedStyle(document.documentElement).getPropertyValue('--link').trim()
      return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, link }
    })
    expect(ring.style).toBe('solid')
    // 2px at the app's zoom level (the computed width scales with it)
    expect(parseFloat(ring.width)).toBeGreaterThan(1.5)
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(ring.link.slice(i, i + 2), 16))
    expect(ring.color).toBe(`rgb(${r}, ${g}, ${b})`)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await prompt(ctx, 'work')
    await expect(p.locator('.activity-dot')).toBeVisible()
    expect(await p.locator('.activity-dot').evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    expect(await p.locator('.activity-dot').evaluate((el) => getComputedStyle(el).animationName)).not.toBe('none')
  })

  test('Settings turn parts of the usage in the status bar off, and remember it; the bar itself stays', async () => {
    ctx = await launch()
    let p = ctx.page
    const bar = () => p.locator('.statusbar')
    await expect(bar().locator('.sb-work')).toHaveText('0 working')
    await expect(bar().locator('.sb-today')).toBeVisible()
    await expect(bar().locator('.sb-label', { hasText: '5h' })).toBeVisible()
    await p.getByTestId('open-settings').click()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'settings-dialog.png') })
    await p.getByTestId('setting-usageToday').uncheck()
    await expect(bar().locator('.sb-today')).toHaveCount(0)
    await expect(bar().locator('.sb-label', { hasText: '5h' })).toBeVisible()
    await p.getByTestId('setting-usageLimits').uncheck()
    await p.getByTestId('setting-usageSession').uncheck()
    await expect(bar().locator('.sb-meter')).toHaveCount(0)
    await expect(bar().locator('.sb-work')).toBeVisible()
    await expect.poll(() => JSON.parse(readFileSync(userData(ctx), 'utf8')).usageToday).toBe(false)
    await p.getByTestId('setting-usageLimits').check()
    await expect(bar().locator('.sb-label', { hasText: '5h' })).toBeVisible()
    await p.locator('.settings-dialog button', { hasText: 'Done' }).click()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'settings-limits-only.png') })
    await expect(p.locator('.settings-dialog')).toHaveCount(0)
    ctx = await restartApp(ctx)
    p = ctx.page
    await expect(bar().locator('.sb-label', { hasText: '5h' })).toBeVisible()
    await expect(bar().locator('.sb-today')).toHaveCount(0)
    await expect(bar().locator('.sb-label', { hasText: 'Context' })).toHaveCount(0)
  })
})

test.describe('Environment variables', () => {
  const starts = (c: Ctx) => events(c).filter((e) => e.ev === 'start')
  const stored = (c: Ctx) => JSON.parse(readFileSync(join(c.home, '..', 'userdata', 'sessions.json'), 'utf8'))
  const openSessionEnv = async (p: Page) => {
    await p.locator('.composer-tools button', { hasText: /^Variables/ }).click()
    await expect(p.locator('.modal h2')).toContainText('Variables for')
  }

  test('session and folder variables persist across app restarts and reach Claude', async () => {
    ctx = await launch({ folderEnv: { E2E_FOLDER: 'from-folder' }, sessionEnv: { E2E_SESSION: 'from-session' } })
    await expect.poll(() => starts(ctx)[0]?.env).toEqual({ E2E_FOLDER: 'from-folder', E2E_SESSION: 'from-session' })
    // Una variable nueva desde la interfaz queda en sessions.json (no en memoria).
    await openSessionEnv(ctx.page)
    await ctx.page.locator('.env-add button', { hasText: 'Add variable' }).click()
    await ctx.page.locator('.env-form input').first().fill('E2E_ADDED')
    await ctx.page.locator('.env-form label', { hasText: 'Value' }).locator('input').fill('typed')
    await ctx.page.locator('.env-form button.primary').click()
    await expect(ctx.page.locator('.env-list:not(.inherited) .env-name')).toHaveText(['E2E_ADDED', 'E2E_SESSION'])
    const s = stored(ctx).sessions[0]
    expect(s.env.map((v: { name: string }) => v.name).sort()).toEqual(['E2E_ADDED', 'E2E_SESSION'])
    // Al cambiar, la sesión se reinicia sola y Claude recibe la nueva.
    const all = { E2E_ADDED: 'typed', E2E_FOLDER: 'from-folder', E2E_SESSION: 'from-session' }
    await expect.poll(() => starts(ctx).at(-1)?.env, { timeout: 15_000 }).toEqual(all)
    // Reiniciar betools: siguen ahí y Claude las vuelve a recibir.
    const before = starts(ctx).length
    ctx = await restartApp(ctx)
    await expect.poll(() => starts(ctx).length, { timeout: 15_000 }).toBe(before + 1)
    expect(starts(ctx).at(-1).env).toEqual(all)
    await openSessionEnv(ctx.page)
    await expect(ctx.page.locator('.env-list:not(.inherited) .env-name')).toHaveText(['E2E_ADDED', 'E2E_SESSION'])
    await expect(ctx.page.locator('.env-list.inherited .env-name')).toHaveText(['E2E_FOLDER'])
  })

  test('pastes an export block: encrypted by default, refused without a keyring, visible when chosen', async () => {
    ctx = await launch({ sessionEnv: { E2E_API_URL: 'old' }, passwordStore: 'basic' })
    const p = ctx.page
    await expect.poll(() => starts(ctx)[0]?.env).toEqual({ E2E_API_URL: 'old' })
    await openSessionEnv(p)
    await p.locator('.env-add button', { hasText: 'Paste export block' }).click()
    const block = [
      '# from the console',
      'export E2E_API_URL="https://api.acme.example"',
      "export E2E_API_TOKEN='tok en/42'",
      'export PATH=/x:$PATH',
      'E2E_BUILD_DIR=$HOME/build',
      'export E2E_PEM="-----BEGIN-----',
      'AAA',
      '-----END-----"'
    ].join('\n')
    const area = p.locator('.env-paste textarea')
    await area.fill(block)
    // Masked while pasting; the preview lists names, never values.
    await expect(area).toHaveClass(/masked/)
    const rows = p.getByTestId('env-paste-preview').locator('li')
    await expect(rows.locator('.env-name')).toHaveText(['E2E_API_URL', 'E2E_API_TOKEN', 'E2E_BUILD_DIR', 'E2E_PEM', 'PATH'])
    await expect(p.getByTestId('env-paste-preview')).not.toContainText('tok en')
    await expect(rows.nth(0)).toContainText('replaces the current one')
    await expect(rows.nth(1)).toContainText('9 characters')
    await expect(rows.nth(2)).toContainText('kept as written')
    await expect(rows.nth(4)).toContainText('reserved')
    // Encrypted is the default; without a keyring nothing is saved instead of falling back to plain text.
    await expect(p.locator('.env-paste select')).toHaveValue('local')
    await expect(p.locator('.env-paste .error')).toBeVisible()
    await expect(p.locator('.env-paste button.primary')).toBeDisabled()
    // Visible on purpose: imported, the existing one replaced after confirming.
    await p.locator('.env-paste select').selectOption('plain')
    await p.locator('.env-paste button.primary', { hasText: 'Import 4 variables' }).click()
    await p.locator('.modal.confirm button', { hasText: 'Replace' }).click()
    await expect(p.locator('.env-list:not(.inherited) .env-name')).toHaveText(['E2E_API_TOKEN', 'E2E_API_URL', 'E2E_BUILD_DIR', 'E2E_PEM'])
    await expect.poll(() => starts(ctx).at(-1)?.env, { timeout: 15_000 }).toEqual({
      E2E_API_URL: 'https://api.acme.example',
      E2E_API_TOKEN: 'tok en/42',
      E2E_BUILD_DIR: '$HOME/build',
      E2E_PEM: '-----BEGIN-----\nAAA\n-----END-----'
    })
    // Pasting a block into the name field of "Add variable" opens the paste form with it.
    await p.locator('.env-add button', { hasText: 'Add variable' }).click()
    await p.locator('.env-form input').first().focus()
    await p.evaluate(() => {
      const dt = new DataTransfer()
      dt.setData('text/plain', 'export E2E_NEW_ONE=1')
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await expect(p.getByTestId('env-paste-preview').locator('.env-name')).toHaveText(['E2E_NEW_ONE'])
  })

  test('moves a variable from the session to its folder and back', async () => {
    ctx = await launch({ folderEnv: { E2E_FOLDER: 'from-folder' }, sessionEnv: { E2E_SESSION: 'from-session' } })
    const p = ctx.page
    await expect.poll(() => starts(ctx).length).toBe(1)
    // Ningún diálogo del sistema: las confirmaciones son de betools.
    p.on('dialog', (d) => {
      throw new Error(`native dialog: ${d.message()}`)
    })
    await openSessionEnv(p)

    // Sesión → carpeta.
    await p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_SESSION' }).locator('select.env-move').selectOption({ label: 'folder Client' })
    // Encima del diálogo de variables; Esc cancela solo la confirmación.
    await expect(p.locator('.modal.confirm h2')).toHaveText('Move E2E_SESSION to folder Client?')
    await expect(p.locator('.modal.confirm button.primary')).toBeFocused()
    await p.keyboard.press('Escape')
    await expect(p.locator('.modal.confirm')).toHaveCount(0)
    await expect(p.locator('.modal h2')).toContainText('Variables for')
    expect(stored(ctx).sessions[0].env).toHaveLength(1)
    await p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_SESSION' }).locator('select.env-move').selectOption({ label: 'folder Client' })
    await confirmUi(p, 'Every session in that folder will receive it.')
    await expect(p.locator('.env-list.inherited .env-name')).toHaveText(['E2E_FOLDER', 'E2E_SESSION'])
    await expect(p.locator('.env-list:not(.inherited) .empty-state')).toBeVisible()
    let st = stored(ctx)
    expect(st.sessions[0].env).toEqual([])
    expect(st.folders[0].env.map((v: { name: string }) => v.name)).toEqual(['E2E_FOLDER', 'E2E_SESSION'])
    // Claude la sigue recibiendo, ahora heredada de la carpeta.
    await expect.poll(() => starts(ctx).at(-1)?.env, { timeout: 15_000 }).toEqual({ E2E_FOLDER: 'from-folder', E2E_SESSION: 'from-session' })

    // Carpeta → sesión ("Move here" en una heredada).
    await p.locator('.env-list.inherited li', { hasText: 'E2E_FOLDER' }).locator('button', { hasText: 'Move here' }).click()
    await confirmUi(p, 'E2E_FOLDER')
    await expect(p.locator('.env-list:not(.inherited) .env-name')).toHaveText(['E2E_FOLDER'])
    await expect(p.locator('.env-list.inherited .env-name')).toHaveText(['E2E_SESSION'])
    st = stored(ctx)
    expect(st.folders[0].env.map((v: { name: string }) => v.name)).toEqual(['E2E_SESSION'])
    expect(st.sessions[0].env).toMatchObject([{ name: 'E2E_FOLDER', source: { kind: 'plain', value: 'from-folder' } }])
  })

  test('a long value wraps itself instead of squeezing the storage label', async () => {
    const host = 'demo-prd-cluster.cluster-abc123def456.us-east-2.rds.amazonaws.com.example-very-long-suffix'
    ctx = await launch({ sessionEnv: { E2E_SHORT: 'x', E2E_HOST: host } })
    await openSessionEnv(ctx.page)
    const row = ctx.page.locator('.env-list:not(.inherited) li', { hasText: 'E2E_HOST' })
    await expect(row.locator('.env-value')).toHaveText(host)
    // "visible" en una sola línea: tan alto como en una fila con un valor corto.
    const short = await ctx.page.locator('.env-list:not(.inherited) li', { hasText: 'E2E_SHORT' }).locator('.env-src').boundingBox()
    const long = await row.locator('.env-src').boundingBox()
    expect(long!.height).toBe(short!.height)
    // El que se corta en varias líneas es el valor.
    expect((await row.locator('.env-value').boundingBox())!.height).toBeGreaterThan(long!.height)
    if (process.env.E2E_SHOTS) await ctx.page.locator('.modal').screenshot({ path: join(process.env.E2E_SHOTS, 'env-long.png') })
    // Nada se sale del diálogo.
    const modal = await ctx.page.locator('.modal').boundingBox()
    const actions = await row.locator('.env-actions').boundingBox()
    expect(actions!.x + actions!.width).toBeLessThanOrEqual(modal!.x + modal!.width)
  })

  test('the Variables button shows the folder variables and then the session ones, which take precedence', async () => {
    ctx = await launch({ folderEnv: { E2E_REGION: 'us-east-1', E2E_PROFILE: 'folder-profile' }, sessionEnv: { E2E_PROFILE: 'session-profile' } })
    const p = ctx.page
    await p.locator('.composer-tools button', { hasText: /^Variables/ }).click()
    await expect(p.locator('.modal h2')).toContainText('Variables for')
    await expect(p.locator('.modal .env-section')).toHaveText([/^Folder · inherited by this session/, /^This session · takes precedence over the folder/])
    await expect(p.locator('.env-list.inherited li', { hasText: 'E2E_PROFILE' })).toHaveClass(/overridden/)
    await expect(p.locator('.env-list:not(.inherited) .env-name')).toHaveText(['E2E_PROFILE'])
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'env-session.png') })
    // Claude recibe la de la sesión.
    await expect.poll(() => starts(ctx)[0]?.env).toEqual({ E2E_REGION: 'us-east-1', E2E_PROFILE: 'session-profile' })
  })

  test('the folder dialog also shows the own variables of each session in it', async () => {
    ctx = await launch({ folderEnv: { E2E_PROFILE: 'folder-profile' }, sessionEnv: { E2E_PROFILE: 'session-profile', E2E_ONLY_SESSION: 'x' } })
    const p = ctx.page
    // Con ticket y resumen: el diálogo (y "Move to…") la nombra igual que la barra lateral.
    await p.locator('.sidebar .session').dblclick()
    await p.locator('.sidebar .session input').fill('ACME-7 deploy api')
    await p.locator('.sidebar .session input').press('Enter')
    await expect(p.locator('.sidebar .session .ticket')).toHaveText('ACME-7')
    await p.locator('.group-header', { hasText: 'Client' }).locator('.kebab-btn').click()
    await p.locator('.menu-item', { hasText: 'Environment variables…' }).click()
    await expect(p.locator('.modal h2')).toContainText('Variables for folder Client')
    await expect(p.locator('.modal .env-section')).toHaveText([/^This folder/, /^Sessions in this folder/])
    const child = p.locator('.env-child')
    await expect(child.locator('.env-child-name')).toHaveText(['ACME-7 deploy api'])
    await expect(p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_PROFILE' }).first().locator('select.env-move option').nth(1)).toHaveText(
      'session ACME-7 deploy api'
    )
    await expect(child.locator('li', { hasText: 'E2E_PROFILE' })).toContainText('session-profile · overrides the folder')
    await expect(child.locator('li', { hasText: 'E2E_ONLY_SESSION' })).not.toContainText('overrides')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'env-folder.png') })
  })

  test('asks before replacing a variable that already exists in the destination', async () => {
    ctx = await launch({ folderEnv: { E2E_DUP: 'folder-value' }, sessionEnv: { E2E_DUP: 'session-value' } })
    const p = ctx.page
    await openSessionEnv(p)
    await expect(p.locator('.env-list.inherited li', { hasText: 'E2E_DUP' })).toContainText('overridden by this session')
    await p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_DUP' }).locator('select.env-move').selectOption({ label: 'folder Client' })
    await confirmUi(p, 'Move E2E_DUP to folder Client?')
    await confirmUi(p, 'already has E2E_DUP')
    await expect(p.locator('.env-list:not(.inherited) .empty-state')).toBeVisible()
    expect(stored(ctx).folders[0].env).toMatchObject([{ name: 'E2E_DUP', source: { value: 'session-value' } }])
  })

  test('the folder dialog keeps the value readable with long session names in Move to…', async () => {
    const host = 'demo-prd-cluster.cluster-abc123def456.us-east-2.rds.amazonaws.com'
    ctx = await launch({ folderEnv: { E2E_HOST: host, E2E_SHORT: 'x' }, sessionName: 'a session with a rather long descriptive name for the migration' })
    const p = ctx.page
    await p.locator('.sidebar .kebab-btn[title="Folder actions"]').click({ force: true })
    await p.locator('.menu-item', { hasText: 'Environment variables…' }).click()
    const row = p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_HOST' })
    await expect(row.locator('.env-value')).toHaveText(host)
    // The value gets the room, not the selector: at most two lines, and the storage label on one line.
    const value = (await row.locator('.env-value').boundingBox())!
    const src = (await row.locator('.env-src').boundingBox())!
    const short = (await p.locator('.env-list:not(.inherited) li', { hasText: 'E2E_SHORT' }).locator('.env-src').boundingBox())!
    expect(value.width).toBeGreaterThan(250)
    expect(src.height).toBeCloseTo(short.height, 0)
    expect((await row.locator('select.env-move').boundingBox())!.width).toBeLessThan(170)
    if (process.env.E2E_SHOTS) await p.locator('.modal').screenshot({ path: join(process.env.E2E_SHOTS, 'env-folder-long.png') })
    const modal = (await p.locator('.modal').boundingBox())!
    const actions = (await row.locator('.env-actions').boundingBox())!
    expect(actions.x + actions.width).toBeLessThanOrEqual(modal.x + modal.width)
  })

  test('the folder dialog moves a variable to one of its sessions', async () => {
    ctx = await launch({ folderEnv: { E2E_FOLDER: 'from-folder' } })
    const p = ctx.page
    const group = p.locator('.sidebar .kebab-btn[title="Folder actions"]')
    await group.click({ force: true })
    await p.locator('.menu-item', { hasText: 'Environment variables…' }).click()
    await expect(p.locator('.modal h2')).toHaveText('Variables for folder Client')
    await p.locator('.env-list li', { hasText: 'E2E_FOLDER' }).locator('select.env-move').selectOption({ label: 'session e2e' })
    await confirmUi(p, 'Move E2E_FOLDER to session e2e?')
    await expect(p.locator('.env-list .empty-state')).toBeVisible()
    expect(stored(ctx).sessions[0].env).toMatchObject([{ name: 'E2E_FOLDER' }])
  })
})

test.describe('Markdown viewer: comments', () => {
  const DOC = '# Plan\n\nThe **migration** runs on Friday and\ntakes [two hours](https://acme.example/x).\n\n- Back up the database\n- Switch the DNS\n'
  // Selects the visible text `t` of the document (it may cross inline elements) as a mouse drag would.
  const select = (p: Page, t: string) =>
    p.evaluate((t) => {
      const root = document.querySelector('.doc-wrap article .md')!
      const nodes: Text[] = []
      let all = ''
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) nodes.push(n)
      const starts = nodes.map((n) => ((all += n.data), all.length - n.data.length))
      const i = all.indexOf(t)
      if (i < 0) throw new Error(`not found: ${t}`)
      const at = (pos: number) => {
        let k = 0
        while (k + 1 < nodes.length && starts[k + 1] <= pos) k++
        return k
      }
      const a = at(i)
      const b = at(i + t.length - 1)
      const r = document.createRange()
      r.setStart(nodes[a], i - starts[a])
      r.setEnd(nodes[b], i + t.length - starts[b])
      const sel = getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
      root.closest('.doc-scroll')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }, t)
  const highlights = (p: Page) =>
    p.evaluate(() => {
      const reg = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights
      return Object.fromEntries([...reg].map(([k, v]) => [k, [...v].map((r) => r.toString())]))
    })

  test('comments on selections are highlighted, kept, and sent to the session together with their lines', async () => {
    ctx = await launch({ files: { 'README.md': DOC } })
    const p = ctx.page
    const file = join(ctx.cwd, 'README.md')
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    await expect(p.locator('.doc h1')).toHaveText('Plan')

    // Selection across bold text: Comment under it, then the box (Ctrl+Enter adds).
    await select(p, 'migration runs')
    await p.locator('.doc-comment-btn').click()
    await p.locator('.doc-comment-box textarea').fill('Is it Friday or Saturday?')
    await p.locator('.doc-comment-box textarea').press('Control+Enter')
    const items = p.getByTestId('doc-comment')
    await expect(items).toHaveCount(1)
    await expect(items.first()).toContainText('Line 3')
    await expect(items.first()).toContainText('migration runs')
    await expect.poll(async () => (await highlights(p))['doc-comment']).toEqual(['migration runs'])

    // Ctrl+Alt+M opens the box straight away; Esc in it closes it and does not reach Claude.
    await select(p, 'Switch the DNS')
    await p.keyboard.press('Control+Alt+m')
    await p.locator('.doc-comment-box textarea').fill('draft')
    await p.locator('.doc-comment-box textarea').press('Escape')
    await expect(p.locator('.doc-comment-box')).toHaveCount(0)
    await select(p, 'Switch the DNS')
    await p.keyboard.press('Control+Alt+m')
    await p.locator('.doc-comment-box textarea').fill('Say which provider.')
    await p.locator('.doc-comment-box button.primary', { hasText: 'Comment' }).click()
    await expect(items).toHaveCount(2)
    await expect(items.nth(1)).toContainText('Line 7')
    await expect(p.locator('.doc-bar button', { hasText: 'Comments (2)' })).toBeVisible()
    // Edit one before sending.
    await items.nth(1).locator('button', { hasText: 'Edit' }).click()
    await items.nth(1).locator('textarea').fill('Say which DNS provider.')
    await items.nth(1).locator('textarea').press('Control+Enter')
    await expect(items.nth(1)).toContainText('Say which DNS provider.')

    if (process.env.E2E_SHOTS) {
      await select(p, 'Back up the database')
      await p.locator('.doc-comment-btn').click()
      await p.locator('.doc-comment-box textarea').fill('Which backup?')
      await p.screenshot({ path: join(process.env.E2E_SHOTS, 'doc-comments.png') })
      await p.locator('.doc-comment-box textarea').press('Escape')
    }
    // Kept per file in betools (not in the .md).
    expect(readFileSync(file, 'utf8')).toBe(DOC)
    const kept = await p.evaluate((f) => JSON.parse(localStorage.getItem(`docComments:${f}`) ?? '[]').length, file)
    expect(kept).toBe(2)

    // One message with both, their lines and quotes.
    await p.locator('.doc-comments-send button', { hasText: 'Send 2 comments to the session' }).click()
    await expect
      .poll(() => events(ctx).find((e) => e.ev === 'prompt' && e.text.includes('2 comments on README.md'))?.text, { timeout: 10_000 })
      .toContain('1. Line 3: "migration runs"\n   Is it Friday or Saturday?\n\n2. Line 7: "Switch the DNS"\n   Say which DNS provider.')
    await expect(p.locator('.doc-comments-note')).toContainText('Sent 2 comments')
    await expect(p.locator('.doc-comment.sent')).toHaveCount(2)
    await expect(p.locator('.doc-bar button', { hasText: /^Comments$/ })).toBeVisible()
    await expect.poll(async () => (await highlights(p))['doc-comment-sent']?.length).toBe(2)

    // A comment whose text Claude then removes from the file stays, marked.
    await select(p, 'Back up the database')
    await p.locator('.doc-comment-btn').click()
    await p.locator('.doc-comment-box textarea').fill('Which backup?')
    await p.locator('.doc-comment-box textarea').press('Control+Enter')
    writeFileSync(file, DOC.replace('- Back up the database\n', ''))
    await expect(p.locator('.doc-comment:not(.sent)')).toContainText('text changed')

    // Editing the file hides comments; Done brings them back.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await expect(p.locator('.doc-comments')).toHaveCount(0)
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await expect(p.locator('.doc-comments')).toBeVisible()
    await p.locator('.doc-comments-head button', { hasText: 'Clear' }).click()
    await expect(items).toHaveCount(1)
  })
})

test.describe('Markdown viewer: editing', () => {
  test('Source mode: edits with live preview, saves with Ctrl+S and never overwrites a change made on disk', async () => {
    ctx = await launch({ files: { 'README.md': '# Hola\n\nuno\n' } })
    const p = ctx.page
    const file = join(ctx.cwd, 'README.md')
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    await expect(p.locator('.doc h1')).toHaveText('Hola')

    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    const editor = p.locator('textarea.doc-editor')
    await expect(editor).toBeFocused()
    await editor.fill('# Chau\n\ndos\n')
    await expect(p.locator('.doc-split .doc h1')).toHaveText('Chau')
    await expect(p.locator('.doc-state')).toHaveText('Unsaved changes')
    expect(readFileSync(file, 'utf8')).toBe('# Hola\n\nuno\n')
    await editor.press('Control+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('# Chau\n\ndos\n')
    await expect(p.locator('.doc-state')).toHaveText('Saved')

    // Claude cambia el archivo mientras hay cambios sin guardar: se avisa y no se pisa.
    await editor.fill('# Mio\n')
    writeFileSync(file, '# Claude\n')
    await expect(p.locator('.doc-conflict')).toBeVisible()
    await p.locator('.doc-bar button', { hasText: /^Save$/ }).click()
    await expect(p.locator('.doc-conflict')).toBeVisible()
    expect(readFileSync(file, 'utf8')).toBe('# Claude\n')
    await p.locator('.doc-conflict button', { hasText: 'Keep mine' }).click()
    await p.locator('.doc-bar button', { hasText: /^Save$/ }).click()
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('# Mio\n')

    // Sin cambios propios, el editor sigue al archivo.
    writeFileSync(file, '# Otra vez Claude\n')
    await expect(p.locator('.doc-split .doc h1')).toHaveText('Otra vez Claude')
    await expect(p.locator('.doc-conflict')).toHaveCount(0)
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await expect(p.locator('textarea.doc-editor')).toHaveCount(0)
    await expect(p.locator('.doc h1')).toHaveText('Otra vez Claude')
  })

  // Estilo que el editor visual no usa (viñetas con *, líneas cortadas a mano, tabla sin alinear, front matter):
  // lo que no se edita tiene que quedar byte a byte igual.
  const STYLED = '---\ntitle: Plan\n---\n# Plan\n\nIntro con _énfasis_ y una línea\ncortada a mano.\n\n* uno\n* dos\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nFin.\n'
  // README.md es el artefacto que deja el transcript de prueba (un Edit): se abre desde el panel de artefactos.
  const openDoc = async (text: string) => {
    ctx = await launch({ files: { 'README.md': text } })
    await ctx.page.locator('.artifact-name', { hasText: 'README.md' }).click()
    await ctx.page.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    return { p: ctx.page, file: join(ctx.cwd, 'README.md') }
  }
  const rich = (p: Page) => p.locator('.rich-md')

  test('code blocks: colors by language in the view; in Visual mode a picker sets the language', async () => {
    const CODE = '# Infra\n\n```hcl\nresource "aws_s3_bucket" "logs" { # acme\n  count = 2\n}\n```\n\n```\nplain text\n```\n'
    ctx = await launch({ files: { 'README.md': CODE } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    const block = p.locator('.doc pre.code-block').first()
    await expect(block).toHaveAttribute('data-lang', 'HCL / Terraform')
    await expect(block.locator('.tok-keyword').first()).toHaveText('resource')
    await expect(block.locator('.tok-comment')).toHaveText('# acme')
    await expect(block.locator('.tok-number')).toHaveText('2')
    // Sin lenguaje: sin colores ni etiqueta.
    const plain = p.locator('.doc pre.code-block').nth(1)
    await expect(plain).not.toHaveAttribute('data-lang', /./)
    await expect(plain.locator('[class^=tok-]')).toHaveCount(0)

    // Edición visual: el selector muestra el lenguaje, pinta el texto y al cambiarlo cambia el ``` del archivo.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    const selects = rich(p).locator('select.code-lang-select')
    await expect(selects).toHaveCount(2)
    await expect(selects.first()).toHaveValue('hcl')
    await expect(rich(p).locator('pre .tok-keyword').first()).toHaveText('resource')
    await selects.nth(1).selectOption('bash')
    await expect(p.locator('.doc-state')).toHaveText('Unsaved changes')
    await p.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(join(ctx.cwd, 'README.md'), 'utf8')).toBe(CODE.replace('```\nplain text', '```bash\nplain text'))
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'code-blocks.png') })
  })

  test('the outline lists the # ## ### titles, jumps to them and marks the current one', async () => {
    const filler = Array.from({ length: 40 }, (_, i) => `Line ${i} of filler text.`).join('\n\n')
    const DOC = `# Runbook\n\n${filler}\n\n## Deploy\n\n${filler}\n\n### Rollback\n\n${filler}\n\n#### Too deep\n\n\`\`\`bash\n# not a title\n\`\`\`\n`
    ctx = await launch({ files: { 'README.md': DOC } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    const toc = p.locator('.doc-toc')
    await expect(toc.locator('.toc-line')).toHaveCount(3)
    await toc.hover()
    await expect(toc.locator('.toc-item')).toHaveText(['Runbook', 'Deploy', 'Rollback'])
    await expect(toc.locator('.toc-item.on')).toHaveText('Runbook')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'doc-outline.png') })
    await toc.locator('.toc-item', { hasText: 'Rollback' }).click()
    // El título queda arriba de la vista.
    const offset = () => p.evaluate(() => {
      const root = document.querySelector('.doc-scroll')!
      const h = [...root.querySelectorAll('h3')].find((x) => x.textContent === 'Rollback')!
      return h.getBoundingClientRect().top - root.getBoundingClientRect().top
    })
    await expect.poll(offset).toBeLessThan(30)
    expect(await offset()).toBeGreaterThan(-5)
    await expect(toc.locator('.toc-item.on')).toHaveText('Rollback')
    await toc.locator('.toc-item', { hasText: 'Deploy' }).click()
    await expect(toc.locator('.toc-item.on')).toHaveText('Deploy')
    // También mientras se edita en modo Visual, y sigue los títulos nuevos.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await expect(rich(p).locator('h1')).toHaveText('Runbook')
    await rich(p).locator('h1').click()
    await p.keyboard.press('End')
    await p.keyboard.type(' v2')
    await toc.hover()
    await expect(toc.locator('.toc-item').first()).toHaveText('Runbook v2')
  })

  test('Edit keeps you where you were reading (Visual and Source), and so does Done', async () => {
    const LONG = '# Long\n\n' + Array.from({ length: 120 }, (_, i) => `Paragraph ${i} with some text to read.`).join('\n\n') + '\n'
    ctx = await launch({ files: { 'README.md': LONG } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    await expect(p.locator('.doc p').last()).toHaveText('Paragraph 119 with some text to read.')
    // El párrafo que está arriba de la vista.
    const topPara = () =>
      p.evaluate(() => {
        const root = document.querySelector('.doc-scroll')!
        const top = root.getBoundingClientRect().top
        const ps = [...root.querySelectorAll('.doc p')]
        const n = ps.find((x) => x.getBoundingClientRect().bottom > top + 4)?.textContent ?? ''
        return Number(/Paragraph (\d+)/.exec(n)?.[1] ?? -1)
      })
    await p.locator('.doc-scroll').evaluate((el) => (el.scrollTop = 2400))
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const before = await topPara()
    expect(before).toBeGreaterThan(30)
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await expect(rich(p).locator('h1')).toHaveText('Long')
    await expect.poll(async () => Math.abs((await topPara()) - before)).toBeLessThanOrEqual(1)
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await expect(rich(p)).toHaveCount(0)
    await expect.poll(async () => Math.abs((await topPara()) - before)).toBeLessThanOrEqual(1)
    // Source: el editor de fuente abre en la misma parte del texto.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await p.locator('.doc-bar .seg button', { hasText: 'Source' }).click()
    const srcTop = () =>
      p.locator('textarea.doc-editor').evaluate((el: HTMLTextAreaElement) => {
        const line = Math.round(el.scrollTop / parseFloat(getComputedStyle(el).lineHeight))
        const n = el.value.split('\n').slice(line).find((l) => l.startsWith('Paragraph')) ?? ''
        return Number(/Paragraph (\d+)/.exec(n)?.[1] ?? -1)
      })
    await expect.poll(async () => Math.abs((await srcTop()) - before)).toBeLessThanOrEqual(1)
    // Y Done desde Source vuelve a la vista en el mismo lugar.
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await expect(p.locator('textarea.doc-editor')).toHaveCount(0)
    await expect.poll(async () => Math.abs((await topPara()) - before)).toBeLessThanOrEqual(1)
  })

  test('a document keeps its scroll position when you leave its tab and come back', async () => {
    const LONG = '# Long\n\n' + Array.from({ length: 120 }, (_, i) => `Paragraph ${i} with some text to read.`).join('\n\n') + '\n'
    ctx = await launch({ files: { 'README.md': LONG } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    const view = p.locator('.doc-scroll')
    await expect(p.locator('.doc p').last()).toHaveText('Paragraph 119 with some text to read.')
    await view.evaluate((el) => (el.scrollTop = 1800))
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await tab(p, 'Rendered')
    await expect(view).toHaveCount(0)
    await p.locator('.tabbar .doc-tab', { hasText: 'README.md' }).click()
    await expect.poll(() => view.evaluate((el) => el.scrollTop)).toBe(1800)
    // También en el editor de fuente.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await p.locator('.doc-bar .seg button', { hasText: 'Source' }).click()
    const src = p.locator('textarea.doc-editor')
    await src.evaluate((el) => (el.scrollTop = 900))
    await src.dispatchEvent('scroll')
    await tab(p, 'Rendered')
    await p.locator('.tabbar .doc-tab', { hasText: 'README.md' }).click()
    await expect.poll(() => src.evaluate((el) => el.scrollTop)).toBe(900)
  })

  test('a file that cannot be edited in Visual gets checked again when it changes or when you click Visual', async () => {
    // A medio escribir (con CRLF) no se puede editar en Visual: queda en Source y lo dice.
    const { p, file } = await openDoc('# Plan\r\n\r\nDraft.\r\n')
    await expect(p.locator('.doc-bar .seg button.on')).toHaveText('Source')
    await expect(p.locator('.doc-bar .seg button', { hasText: 'Visual' })).toHaveClass(/unavailable/)
    await expect(p.locator('.doc-bar .seg button', { hasText: 'Visual' })).toBeEnabled()
    await p.locator('.doc-bar .seg button', { hasText: 'Visual' }).click()
    await expect(p.locator('.doc-note')).toContainText('Windows line endings')
    // Claude termina de escribirlo: ya se puede, sin cerrar la pestaña.
    writeFileSync(file, '# Plan\n\nDone.\n')
    await expect(p.locator('.doc-bar .seg button.on')).toHaveText('Visual', { timeout: 8000 })
    await expect(rich(p).locator('p')).toHaveText('Done.')
    await expect(p.locator('.doc-note')).toHaveCount(0)
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    await p.locator('.doc-bar .seg button', { hasText: 'Visual' }).click()
    await expect(rich(p).locator('h1')).toHaveText('Plan')
  })

  test('Visual mode is the default and edits the rendered document; untouched parts stay byte-identical', async () => {
    const { p, file } = await openDoc(STYLED)
    await expect(p.locator('.doc-bar .seg button.on')).toHaveText('Visual')
    await expect(rich(p).locator('h1')).toHaveText('Plan')
    await expect(rich(p).locator('table td').first()).toHaveText('1')
    // Abrir y cerrar sin tocar nada: no hay cambios ni confirmación, el archivo queda igual.
    await expect(p.locator('.doc-state')).toHaveText('Saved')
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await expect(rich(p)).toHaveCount(0)
    expect(readFileSync(file, 'utf8')).toBe(STYLED)

    // Una palabra al final del último párrafo: solo cambia esa línea.
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await rich(p).locator('p', { hasText: 'Fin.' }).click()
    await p.keyboard.press('End')
    await p.keyboard.type(' Listo')
    await expect(p.locator('.doc-state')).toHaveText('Unsaved changes')
    // E2E_SHOTS=<dir> guarda una captura para revisar el aspecto a ojo.
    // Editing doesn't frame the document: the caret is the focus.
    await expect(rich(p)).toHaveCSS('outline-style', 'none')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'doc-visual.png') })
    await p.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(STYLED.replace('Fin.\n', 'Fin. Listo\n'))
    await expect(p.locator('.doc-state')).toHaveText('Saved')

    // Un ítem de lista: los demás ítems y el front matter quedan como estaban.
    await rich(p).locator('li', { hasText: 'dos' }).click()
    await p.keyboard.press('End')
    await p.keyboard.type(' y medio')
    await p.locator('.doc-bar button', { hasText: /^Save$/ }).click()
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(STYLED.replace('Fin.\n', 'Fin. Listo\n').replace('* dos\n', '* dos y medio\n'))
  })

  // Parecido a los CLAUDE.md y skills reales: marcadores <Cliente> en el texto, código, links, listas anidadas,
  // tareas, citas, fences y párrafos cortados a mano.
  const REALISTIC = [
    '# <Cliente> — workdir',
    '',
    'Directorio de trabajo del cliente <Cliente>. Repo `client-context-<jira-key>/` y la',
    '[guía](https://example.com/guia) de onboarding.',
    '',
    '## Reglas',
    '',
    '1. **Nunca hacer commit.** Eso lo hace el usuario.',
    '2. **Leer el contexto.** Al inicio:',
    '   1. Actualizar el repo: `git -C client-context-<jira-key> pull`.',
    '   2. Leer `README.md`.',
    '',
    '* [ ] revisar perfiles',
    '* [x] alta en Notion',
    '',
    '> Nota: los perfiles están en',
    '> `~/.aws/config`.',
    '',
    '```bash',
    'aws sts get-caller-identity --profile <cliente>-dev-ro',
    '```',
    '',
    'Párrafo final sin marcadores.',
    ''
  ].join('\n')

  test('Visual mode keeps a realistic file byte-identical except the edited line, <placeholders> included', async () => {
    const { p, file } = await openDoc(REALISTIC)
    await expect(rich(p).locator('h1')).toHaveText('<Cliente> — workdir')
    // Una palabra en un párrafo sin marcadores: solo esa línea.
    await rich(p).locator('p', { hasText: 'Párrafo final' }).click()
    await p.keyboard.press('End')
    await p.keyboard.type(' Editado.')
    await p.keyboard.press('Control+s')
    const once = REALISTIC.replace('Párrafo final sin marcadores.', 'Párrafo final sin marcadores. Editado.')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(once)
    // El párrafo con <Cliente> (cortado en dos líneas): los marcadores siguen tal cual, sin escapar.
    await rich(p).locator('p', { hasText: 'Directorio de trabajo' }).click()
    await p.keyboard.press('End')
    await p.keyboard.type(' Fin.')
    await p.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(
      once.replace(
        'Directorio de trabajo del cliente <Cliente>. Repo `client-context-<jira-key>/` y la\n[guía](https://example.com/guia) de onboarding.',
        'Directorio de trabajo del cliente <Cliente>. Repo `client-context-<jira-key>/` y la [guía](https://example.com/guia) de onboarding. Fin.'
      )
    )
  })

  test('formatting shortcuts work in both modes and the bar never wraps its buttons', async () => {
    const { p, file } = await openDoc('# Doc\n\nuno dos tres\n')
    // Visual: Ctrl+B sobre una palabra seleccionada, Ctrl+K con una URL copiada.
    await rich(p).locator('p').click()
    await p.keyboard.press('End')
    await p.keyboard.press('Control+Shift+ArrowLeft')
    await p.keyboard.press('Control+b')
    await expect(rich(p).locator('strong')).toHaveText('tres')
    await p.keyboard.press('Home')
    await p.keyboard.press('Control+Shift+ArrowRight')
    // La URL "copiada" se simula en el proceso principal: la prueba no toca el portapapeles real del sistema.
    await ctx.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('clipboard:read')
      ipcMain.handle('clipboard:read', () => 'https://example.com/uno')
    })
    await p.keyboard.press('Control+k')
    await expect(rich(p).locator('a')).toHaveAttribute('href', 'https://example.com/uno')
    await p.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('# Doc\n\n[uno](https://example.com/uno) dos **tres**\n')

    // Source: Ctrl+I envuelve la selección, de nuevo la saca; Ctrl+Z deshace.
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    const editor = p.locator('textarea.doc-editor')
    await editor.evaluate((el: HTMLTextAreaElement) => {
      const i = el.value.indexOf('dos')
      el.focus()
      el.setSelectionRange(i, i + 3)
    })
    await p.keyboard.press('Control+i')
    await expect(editor).toHaveValue('# Doc\n\n[uno](https://example.com/uno) *dos* **tres**\n')
    await p.keyboard.press('Control+i')
    await expect(editor).toHaveValue('# Doc\n\n[uno](https://example.com/uno) dos **tres**\n')
    await p.keyboard.press('Control+e')
    await expect(editor).toHaveValue('# Doc\n\n[uno](https://example.com/uno) `dos` **tres**\n')
    await p.keyboard.press('Control+z')
    await expect(editor).toHaveValue('# Doc\n\n[uno](https://example.com/uno) dos **tres**\n')

    // Ventana angosta: los botones de la barra quedan en una línea (se recorta la ruta).
    await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 700))
    // El texto de cada botón entra en una sola línea, sin desbordar (antes "Copy path" quedaba en dos).
    const wrapped = await p.locator('.doc-bar button').evaluateAll((bs) =>
      bs.filter((b) => b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent)
    )
    expect(wrapped).toEqual([])
  })

  test('Visual and Source share the same draft, and the mode is remembered', async () => {
    const { p, file } = await openDoc('# Notas\n\nuno\n')
    await rich(p).locator('p', { hasText: 'uno' }).click()
    await p.keyboard.press('End')
    await p.keyboard.type(' dos')
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    await expect(p.locator('textarea.doc-editor')).toHaveValue('# Notas\n\nuno dos\n')
    await p.locator('textarea.doc-editor').fill('# Notas\n\nuno dos tres\n')
    await p.locator('.doc-bar .seg button', { hasText: /^Visual$/ }).click()
    await expect(rich(p).locator('p')).toHaveText('uno dos tres')
    expect(readFileSync(file, 'utf8')).toBe('# Notas\n\nuno\n')
    await p.keyboard.press('Control+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('# Notas\n\nuno dos tres\n')
    // Al volver a editar, arranca en el último modo usado.
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    await p.locator('.doc-bar button', { hasText: /^Done$/ }).click()
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await expect(p.locator('.doc-bar .seg button.on')).toHaveText('Source')
  })

  test('Visual mode: a change on disk is followed without own edits and never overwritten with them', async () => {
    const { p, file } = await openDoc('# A\n\nuno\n')
    writeFileSync(file, '# A\n\nde Claude\n')
    await expect(rich(p).locator('p')).toHaveText('de Claude')
    await rich(p).locator('p').click()
    await p.keyboard.press('End')
    await p.keyboard.type(' mío')
    writeFileSync(file, '# A\n\notra vez Claude\n')
    await expect(p.locator('.doc-conflict')).toBeVisible()
    await p.keyboard.press('Control+s')
    await expect(p.locator('.doc-conflict')).toBeVisible()
    expect(readFileSync(file, 'utf8')).toBe('# A\n\notra vez Claude\n')
    await p.locator('.doc-conflict button', { hasText: 'Load the disk version' }).click()
    await expect(rich(p).locator('p')).toHaveText('otra vez Claude')
    await expect(p.locator('.doc-state')).toHaveText('Saved')
  })

  test('task lists show their checkboxes in the document view too, not only while editing', async () => {
    ctx = await launch({ files: { 'README.md': '# Tasks\n\n- [x] done one\n- [ ] still to do\n- plain item\n' } })
    const p = ctx.page
    await p.locator('.artifact-name', { hasText: 'README.md' }).click()
    await expect(p.locator('.doc li .md-check')).toHaveCount(2)
    await expect(p.locator('.doc li .md-check.on')).toHaveCount(1)
    await expect(p.locator('.doc li', { hasText: 'done one' }).locator('.md-check.on')).toHaveCount(1)
    await expect(p.locator('.doc li', { hasText: 'plain item' }).locator('.md-check')).toHaveCount(0)
  })

  test('files the visual editor cannot keep intact open in Source mode with the reason', async () => {
    const { p } = await openDoc('# H\n\n<details>\n<summary>más</summary>\n\nhola\n</details>\n')
    await expect(p.locator('.doc-note')).toContainText('raw HTML')
    await expect(p.locator('textarea.doc-editor')).toBeVisible()
    // Se puede volver a intentar: sigue sin poder, y lo dice.
    await expect(p.locator('.doc-bar .seg button', { hasText: /^Visual$/ })).toHaveClass(/unavailable/)
    await p.locator('.doc-bar .seg button', { hasText: /^Visual$/ }).click()
    await expect(p.locator('textarea.doc-editor')).toBeVisible()
    await expect(p.locator('.doc-note')).toContainText('raw HTML')
  })
})

test('a closed session file is not left behind in the real HOME', () => {
  // Salvaguarda: las pruebas nunca escriben en el ~/.claude real.
  expect(existsSync(join(process.env.HOME ?? '', '.claude', 'projects', 'betools-e2e'))).toBe(false)
})

test.describe('Session title and claude --resume', () => {
  test('the sidebar title is written to the history like /rename, and a /rename in Claude updates the sidebar', async () => {
    ctx = await launch({})
    const p = ctx.page
    const file = join(ctx.home, '.claude', 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${ctx.id}.jsonl`)
    const titlesIn = () =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.includes('"custom-title"'))
        .map((l) => JSON.parse(l).customTitle)
    await p.locator('.sidebar .session').dblclick()
    await p.locator('.sidebar .session input').fill('ACME-7 deploy api')
    await p.locator('.sidebar .session input').press('Enter')
    await expect.poll(titlesIn).toEqual(['ACME-7 deploy api'])
    expect(readFileSync(file, 'utf8')).toContain(`{"type":"agent-name","agentName":"ACME-7 deploy api","sessionId":"${ctx.id}"}`)

    // /rename en Claude: la barra lateral toma el nuevo nombre y no se vuelve a escribir el anterior.
    writeFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: 'ACME-9 rotate certs', sessionId: ctx.id }) + '\n', { flag: 'a' })
    await expect(p.locator('.sidebar .session .ticket')).toHaveText('ACME-9', { timeout: 10_000 })
    await expect(p.locator('.sidebar .session .summary')).toHaveText('rotate certs')
    expect(titlesIn()).toEqual(['ACME-7 deploy api', 'ACME-9 rotate certs'])

    // Cerrar la sesión pide confirmación con la interfaz de betools, nombrándola como en la barra lateral.
    await p.locator('.sidebar .session .close').click({ force: true })
    await expect(p.locator('.modal.confirm h2')).toHaveText('Close the session "ACME-9 rotate certs"?')
    await p.locator('.modal.confirm button', { hasText: 'Cancel' }).click()
    await expect(p.locator('.sidebar .session')).toHaveCount(1)
  })
})

test.describe('Continue in new session', () => {
  const starts = () => events(ctx).filter((e) => e.ev === 'start')
  const openHandoff = async (p: Page) => {
    await p.locator('.kebab-btn[title="Session actions"]').click()
    await p.locator('.menu-item', { hasText: 'Continue in new session…' }).click()
    await expect(p.locator('.modal.handoff h2')).toHaveText('Continue in a new session')
  }
  const requested = () => events(ctx).some((e) => e.ev === 'input' && String(e.data).includes('It will work on: the healthz endpoint'))

  test('the session writes a focused handoff and a new session in the same folder starts from it', async () => {
    ctx = await launch({ folderEnv: { E2E_FOLDER: 'from-folder' } })
    const p = ctx.page
    await expect.poll(() => starts().length).toBe(1)
    await openHandoff(p)
    await p.locator('.modal.handoff textarea').fill('the healthz endpoint')
    // Título solo con el ticket: el resumen lo escribe Claude en el traspaso.
    await p.locator('.modal.handoff input').fill('ACME-8 ')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'handoff.png') })
    await p.locator('.modal.handoff button', { hasText: 'Hand off' }).click()
    // El diálogo se cierra enseguida; el traspaso sigue en segundo plano.
    await expect(p.locator('.modal.handoff')).toHaveCount(0)
    await expect(p.locator('.center-meta .handoff-chip.writing')).toContainText('Writing handoff“the healthz endpoint”')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'handoff-writing.png') })

    await expect.poll(requested).toBe(true)
    // Listo: sesión nueva en la misma carpeta, seleccionada, con el traspaso como primer mensaje.
    await expect(p.locator('.sidebar .session')).toHaveCount(2, { timeout: 20_000 })
    await expect(p.locator('.sidebar .session.selected .ticket')).toHaveText('ACME-8')
    await expect(p.locator('.handoff-chip')).toHaveCount(0)
    await expect.poll(() => starts().length, { timeout: 15_000 }).toBe(2)
    const second = starts()[1]
    expect(second.sessionId).not.toBe(ctx.id)
    // Claude guarda el --name en el historial: no debe pisar el título.
    expect(second.args).toContain('ACME-8 healthz probe')
    await p.waitForTimeout(2500)
    await expect(p.locator('.sidebar .session.selected .ticket')).toHaveText('ACME-8')
    await expect(p.locator('.sidebar .session.selected .summary')).toHaveText('healthz probe')
    expect(second.args[0]).not.toMatch(/^Title:/m)
    expect(second.args[0]).toContain('This session continues work handed off from another session')
    expect(second.args[0]).toContain('Echo: [betools handoff')
    expect(second.args[0]).toContain('Work on: the healthz endpoint')
    expect(second.env).toEqual({ E2E_FOLDER: 'from-folder' })
    const file = join(ctx.home, '.claude', 'handoffs', `${second.sessionId}.md`)
    expect(readFileSync(file, 'utf8')).toContain('# Handoff: the healthz endpoint')
  })

  test('while Claude works the handoff is queued, shown on the session, and sent when it finishes', async () => {
    ctx = await launch({})
    const p = ctx.page
    await prompt(ctx, 'work')
    await expect(p.locator('.sidebar .session .status.working')).toBeVisible()
    await openHandoff(p)
    await expect(p.locator('.handoff-note')).toContainText('queued')
    await p.locator('.modal.handoff textarea').fill('the healthz endpoint')
    await p.locator('.modal.handoff button', { hasText: 'Queue handoff' }).click()
    await expect(p.locator('.center-meta .handoff-chip.queued')).toContainText('Handoff queued')
    await expect(p.locator('.sidebar .session .status.handoff')).toHaveText('Handoff queued')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'handoff-queued.png') })
    expect(requested()).toBe(false)
    // Claude termina: se manda el pedido y se crea la sesión.
    await expect.poll(requested, { timeout: 15_000 }).toBe(true)
    await expect(p.locator('.sidebar .session')).toHaveCount(2, { timeout: 20_000 })
    await expect(p.locator('.handoff-chip')).toHaveCount(0)
  })

  test('a queued handoff can be cancelled and is never sent', async () => {
    ctx = await launch({})
    const p = ctx.page
    await prompt(ctx, 'work')
    await openHandoff(p)
    await p.locator('.modal.handoff textarea').fill('the healthz endpoint')
    await p.locator('.modal.handoff button', { hasText: 'Queue handoff' }).click()
    await p.locator('.handoff-chip button', { hasText: 'Cancel' }).click()
    await expect(p.locator('.handoff-chip')).toHaveCount(0)
    await expect(p.locator('.sidebar .session .status.handoff')).toHaveCount(0)
    // Claude termina y no pasa nada más.
    await expect(p.locator('.sidebar .session .status.working')).toHaveCount(0, { timeout: 15_000 })
    await p.waitForTimeout(2500)
    expect(requested()).toBe(false)
    await expect(p.locator('.sidebar .session')).toHaveCount(1)
  })
})

// Editor de código (Monaco) para los archivos que no son Markdown.
test.describe('Code editor', () => {
  const gitIn = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { stdio: 'pipe' })
  const openFile = async (p: Page, name: string) => {
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await p.locator('aside.files .file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) }).click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText(name)
    await expect(p.locator('.code-view:visible .monaco-editor').first()).toBeVisible({ timeout: 15_000 })
  }
  const lines = (p: Page) => p.locator('.code-view:visible .view-lines').first()
  const typeAtEnd = async (p: Page, text: string) => {
    await p.locator('.code-view:visible .monaco-editor .view-lines').first().click()
    await p.keyboard.press('Control+End')
    await p.keyboard.type(text)
  }
  const TF = 'resource "aws_s3_bucket" "logs" {\n  bucket = "acme-logs"\n}\n'

  test('opens a .tf file with HCL colors, edits it and saves with Ctrl+S', async () => {
    ctx = await launch({ files: { 'main.tf': TF } })
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      // Capturas al 100 % y a 1600×900.
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    await openFile(p, 'main.tf')
    await expect(p.locator('.code-view:visible .code-lang')).toHaveValue('hcl')
    // Colores: "resource" no tiene el color del texto normal.
    const kw = p.locator('.code-view:visible .view-line span', { hasText: /^resource$/ }).first()
    await expect(kw).toBeVisible()
    const color = (l: ReturnType<Page['locator']>) => l.evaluate((el) => getComputedStyle(el).color)
    const plain = p.locator('.code-view:visible .view-line span', { hasText: /^bucket$/ }).first()
    expect(await color(kw)).not.toBe(await color(plain))
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'editor-hcl.png') })

    await typeAtEnd(p, '# my note')
    await expect(lines(p)).toContainText('# my note')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toBeVisible()
    await expect(p.locator('.code-view:visible .doc-bar .doc-state.dirty')).toBeVisible()
    // Todavía no se guardó.
    expect(readFileSync(join(ctx.cwd, 'main.tf'), 'utf8')).toBe(TF)
    await p.keyboard.press('Control+S')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toHaveCount(0)
    expect(readFileSync(join(ctx.cwd, 'main.tf'), 'utf8')).toBe(TF + '# my note')
  })

  test("Ctrl+F opens the editor's own find widget, and Ctrl+/ comments the line", async () => {
    ctx = await launch({ files: { 'values.yaml': 'replicas: 2\nimage: acme/api\n' } })
    const p = ctx.page
    await openFile(p, 'values.yaml')
    await expect(p.locator('.code-view:visible .code-lang')).toHaveValue('yaml')
    await p.locator('.code-view:visible .monaco-editor .view-lines').first().click()
    await p.keyboard.press('Control+F')
    await expect(p.locator('.code-view:visible .monaco-editor .find-widget.visible')).toBeVisible()
    await expect(p.locator('.find-bar')).toHaveCount(0)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+Home')
    await p.keyboard.press('Control+/')
    await expect(lines(p)).toContainText('# replicas: 2')
  })

  test('JSON is validated by the bundled worker under the strict CSP', async () => {
    ctx = await launch({ files: { 'bad.json': '{\n  "name": "acme",\n  "port": ,\n}\n' } })
    const p = ctx.page
    const violations: string[] = []
    p.on('console', (m) => /Content Security Policy/i.test(m.text()) && violations.push(m.text()))
    await openFile(p, 'bad.json')
    await expect(p.locator('.code-view:visible .code-lang')).toHaveValue('json')
    await expect(p.locator('.code-view:visible .squiggly-error').first()).toBeVisible({ timeout: 10_000 })
    expect(violations).toEqual([])
  })

  test('a change on disk with no edits updates the editor in place', async () => {
    ctx = await launch({ files: { 'app.py': 'print("one")\n' } })
    const p = ctx.page
    await openFile(p, 'app.py')
    await expect(lines(p)).toContainText('print("one")')
    writeFileSync(join(ctx.cwd, 'app.py'), 'print("one")\nprint("two from claude")\n')
    await expect(lines(p)).toContainText('two from claude', { timeout: 6000 })
    await expect(p.locator('.doc-conflict')).toHaveCount(0)
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toHaveCount(0)
  })

  test('a change on disk with unsaved edits shows the banner: Compare, Reload and Keep mine', async () => {
    ctx = await launch({ files: { 'app.go': 'package main\n' } })
    const p = ctx.page
    const file = join(ctx.cwd, 'app.go')
    await openFile(p, 'app.go')
    await typeAtEnd(p, '// mine')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toBeVisible()
    writeFileSync(file, 'package main\n// claude\n')
    const banner = p.locator('.doc-conflict', { hasText: 'Changed on disk' })
    await expect(banner).toBeVisible({ timeout: 6000 })
    // Lo escrito no se perdió ni se pisó el disco.
    await expect(lines(p)).toContainText('// mine')
    expect(readFileSync(file, 'utf8')).toBe('package main\n// claude\n')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'editor-conflict.png') })
    // Compare: diferencias entre el disco y lo propio.
    await banner.locator('button', { hasText: 'Compare' }).click()
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toBeVisible()
    await expect(p.locator('.code-diffbar .seg button.on').first()).toHaveText('Disk')
    // Un guardado con la versión vieja no pisa: sigue el aviso.
    await p.keyboard.press('Control+S')
    await expect(banner).toBeVisible()
    expect(readFileSync(file, 'utf8')).toBe('package main\n// claude\n')
    // Reload: se descarta lo propio.
    await banner.locator('button', { hasText: 'Reload' }).click()
    await expect(banner).toHaveCount(0)
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toHaveCount(0)
    await expect(lines(p)).toContainText('// claude')
    await expect(lines(p)).not.toContainText('// mine')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toHaveCount(0)

    // Keep mine: el próximo guardado pisa esa versión del disco.
    await typeAtEnd(p, '// again')
    writeFileSync(file, 'package main\n// claude v2\n')
    await expect(banner).toBeVisible({ timeout: 6000 })
    await banner.locator('button', { hasText: 'Keep mine' }).click()
    await expect(banner).toHaveCount(0)
    expect(readFileSync(file, 'utf8')).toBe('package main\n// claude v2\n')
    await p.keyboard.press('Control+S')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toHaveCount(0)
    expect(readFileSync(file, 'utf8')).toContain('// again')
  })

  test('Diff compares with git HEAD and with the file as opened; untracked files are new', async () => {
    ctx = await launch({ files: { 'main.tf': TF, 'notes.txt': 'one\n' } })
    const p = ctx.page
    gitIn(ctx.cwd, 'init', '-q', '-b', 'main')
    gitIn(ctx.cwd, 'add', 'main.tf')
    gitIn(ctx.cwd, 'commit', '-q', '-m', 'init')
    writeFileSync(join(ctx.cwd, 'main.tf'), TF.replace('acme-logs', 'acme-logs-v2') + '# tags\n')
    await openFile(p, 'main.tf')
    const toggle = p.locator('.code-view:visible .doc-bar button', { hasText: /^Diff$/ })
    await toggle.click()
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toBeVisible()
    await expect(p.locator('.code-diffbar .seg button.on').first()).toHaveText('HEAD')
    await expect(p.locator('.code-stat')).toHaveText('+2 −1', { timeout: 10_000 })
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'editor-diff-head.png') })
    // Se sigue editando el lado modificado y se guarda desde la vista de diferencias.
    await p.locator('.code-view:visible .monaco-diff-editor .editor.modified .view-lines').click()
    await p.keyboard.press('Control+End')
    await p.keyboard.type('# from diff')
    await p.keyboard.press('Control+S')
    await expect(p.locator('.tabbar .doc-tab.on .doc-dirty')).toHaveCount(0)
    expect(readFileSync(join(ctx.cwd, 'main.tf'), 'utf8')).toContain('# from diff')
    // Desde que se abrió: solo lo que se escribió aquí.
    await p.locator('.code-diffbar .seg button', { hasText: 'On open' }).click()
    await expect(p.locator('.code-stat')).toHaveText('+1 −1', { timeout: 10_000 })
    // Inline.
    await p.locator('.code-diffbar .seg button', { hasText: 'Inline' }).click()
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toBeVisible()
    await expect(p.locator('.code-view:visible .monaco-diff-editor.side-by-side')).toHaveCount(0)
    await toggle.click()
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toHaveCount(0)

    // Un archivo sin seguir es nuevo: todo suma.
    await openFile(p, 'notes.txt')
    await p.locator('.code-view:visible .doc-bar button', { hasText: /^Diff$/ }).click()
    await expect(p.locator('.code-diffbar')).toContainText('New file')
    await expect(p.locator('.code-stat')).toHaveText('+1 −0', { timeout: 10_000 })

    // Click derecho en un archivo con cambios: "Open diff" abre la pestaña ya en la vista de diferencias.
    await p.locator('.code-view:visible .doc-bar button', { hasText: /^Diff$/ }).click()
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toHaveCount(0)
    await p.locator('aside.files .file-row', { has: p.locator('.file-name', { hasText: /^main\.tf$/ }) }).click({ button: 'right' })
    await p.locator('aside.files .file-menu .menu-item', { hasText: 'Open diff' }).click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText('main.tf')
    await expect(p.locator('.code-view:visible .monaco-diff-editor')).toBeVisible()
    await expect(p.locator('.code-diffbar .seg button.on').first()).toHaveText('HEAD')
  })

  test('closing a tab with unsaved changes asks first', async () => {
    ctx = await launch({ files: { 'run.sh': 'echo hi\n' } })
    const p = ctx.page
    await openFile(p, 'run.sh')
    await typeAtEnd(p, 'echo bye')
    await p.keyboard.press('Control+W')
    const dlg = p.locator('.modal.confirm')
    await expect(dlg).toContainText('unsaved changes')
    await dlg.locator('button', { hasText: 'Cancel' }).click()
    await expect(p.locator('.tabbar .doc-tab')).toHaveCount(1)
    await expect(lines(p)).toContainText('echo bye')
    await p.keyboard.press('Control+W')
    await p.locator('.modal.confirm button', { hasText: 'Discard and close' }).click()
    await expect(p.locator('.tabbar .doc-tab')).toHaveCount(0)
    expect(readFileSync(join(ctx.cwd, 'run.sh'), 'utf8')).toBe('echo hi\n')
  })
})

test.describe('File tabs: context menu', () => {
  const tabs = (p: Page) => p.locator('.tabbar .doc-tab')
  const names = (p: Page) => tabs(p).locator('.doc-tab-name').allTextContents()
  const row = (p: Page, name: string) =>
    p.locator('aside.files .file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) })
  const openFile = async (p: Page, name: string) => {
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await row(p, name).click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText(name)
  }
  const menuOf = async (p: Page, name: string) => {
    await tabs(p).filter({ hasText: name }).click({ button: 'right' })
    const menu = p.locator('.tab-menu')
    await expect(menu).toBeVisible()
    return menu
  }
  const item = (menu: ReturnType<Page['locator']>, label: string) => menu.locator('.menu-item', { hasText: new RegExp(`^${label}$`) })
  const FILES = { 'a.tf': 'a = 1\n', 'b.sh': 'echo b\n', 'c.yaml': 'c: 1\n', 'd.json': '{}\n' }
  const typeInA = async (p: Page) => {
    await tabs(p).filter({ hasText: 'a.tf' }).click()
    await p.locator('.code-view:visible .monaco-editor .view-lines').first().click()
    await p.keyboard.press('Control+End')
    await p.keyboard.type('# edit')
    await expect(tabs(p).filter({ hasText: 'a.tf' }).locator('.doc-dirty')).toBeVisible()
  }
  const fakeClip = (c: Ctx) =>
    c.app.evaluate(({ ipcMain }) => {
      const g = globalThis as { __clip?: string }
      ipcMain.removeHandler('clipboard:write')
      ipcMain.handle('clipboard:write', (_e, t: string) => {
        g.__clip = t
      })
    })
  const clip = (c: Ctx) => c.app.evaluate(() => (globalThis as { __clip?: string }).__clip)

  test('Close to the Right, Close Saved, Close Others and Close All; unsaved edits are never dropped silently', async () => {
    ctx = await launch({ files: FILES })
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    for (const n of ['a.tf', 'b.sh', 'c.yaml', 'd.json']) await openFile(p, n)
    expect(await names(p)).toEqual(['a.tf', 'b.sh', 'c.yaml', 'd.json'])
    await typeInA(p)

    // Close to the Right desde b.sh: se van c y d.
    let menu = await menuOf(p, 'b.sh')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'tab-menu.png') })
    await expect(menu.locator('.menu-item')).toHaveText([
      'Close', 'Close Others', 'Close to the Right', 'Close Saved', 'Close All',
      'Copy Path', 'Copy Relative Path', 'Reveal in Files panel', 'Show in folder', 'Open externally'
    ])
    await item(menu, 'Close to the Right').click()
    await expect.poll(() => names(p)).toEqual(['a.tf', 'b.sh'])

    // Esc cierra el menú sin hacer nada.
    await menuOf(p, 'b.sh')
    await p.keyboard.press('Escape')
    await expect(p.locator('.tab-menu')).toHaveCount(0)
    expect(await names(p)).toEqual(['a.tf', 'b.sh'])

    // Close Saved: b.sh se va, a.tf (con cambios) se queda, sin preguntar.
    menu = await menuOf(p, 'b.sh')
    await item(menu, 'Close Saved').click()
    await expect.poll(() => names(p)).toEqual(['a.tf'])
    await expect(p.locator('.modal.confirm')).toHaveCount(0)
    await openFile(p, 'b.sh')

    // Close Others desde b.sh: a.tf tiene cambios, se pide una confirmación que lo lista.
    menu = await menuOf(p, 'b.sh')
    await item(menu, 'Close Others').click()
    const dlg = p.locator('.modal.confirm')
    await expect(dlg).toContainText('a.tf')
    await expect(dlg).toContainText('unsaved changes')
    await dlg.locator('button', { hasText: 'Cancel' }).click()
    expect(await names(p)).toEqual(['a.tf', 'b.sh'])

    // Close All también pregunta; al descartar, el archivo en disco queda igual.
    menu = await menuOf(p, 'b.sh')
    await item(menu, 'Close All').click()
    await expect(p.locator('.modal.confirm')).toContainText('a.tf')
    await p.locator('.modal.confirm button', { hasText: 'Discard and close' }).click()
    await expect(tabs(p)).toHaveCount(0)
    expect(readFileSync(join(ctx.cwd, 'a.tf'), 'utf8')).toBe('a = 1\n')
  })

  test('Close Others keeps the chosen tab active; a Markdown tab with a draft also asks', async () => {
    ctx = await launch({ files: { ...FILES, 'notes.md': '# Notes\n' } })
    const p = ctx.page
    for (const n of ['notes.md', 'a.tf', 'b.sh']) await openFile(p, n)
    await tabs(p).filter({ hasText: 'notes.md' }).click()
    await p.locator('.doc-bar button', { hasText: /^Edit$/ }).click()
    await p.locator('.doc-bar .seg button', { hasText: /^Source$/ }).click()
    await p.locator('textarea.doc-editor').fill('# Notes\n\nmore\n')
    await expect(tabs(p).filter({ hasText: 'notes.md' }).locator('.doc-dirty')).toBeVisible()

    let menu = await menuOf(p, 'a.tf')
    await item(menu, 'Close Others').click()
    await expect(p.locator('.modal.confirm')).toContainText('notes.md')
    await p.locator('.modal.confirm button', { hasText: 'Cancel' }).click()
    expect(await names(p)).toEqual(['notes.md', 'a.tf', 'b.sh'])

    menu = await menuOf(p, 'a.tf')
    await item(menu, 'Close Others').click()
    await p.locator('.modal.confirm button', { hasText: 'Discard and close' }).click()
    await expect.poll(() => names(p)).toEqual(['a.tf'])
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText('a.tf')
    expect(readFileSync(join(ctx.cwd, 'notes.md'), 'utf8')).toBe('# Notes\n')
  })

  test('Copy Path and Copy Relative Path; Reveal in Files panel opens the folders down to the file', async () => {
    ctx = await launch({ files: { 'a.tf': 'a = 1\n' } })
    const p = ctx.page
    await fakeClip(ctx)
    mkdirSync(join(ctx.cwd, 'infra', 'envs', 'prod'), { recursive: true })
    writeFileSync(join(ctx.cwd, 'infra', 'envs', 'prod', 'main.tf'), 'x = 1\n')
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await row(p, 'infra').click()
    await row(p, 'envs').click()
    await row(p, 'prod').click()
    await openFile(p, 'main.tf')

    let menu = await menuOf(p, 'main.tf')
    await item(menu, 'Copy Path').click()
    await expect.poll(() => clip(ctx)).toBe(join(ctx.cwd, 'infra', 'envs', 'prod', 'main.tf'))
    menu = await menuOf(p, 'main.tf')
    await item(menu, 'Copy Relative Path').click()
    await expect.poll(() => clip(ctx)).toBe('infra/envs/prod/main.tf')

    // Con el panel en Artifacts y el árbol cerrado: Reveal cambia a Files y deja el archivo a la vista.
    await row(p, 'infra').click()
    await p.locator('.panel-tabs button', { hasText: 'Artifacts' }).click()
    await expect(p.locator('aside.files')).toHaveCount(0)
    menu = await menuOf(p, 'main.tf')
    await item(menu, 'Reveal in Files panel').click()
    await expect(p.locator('aside.files')).toBeVisible()
    await expect(row(p, 'main.tf')).toBeVisible()
    await expect(row(p, 'main.tf')).toBeInViewport()
  })
})

test.describe('Image viewer', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#c678dd"/><script>window.__svgRan = true</script></svg>'
  const open = async (p: Page, name: string) => {
    await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
    await p.locator('aside.files .file-row', { has: p.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) }).click()
    await expect(p.locator('.tabbar .doc-tab.on')).toContainText(name)
  }

  test('opens a PNG from the Files panel: dimensions, size, zoom and 100% / Fit', async () => {
    ctx = await launch()
    let p = ctx.page
    if (process.env.E2E_SHOTS) {
      await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 900))
      await p.evaluate(() => {
        localStorage.setItem('zoomApp', '1')
        localStorage.setItem('zoomChat', '1')
      })
      await p.reload()
      await p.waitForSelector('.tabbar')
      p = ctx.page
    }
    copyFileSync(join(ROOT, 'docs', 'screenshots', 'panel.png'), join(ctx.cwd, 'panel.png'))
    await open(p, 'panel.png')
    // Its real size (it is a README screenshot: it changes when they are made again), from the PNG header.
    const png = readFileSync(join(ROOT, 'docs', 'screenshots', 'panel.png'))
    const view = p.locator('.img-view:visible')
    await expect(view.locator('.img-dims')).toHaveText(`${png.readUInt32BE(16)} × ${png.readUInt32BE(20)} px`)
    await expect(view.locator('.img-meta')).toContainText('KB')
    await expect(p.locator('.code-view:visible')).toHaveCount(0)
    await expect(view.locator('.img-zoom')).toHaveText('Fit')
    const width = async () => (await view.locator('img').boundingBox())!.width
    // Ajustada: entra en el área y no pasa del tamaño real.
    const fit = await width()
    expect(fit).toBeLessThan(1920)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, 'image-viewer.png') })

    await view.locator('button', { hasText: '100%' }).click()
    await expect(view.locator('.img-zoom')).toHaveText('100%')
    expect(Math.round(await width())).toBe(1920)
    await view.getByRole('button', { name: 'Zoom out' }).click()
    await expect(view.locator('.img-zoom')).toHaveText('80%')
    expect(Math.round(await width())).toBe(1536)
    await view.getByRole('button', { name: 'Zoom in' }).click()
    await view.getByRole('button', { name: 'Zoom in' }).click()
    await expect(view.locator('.img-zoom')).toHaveText('125%')
    // Ctrl+rueda acerca.
    // (rueda sintética con ctrlKey: la de Playwright no siempre propaga el modificador)
    await view.locator('.img-stage').evaluate((el) =>
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }))
    )
    await expect(view.locator('.img-zoom')).not.toHaveText('125%')
    // Arrastrar mueve la imagen cuando es más grande que el área.
    const stage = view.locator('.img-stage')
    const before = await stage.evaluate((el) => el.scrollLeft)
    const box = (await stage.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.down()
    await p.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 4 })
    await p.mouse.up()
    expect(await stage.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before)
    await view.locator('button', { hasText: /^Fit$/ }).click()
    await expect(view.locator('.img-zoom')).toHaveText('Fit')
    expect(Math.abs((await width()) - fit)).toBeLessThan(1)
  })

  test('an SVG renders without running its scripts, and the viewer follows changes on disk', async () => {
    ctx = await launch({ files: { 'logo.svg': SVG } })
    const p = ctx.page
    await open(p, 'logo.svg')
    const view = p.locator('.img-view:visible')
    await expect(view.locator('.img-dims')).toHaveText('120 × 60 px')
    expect(await p.evaluate(() => (window as unknown as { __svgRan?: boolean }).__svgRan)).toBeUndefined()
    const src = await view.locator('img').getAttribute('src')
    expect(src).toMatch(/^data:image\/svg\+xml;base64,/)
    // Cambia en disco: se vuelve a leer.
    writeFileSync(join(ctx.cwd, 'logo.svg'), SVG.replace('width="120" height="60"', 'width="200" height="50"'))
    await expect(view.locator('.img-dims')).toHaveText('200 × 50 px', { timeout: 8000 })
  })

  test('a file that is too large says so and offers Open externally', async () => {
    ctx = await launch()
    const p = ctx.page
    writeFileSync(join(ctx.cwd, 'huge.png'), Buffer.alloc(10 * 1024 * 1024 + 1))
    await open(p, 'huge.png')
    await expect(p.locator('.img-view:visible .img-error')).toContainText('too large')
    await expect(p.locator('.img-view:visible .img-error button', { hasText: 'Open externally' })).toBeVisible()
  })
})

test("the code editor's right-click menu has the theme's background and readable text", async () => {
  ctx = await launch({ files: { 'values.yaml': 'replicas: 2\nimage: acme/api\n' } })
  const p = ctx.page
  await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
  await p.locator('aside.files .file-row', { has: p.locator('.file-name', { hasText: /^values\.yaml$/ }) }).click()
  await expect(p.locator('.code-view:visible .monaco-editor').first()).toBeVisible({ timeout: 15_000 })
  await p.locator('.code-view:visible .monaco-editor .view-lines').first().click({ button: 'right' })
  // In the page, not inside a shadow root: there the theme's colors did not reach it and it had no background.
  const menu = p.locator('.monaco-menu-container .monaco-menu')
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('Command Palette')
  const look = await menu.evaluate((m) => {
    let bg = 'rgba(0, 0, 0, 0)'
    for (let e: Element | null = m; e && bg === 'rgba(0, 0, 0, 0)'; e = e.parentElement) bg = getComputedStyle(e).backgroundColor
    return { bg, color: getComputedStyle(m.querySelector('.action-label')!).color }
  })
  expect(look.bg).not.toBe('rgba(0, 0, 0, 0)')
  expect(look.color).not.toBe('rgb(0, 0, 0)')
  await p.keyboard.press('Escape')
})

test("a Claude reply that arrives live animates in once; history and replies seen later do not", async () => {
  ctx = await launch()
  const p = ctx.page
  await expect(p.locator('.msg.assistant').first()).toBeVisible()
  await expect(p.locator('.msg.assistant.fresh')).toHaveCount(0)
  await prompt(ctx, 'work')
  const reply = p.locator('.msg.assistant', { hasText: 'All 42 tests pass.' })
  await expect(reply).toHaveClass(/fresh/, { timeout: 15_000 })
  const anim = await reply.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { name: cs.animationName, ms: parseFloat(cs.animationDuration) * 1000 }
  })
  expect(anim.name).toBe('msg-in')
  expect(anim.ms).toBeLessThanOrEqual(250)
  await p.waitForTimeout(3200)
  await p.locator('.tabbar .tab', { hasText: 'Terminal' }).click()
  await p.locator('.tabbar .tab', { hasText: 'Rendered' }).click()
  await expect(reply).toBeVisible()
  await expect(p.locator('.msg.assistant.fresh')).toHaveCount(0)
})

test('while Claude streams the reply (the CLI hides its activity line), Rendered keeps the activity block', async () => {
  ctx = await launch()
  const p = ctx.page
  await prompt(ctx, 'stream')
  await expect(p.locator('.activity-label')).toHaveText('Leavening…')
  // After a second the CLI shows only the text coming in, without the activity line (for about 3 seconds).
  await p.waitForTimeout(1800)
  await expect(p.locator('.activity-label')).toHaveText('Leavening…')
  await expect(p.locator('.activity-detail')).toHaveText('writing the reply')
  await expect(p.locator('.msg.assistant', { hasText: 'Lighthouse fact 6.' })).toBeVisible({ timeout: 10_000 })
  await expect(p.locator('.activity')).toHaveCount(0)
})

import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

// Banco de pruebas de rendimiento (no es parte de la suite; npm run perf): 9 sesiones, una carpeta de 27 000
// archivos, conversaciones largas con imágenes. Mide CPU por proceso, latencia al escribir, demora del proceso
// principal y el cambio de sesión.
const ROOT = resolve(import.meta.dirname, '../..')
const FAKE = join(import.meta.dirname, 'fake-claude.mjs')
test.skip(!process.env.PERF, 'perf bench only')

function bigFolder(dir: string, n: number) {
  for (let d = 0; d < n / 100; d++) {
    const sub = join(dir, `area${d % 20}`, `mod${d}`)
    mkdirSync(sub, { recursive: true })
    for (let f = 0; f < 100; f++) writeFileSync(join(sub, `f${f}.tf`), `x = ${f}\n`)
  }
}

function transcript(id: string, cwd: string, n: number): string {
  const img = readFileSync(join(ROOT, 'docs/screenshots/rendered.png')).toString('base64')
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const at = new Date(Date.now() - (n - i) * 2000).toISOString()
    const b = { sessionId: id, cwd, timestamp: at }
    out.push(JSON.stringify({ ...b, type: 'user', message: { role: 'user', content: `Question ${i}` } }))
    out.push(JSON.stringify({ ...b, type: 'assistant', message: { id: 'r' + i, role: 'assistant', content: [{ type: 'tool_use', id: 't' + i, name: 'Bash', input: { command: `cat area${i % 20}/mod${i}/f1.tf`, description: 'Read' } }] } }))
    out.push(JSON.stringify({ ...b, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: 'x = 1\n'.repeat(40) }] }, toolUseResult: { stdout: 'x = 1\n'.repeat(40), stderr: '' } }))
    out.push(JSON.stringify({ ...b, type: 'assistant', message: { id: 'a' + i, role: 'assistant', content: [{ type: 'text', text: `Answer ${i}.\n\n- one\n- two\n\n\`\`\`hcl\nresource "x" "y" { a = ${i} }\n\`\`\`\n` }] } }))
    if (i % 100 === 0) out.push(JSON.stringify({ ...b, type: 'user', message: { role: 'user', content: [{ type: 'text', text: `[Image #${i}]` }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img } }] } }))
  }
  return out.join('\n') + '\n'
}

let app: ElectronApplication
test.afterEach(async () => {
  await app?.close().catch(() => {})
})

function procs(pid: number): string {
  // CPU por proceso de esta instancia (principal, ventana, GPU), en una muestra de 6 s.
  const tree = (p: string): string[] => [p, ...execSync(`pgrep -P ${p} || true`).toString().trim().split('\n').filter(Boolean).flatMap(tree)]
  const all = tree(String(pid)).filter((p) => { try { return !/fake-claude|zsh|bash/.test(readFileSync(`/proc/${p}/cmdline`, 'utf8')) } catch { return false } }).join(',')
  const out = execSync(`top -b -n 2 -d 6 -p ${all} | awk '/^top -/{n++} n==2' | tail -n +8`).toString()
  const rows = out.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length > 8)
  const type = (p: string) => {
    try {
      const c = readFileSync(`/proc/${p}/cmdline`, 'utf8')
      return /type=renderer/.test(c) ? 'renderer' : /type=gpu/.test(c) ? 'gpu' : /type=utility/.test(c) ? 'utility' : /type=/.test(c) ? 'other' : 'main'
    } catch {
      return '?'
    }
  }
  const sum: Record<string, number> = {}
  for (const r of rows) sum[type(r[0])] = (sum[type(r[0])] ?? 0) + Number(r[8])
  return Object.entries(sum).filter(([k]) => k !== 'other').map(([k, v]) => `${k} ${v.toFixed(1)}%`).join('  ')
}

test('PERF bench', async () => {
  test.setTimeout(600_000)
  const T0 = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'betools-perf-'))
  const home = join(root, 'home')
  const ud = join(root, 'userdata')
  mkdirSync(ud, { recursive: true })
  const sessions = []
  for (let s = 0; s < 9; s++) {
    const cwd = join(home, 'work', `proj${s}`)
    mkdirSync(cwd, { recursive: true })
    if (s === 0) bigFolder(cwd, Number(process.env.PERF_FILES ?? 27000))
    else bigFolder(cwd, 1000)
    const id = randomUUID()
    const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${id}.jsonl`), transcript(id, cwd, s < 3 ? 1500 : 300))
    const now = new Date().toISOString()
    sessions.push({ id, name: `s${s}`, cwd, createdAt: now, lastActiveAt: now })
  }
  writeFileSync(join(ud, 'sessions.json'), JSON.stringify({ folders: [], sessions, selectedId: sessions[0].id, commands: [] }))
  writeFileSync(join(ud, 'settings.json'), JSON.stringify({ closeToTray: false, autostart: false, notifications: false, eagerStart: false, remoteControl: false }))
  app = await electron.launch({ args: [ROOT, `--user-data-dir=${ud}`], cwd: ROOT, env: { ...process.env, HOME: home, CLAWHIP_CLAUDE_BIN: FAKE, FAKE_LOG: join(root, 'fake.log'), ELECTRON_ENABLE_LOGGING: '0' } as Record<string, string> })
  const p: Page = await app.firstWindow()
  await p.waitForSelector('.tabbar')
  const pid = app.process().pid!
  console.log('launched at', ((Date.now() - T0) / 1000).toFixed(0), 's')
  // Visitar todas las sesiones (como al reiniciar y abrirlas), y volver a la grande.
  const items = p.locator('.sidebar .session')
  for (let i = 0; i < 9; i++) {
    await items.nth(i).click().catch(() => {})
    await p.waitForTimeout(800)
  }
  console.log('visited all sessions at', ((Date.now() - T0) / 1000).toFixed(0), 's')
  await items.nth(0).click()
  await p.waitForTimeout(4000)
  console.log('A Rendered + Artifacts (idle):    ', procs(pid))
  await p.locator('.panel-tabs button', { hasText: 'Files' }).click()
  await p.waitForTimeout(3000)
  console.log('B Rendered + Files (idle):        ', procs(pid))
  // Escribir mientras tanto: latencia por tecla (de keydown a que el texto aparece en la caja).
  const box = p.locator('.composer textarea')
  await box.click()
  const lat: number[] = []
  for (let i = 0; i < 40; i++) {
    const t0 = Date.now()
    await p.keyboard.type('a')
    await p.waitForFunction((n) => (document.querySelector('.composer textarea') as HTMLTextAreaElement).value.length >= n, i + 1)
    lat.push(Date.now() - t0)
    await p.waitForTimeout(150)
  }
  lat.sort((a, b) => a - b)
  console.log(`C typing latency ms: p50 ${lat[20]} p90 ${lat[36]} max ${lat[39]}`)
  console.log('D Rendered + Files after typing:  ', procs(pid))
  // Event loop del proceso principal: demora máxima de un timer de 10 ms durante 12 s.
  const lag = await app.evaluate(async () => {
    let max = 0
    let last = Date.now()
    await new Promise<void>((r) => {
      const t = setInterval(() => {
        const now = Date.now()
        max = Math.max(max, now - last - 10)
        last = now
      }, 10)
      setTimeout(() => (clearInterval(t), r()), 12000)
    })
    return max
  })
  console.log('E main event-loop max lag ms:     ', lag)
  // Cambiar de sesión: de una chica a una de las grandes (1500 mensajes, imágenes), ida y vuelta.
  const sw: number[] = []
  for (let r = 0; r < 4; r++) {
    for (const k of [5, 1]) {
      const t0 = Date.now()
      await items.nth(k).click()
      await p.waitForFunction(() => document.querySelectorAll('.conversation .msg').length > 0)
      await p.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))))
      if (k === 1) sw.push(Date.now() - t0)
    }
  }
  console.log('F switch to a big session ms:     ', sw.join(' '))
  {
    const c2 = await p.context().newCDPSession(p)
    await c2.send('Performance.enable')
    const m = async () => Object.fromEntries((await c2.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    await items.nth(5).click()
    await p.waitForTimeout(500)
    const a0 = await m()
    await items.nth(1).click()
    await p.waitForFunction(() => document.querySelectorAll('.conversation .msg').length > 0)
    await p.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))))
    const b0 = await m()
    const d = (k: string) => ((b0[k] - a0[k]) * 1000).toFixed(0)
    console.log(`   switch breakdown ms: task ${d('TaskDuration')} script ${d('ScriptDuration')} layout ${d('LayoutDuration')} style ${d('RecalcStyleDuration')}; msgs ${await p.locator('.conversation .msg').count()} nodes ${b0.Nodes}`)
  }
  // Perfil de un cambio de sesión.
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
  await items.nth(5).click()
  await p.waitForTimeout(500)
  await cdp.send('Profiler.start')
  await items.nth(1).click()
  await p.waitForFunction(() => document.querySelectorAll('.conversation .msg').length > 0)
  await p.waitForTimeout(300)
  const { profile } = await cdp.send('Profiler.stop')
  const byId = new Map(profile.nodes.map((x: any) => [x.id, x]))
  const self = new Map<string, number>()
  profile.samples!.forEach((id: number, i: number) => {
    const f = (byId.get(id) as any).callFrame
    const k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`
    self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas![i] ?? 0))
  })
  ;[...self.entries()].filter(([k]) => !/^\((idle|program)\)/.test(k)).sort((x, y) => y[1] - x[1]).slice(0, 15).forEach(([k, v]) => console.log(`   ${(v / 1000).toFixed(0)}ms ${k}`))
  const heap = await p.evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1e6)
  console.log('G renderer JS heap MB:            ', heap.toFixed(0))
})

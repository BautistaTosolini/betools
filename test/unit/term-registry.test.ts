import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it } from 'vitest'
import { dimMask, onScreen, readActivity, readCliInput, readLive, readQueued, readWork, registerTerm, screenLines } from '../../src/renderer/src/term-registry'

// La pantalla se arma con una terminal headless real (misma lógica de buffer que la de la app) y secuencias
// ANSI como las de Claude Code (p. ej. texto atenuado con ESC[2m).
const RULE = '─'.repeat(60)
const DIM = (s: string) => `\x1b[2m${s}\x1b[22m`

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((f) => f()))

async function screen(lines: string[], id = 'x', rows = 20): Promise<Terminal> {
  const term = new Terminal({ cols: 60, rows, allowProposedApi: true })
  await new Promise<void>((r) => term.write(lines.join('\r\n'), r))
  cleanups.push(registerTerm(id, term as never))
  return term
}

describe('screen reading', () => {
  it('returns the visible lines and notifies listeners on writes', async () => {
    const term = await screen(['hola', 'mundo'])
    expect(screenLines('x').slice(0, 2)).toEqual(['hola', 'mundo'])
    expect(screenLines('missing')).toEqual([])
    let n = 0
    cleanups.push(onScreen('x', () => n++))
    await new Promise<void>((r) => term.write('!', r))
    expect(n).toBeGreaterThan(0)
  })

  it('marks dim cells', async () => {
    await screen([`❯ ${DIM('Try "fix lint"')}`])
    const mask = dimMask('x', 0)
    expect(mask[0]).toBe(false)
    expect(mask[2]).toBe(true)
  })
})

describe('readCliInput', () => {
  it('treats the dim placeholder of an empty prompt as empty', async () => {
    await screen(['● listo', RULE, `❯ ${DIM('Try "how do I log an error?"')}`, RULE, '  ⏵⏵ auto mode on'])
    expect(readCliInput('x')).toEqual({ text: '', lines: 1, collapsed: false })
  })

  it('the cursor on the first letter of the placeholder does not make it typed text', async () => {
    await screen([RULE, `❯ \x1b[7mP\x1b[27m${DIM('ress up to edit queued messages')}`, RULE])
    expect(readCliInput('x')?.text).toBe('')
    await screen([RULE, '❯ \x1b[7mP\x1b[27m', RULE], 'one')
    expect(readCliInput('one')?.text).toBe('P')
  })

  it('reads typed text, including several lines', async () => {
    await screen(['● listo', RULE, '❯ primera línea', '  segunda línea', RULE])
    expect(readCliInput('x')).toEqual({ text: 'primera línea\nsegunda línea', lines: 2, collapsed: false })
  })

  it('flags pasted blocks and images that cannot be read back as text', async () => {
    await screen([RULE, '❯ mira [Pasted text #1 +20 lines] y [Image #2]', RULE])
    expect(readCliInput('x')?.collapsed).toBe(true)
  })

  it('returns null when there is no prompt box (e.g. a dialog is open)', async () => {
    await screen([RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'])
    expect(readCliInput('x')).toBeNull()
  })
})

// Screens captured from the real CLI (2.1.336 and 2.1.348), shortened to 60 columns.
const QUESTION_LAST = [
  RULE,
  '←  ☒ Fruits  ☐ Size  ✔ Submit  →',
  '',
  'Which size?',
  '',
  '  1. S',
  '     Small',
  '  2. M',
  '     Medium',
  '  3. Type something.',
  RULE,
  '❯ 4. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'
]

describe('a question with the cursor on its last option', () => {
  it('is not mistaken for text typed in the prompt', async () => {
    await screen(['● ok', ...QUESTION_LAST])
    expect(readCliInput('x')).toBeNull()
    expect(readLive('x')).toBeNull()
  })

  it('still reads a draft that looks like an option', async () => {
    await screen(['● ok', RULE, '❯ 4. Chat about this', RULE, '  ⏵⏵ auto mode on'])
    expect(readCliInput('x')?.text).toBe('4. Chat about this')
  })
})

describe('update notice', () => {
  const at = (row: string) => [...row.padStart(58)].join('')
  const work = (row: string) => ['✻ Twisting… (8s · ↓ 903 tokens)', '  ⎿  ☐ Run the tests', row, RULE, '❯ ', RULE, '  ⏵⏵ auto mode on']

  it.each([
    ['✔ Update installed · Restart to update', 'ready'],
    ['◐ medium · /effort · ✔ Update installed · restart to apply', 'ready'],
    ['✗ Auto-update failed · Run claude doctor', 'failed'],
    ['Update available · run: brew upgrade', 'available']
  ])('%s', async (row, kind) => {
    await screen(work(at(row)))
    const live = readLive('x')
    expect(live?.update?.kind).toBe(kind)
    expect(live?.update?.text).toMatch(/^(Auto-u|U)pdate/)
    expect(live?.lines).toEqual(['⎿  ☐ Run the tests'])
  })

  it('shows while idle, and other status text in that row is not live progress', async () => {
    await screen(['● ok', '', at('✔ Update installed · Restart to update'), RULE, '❯ ', RULE])
    expect(readLive('x')?.update?.kind).toBe('ready')
  })

  it('drops the effort hint and keeps a task that mentions an update', async () => {
    await screen(work(at('◐ medium · /effort')))
    expect(readLive('x')).toMatchObject({ lines: ['⎿  ☐ Run the tests'], update: null })
    await screen(work('     ☐ Check the Update available banner'))
    expect(readLive('x')).toMatchObject({ lines: ['⎿  ☐ Run the tests', '   ☐ Check the Update available banner'], update: null })
  })
})

describe('readQueued', () => {
  it('reads messages sent while Claude works, single and multi-line', async () => {
    await screen([
      '✻ Pondering… (3s)',
      '❯ revisa también los tests',
      '  ⎿ Queued · Claude reads it next',
      '❯ y después',
      '  el README',
      '  ⎿ Queued',
      RULE,
      '❯ ',
      RULE
    ])
    expect(readQueued('x')).toEqual(['revisa también los tests', 'y después\nel README'])
  })
})

describe('messages and the activity line', () => {
  const ACT = '✽ Gallivanting… (21s · ↓ 1.6k tokens)'
  it('shows every queued message, though only the last one is marked (2.1.348)', async () => {
    await screen(['● Sleeping', '  ⎿  $ sleep 6', '', '❯ first', '', '❯ second', '   with two lines', '  ⎿  Queued · ctrl+x ctrl+s to send now', '', ACT, RULE, '❯ ', RULE])
    expect(readQueued('x')).toEqual(['first', 'second\n with two lines'])
    await screen(['❯ the sent prompt', '', '  Sleeping for 6 seconds', '', '❯ first', '  ⎿  Queued', '', ACT, RULE, '❯ ', RULE])
    expect(readQueued('x')).toEqual(['first'])
  })

  it('never takes the activity line as a draft or as part of a queued message', async () => {
    // A divider of the conversation above a message, and a prompt box in shell mode ("!").
    await screen([RULE, '❯ my message', '', ACT, RULE, '! ls', RULE])
    expect(readCliInput('x')).toBeNull()
    await screen(['❯ my message', '', ACT, '  ⎿  Queued', RULE, '❯ ', RULE])
    expect(readQueued('x')).toEqual([])
  })
})

describe('readActivity', () => {
  it('reads the spinner line with detail and the tip below it', async () => {
    await screen(['✶ Harmonizing… (11m 26s · ↓ 57.5k tokens)', '  ⎿  Tip: Use /btw for side questions', RULE, '❯ ', RULE])
    expect(readActivity('x')).toEqual({ label: 'Harmonizing…', detail: '11m 26s · ↓ 57.5k tokens', tip: 'Tip: Use /btw for side questions' })
  })

  it('returns null without a spinner line', async () => {
    await screen(['● Listo.', RULE, '❯ ', RULE])
    expect(readActivity('x')).toBeNull()
  })
})

describe('readLive', () => {
  const working = [
    '● Voy a revisar el código.',
    '',
    '✻ Pondering… (12s · ↓ 300 tokens · esc to interrupt)',
    '  ⎿  ☒ Leer el parser',
    '     ☐ Agregar la zona en vivo',
    '',
    '  ● Explore(Buscar componentes) · 3 tool uses',
    '  ⎿  Tip: Use /btw to ask a side question',
    '❯ mensaje encolado',
    '  ⎿ Queued · Claude reads it next',
    RULE,
    '❯ ',
    RULE,
    '  ⏵⏵ auto mode on · 1 background task',
    '  ? for shortcuts'
  ]

  it('returns what is drawn between the activity line and the prompt, without tip or queued messages', async () => {
    await screen(working)
    expect(readLive('x')).toEqual({
      lines: ['⎿  ☒ Leer el parser', '   ☐ Agregar la zona en vivo', '', '● Explore(Buscar componentes) · 3 tool uses'],
      footer: ['⏵⏵ auto mode on · 1 background task'],
      update: null
    })
  })

  it('returns only the footer when Claude is idle', async () => {
    await screen(['● Listo.', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)'])
    expect(readLive('x')).toEqual({ lines: [], footer: ['⏵⏵ auto mode on (shift+tab to cycle)'], update: null })
  })

  it('shows nothing live once the turn is done, even with an older activity-like line above the reply', async () => {
    await screen([
      '✻ Watching build… (2m · ↓ 1k tokens)',
      '● The ACME-7 deploy is waiting for approval.',
      '  https://ci.acme.example/builds/42',
      '',
      '✻ Cogitated for 18s · done 4:24 PM · 1 shell still running',
      RULE,
      '❯ ',
      RULE,
      '  ⏵⏵ auto mode on · 1 shell'
    ])
    expect(readLive('x')).toEqual({ lines: [], footer: ['⏵⏵ auto mode on · 1 shell'], update: null })
  })

  it('returns null when a dialog replaces the prompt', async () => {
    await screen([RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'])
    expect(readLive('x')).toBeNull()
  })
})

describe('readLive in a narrow window', () => {
  it('the status row, cut and at the margin, is not live progress', async () => {
    await screen(['✻ Doodling…', '', '◐ medium ·…', RULE, '❯ ', RULE, '  ⏵⏵ auto ·'], 'cut')
    expect(readLive('cut')?.lines).toEqual([])
  })
})

describe('readWork', () => {
  const box = (footer: string) => [RULE, '❯ ', RULE, footer]
  it('knows Claude works by the footer or by its activity line', async () => {
    await screen(['❯ hi', '✻ Doodling…', ...box('  ⏵⏵ auto mode on · esc to interrupt')])
    expect(readWork('x')).toEqual({ footer: true, spinner: true })
    await screen(['❯ hi', '· Doodling… (5s · ↓ 20 tokens)', ...box('  ⏵⏵ auto')], 'narrow')
    expect(readWork('narrow')).toEqual({ footer: false, spinner: true })
  })
  it('text of a reply, a finished turn and an interruption are not work; a dialog says nothing', async () => {
    await screen(['● Reading the files…', ...box('  ⏵⏵ auto mode on')])
    expect(readWork('x')).toEqual({ footer: false, spinner: false })
    await screen(['✻ Doodling…', '✻ Worked for 3s · done 10:15 AM', ...box('  ⏵⏵ auto mode on')], 'done')
    expect(readWork('done')?.spinner).toBe(false)
    await screen(['✻ Doodling…', '∷ Interrupted · What should Claude do instead?', ...box('  ⏵⏵ auto mode on')], 'int')
    expect(readWork('int')?.spinner).toBe(false)
    await screen([RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], 'menu')
    expect(readWork('menu')).toBeNull()
  })
})

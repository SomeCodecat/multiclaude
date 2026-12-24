import { expect, mock, test } from 'claude-code/testing'

// One pane, id `multiclaude`, drawn the same way whatever tab is up.
const at = (bodyColumns: number) => ({
  plugin: 'multiclaude', component: 'Pane', requestId: 'multiclaude', surface: 'terminal',
  props: { title: 'multiclaude', isFocused: true, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 40, contentRows: 40 } },
} as const)
type On = Parameters<Parameters<typeof test>[1]>[1]
type Answer = string | { exitCode: number; stdout?: string; stderr?: string } | Error
const engine = (on: On, scripts: (argv: string) => Answer | undefined = () => undefined, o: { stored?: Record<string, unknown>; placed?: boolean; ownClock?: boolean; slow?: (a: string) => Promise<unknown> | undefined } = {}) => {
  const ran: string[] = [], opened: string[] = [], toasts: string[] = [], commands: Record<string, { isHidden?: boolean; immediate?: boolean }> = {}
  const stored = o.stored ?? {}
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => { commands[e.name] = e as never; return { value: { command: e.name } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  if (!o.ownClock) on('clock.every', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : stored[e.key] }))
  on('store.set', (_, e) => { stored[e.key] = e.value; return { value: undefined } })
  on('ui.open', (_, e) => { opened.push(e.id); return { value: o.placed === false ? { isPlaced: false, reason: 'no surface' } : { isPlaced: true } } })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('command.run', () => { throw new Error('a display command reached the skill') })
  on('process.run', async (_, e) => {
    const a = e.argv.join(' ').replace(/^node \S*\//, '')
    ran.push(a)
    await o.slow?.(a)
    const r = /^addons\.mjs start/.test(a) ? '{"pi":true}' : scripts(a) ?? ''
    if (r instanceof Error) throw r
    const v = typeof r === 'string' ? { exitCode: 0, stdout: r } : r
    return { value: { exitCode: v.exitCode, stdout: v.stdout ?? '', stderr: (v as { stderr?: string }).stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { ran, opened, toasts, commands, stored }
}
const start = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
type Ui = { find: (q: never) => Promise<{ text?: string } | undefined>; findAll: (q: never) => Promise<{ text?: string; props?: Record<string, unknown> }[]> }
const line = async (ui: unknown, key: string) => (await (ui as Ui).find({ type: 'Box', key } as never))?.text ?? ''
const all = async (ui: unknown) => (await (ui as Ui).findAll({ type: 'Text' } as never)).map(t => t.text ?? '').join('\n')
const has = async (ui: unknown, re: RegExp) => { for (let i = 0; i < 60; i++) { if (re.test(await all(ui))) return true; await sleep(5) } return false }

const TABS = ['models', 'jobs', 'wallets', 'usage', 'results', 'settings', 'setup', 'help', 'shadows']

test('every tab has the same header and a last line with its keys, at 60 and at 140 columns', async ($, on) => {
  engine(on)
  await $.session.start(start)
  for (const columns of [60, 140]) {
    const names = new Set<string>()
    for (const tab of TABS) {
      await $.command.run({ command: 'multiclaude', args: tab } as never)
      const ui = await $.ui.mount(at(columns) as never)
      names.add(await line(ui, 'name'))
      const tabs = await line(ui, 'tabs')
      expect(tabs.toLowerCase()).toContain(tab)
      expect(tabs.length).toBeLessThanOrEqual(columns)
      expect((await line(ui, 'state')).length).toBeGreaterThan(0)
      const keys = await line(ui, 'keys')
      for (const b of await (ui as unknown as Ui).findAll({ type: 'Button' } as never)) if (/^[a-z]$/.test(String(b.props?.hotkey ?? ''))) expect(keys).toContain(b.text ?? '?')
      expect(keys).toContain('tab')
      await ui.unmount()
    }
    expect(names.size).toBe(1)
  }
})

test('in the short pane below the chat the keys stand above the rows, where they are seen without scrolling', async ($, on) => {
  engine(on)
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'help' } as never)
  const order = async (placement: string) => {
    const ui = await $.ui.mount({ ...at(96), props: { ...at(96).props, placement } } as never)
    const boxes = (await (ui as unknown as Ui).findAll({ type: 'Box' } as never)).map(b => (b as { key?: string }).key).filter(k => k === 'keys' || k === 'body')
    await ui.unmount()
    return boxes
  }
  expect(await order('dock')).toEqual(['body', 'keys'])
  expect(await order('inline')).toEqual(['keys', 'body'])
})

test('[ and ] change the tab and go round', async ($, on) => {
  engine(on)
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'jobs' } as never)
  const ui = await $.ui.mount(at(100) as never)
  const seen: string[] = []
  for (let i = 0; i < TABS.length; i++) { await ui.press({ key: 'next-tab' }); seen.push((await ui.find({ key: 'active-tab' } as never))?.text?.trim().toLowerCase() ?? '') }
  expect([...seen].sort()).toEqual([...TABS].sort())
  await ui.press({ key: 'prev-tab' })
  expect((await ui.find({ key: 'active-tab' } as never))?.text?.trim().toLowerCase()).toBe(seen[TABS.length - 2])
  await ui.unmount()
})

test('a letter means the same on every tab, and no key is on two things of one tab', async ($, on) => {
  engine(on)
  await $.session.start(start)
  const meaning = new Map<string, string>()
  for (const tab of TABS) {
    await $.command.run({ command: 'multiclaude', args: tab } as never)
    const ui = await $.ui.mount(at(140) as never)
    const here = new Set<string>()
    for (const b of await (ui as unknown as Ui).findAll({ type: 'Button' } as never)) {
      const hotkey = b.props?.hotkey as string | undefined, key = String(b.props?.key ?? (b as { key?: string }).key)
      if (!hotkey) continue
      expect(here.has(hotkey)).toBe(false)
      here.add(hotkey)
      if (/^[a-z]$/.test(hotkey)) { expect(meaning.get(hotkey) ?? key).toBe(key); meaning.set(hotkey, key) }
    }
    await ui.unmount()
  }
  expect(meaning.size).toBeGreaterThan(5)
})

test('a 300-character job name keeps the header and its own row on one line each', async ($, on) => {
  engine(on)
  on('agent.spawn', () => ({ agentId: 'a1', model: 'claude-sonnet-5-6' }) as never)
  await $.session.start(start)
  await $.agent.spawn({ description: 'x'.repeat(300), prompt: 'do it please, all of it', subagentType: 'general-purpose' } as never).catch(() => undefined)
  await $.command.run({ command: 'multiclaude', args: 'jobs' } as never)
  const ui = await $.ui.mount(at(60) as never)
  expect((await line(ui, 'tabs')).length).toBeLessThanOrEqual(60)
  expect((await line(ui, 'state')).length).toBeLessThanOrEqual(60)
  await ui.unmount()
})

test('a tab whose script fails says what failed and what to do; the old figures stay', async ($, on) => {
  let broken = false
  engine(on, a => /^scorecard\.mjs/.test(a) ? broken ? { exitCode: 1, stderr: 'runs.jsonl is locked' }
    : JSON.stringify({ rows: [{ delegate: 'codex', model: 'gpt-test', runs: 4, ok: 4, infra: 0, stuck: 0, failed: 0, pass: 3, rework: 1, fail: 0, graded: 4 }], bakeoffs: [], ungraded: [] })
    : /^failures\.mjs/.test(a) ? '[]' : undefined)
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'results' } as never)
  const ui = await $.ui.mount(at(100) as never)
  expect(await has(ui, /gpt-test/)).toBe(true)
  broken = true
  await ui.press({ key: 'refresh' })
  expect(await has(ui, /runs\.jsonl is locked/)).toBe(true)
  expect(await has(ui, /gpt-test/)).toBe(true)
  await ui.unmount()
})

test('/multiclaude opens the window and returns no text; an unknown tab gets one line with the names', async ($, on) => {
  const { opened, commands } = engine(on)
  await $.session.start(start)
  const r = await $.command.run({ command: 'multiclaude', args: '' } as never)
  expect(r.text).toBeUndefined()
  expect(opened).toEqual(['multiclaude'])
  const bad = await $.command.run({ command: 'multiclaude', args: 'walets' } as never)
  expect(bad.text).toMatch(/jobs.*wallets.*usage/)
  expect((bad.text ?? '').split('\n').length).toBe(1)
  expect(bad.isTextDisplayOnly).toBe(true)
  expect(commands.multiclaude?.immediate).toBe(true)
  expect(commands.delegates?.isHidden).toBe(true)
  expect(commands.wallets?.isHidden).toBe(true)
  await $.command.run({ command: 'delegates', args: '' } as never)
  await $.command.run({ command: 'wallets', args: '' } as never)
  await $.command.run({ command: 'multiclaude:setup', args: '' } as never)
  expect(opened).toEqual(['multiclaude', 'multiclaude', 'multiclaude', 'multiclaude'])
})

test('a display command whose script fails, throws or times out is one line, never the skill', async ($, on) => {
  let how: Answer = ''
  engine(on, a => /^(accounts|shadow|setup)\.mjs/.test(a) ? how : undefined)
  await $.session.start(start)
  const answers: [Answer, RegExp][] = [
    [{ exitCode: 1, stderr: 'first\nstore is locked' }, /store is locked/],
    [new Error('spawn ENOENT'), /failed: /],
    [{ exitCode: 1 }, /failed: exit 1/],
  ]
  for (const [answer, says] of answers) for (const [command, args] of [['multiclaude', 'accounts list'], ['multiclaude', 'shadow 7d'], ['multiclaude:setup', 'check']]) {
    how = answer
    const r = await $.command.run({ command, args } as never)
    expect(r.text).toMatch(says)
    expect((r.text ?? '').split('\n').length).toBe(1)
    expect(r.isTextDisplayOnly).toBe(true)
  }
})

test('where no pane can be shown, /multiclaude <tab> prints the tab as text, display-only', async ($, on) => {
  const { ran } = engine(on, a => /^show\.mjs wallets/.test(a) ? 'CODEX 5h 12%\n' : undefined, { placed: false })
  await $.session.start(start)
  const r = await $.command.run({ command: 'multiclaude', args: 'wallets' } as never)
  expect(r.text).toContain('CODEX 5h 12%')
  expect(r.isTextDisplayOnly).toBe(true)
  expect(ran.some(a => /^show\.mjs wallets/.test(a))).toBe(true)
  const settings = await $.command.run({ command: 'multiclaude', args: 'settings' } as never)
  expect(settings.text).toMatch(/Subagent steering\s+advise/)
})

// ── what the review of the window found (each of these failed first) ──
const ACC = (enabled: boolean) => JSON.stringify({ config: { auto: { enabled } }, accounts: [1, 2].map(n => ({ slot: String(n), email: `a${n}@x`, active: n === 1, disabled: false, usage: { fiveHour: { pct: 1, resetsAt: null }, sevenDay: { pct: 2, resetsAt: null } } })) })
const FACTS = { ageSec: 5, claude: { pool: 2, fiveHour: 1, sevenDay: 2, active: '1', auto: false }, codex: { windows: [{ label: '5h', pct: 37 }] } }
const soon = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return true; await sleep(5) } return false }

test('auto-switch: the second press turns it off again, whatever the older wallet snapshot says', async ($, on) => {
  let enabled = false
  const { ran } = engine(on, a => {
    const m = /config set auto\.enabled (\w+)/.exec(a); if (m) enabled = m[1] === 'true'
    return a.startsWith('accounts.mjs list') ? ACC(enabled) : a.startsWith('usage-snapshot.mjs --json') ? JSON.stringify(FACTS) : ''
  })
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'wallets' } as never)
  const ui = await $.ui.mount(at(140) as never)
  await has(ui, /a1/)
  await ui.press({ key: 'auto' } as never)
  expect(await soon(async () => enabled && /auto-switch on/.test(await line(ui, 'state')))).toBe(true)
  await ui.press({ key: 'auto' } as never)
  expect(await soon(() => ran.some(a => a.endsWith('auto.enabled false')))).toBe(true)
  await ui.unmount()
})

test('a Codex window of five hours is not shown again as the week', async ($, on) => {
  engine(on, a => (a.startsWith('accounts.mjs list') ? ACC(false) : a.startsWith('usage-snapshot.mjs --json') ? JSON.stringify(FACTS) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'wallets' } as never)
  const ui = await $.ui.mount(at(140) as never)
  await has(ui, /37/)
  expect((await all(ui)).match(/37 ?%/g)?.length).toBe(1)
  await ui.unmount()
})

test('a failed wallet read keeps the last figures and says so', async ($, on) => {
  let broken = false
  engine(on, a => (broken && /^(accounts|usage-snapshot)/.test(a) ? { exitCode: 1, stderr: 'no disk' } : a.startsWith('accounts.mjs list') ? ACC(false) : a.startsWith('usage-snapshot.mjs --json') ? JSON.stringify(FACTS) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'wallets' } as never)
  const ui = await $.ui.mount(at(140) as never)
  await has(ui, /37/)
  broken = true
  await ui.press({ key: 'refresh' } as never)
  expect(await has(ui, /could not be read/)).toBe(true)
  expect(await all(ui)).toMatch(/37/)
  await ui.unmount()
})

test('a changed period does not swallow the first full count', async ($, on) => {
  const TOTALS = { input: 1, cacheRead: 0, out: 1, total: 2, usd: 1, unpriced: 0, calls: 1 }
  const { ran } = engine(on, a => (a.startsWith('tracker.mjs') ? JSON.stringify({ totals: TOTALS, wallets: [], accounts: [], models: [] }) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'usage' } as never)
  const ui = await $.ui.mount(at(140) as never)
  await ui.press({ key: 'period' } as never); await ui.press({ key: 'refresh' } as never)
  expect(await soon(() => ran.some(a => /^tracker\.mjs 30d --json$/.test(a)))).toBe(true)
  await ui.unmount()
})

const FAILED = JSON.stringify([{ ts: '2026-12-01T10:00:00Z', delegate: 'codex', model: 'm', class: 'TIMEOUT', why: 'w', fix: 'f' }])
test('asking why runs failed: the shown period, the warning first, and never after leaving the tab', async ($, on) => {
  const { ran } = engine(on, a => (a.startsWith('failures.mjs') && a.includes('--json') ? FAILED : a.startsWith('failures.mjs') ? 'NO_FAILURES x' : a.startsWith('scorecard.mjs') ? '{"rows":[]}' : ''), { stored: { usageView: { period: '30d', split: false } } })
  const asked = () => ran.filter(a => a.includes('--review-prompt'))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'results' } as never)
  const ui = await $.ui.mount(at(140) as never)
  await has(ui, /TIMEOUT/)
  await ui.press({ key: 'review' } as never)
  await $.command.run({ command: 'multiclaude', args: 'help' } as never)
  await $.command.run({ command: 'multiclaude', args: 'results' } as never)
  await ui.press({ key: 'review' } as never); await sleep(30)
  expect(asked()).toEqual([])
  await ui.press({ key: 'review' } as never)
  expect(await soon(() => asked().length > 0)).toBe(true)
  expect(asked()[0]).toBe('failures.mjs --review-prompt 30d')
  await ui.unmount()
})

test('results show passed, reworked and failed, and how comparisons on the same task ended', async ($, on) => {
  engine(on, a => (a.startsWith('scorecard.mjs') ? JSON.stringify({ rows: [{ delegate: 'codex', model: 'm-1', runs: 9, ok: 8, infra: 0, stuck: 0, failed: 1, pass: 4, rework: 2, fail: 1, graded: 7 }], bakeoffs: [{}], headToHead: [{ delegate: 'codex', model: 'm-1', won: 2, tied: 1, lost: 0 }], ungraded: [] }) : a.startsWith('failures.mjs') ? '[]' : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'results' } as never)
  const ui = await $.ui.mount(at(140) as never)
  expect(await has(ui, /4 passed, 2 reworked, 1 failed/)).toBe(true)
  expect(await all(ui)).toMatch(/won 2, tied 1, lost 0/)
  await ui.unmount()
})

test('accounts: run and the endless auto loop go to a terminal however the flags are ordered', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(start)
  for (const args of ['accounts --json run 1 -- -p hello', 'accounts auto -- --once']) {
    const r = await $.command.run({ command: 'multiclaude', args } as never) as { text?: string }
    expect(r.text).toMatch(/in a terminal/)
  }
  expect(ran.filter(a => /^accounts\.mjs (--json run|auto -- )/.test(a))).toEqual([])
})

test('bare orchestrate never starts a model turn, also when its rules cannot be read', async ($, on) => {
  engine(on)
  on('fs.read', () => { throw new Error('gone') })
  await $.session.start(start)
  const r = await $.command.run({ command: 'multiclaude:orchestrate' } as never) as { text?: string; isTextDisplayOnly?: boolean }
  expect(r.isTextDisplayOnly).toBe(true)
})

test('with no pane, usage and results are printed for the period the person chose', async ($, on) => {
  const { ran } = engine(on, () => 'x', { placed: false, stored: { usageView: { period: 'today', split: false } } })
  await $.session.start(start)
  for (const args of ['usage', 'results']) await $.command.run({ command: 'multiclaude', args } as never)
  await $.command.run({ command: 'multiclaude:setup', args: 'companions' } as never)
  expect(ran).toContain('show.mjs usage today')
  expect(ran).toContain('show.mjs results today')
  expect(ran).toContain('setup.mjs addons')
  const before = ran.filter(a => a.startsWith('addons.mjs start')).length
  await $.command.run({ command: 'multiclaude:setup', args: 'addons remove pi' } as never)
  expect(ran.filter(a => a.startsWith('addons.mjs start')).length).toBe(before + 1)   // counts in this session right away
})

test('a setup row keeps its name and state on one line at 60 columns; the reason stands below what needs you', async ($, on) => {
  const why = 'a long reason that does not fit beside the name of the row at all, not even on a wide screen with room to spare for it'
  engine(on, a => (a.startsWith('setup.mjs status') ? JSON.stringify({ rows: [
    { id: 'statusline', group: 'claude', name: 'Status line', state: 'needs-you', why, fix: { kind: 'run', label: 'write it', text: 'x' } },
    { id: 'pi', group: 'addons', name: 'pi and shadow runs', state: 'off', why, fix: { kind: 'paste', label: 'install', text: 'npm install -g some-package' } }], fine: [], notes: [], ready: true }) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'setup' } as never)
  const ui = await $.ui.mount(at(60) as never)
  await has(ui, /needs you/)
  for (const id of ['statusline', 'pi']) expect((await line(ui, `row-act-${id}`)).length).toBeLessThanOrEqual(60)
  expect(await line(ui, 'row-act-statusline')).toMatch(/needs you +press to write it/)
  expect(await all(ui)).toContain(why)
  await ui.unmount()
})

const setupRow = (id: string, state = 'needs-you') => ({ id, group: 'claude', name: id, state, why: 'w', fix: state === 'ready' ? null : { kind: 'run', label: 'write it', text: `/multiclaude:setup fix ${id}` } })
test('setup: a look that is still running when a fix ends does not hide its result, and "check again" is not lost', async ($, on) => {
  const clock = mock.clock(on)
  let fixed = false, hold: Promise<unknown> | undefined, release: () => void = () => undefined
  const { ran } = engine(on, a => {
    if (a.startsWith('setup.mjs fix')) { fixed = true; return 'written' }
    return a.startsWith('setup.mjs status') ? JSON.stringify({ rows: [setupRow('statusline', fixed ? 'ready' : 'needs-you')], fine: [], notes: [], ready: true }) : ''
  }, { ownClock: true, slow: a => (a.startsWith('setup.mjs status') ? hold : undefined) })
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'setup' } as never)
  await clock.advance(1_000)
  const ui = await $.ui.mount(at(100) as never)
  expect(await has(ui, /needs you/)).toBe(true)
  const looks = () => ran.filter(a => a.startsWith('setup.mjs status'))
  hold = new Promise<void>(r => { release = r })
  const before = looks().length
  await ui.press({ key: 'refresh' })
  await clock.advance(1_000)
  expect(looks().length).toBe(before + 1)
  await ui.press({ key: 'act-statusline' })
  await ui.press({ key: 'refresh' })
  await clock.advance(2_000)
  expect(ran.filter(a => a.startsWith('setup.mjs fix')).length).toBe(1)
  hold = undefined; release()
  expect(await has(ui, /ready/)).toBe(true)
  expect(looks().length).toBe(before + 2)
  expect(looks().at(-1)).toContain('--fresh')
  await ui.unmount()
})

test('setup: the tenth row has the key 0, the ones after it say what to type', async ($, on) => {
  engine(on, a => (a.startsWith('setup.mjs status') ? JSON.stringify({ rows: Array.from({ length: 12 }, (_, i) => setupRow(`row${i}`)), fine: [], notes: [], ready: true }) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'setup' } as never)
  const ui = await $.ui.mount(at(120) as never)
  await has(ui, /needs you/)
  expect(await line(ui, 'row-act-row9')).toMatch(/press to write it/)
  expect(await line(ui, 'row-act-row11')).toMatch(/type \/multiclaude:setup fix row11/)
  const keys = (await (ui as unknown as Ui).findAll({ type: 'Button' } as never)).map(b => b.props?.hotkey).filter(k => /^\d$/.test(String(k)))
  expect(keys).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'])
  await ui.unmount()
})

const choice = (provider: string, name: string, rating: number, x: object = {}) => ({ provider, pool: provider, model: name.toLowerCase(), name, effort: 'high', rating, own: 0, passed: 0, why: `${rating} of 100 for review`, ...x })
const ROUTING = (d: object = { on: true, by: 'default' }) => JSON.stringify({
  asOf: '2026-12-24', delegation: d,
  kinds: { review: { what: 'code and design review', order: [choice('agy', 'Gem X', 93, { own: 11, passed: 10, why: '93 of 100 for review, 11 own grades · its turn' }), choice('codex', 'GPT X', 91)], left: [{ provider: 'vibe', why: 'its quota is full until Monday' }] },
    ui: { what: 'user interfaces', order: [], left: [{ provider: 'vibe', why: 'its quota is full until Monday' }] } },
  models: [
    { id: 'gem-x', provider: 'agy', name: 'Gem X', good: 'reading a lot', watch: 'long edits', ratings: { review: 93, ui: 60 }, thin: ['ui'], people: 20, current: true },
    { id: 'new', provider: 'vibe', name: 'New One', good: 'cheap', watch: 'hard work', current: true },
    { id: 'old', provider: 'codex', name: 'Old One', good: 'x', watch: 'y', ratings: { review: 50 }, thin: [], people: 3, current: false }],
})

test('Models: who does what now and why, the own record, who is left out; m turns it round, o switches delegation for the project', async ($, on) => {
  const clock = mock.clock(on)
  let d: object = { on: true, by: 'default' }
  const { ran } = engine(on, a => {
    if (a.startsWith('routing.mjs delegation')) { d = / off\b/.test(a) ? { on: false, by: 'flag', project: '/w' } : { on: true, by: 'default' }; return JSON.stringify(d) }
    return a.startsWith('routing.mjs --json') ? ROUTING(d) : ''
  }, { ownClock: true })
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'models' } as never)
  await clock.advance(1_000)
  const ui = await $.ui.mount(at(100) as never)
  expect(await has(ui, /Gem X/)).toBe(true)
  expect(await line(ui, 'state')).toMatch(/delegation on.*2026-12-24/)
  expect(await line(ui, 'row-review-0')).toMatch(/Gem X +93 +10 of 11 passed +next: its turn/)
  expect(await line(ui, 'row-review-1')).toMatch(/GPT X +91/)
  const text = await all(ui)
  expect(text).toMatch(/Vibe +its quota is full until Monday/)
  expect(text).toMatch(/nobody has room/)
  expect(text).toMatch(/Stays with Claude/)
  await ui.press({ key: 'turn' })
  const turned = await all(ui)
  expect(turned).toMatch(/reading a lot/)
  expect(turned).toMatch(/watch out: long edits/)
  expect(turned).toMatch(/review 93 · ui 60\?/)
  expect(turned).toMatch(/New One\n?[\s\S]*not rated yet/)
  expect(turned).not.toMatch(/Old One/)
  await ui.press({ key: 'delegation' })
  await clock.advance(1_000)
  expect(ran.some(a => a.startsWith('routing.mjs delegation off'))).toBe(true)
  await clock.advance(1_000)
  expect(await line(ui, 'state')).toMatch(/delegation off/)
  await ui.unmount()
})

test('Models: switched off in CLAUDE.md, the tab names the file and offers no switch', async ($, on) => {
  engine(on, a => (a.startsWith('routing.mjs --json') ? ROUTING({ on: false, by: 'CLAUDE.md', file: '/w/CLAUDE.md' }) : ''))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude', args: 'models' } as never)
  const ui = await $.ui.mount(at(100) as never)
  expect(await has(ui, /\/w\/CLAUDE\.md says "orchestrate: off"/)).toBe(true)
  expect(await (ui as unknown as Ui).find({ type: 'Button', key: 'delegation' } as never)).toBeUndefined()
  await ui.unmount()
})

test('a bare /multiclaude:orchestrate switches delegation on for this chat only', async ($, on) => {
  const { ran } = engine(on, a => (a.startsWith('routing.mjs delegation') ? '{"on":true,"by":"chat"}' : a.startsWith('probe.mjs') ? 'card' : ''))
  on('fs.read', () => ({ value: 'the skill' }))
  await $.session.start(start)
  const r = await $.command.run({ command: 'multiclaude:orchestrate' } as never) as { text?: string }
  const i = ran.findIndex(a => /^routing\.mjs delegation on --session \S+/.test(a))
  expect(i).toBeGreaterThanOrEqual(0)
  expect(ran.findIndex(a => a.startsWith('probe.mjs'))).toBeGreaterThan(i)
  expect(String(r.text)).toMatch(/off for the project/)
})

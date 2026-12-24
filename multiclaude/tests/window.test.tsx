import { expect, test } from 'claude-code/testing'

// One pane, id `multiclaude`, drawn the same way whatever tab is up.
const at = (bodyColumns: number) => ({
  plugin: 'multiclaude', component: 'Pane', requestId: 'multiclaude', surface: 'terminal',
  props: { title: 'multiclaude', isFocused: true, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 40, contentRows: 40 } },
} as const)
type On = Parameters<Parameters<typeof test>[1]>[1]
type Answer = string | { exitCode: number; stdout?: string; stderr?: string } | Error
const engine = (on: On, scripts: (argv: string) => Answer | undefined = () => undefined, o: { stored?: Record<string, unknown>; placed?: boolean } = {}) => {
  const ran: string[] = [], opened: string[] = [], toasts: string[] = [], commands: Record<string, { isHidden?: boolean; immediate?: boolean }> = {}
  const stored = o.stored ?? {}
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => { commands[e.name] = e as never; return { value: { command: e.name } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : stored[e.key] }))
  on('store.set', (_, e) => { stored[e.key] = e.value; return { value: undefined } })
  on('ui.open', (_, e) => { opened.push(e.id); return { value: o.placed === false ? { isPlaced: false, reason: 'no surface' } : { isPlaced: true } } })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('command.run', () => { throw new Error('a display command reached the skill') })
  on('process.run', (_, e) => {
    const a = e.argv.join(' ').replace(/^node \S*\//, '')
    ran.push(a)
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

const TABS = ['jobs', 'wallets', 'usage', 'results', 'settings', 'setup', 'help', 'shadows']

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

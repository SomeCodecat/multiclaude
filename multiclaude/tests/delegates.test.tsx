import { expect, mock, test } from 'claude-code/testing'

// The engine hands out a path as the system spells it: C:\jobs\x on Windows, /jobs/x elsewhere.
const posix = (p: string) => p.replace(/^[A-Za-z]:(?=[\\/])/, '').replaceAll('\\', '/')

const PANE = {
  plugin: 'multiclaude',
  component: 'Pane',
  requestId: 'multiclaude',
  props: {
    title: 'multiclaude',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('session start registers the tools and the three typed commands, two of them hidden', async ($, on) => {
  const registered: string[] = []
  on('tool.register', (_, e) => { registered.push(`tool:${e.name}`); return { value: { tool: `mcp__multiclaude__${e.name}` } } })
  on('command.register', (_, e) => { registered.push(`${e.isHidden ? 'hidden' : 'command'}:${e.name}`); return { value: { command: e.name } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(registered).toContain('tool:dispatch')
  expect(registered.filter(x => !x.startsWith('tool:'))).toEqual(['command:multiclaude', 'hidden:delegates', 'hidden:wallets'])
})

test('the empty pane explains itself on every surface', async $ => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    await $.command.run({ command: 'multiclaude', args: 'jobs' })
    const ui = await $.ui.mount({ ...PANE, surface })
    const row = await ui.find({ type: 'Text', text: /No jobs in this chat yet/ })
    expect(row).toBeDefined()
    await ui.unmount()
  }
})

test('a value an earlier version stored is declined', async ($, on) => {
  on('state.get', (_, e, next) => (JSON.stringify(e).includes('"jobs"') ? { value: { value: [{ id: 'x', delegate: 'agy' }], version: 1 } } : next(e)))
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /No jobs in this chat yet/ }))).toBeDefined()
  await ui.unmount()
})

test('/multiclaude:setup passes its arguments through, quotes kept together', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 1, stdout: 'checks', stderr: 'boom\n', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const r = await $.command.run({ command: 'multiclaude:setup', args: 'apply --set env.X="a b"' })
  expect(ran[0]?.slice(2)).toEqual(['apply', '--set', 'env.X=a b'])
  expect(r.text).toBe('checks\n\nmulticlaude: setup.mjs failed: boom')
})

test('dispatch_extend hands the runner an <id>.extend request in the jobs dir', async ($, on) => {
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/jobs\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const writes: [string, string][] = []
  on('fs.write', (_, e) => { writes.push([posix(e.path), e.text]); return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_extend', id: 'jab/c', seconds: 119.6 } as never)
  expect(writes).toEqual([['/jobs/jab_c.extend', '120']])
})

test('dispatch_cancel reaches a runner job this tool did not start: an <id>.cancel request in the jobs dir', async ($, on) => {
  ENGINE(on, [], {}, true)
  const writes: [string, string][] = []
  const metas: Record<string, unknown> = {
    '/jobs/jbash1.json': { id: 'jbash1', delegate: 'pi', model: 'coder-low', label: 'review', status: 'running', startedAt: Date.now(), updatedAt: Date.now() },
    '/jobs/jdone1.json': { id: 'jdone1', delegate: 'pi', model: 'coder-low', label: 'review', status: 'done', startedAt: Date.now() - 60_000, endedAt: Date.now() },
  }
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('--jobs-dir') ? '/jobs\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', (_, e) => { if (!(posix(e.path) in metas)) throw new Error('ENOENT'); return { value: JSON.stringify(metas[posix(e.path)]) } })
  on('fs.write', (_, e) => { writes.push([posix(e.path), e.text]); return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const cancel = async (id: string) => String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch_cancel', id } as never) as { result?: unknown }).result)
  expect(await cancel('jbash1')).toMatch(/job jbash1: cancel requested — its runner stops the delegate within 2 s/)
  expect(writes.map(w => w[0])).toEqual(['/jobs/jbash1.cancel'])
  expect(await cancel('jdone1')).toMatch(/job jdone1 is done — nothing to cancel/)
  expect(await cancel('nope')).toMatch(/no job nope/)
  expect(writes.length).toBe(1)
})

test('/multiclaude accounts runs the accounts script with its arguments', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: 'Switched to #2\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const r = await $.command.run({ command: 'multiclaude', args: 'accounts switch work' })
  expect(r.text).toBe('Switched to #2')
  expect(ran[0]?.[1]).toMatch(/scripts\/accounts\.mjs$/)
  expect(ran[0]?.slice(2)).toEqual(['switch', 'work'])
})

test('/multiclaude accounts run is sent to a terminal, never spawned', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => { ran.push([...e.argv]); return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  const r = await $.command.run({ command: 'multiclaude', args: 'accounts run 2 -- --resume' })
  expect(ran).toEqual([])
  expect(r.text).toContain('scripts/accounts.mjs" run 2 -- --resume')
})

test('first run: a one-time notice that nothing was changed, until /multiclaude:setup runs', async ($, on) => {
  const toasts: string[] = []
  const stored: Record<string, unknown> = {}
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', (_, e) => ({ value: stored[e.key] }))
  on('store.set', (_, e) => { stored[e.key] = e.value; return { value: undefined } })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'ok', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(toasts.some(t => /changed nothing/.test(t))).toBe(true)

  await $.command.run({ command: 'multiclaude:setup' })
  expect(stored.onboarded).toBeDefined()

  toasts.length = 0
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(toasts.some(t => /changed nothing/.test(t))).toBe(false)
})

const ENGINE = (on: Parameters<Parameters<typeof test>[1]>[1], opened: string[] = [], stored: Record<string, unknown> = {}, noRun = false, toasts: string[] = [], ownClock = false, tools: string[] = []) => {
  on('tool.register', (_, e) => { tools.push(JSON.stringify([e.name, e.description, e.inputSchema])); return { value: { tool: `mcp__multiclaude__${e.name}` } } })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  if (!noRun) on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  if (!ownClock) on('clock.every', () => ({ value: undefined }))   // else the test's mock.clock answers it
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : stored[e.key] }))
  on('store.set', (_, e) => { stored[e.key] = e.value; return { value: undefined } })
  on('ui.open', (_, e) => { opened.push(e.id); return { value: { isPlaced: true } } })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
}

test('loading the orchestrate skill opens the Jobs tab; the setting turns it off', async ($, on) => {
  const opened: string[] = []
  const stored: Record<string, unknown> = {}
  const ran: string[][] = []
  ENGINE(on, opened, stored, true)
  on('process.run', (_, e) => { ran.push([...e.argv]); return { value: { exitCode: 0, stdout: 'ok\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('tool.call', () => ({ result: 'ok' }))
  on('command.run', () => ({ text: 'the skill runs' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // loaded by the model: a Skill tool call (skill.prompt never reaches a third-party plugin)
  const call = { tool: 'Skill', skill: 'multiclaude:orchestrate', args: 'split the release work' }
  await $.tool.call(call as never)
  expect(opened).toEqual(['multiclaude'])
  // another skill opens nothing
  opened.length = 0
  await $.tool.call({ tool: 'Skill', skill: 'multiclaude:quota' } as never)
  expect(opened).toEqual([])
  // typed with a task: the pane opens and the skill itself still runs
  expect((await $.command.run({ command: 'multiclaude:orchestrate', args: 'split the release work' })).text).toBe('the skill runs')
  expect(opened).toEqual(['multiclaude'])

  // settings view: key 1 cycles "Open when orchestration starts" to off, saved to the store
  await $.command.run({ command: 'delegates', args: 'settings' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'set-1' })
  expect((stored.settings as { openOnOrchestrate: boolean }).openOnOrchestrate).toBe(false)
  // key 7 switches the wallet rows of the status line off: saved, and the script told (it owns the flag file)
  await ui.press({ key: 'set-7' })
  expect((stored.settings as { statusline?: boolean }).statusline).toBe(false)
  expect(ran.some(a => a.join(' ').includes('usage-snapshot.mjs --wallet-rows off'))).toBe(true)
  await ui.unmount()

  opened.length = 0
  await $.tool.call(call as never)
  await $.command.run({ command: 'multiclaude:orchestrate', args: 'split the release work' })
  expect(opened).toEqual([])
})

test('inside herdr no pane opens by itself; /multiclaude jobs still opens it', async ($, on) => {
  const opened: string[] = []
  ENGINE(on, opened, {}, true)
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('--herdr') ? 'herdr\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'Skill', skill: 'multiclaude:orchestrate' } as never)
  expect(opened).toEqual([])
  await $.command.run({ command: 'delegates', args: '' })
  expect(opened).toEqual(['multiclaude'])
})

test('a job row opens its detail view; a failed job shows its transcript tail', async ($, on) => {
  ENGINE(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'impl thing' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /gpt-test/ })).toBeDefined()
  const id = (await ui.findAll({ type: 'Button' })).map(b => b.key).find(k => k?.startsWith('open-'))?.slice(5)
  expect(id).toBeDefined()
  await ui.press({ key: `open-${id}` })
  // the runner cannot spawn here, so the job failed: detail shows its transcript tail, no cancel
  expect(await ui.find({ type: 'Text', text: /transcript tail/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'cancel' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  await ui.unmount()
})

test('the Wallets tab draws the Claude pool, each account and the AGY pools', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('process.run', (_, e) => {
    const out = e.argv.some(a => /addons\.mjs/.test(a)) ? '{"pi":true}' : e.argv.some(a => /usage-snapshot/.test(a))
      ? JSON.stringify({ ageSec: 12, claude: { pool: 2, fiveHour: 20, sevenDay: 40, active: '2', auto: true }, codex: { windows: [{ label: '5h', pct: 7, reset: Date.now() + 65 * 60_000 }, { label: 'wk', pct: 63, reset: Date.now() + 9000_000 }] }, agy: { gemini: { fiveHour: 5, weekly: 18, fiveHourReset: Date.now() + 125 * 60_000, exhausted: false } }, vibe: { name: 'Vibe', pct: 36, reset: Date.parse('2099-01-03T00:00:00Z'), payg: true }, pi: { installed: true, unlimited: true, today: { usd: 0.2, runs: 1, tokens: 38054, approx: false }, d7: { usd: 1.354, runs: 6, tokens: 250000, approx: true } } })
      : e.argv.some(a => /accounts\.mjs/.test(a))
        ? JSON.stringify({ accounts: [{ slot: '1', email: 'a@x', active: false, disabled: false, usage: { fiveHour: { pct: 0 }, sevenDay: { pct: 73 } } }, { slot: '2', email: 'b@x', active: true, disabled: false, usage: { fiveHour: { pct: 39 }, sevenDay: { pct: 6 } } }] })
        : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'wallets' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /pool of 2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▶2: b/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'switch-1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /gemini/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /1h0[45]/ })).toBeDefined()    // Codex 5 h is back in
    expect(await ui.find({ type: 'Text', text: /2h0[45]/ })).toBeDefined()    // AGY 5 h
    expect((await ui.findAll({ type: 'Text', text: /^Vibe$/ })).length).toBe(1)
    expect(await ui.find({ type: 'Text', text: /per month · resets 2099-01-03 · PAYG on/ })).toBeDefined()
    // pi has no quota: the spend instead: $ reported by the provider, ≈$ when a run was priced at list price
    expect(await ui.find({ type: 'Text', text: /no quota/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\$0\.20 today · ≈\$1\.35 in 7 days/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /· 6 runs/ })).toBeDefined()
    await ui.unmount()
  }
})

test('Refresh on the Wallets tab re-reads the snapshot now (--force), not only the accounts; an exhausted Codex is marked', async ($, on) => {
  ENGINE(on, [], {}, true)
  const snaps: string[][] = []
  on('process.run', (_, e) => {
    if (e.argv.some(a => /usage-snapshot/.test(a))) snaps.push([...e.argv])
    const fresh = snaps.at(-1)?.includes('--force')
    const out = e.argv.some(a => /usage-snapshot/.test(a))
      ? JSON.stringify({ ageSec: fresh ? 0 : 1140, codex: { windows: [{ label: 'wk', pct: 100 }], exhausted: true, until: Date.UTC(2026, 10, 11, 13, 28) } })
      : JSON.stringify({ accounts: [] })
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'wallets' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /out of quota until 11-11 13:28 UTC/ })).toBeDefined()
  expect(snaps.some(a => a.includes('--force'))).toBe(false)
  await ui.press({ key: 'refresh' })
  for (let i = 0; i < 50 && !snaps.some(a => a.includes('--force')); i++) await new Promise(r => setTimeout(r, 5))
  expect(snaps.at(-1)).toEqual(expect.arrayContaining(['--json', '--force']))
  await ui.unmount()
})

const ROW = (usd: number, total: number) => ({ in: 10, cacheRead: total - 110, cacheWrite: 0, cacheWrite1h: 0, out: 100, reasoning: 0, calls: 3, usd, unpriced: 0, input: total - 100, total })
const TRACKER = JSON.stringify({
  since: '7d', from: '2026-10-29', firstDay: '2026-04-07', scannedAt: 1, totals: ROW(12.5, 3_000_000),
  wallets: [{ wallet: 'claude', ...ROW(10, 2_000_000) }, { wallet: 'codex', ...ROW(2.5, 1_000_000) }],
  accounts: [{ wallet: 'claude', account: '1', label: 'a@x', ...ROW(6, 1_200_000) }, { wallet: 'claude', account: '?', label: 'unattributed', ...ROW(4, 800_000) }, { wallet: 'codex', account: 'codex', label: 'codex', ...ROW(2.5, 1_000_000) }],
  models: [{ wallet: 'claude', model: 'claude-opus-5-5', priced: true, ...ROW(10, 2_000_000) }, { wallet: 'codex', model: 'mystery-model', priced: false, ...ROW(0, 1_000_000), unpriced: 1_000_000 }],
})

test('the Usage tab shows tokens and spend: combined or split, per wallet, account and model', async ($, on) => {
  ENGINE(on, [], {}, true)
  const tracker: string[][] = []
  on('process.run', (_, e) => {
    if (e.argv.some(a => /tracker\.mjs/.test(a))) tracker.push([...e.argv])
    const out = e.argv.some(a => /tracker\.mjs/.test(a)) ? TRACKER : e.argv.some(a => /usage-snapshot/.test(a)) ? JSON.stringify({ ageSec: 1 }) : JSON.stringify({ accounts: [] })
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'multiclaude', args: 'usage' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(tracker[0]).toContain('7d')
  expect(await ui.find({ type: 'Text', text: /7d, from 2026-10-29/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tokens/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /3\.0M\s+\$12\.50/ })).toBeDefined()     // ALL: combined total + spend
  expect(await ui.find({ type: 'Text', text: /claude-opus-5-5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /mystery-model \(no price\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /claude unattributed/ })).toBeDefined()  // claude has 2 accounts → by account
  expect(await ui.find({ type: 'Text', text: /codex codex/ })).toBeUndefined()        // one codex account → no row
  await ui.press({ key: 'split' })
  expect(await ui.find({ type: 'Text', text: /cached/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /3\.0M\s+3\.0M\s+100\s+\$12\.50/ })).toBeDefined()
  await ui.press({ key: 'period' })
  expect(tracker.at(-1)).toEqual(expect.arrayContaining(['30d', '--no-scan']))
  expect((await ui.find({ type: 'Button', key: 'period' }))?.text).toBe('period 30d')   // view kept in $.state + $.store
  await ui.unmount()
})

test('dispatch_status by id finds another chat\'s job from its file; no id lists only this chat\'s', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('session.id', () => ({ value: 'mine' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/jobs\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const t0 = Date.now()
  const meta = { id: 'oth1', delegate: 'agy', model: 'gem-x', label: 'their review', status: 'done', startedAt: t0, endedAt: t0, updatedAt: t0, proof: '[dispatch agy status=SUCCESS]', session: 'theirs' }
  on('fs.list', () => ({ value: [{ name: 'oth1.json', kind: 'file', size: 1, mtimeMs: t0 }] }))
  on('fs.read', (_, e) => {
    if (posix(e.path) === '/jobs/oth1.json') return { value: JSON.stringify(meta) }
    if (posix(e.path) === '/jobs/oth1.md') return { value: 'THE ANSWER\n' }
    throw new Error('ENOENT')
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const status = async (args: object) => String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status', ...args } as never) as { result?: unknown }).result)
  expect(await status({})).not.toMatch(/their review/)
  const one = await status({ id: 'oth1' })
  expect(one).toMatch(/their review/)
  expect(one).toMatch(/not a job of this chat/)
  expect(one).toMatch(/THE ANSWER/)
  expect(await status({ id: '../etc/passwd' })).toBe('no job ../etc/passwd')
  expect(await status({ all: true })).toMatch(/oth1 .* their review/)
})

test('a job started before a /clear is still this window\'s: its row goes on', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  let id = 'before'
  on('session.id', () => ({ value: id }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/jobs\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const t0 = Date.now()
  on('fs.list', () => ({ value: [{ name: 'b1.json', kind: 'file', size: 1, mtimeMs: t0 }] }))
  on('fs.read', (_, e) => ({ value: posix(e.path).endsWith('.json') ? JSON.stringify({ id: 'b1', delegate: 'agy', model: 'g', label: 'long review', status: 'running', startedAt: t0, updatedAt: t0, session: 'before' }) : '' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'clear', sessionId: 'before' } as never)
  id = 'after'
  await clock.advance(2_000)
  expect(String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status' } as never) as { result?: unknown }).result)).toMatch(/long review/)
})

test('clear finished keeps a runner job file from folding the row back in', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/jobs\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const t0 = Date.now()
  const meta = { id: 'old1', delegate: 'agy', model: 'gem-x', label: 'old review', status: 'done', startedAt: t0, endedAt: t0, updatedAt: t0, proof: '[dispatch agy status=SUCCESS]', session: null }
  on('fs.list', () => ({ value: [{ name: 'old1.json', kind: 'file', size: 1, mtimeMs: t0 }] }))
  on('fs.read', (_, e) => ({ value: posix(e.path).endsWith('.json') ? JSON.stringify(meta) : '' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status' } as never)
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: /old review/ })).toBeDefined()
  await ui.press({ key: 'clear' })
  // the next scan (dispatch_status runs one) must not bring it back
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status' } as never)
  expect(await ui.find({ type: 'Button', text: /old review/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /No jobs in this chat yet/ })).toBeDefined()
  await ui.unmount()
})

const ORCHESTRATE_ON = 'Orchestration is on for this chat (no model turn spent): your next message is routed to the delegates.'
const ORCHESTRATE_INTRO = "The person switched orchestration on with /multiclaude:orchestrate. From now on, for the rest of this session, follow the orchestrate rules below. Delegating is the default and needs no confirmation: do not ask whether to delegate, which delegate to use or whether to split — name the kind of work, dispatch and report (§1–§2). Only the Workflow question of §7 is still asked, and not with ultracode on. §0 is already done: the probe block below is this session's result — do not run the probe again."

test('bare /multiclaude:orchestrate shows the card and keeps the full probe and rules in context', async ($, on) => {
  const opened: string[] = []
  ENGINE(on, opened, {}, true)
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const stdout = e.argv.includes('--card') ? 'Delegate status\nTwo ready\n' : '[multiclaude probe]\n  run: node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs"\n'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.messages', () => ({ value: [{ role: 'user', text: 'hello', toolUses: [] }] }))
  on('fs.read', (_, e) => ({ value: posix(e.path).endsWith('skills/orchestrate/SKILL.md') ? '---\nname: orchestrate\ndescription: x\n---\n\n# Orchestrate\nrun node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs"\n' : '' }))
  let reachedSkill = 0
  on('command.run', () => { reachedSkill++; return { text: 'skill ran' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const r = await $.command.run({ command: 'multiclaude:orchestrate', args: '' })
  expect(reachedSkill).toBe(0)
  const probes = () => ran.filter(a => /scripts\/probe\.mjs$/.test(a[1] ?? '')).map(a => a.slice(2))
  expect(probes()).toEqual([[], ['--card']])
  expect(r.text).toBe('Delegate status\nTwo ready\n\n' + ORCHESTRATE_ON)
  expect(r.context?.length).toBe(1)
  const ctx = r.context?.[0] ?? ''
  expect(ctx.split('\n')[0]).toBe(ORCHESTRATE_INTRO)
  expect(ctx).toContain('[multiclaude probe]')
  expect(ctx).toContain('/scripts/dispatch.mjs"\n\n# Orchestrate')
  expect(ctx).not.toContain('Delegate status')
  expect(ctx).not.toContain('name: orchestrate')
  expect(ctx).not.toContain('${CLAUDE_PLUGIN_ROOT}')
  expect(opened).toEqual(['multiclaude'])

  // with a task, the skill runs as usual
  const r2 = await $.command.run({ command: 'multiclaude:orchestrate', args: 'fix the login bug' })
  expect(reachedSkill).toBe(1)
  expect(r2.text).toBe('skill ran')
  expect(probes().length).toBe(2)
})

test('bare /multiclaude:orchestrate puts ongoing work in the next turn’s instructions without asking or submitting', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('--card') ? 'Ready\n' : '[multiclaude probe]\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.read', () => ({ value: '---\nname: orchestrate\n---\n# Orchestrate\n' }))
  on('session.messages', () => ({ value: [{ role: 'user', text: 'plan the auth rewrite', toolUses: [] }, { role: 'assistant', text: 'Plan: 1. … 2. …', toolUses: [] }] }))
  let asked = 0
  on('tool.call', { tool: 'AskUserQuestion' }, () => { asked++; return { result: {} } as never })
  const submitted: string[] = []
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const r = await $.command.run({ command: 'multiclaude:orchestrate', args: '  ' })
  expect(r.text).toBe('Ready\n\n' + ORCHESTRATE_ON)
  expect(r.context).toEqual([ORCHESTRATE_INTRO + " This covers the work already under way in this conversation: when the person's next message continues it, split what is left across the delegates and dispatch it without asking first.\n\n[multiclaude probe]\n\n# Orchestrate"])
  expect(asked).toBe(0)
  expect(submitted).toEqual([])
})

test('an empty, failed or unsupported --card leaves only the confirmation', async ($, on) => {
  ENGINE(on, [], {}, true)
  let exitCode = 0, stdout = ''
  on('process.run', (_, e) => {
    const card = e.argv.includes('--card')
    return { value: { exitCode: card ? exitCode : 0, stdout: card ? stdout : 'full probe', stderr: 'error', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', () => ({ value: '# Orchestrate\n' }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const [code, out] of [[0, '  \n'], [1, 'partial output'], [0, '[multiclaude probe @ now]\n  orchestrate: ON\n  bands…']] as const) {
    exitCode = code
    stdout = out
    const r = await $.command.run({ command: 'multiclaude:orchestrate' })
    expect(r.text).toBe(ORCHESTRATE_ON)
    expect(r.context).toEqual([ORCHESTRATE_INTRO + '\n\nfull probe\n\n# Orchestrate'])
  }
})

test('the Results tab lists the failures with what to change; g twice queues one AGY job with the review prompt', async ($, on) => {
  const toasts: string[] = []
  ENGINE(on, [], {}, true, toasts)
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const a = e.argv.join(' ')
    const stdout = a.includes('--jobs-dir') ? '/jobs\n'
      : a.includes('--review-prompt') ? 'You are reviewing why delegated runs failed…\n'
      : a.includes('failures.mjs') ? JSON.stringify([{ ts: '2026-12-24T10:00:00Z', delegate: 'agy', model: 'gemini-test', label: 'read it', class: 'DENIED', why: 'a command was denied', fix: 'paste the diff' }])
      : a.includes('scorecard.mjs') ? '{"rows":[]}' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'multiclaude', args: 'results' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /DENIED ×1 {2}a command was denied/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /→ paste the diff/ })).toBeDefined()
  await ui.press({ key: 'review' })
  expect((await ui.find({ type: 'Button', key: 'review' }))?.text).toMatch(/one AGY job/)   // says what it costs first
  expect(ran.some(a => a.includes('--review-prompt'))).toBe(false)
  await ui.press({ key: 'review' })
  await until(() => toasts.some(t => /queued on AGY/.test(t)))
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  expect(await ui.find({ type: 'Button', text: /failure log review/ })).toBeDefined()
  await ui.unmount()
})

test('settings key 0 cycles steering, mirrors it for PreToolUse and changes only enforce spawns', async ($, on) => {
  const stored: Record<string, unknown> = { settings: { tail: 3 } }
  ENGINE(on, [], stored, true)
  const flags: string[] = []
  on('process.run', (_, e) => {
    if (e.argv[1]?.endsWith('/usage-snapshot.mjs') && e.argv[2] === '--steer') flags.push(e.argv[3]!)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const models: (string | null)[] = []
  on('agent.spawn', (_, e) => {
    models.push(e.model ?? null)
    return { model: e.model || e.parentModel, agentId: e.description }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'delegates', args: 'settings' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const spawn = () => $.agent.spawn({ tool_use_id: 't', provider: 'core', parentModel: 'claude-opus-5-5', description: 'lookup', prompt: 'find it', subagentType: 'Explore' } as never)
  expect(await ui.find({ type: 'Text', text: /^advise$/ })).toBeDefined()
  await spawn()
  for (const steer of ['enforce', 'off', 'advise']) {
    await ui.press({ key: 'set-0' })
    await until(() => flags.at(-1) === steer)
    expect(stored.settings).toMatchObject({ steer, tail: 3 })
    await spawn()
  }
  expect(flags).toEqual(['advise', 'enforce', 'off', 'advise'])
  expect(models).toEqual([null, 'haiku', null, null])
  await ui.unmount()
})

test('steering decision respects the parent family, read-only types, explicit models and mc-* forwarders', async ($, on) => {
  ENGINE(on, [], { settings: { steer: 'enforce' } })
  const passed: (string | null)[] = []
  on('agent.spawn', (_, e) => {
    passed.push(e.model ?? null)
    return { model: e.model || e.parentModel, agentId: e.description }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const [parentModel, model, subagentType, expected] of [
    ['claude-fable-5-2[1m]', null, 'Explore', 'haiku'],
    ['mythos', '', 'Plan', 'haiku'],
    ['Opus', null, 'mythos-review', 'haiku'],
    ['claude-3-opus', null, 'general-purpose', 'sonnet'],
    ['claude-mythos-5', null, 'plugin:custom', 'sonnet'],
    ['claude-opus-5-5', 'opus', 'Explore', 'opus'],
    ['fable', 'inherit', 'general-purpose', 'inherit'],
    ['claude-sonnet-5-5', null, 'Explore', null],
    ['haiku', null, 'general-purpose', null],
    ['unknown', null, 'general-purpose', null],
    ['opus', null, 'multiclaude:mc-codex', null],
    ['opus', null, 'multiclaude:mc-agy', null],
    ['opus', null, 'multiclaude:mc-pi', null],
    ['opus', null, 'multiclaude:mc-vibe', null],
    ['fable', null, 'mc-codex', null],
  ] as const) {
    await $.agent.spawn({ tool_use_id: 't', provider: 'core', parentModel, model, description: `agent-${passed.length}`, prompt: 'test', subagentType } as never)
    expect(passed.at(-1)).toBe(expected)
  }
})

test('agent.spawn passes the steered model to the engine and keeps the resolved id and steering in Delegates', async ($, on) => {
  ENGINE(on, [], { settings: { steer: 'enforce' } }, true)
  const flags: string[] = []
  on('process.run', (_, e) => {
    if (e.argv.includes('--steer')) flags.push(e.argv.at(-1)!)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const passed: unknown[] = []
  on('agent.spawn', (_, e) => {
    passed.push(e)
    return { model: 'claude-haiku-5-5', agentId: 'search' }
  })
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(flags).toEqual(['enforce'])
  const request = { tool_use_id: 't', provider: 'core', model: null, parentModel: 'claude-fable-5-2', description: 'search', prompt: 'find the entry point', subagentType: 'Explore' }
  await $.agent.spawn(request as never)
  expect(passed.length).toBe(1)
  expect(passed[0]).toMatchObject({ ...request, model: 'haiku' })
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /claude-haiku-5-5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /started · steered fable → haiku/ })).toBeDefined()
  await $.tool.call({ tool: 'Grep', pattern: 'main', agentId: 'search' } as never)
  expect(await ui.find({ type: 'Text', text: /Grep main/ })).toBeDefined()
  await ui.press({ key: 'open-search' })
  expect(await ui.find({ type: 'Text', text: /^steered fable → haiku$/ })).toBeDefined()
  await ui.unmount()
})

test('Claude subagents get a row: steps from their tool calls, ended by their last turn; forwarders are skipped', async ($, on) => {
  ENGINE(on, [], {}, true)
  const priced: string[][] = []
  on('process.run', (_, e) => {
    const isPrice = /price\.mjs$/.test(e.argv[1] ?? '')
    if (isPrice) priced.push(e.argv.slice(2))
    return { value: { exitCode: 0, stdout: isPrice ? JSON.stringify([{ model: 'claude-sonnet-5-5', usd: 0.4239 }]) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('agent.spawn', (_, e) => ({ model: 'claude-sonnet-5-5', agentId: `ag-${e.description.replace(/\W+/g, '-')}` }))
  on('tool.call', () => ({ result: 'ok' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const base = { tool_use_id: 't1', provider: 'core', parentModel: 'claude-opus-5-5' }
  await $.agent.spawn({ ...base, description: 'map the auth flow', prompt: 'Find where tokens are refreshed.', subagentType: 'Explore' } as never)
  await $.agent.spawn({ ...base, description: 'forward to codex', prompt: '--model x do it', subagentType: 'multiclaude:mc-codex' } as never)
  await $.tool.call({ tool: 'Grep', pattern: 'refreshToken', agentId: 'ag-map-the-auth-flow' } as never)

  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: /map the auth flow ·Explore/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /claude-sonnet-5-5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Grep refreshToken/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /forward to codex/ })).toBeUndefined()

  expect(await ui.find({ type: 'Text', text: /at API list price/ })).toBeUndefined()
  // the turn's own token counts priced at list price (scripts/price.mjs --usage) → ≈$… on the
  // row and in the pane's sum; an agent with no row is not priced
  const usage = { model: 'claude-sonnet-5-5', input_tokens: 1200, output_tokens: 800, cache_read_input_tokens: 90000, cache_creation_input_tokens: 4000 }
  const done = { answer: 'Tokens refresh in auth/session.ts.', durationMs: 4000, isAborted: false, turnId: 'x', reason: 'answer', usage }
  await $.turn.complete({ ...done, agentId: 'ag-map-the-auth-flow' } as never)
  await $.turn.complete({ ...done, agentId: 'ag-unknown' } as never)
  expect(await ui.find({ type: 'Text', text: /Tokens refresh in auth\/session\.ts/ })).toBeDefined()
  for (let i = 0; i < 50 && !priced.length; i++) await new Promise(r => setTimeout(r, 10))
  expect(priced.length).toBe(1)
  expect(priced[0]![0]).toBe('--usage')
  expect(JSON.parse(priced[0]![1]!)).toEqual(usage)
  for (let i = 0; i < 50 && !(await ui.find({ type: 'Text', text: /≈\$0\.42/ })); i++) await new Promise(r => setTimeout(r, 10))
  expect(await ui.find({ type: 'Text', text: /answered · 800 output tokens · 4s · ≈\$0\.42/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /≈ \$0\.42 at API list price/ })).toBeDefined()

  // settings 6 hides Claude rows
  await $.command.run({ command: 'delegates', args: 'settings' })
  await ui.press({ key: 'set-6' })
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  expect(await ui.find({ type: 'Button', text: /map the auth flow/ })).toBeUndefined()
  await ui.unmount()
})

test('a subagent that calls dispatch folds into the job it started', async ($, on) => {
  ENGINE(on)
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'drv1' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.agent.spawn({ tool_use_id: 't', provider: 'core', parentModel: 'p', description: 'node: review api', prompt: 'call dispatch', subagentType: 'general-purpose' } as never)
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'agy', model: 'gemini-test', prompt: 'review the api', label: 'agy:review api', agentId: 'drv1' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: /agy:review api/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /via general-purpose “node: review api”/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /node: review api/ })).toBeUndefined()
  await ui.unmount()
})

const SETUP_ROW = (id: string, group: string, state: string, fix: object | null = null) => ({ id, group, name: id, state, why: `about ${id}`, fix })
const SETUP = (rows: object[]) => JSON.stringify({ rows, fine: ['node v24', 'all plugin files are there'], notes: ['a hint'], ready: true })

test('the Setup tab: a key per row fixes or removes, f fixes all, v lists the healthy checks', async ($, on) => {
  const opened: string[] = [], ran: string[] = [], copied: string[] = []
  ENGINE(on, opened, {}, true, [], true)
  const clock = mock.clock(on)
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('process.run', (_, e) => {
    const a = e.argv.slice(1).join(' ').replace(/^.*scripts\//, ''); ran.push(a)
    const out = a.startsWith('setup.mjs status') ? SETUP([
      SETUP_ROW('codex', 'providers', 'needs-you', { kind: 'paste', label: 'sign in', text: 'codex login' }),
      SETUP_ROW('statusline', 'claude', 'needs-you', { kind: 'run', label: 'add it', text: '/multiclaude:setup fix statusline' }),
      SETUP_ROW('superpowers', 'addons', 'ready'), SETUP_ROW('claude-mem', 'addons', 'off', { kind: 'run', label: 'add', text: 'x' }),
      SETUP_ROW('herdr', 'herdr', 'ready')]) : 'done\n'
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await $.command.run({ command: 'multiclaude:setup', args: 'companions' })
  expect(opened).toContain('multiclaude')
  expect(r.text).toBeUndefined()
  await clock.advance(1_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const head of [/^Providers$/, /^Claude Code$/, /^Add-ons$/, /^herdr$/]) expect(await ui.find({ type: 'Text', text: head })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /codex login/ })).toBeDefined()
  await ui.press({ key: 'act-codex' })
  expect(copied).toEqual(['codex login'])
  const press = async (key: string, want: string) => { await ui.press({ key }); await clock.advance(1_000); expect(ran).toContain(want); await clock.advance(1_000) }
  await press('act-statusline', 'setup.mjs fix statusline')
  await press('act-claude-mem', 'setup.mjs fix claude-mem')
  await press('fix', 'setup.mjs fix all')
  // removing asks once more
  await ui.press({ key: 'act-superpowers' }); await clock.advance(1_000)
  expect(ran).not.toContain('setup.mjs addons remove superpowers')
  await press('act-superpowers', 'setup.mjs addons remove superpowers')
  expect(await ui.find({ type: 'Text', text: /all plugin files are there/ })).toBeUndefined()
  await ui.press({ key: 'checks' })
  expect(await ui.find({ type: 'Text', text: /all plugin files are there/ })).toBeDefined()
  await ui.unmount()
})

test('the Setup tab sees a sign-in by itself and stops looking when another tab is up', async ($, on) => {
  let signedIn = false, looks = 0
  ENGINE(on, [], {}, true, [], true)
  const clock = mock.clock(on)
  on('ui.panes', () => ({ value: [{ id: 'multiclaude' }] as never }))
  on('process.run', (_, e) => {
    const status = e.argv.join(' ').includes('setup.mjs status'); if (status) looks++
    return { value: { exitCode: 0, stdout: status ? SETUP([signedIn ? SETUP_ROW('codex', 'providers', 'ready') : SETUP_ROW('codex', 'providers', 'needs-you', { kind: 'paste', label: 'sign in', text: 'codex login' })]) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'multiclaude', args: 'setup' })
  await clock.advance(1_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /codex login/ })).toBeDefined()
  signedIn = true
  await clock.advance(7_000)
  expect(await ui.find({ type: 'Text', text: /codex login/ })).toBeUndefined()
  await $.command.run({ command: 'multiclaude', args: 'help' })
  await clock.advance(2_000)
  const before = looks
  await clock.advance(20_000)
  expect(looks).toBe(before)
  await ui.unmount()
})

test('herdr activity: inside herdr, without switching anything on, what each actor does is written to herdr-core', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  const docs: { actors: { id: string; kind: string; state: string; detail: string; ended: number | null }[] }[] = []
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : undefined }))
  on('store.set', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const out = e.argv.includes('--herdr') ? 'herdr\n' : e.argv.includes('--documents') ? 'activity\n' : ''
    if (e.argv.some(a => a.endsWith('herdr-activity.mjs')) && e.argv.at(-1) === 'set') docs.push(JSON.parse(String(e.init?.stdin)))
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'ag-1' }))
  // the Bash call stays open until the test lets it finish, so the tick writes while it runs
  let finishBash = () => {}
  const bashDone = new Promise<void>(r => { finishBash = r })
  on('tool.call', async (_, e) => { if (e.tool === 'Bash') await bashDone; return { result: 'ok' } })
  on('tool.check', (_, e) => ({ decision: e.tool === 'Edit' ? 'ask' : 'allow' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/home/x/myrepo', surface: 'terminal', isInteractive: true })
  const last = () => docs.at(-1)!
  const main = () => last().actors.find(a => a.id === 'main')!

  await clock.advance(1_000)
  expect(main().state).toBe('greeting')

  // a subagent: its tool call is classified while it runs (a test command → testing)
  await $.agent.spawn({ tool_use_id: 't1', provider: 'core', parentModel: 'claude-opus-5-5', description: 'run the tests', prompt: 'npm test', subagentType: 'general-purpose' } as never)
  const bash = $.tool.call({ tool: 'Bash', command: 'npm test -- --watch=false', agentId: 'ag-1' } as never)
  await clock.advance(2_000)
  const running = last().actors.find(a => a.id === 'ag-1')!
  expect(running.kind).toBe('subagent')
  expect(running.state).toBe('testing')
  expect(running.detail).toMatch(/npm test/)
  finishBash()
  await bash

  // a permission ask on the main chat → waiting-for-you
  await $.tool.check({ tool: 'Edit', input: { file_path: '/x' } } as never)
  await clock.advance(2_000)
  expect(main().state).toBe('waiting-for-you')

  // the subagent ends → done with `ended`; the chat's turn ends → done
  await $.turn.complete({ agentId: 'ag-1', answer: 'all green', durationMs: 3000, isAborted: false, turnId: 'x', reason: 'answer' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 3000, isAborted: false, turnId: 'y', reason: 'answer' } as never)
  await clock.advance(2_000)
  const sub = last().actors.find(a => a.id === 'ag-1')!
  expect(sub.state).toBe('done')
  expect(sub.ended).not.toBeNull()
  expect(main().state).toBe('done')

  // unchanged → no new write
  const n = docs.length
  await clock.advance(4_000)
  expect(docs.length).toBe(n)

  // a /clear goes on in the same terminal: the chat starts over, nothing is taken away
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  await clock.advance(1_000)
  expect(last().actors.map(a => a.id)).toEqual(['main'])
  expect(main().state).toBe('greeting')
  // the end of the session takes the document away
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
  expect(docs.at(-1)).toBeNull()
})

test('a Vibe runner job shows its tier, details and family and publishes its id without effort to herdr', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  const docs: { actors: { kind: string; model: string; tier?: string; family?: string }[] }[] = []
  const meta = { id: 'jtree', delegate: 'vibe', model: 'grove-oak-2-fast', tier: 'oak-fast', family: 'oak', publisher: 'grove',
    effort: 'high', label: 'rename', status: 'running', startedAt: Date.now(), updatedAt: Date.now() }
  on('process.run', (_, e) => {
    const stdout = e.argv.includes('--jobs-dir') ? '/jobs' : e.argv.includes('--herdr') ? 'herdr' : e.argv.includes('--documents') ? 'activity' : ''
    if (e.argv.some(a => a.endsWith('herdr-activity.mjs')) && e.argv.at(-1) === 'set') docs.push(JSON.parse(String(e.init?.stdin)))
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.list', () => ({ value: [{ name: 'jtree.json', kind: 'file', size: 1, mtimeMs: Date.now() }] }))
  on('fs.read', (_, e) => ({ value: posix(e.path).endsWith('.json') ? JSON.stringify(meta) : '' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status' } as never)
  await clock.advance(3_000)
  const actor = docs.at(-1)!.actors.find(a => a.kind === 'vibe')!
  expect([actor.model, actor.tier, actor.family]).toEqual([meta.model, meta.tier, meta.family])
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /oak-fast @high · vibe/ })).toBeDefined()
  await ui.press({ key: 'open-jtree' })
  expect(await ui.find({ type: 'Text', text: /id grove-oak-2-fast · tier oak-fast · family oak · publisher grove/ })).toBeDefined()
  await ui.unmount()
})

test('herdr: the two settings switch activity and inbox off and on in a running chat; the machine\'s status goes out once a minute', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  const stored: Record<string, unknown> = { onboarded: 1 }, sets: [string, unknown][] = [], names: string[] = []
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('store.get', (_, e) => ({ value: stored[e.key] as never }))
  on('store.set', (_, e) => { stored[e.key] = e.value; return { value: undefined } })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const a = [...e.argv]
    if (a.some(x => x.endsWith('herdr-activity.mjs')) && a.includes('set')) {
      const doc = a.includes('--doc') ? String(a.at(-1)) : 'activity'
      names.push(doc); if (doc !== 'status') sets.push([doc, JSON.parse(String(e.init?.stdin))])
    }
    const out = a.includes('--herdr') ? 'herdr\n' : a.includes('--documents') ? 'activity inbox status\n' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await clock.advance(3_000)
  const last = (doc: string) => sets.filter(x => x[0] === doc).at(-1)?.[1] as { actors?: unknown[]; turn?: unknown } | null | undefined
  expect(last('activity')?.actors?.length).toBe(1)
  expect(last('inbox')?.turn).toBeDefined()
  await $.command.run({ command: 'multiclaude', args: 'settings' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /on hold/ })).toBeUndefined()
  await ui.press({ key: 'set-1' }); await ui.press({ key: 'set-2' })
  await clock.advance(3_000)
  expect(stored.settings).toMatchObject({ herdrActivity: false, herdrInbox: false })
  expect([last('activity'), last('inbox')]).toEqual([null, null])
  const quiet = sets.length
  await $.turn.start({ text: 'hi', turnId: 'a' } as never)
  await clock.advance(3_000)
  expect(sets.length).toBe(quiet)
  await ui.press({ key: 'set-1' }); await ui.press({ key: 'set-2' })
  await clock.advance(3_000)
  expect(last('activity')?.actors?.length).toBe(1)
  expect(last('inbox')?.turn).toBeDefined()
  for (let i = 0; i < 180; i++) await clock.advance(1_000)
  const status = names.filter(n => n === 'status').length
  expect(status).toBeGreaterThanOrEqual(3)
  expect(status).toBeLessThanOrEqual(5)
  await ui.unmount()
})

// The writer with the processes in the test's hand: `held` = writes that have not come back yet.
const HERDR_HELD = (on: Parameters<Parameters<typeof test>[1]>[1], o: { documents?: Promise<void> } = {}) => {
  const w = { docs: [] as [string, unknown][], held: null as null | (() => void)[] }
  on('session.id', () => ({ value: 's1' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('process.run', async (_, e) => {
    const a = [...e.argv]
    if (a.includes('--documents')) await o.documents
    if (a.some(x => x.endsWith('herdr-activity.mjs')) && a.includes('set') && !a.includes('status')) {
      if (w.held) await new Promise<void>(r => { w.held!.push(r) })
      w.docs.push([a.includes('inbox') ? 'inbox' : 'activity', JSON.parse(String(e.init?.stdin))])
    }
    return { value: { exitCode: 0, stdout: a.includes('--herdr') ? 'herdr' : a.includes('--documents') ? 'activity inbox status' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return w
}
const settle = () => new Promise(r => setTimeout(r, 20))

test('herdr: a session that ends before it knows its documents leaves none behind', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  let known = () => {}
  const w = HERDR_HELD(on, { documents: new Promise<void>(r => { known = r }) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
  known()
  await settle(); await clock.advance(3_000); await settle()
  expect(w.docs).toEqual([])
})

test('herdr: off and on again while a write is still running ends with the document there', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  const w = HERDR_HELD(on), last = (n: string) => w.docs.filter(d => d[0] === n).at(-1)?.[1]
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000); await settle()
  await $.command.run({ command: 'multiclaude', args: 'settings' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  w.held = []
  const release = async () => { w.held!.shift()?.(); await settle() }
  await $.turn.start({ text: 'hi', turnId: 'a' } as never); await clock.advance(1_000); await settle()   // a write that hangs
  await ui.press({ key: 'set-2' }); await clock.advance(1_000); await settle()   // off: the null waits behind it
  await release()   // the first write is done, the null runs
  await ui.press({ key: 'set-2' }); await clock.advance(2_000); await settle()   // on again
  const rest = w.held; w.held = null
  for (const r of rest) r()
  await settle(); await clock.advance(3_000); await settle()
  expect(last('inbox')).not.toBeNull()
  await ui.unmount()
})

test('herdr: after a /clear neither the old context use nor the old plan file is told again', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  const w = HERDR_HELD(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('fs.read', (_, e) => { if (posix(e.path) !== '/old-plan.md') throw new Error('ENOENT'); return { value: '# old plan' } })
  let open = () => {}
  on('tool.call', async (_, e) => { if (e.tool === 'ExitPlanMode') await new Promise<void>(r => { open = r }); return { result: 'ok' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.prompt.attachment({ type: 'plan_mode', text: 'x', origin: { kind: 'engine' }, detail: { reminder: 'full', planFilePath: '/old-plan.md', hasPlan: true } } as never)
  await $.session.measure({ context: { percent: 85 }, rateLimits: [], changed: ['context'] } as never)
  await clock.advance(2_000); await settle()
  expect(w.docs.some(d => (d[1] as { context?: { usedPct: number } }).context?.usedPct === 85)).toBe(true)
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  w.docs.length = 0
  await clock.advance(2_000); await settle()
  const planning = $.tool.call({ tool: 'ExitPlanMode' } as never)
  await clock.advance(2_000); await settle()
  expect(JSON.stringify(w.docs)).not.toMatch(/usedPct|old plan/)
  expect(w.docs.length).toBeGreaterThan(0)
  open(); await planning
})

test('herdr down: a failed write is tried again after half a minute, not every second', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  ENGINE(on, [], {}, true, [], true)
  let tries = 0
  on('process.run', (_, e) => {
    const a = [...e.argv], set = a.some(x => x.endsWith('herdr-activity.mjs')) && a.includes('set')
    if (set && !a.includes('--doc')) tries++
    return { value: { exitCode: set ? 1 : 0, stdout: a.includes('--herdr') ? 'herdr' : a.includes('--documents') ? 'activity inbox status' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const seconds = async (n: number) => { for (let i = 0; i < n; i++) await clock.advance(1_000) }
  await seconds(20)
  expect(tries).toBe(1)
  await seconds(15)
  expect(tries).toBe(2)
})

test('the 80 % timeout wake fires again after each extension; a timeout says how it ended', async ($, on) => {
  ENGINE(on)
  const submitted: string[] = []
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* () {
    yield { stream: 'stderr' as const, text: '[+0s] ⏱ 80% of the 100s timeout used — extend with dispatch_extend\n' }
    yield { stream: 'stderr' as const, text: '[+1s] ⏱ timeout extended by 60s — now 160s\n' }
    yield { stream: 'stderr' as const, text: '[+2s] ⏱ 80% of the 160s timeout used — extend with dispatch_extend\n' }
    yield { stream: 'stderr' as const, text: '[+3s] ⏱ 80% of the 160s timeout used — a repeat the runner never prints\n' }
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=TIMEOUT tokens=0]\n' }
    return { value: { code: 124, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'long job' } as never)
  for (let i = 0; i < 100 && !submitted.some(t => /TIMEOUT/.test(t)); i++) await new Promise(r => setTimeout(r, 5))

  const warns = submitted.filter(t => /has used 80% of its timeout/.test(t))
  expect(warns.length).toBe(2)
  expect(warns[0]).toMatch(/woken again at 80% of the new limit/)
  expect(warns[1]).toMatch(/warning 2, after 1 extension/)
  expect(submitted.at(-1)).toMatch(/Timed out at its limit after 2 warnings/)
})

test('a pi job wakes the chat at every checkpoint and its result asks for the gates and a grade', async ($, on) => {
  ENGINE(on)
  const submitted: string[] = []
  const spawned: string[][] = []
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[+1s] ⚙ read src/a.mjs\n[+2s] ⚙ bash npm test\n' }
    yield { stream: 'stderr' as const, text: '[+3s] ⏸ checkpoint: 8 steps · 9 calls · 12,000 tokens · 1 file(s) edited (src/a.mjs)\n' }
    yield { stream: 'stderr' as const, text: '[+9s] ⏸ checkpoint: 16 steps · 17 calls · 30,000 tokens · 1 file(s) edited (src/a.mjs)\n' }
    yield { stream: 'stdout' as const, text: 'Fixed the off-by-one in src/a.mjs.\n' }
    yield { stream: 'stderr' as const, text: '[dispatch pi model=local-med status=SUCCESS tokens=31,000 dur=20.0s steps=17 calls=18 edited=1]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'pi', model: 'local-med', effort: 'high', edit: true, maxSteps: 30, checkpoint: 5, prompt: 'fix the bug', label: 'off-by-one' } as never)
  expect(String((r as { result?: string }).result)).toMatch(/TRIAL delegate/)
  for (let i = 0; i < 100 && !submitted.some(t => /SUCCESS/.test(t)); i++) await new Promise(r => setTimeout(r, 5))

  const argv = spawned[0] ?? []
  expect(argv[2]).toBe('pi')
  expect(argv).toContain('--edit')
  // the effort goes to the runner, which drops it for an id that carries its effort — as here: the proof
  // line names no effort, so the row shows none
  expect(argv.slice(argv.indexOf('--effort'), argv.indexOf('--effort') + 2)).toEqual(['--effort', 'high'])
  expect(argv.slice(argv.indexOf('--max-steps'), argv.indexOf('--max-steps') + 2)).toEqual(['--max-steps', '30'])
  expect(argv.slice(argv.indexOf('--checkpoint'), argv.indexOf('--checkpoint') + 2)).toEqual(['--checkpoint', '5'])

  const checks = submitted.filter(t => /checkpoint \d — still running/.test(t))
  expect(checks.length).toBe(2)
  expect(checks[0]).toMatch(/8 steps/)
  expect(checks[0]).toMatch(/bash npm test/)            // its last steps ride along: no status call needed
  expect(checks[1]).toMatch(/dispatch_cancel\(\{ id: "/)
  const done = submitted.at(-1) ?? ''
  expect(done).toMatch(/DONE/)
  expect(done).toMatch(/nothing from pi is accepted unjudged/)
  expect(done).toMatch(/dispatch_grade\(\{ id: "/)
})

test('a pi run the loop guard stopped says so; a Codex result asks for its grade without the trial words', async ($, on) => {
  ENGINE(on)
  const submitted: string[] = []
  let n = 0
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* () {
    if (n++ === 0) {
      yield { stream: 'stderr' as const, text: '[dispatch pi model=local-med status=LOOP tokens=9,000 dur=40.0s steps=12 calls=13 loop="same call 3× — read src/a.mjs"]\n' }
      return { value: { code: 1, signal: null } }
    }
    yield { stream: 'stdout' as const, text: 'done\n' }
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=100 dur=2.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'pi', model: 'local-med', prompt: 'fix it', label: 'loops' } as never)
  for (let i = 0; i < 100 && !submitted.some(t => /FAILED/.test(t)); i++) await new Promise(r => setTimeout(r, 5))
  expect(submitted.at(-1)).toMatch(/The loop guard stopped it/)
  expect(submitted.at(-1)).toMatch(/dispatch_grade/)

  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'plain' } as never)
  for (let i = 0; i < 100 && !submitted.some(t => /plain\) DONE/.test(t)); i++) await new Promise(r => setTimeout(r, 5))
  expect(submitted.at(-1)).toMatch(/dispatch_grade/)
  expect(submitted.at(-1)).not.toMatch(/TRIAL/)
})

test('dispatch_grade records the verdict through the scorecard script', async ($, on) => {
  ENGINE(on, [], {}, true)
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const a = e.argv.join(' ')
    const stdout = a.includes('--jobs-dir') ? '/jobs\n'
      : a.includes('scorecard.mjs grade') ? 'graded jab1 (pi local-med, SUCCESS): rework\n'
      : a.includes('scorecard.mjs') ? '[multiclaude scorecard] last 30d\n' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id: 'jab1', grade: 'rework', gates: 'tests 3/4', note: 'missed the empty case', vs: 'jcd2' } as never)
  expect(String((r as { result?: string }).result)).toMatch(/graded jab1 .* rework/)
  expect(ran.find(a => a[2] === 'grade')?.slice(2)).toEqual(['grade', 'jab1', 'rework', '--gates', 'tests 3/4', '--note', 'missed the empty case', '--vs', 'jcd2'])

  const bad = await $.tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id: 'jab1', grade: 'great' } as never)
  expect(String((bad as { result?: string }).result)).toMatch(/pass \| rework \| fail/)
})

test('the Results tab shows each model from scorecard.mjs --json; p changes the period', async ($, on) => {
  ENGINE(on, [], {}, true)
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const score = /scorecard\.mjs$/.test(e.argv[1] ?? '') && e.argv.includes('--json')
    const rows = [
      { delegate: 'pi', model: 'local-coder-medium', trial: true, runs: 6, ok: 5, infra: 0, stuck: 1, failed: 0, pass: 4, rework: 1, fail: 1, cost: 1.35, costApprox: true, graded: 6, medDur: 95, medTokens: 38054, verdict: 'MARGINAL', why: 'pass 67%, stuck 17%' },
      { delegate: 'vibe', model: 'pine-5', tier: 'pine', family: 'pine', watched: true, runs: 1, ok: 1, infra: 0, stuck: 0, failed: 0, pass: 1, rework: 0, fail: 0, graded: 1, verdict: 'UNDECIDED' },
      { delegate: 'agy', model: 'gemini-x-flash-high', trial: false, runs: 3, ok: 3, infra: 0, stuck: 0, failed: 0, pass: 0, rework: 0, fail: 0, cost: 0, graded: 0, medDur: 600, medTokens: 473945 },
    ]
    return { value: { exitCode: 0, stdout: score ? JSON.stringify({ since: e.argv[2], rows, bakeoffs: [{}], ungraded: [] }) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.command.run({ command: 'multiclaude', args: 'results' })
  expect(await ui.find({ type: 'Text', text: /7d · 10 runs/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /local-coder-medium/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}67%$/ })).toBeDefined()    // 4 of 6 checked runs passed
  expect(await ui.find({ type: 'Text', text: /^17%$/ })).toBeDefined()        // stuck
  expect(await ui.find({ type: 'Text', text: /pi · \d+ passed, \d+ reworked, \d+ failed · MARGINAL — pass 67%, stuck 17% · usually 1m35s · 38\.1k tokens · ≈ \$1\.35 in all/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /UNDECIDED \(information only\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 comparison of models on the same task/ })).toBeDefined()
  await ui.press({ key: 'period' })
  expect(await ui.find({ type: 'Text', text: /30d · 10 runs/ })).toBeDefined()
  expect(ran.filter(a => /scorecard\.mjs$/.test(a[1] ?? '')).map(a => a[2])).toEqual(['7d', '30d'])
  await ui.unmount()
})
test('a job that ends while the chat works is told between its tool calls, several at once, and not again when it was read', async ($, on) => {
  ENGINE(on)
  const sent: { text: string }[] = []   // (a hook always sees `wait: false` on a plugin's prompt)
  on('prompt.submit', (_, e) => { sent.push(e as never); return { text: e.text } })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const release: Record<string, () => void> = {}
  on('process.spawn', async function* (_, e) {
    const id = e.argv[e.argv.indexOf('--job') + 1]!
    await new Promise<void>(r => { release[e.argv[e.argv.indexOf('--label') + 1]!] = r })
    yield { stream: 'stdout' as const, text: `The answer about ${id} is a line of its own.\n` }
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=1]\n' }
    return { value: { code: 0, signal: null } }
  })
  let read = ''
  on('tool.call', () => ({ result: read }) as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const job = async (label: string) => String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label } as never) as { result?: string }).result).match(/dispatched job ([\w-]+)/)![1]!
  const ends = async (label: string) => { await until(() => !!release[label]); release[label]!(); await new Promise(r => setTimeout(r, 60)) }

  // at rest: at once, as a turn of its own
  const a = await job('a'); await ends('a')
  expect(sent.length).toBe(1)
  expect(sent[0]!.text).toMatch(new RegExp(`The answer about ${a} is`))

  // at work: two that end wait for the next tool call's end, and enter the turn in one message
  await $.turn.start({ text: 'hi', turnId: 'x' } as never)
  const b = await job('b'), c = await job('c')
  await ends('b'); await ends('c')
  expect(sent.length).toBe(1)
  read = 'nothing about it'
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await until(() => sent.length > 1)
  expect(sent.length).toBe(2)
  expect(sent[1]!.text).toMatch(/^2 messages from your jobs:/)
  for (const id of [b, c]) expect(sent[1]!.text).toMatch(new RegExp(`The answer about ${id} is`))

  // read from its file by that very tool call: only what is still asked
  const d = await job('d'); await ends('d')
  read = `   1\tThe answer about ${d} is a line of its own.`
  await $.tool.call({ tool: 'Read', file_path: `/jobs/${d}.md` } as never)
  await until(() => sent.length > 2)
  expect(sent[2]!.text).toMatch(/you have read its answer already[\s\S]*dispatch_grade/)
  expect(sent[2]!.text).not.toMatch(/The answer about/)

  // seen with dispatch_status, which says what is asked: no message at all
  const f = await job('f'); await ends('f')
  const shown = String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status', id: f } as never) as { result?: string }).result)
  expect(shown).toMatch(/dispatch_grade[\s\S]*The answer about/)
  // what is still waiting at the end of the turn comes then
  const g = await job('g'); await ends('g')
  expect(sent.length).toBe(3)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer' } as never)
  await until(() => sent.length > 3)
  expect(sent.length).toBe(4)
  expect(sent[3]!.text).toMatch(new RegExp(`^dispatch job ${g} `))
})

// ── shadows (setting 8): a pi run beside every agent, for the record only ──
const SHADOW_ENGINE = (on: Parameters<Parameters<typeof test>[1]>[1], o: { stored?: Record<string, unknown>; ready?: boolean; review?: string; clock?: boolean; pi?: boolean; switchedOn?: boolean; delegation?: boolean; pick?: string } = {}) => {
  const ran: { argv: string[]; stdin?: string }[] = []
  const spawned: string[][] = []
  const submitted: string[] = []
  const toasts: string[] = []
  const tools: string[] = []
  ENGINE(on, [], o.stored ?? {}, true, toasts, !!o.clock, tools)
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.run', (_, e) => {
    ran.push({ argv: [...e.argv], stdin: e.init?.stdin == null ? undefined : String(e.init.stdin) })
    const a = e.argv.join(' ')
    const isReady = /shadow\.mjs ready$/.test(a)
    const stdout = /addons\.mjs start/.test(a) ? JSON.stringify({ pi: o.pi !== false, switchedOn: !!o.switchedOn })
      : isReady ? 'pi: ready — lo l · med m · hi h\n'
      : /routing\.mjs pick/.test(a) ? o.pick ?? ''
      : /routing\.mjs delegation/.test(a) ? JSON.stringify({ on: o.delegation !== false, by: 'default' })
      : a === 'git rev-parse HEAD' ? '0123456789abcdef0123456789abcdef01234567\n'
      : / snap( |$)/.test(a) && /shadow\.mjs/.test(a) ? '{"commit":"0123456789abcdef0123456789abcdef01234567","head":"fedcba9876543210fedcba9876543210fedcba98","snapshot":true}\n'
      : a.includes('review-prompt') ? (o.review ?? 'NO_PAIRS in the last 30d: a pair needs a shadow that ran\n')
      : a.includes(' rate --from ') ? '2 verdicts recorded as ratings by review:gemini-test\n'
      : /shadow\.mjs/.test(a) ? '[multiclaude shadow] 3 shadow runs in the last 7d, 2 with the real agent\'s result\n' : ''
    return { value: { exitCode: isReady && o.ready === false ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { ran, spawned, submitted, toasts, tools }
}
const flag = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 5)) }

test('Vibe has no shadow or checkpoints, asks for a grade on delivery only, and accepts it', async ($, on) => {
  const { spawned, submitted, ran } = SHADOW_ENGINE(on, { stored: { settings: { shadow: true } } })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    const auth = spawned.length > 1
    yield { stream: 'stderr' as const, text: '[+1s] ⚙ file_system.bash bash: ls\n[+2s] ⏸ checkpoint: ignored\n' }
    yield { stream: 'stderr' as const, text: `[dispatch vibe model=pine-5 effort=high status=${auth ? 'AUTH' : 'SUCCESS'} tokens=240 dur=2.0s steps=3 denied=0 tier=pine family=pine publisher=forest]\n` }
    return { value: { code: auth ? 1 : 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await until(() => ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' '))))
  const send = () => $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'vibe', model: 'tree', effort: 'max', edit: true, worktree: true, maxTokens: 7000, prompt: 'fix typos', label: 'docs' } as never)
  const r = await send()
  expect(String((r as { result?: string }).result)).not.toMatch(/TRIAL|Shadow:/)
  await until(() => submitted.length > 0)
  expect(spawned.length).toBe(1)
  const args = spawned[0]!
  expect(args[2]).toBe('vibe')
  expect(args).toContain('--edit')
  expect(args).toContain('--worktree')
  expect(flag(args, '--max-tokens')).toBe('7000')
  expect(args).not.toContain('--reference')
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toMatch(/Check it yourself.*dispatch_grade/)
  expect(submitted[0]).toMatch(/vibe pine \(pine-5\)/)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /pine · vibe|pine @/ })).toBeDefined()
  await ui.unmount()
  expect(submitted[0]).not.toMatch(/TRIAL/)
  const id = flag(args, '--job')
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id, grade: 'pass', gates: 'read diff' } as never)
  expect(ran.some(x => x.argv[2] === 'grade' && x.argv[3] === id)).toBe(true)
  await send()
  await until(() => submitted.length === 2)
  expect(submitted[1]).toMatch(/vibe --setup/)
  expect(submitted[1]).not.toMatch(/dispatch_grade/)
})

for (const parallel of [undefined, 3]) {
  test(`shadow slots ${parallel ?? 'default 1'} and waiting capacity scale independently of real jobs`, async ($, on) => {
    const { spawned } = SHADOW_ENGINE(on, { stored: { settings: { shadow: true, shadowParallel: parallel } } })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    on('process.spawn', async function* (_, e) {
      spawned.push([...e.argv])
      await held
      yield { stream: 'stderr' as const, text: `[dispatch ${e.argv[2]} model=m status=SUCCESS tokens=1 dur=1s]\n` }
      return { value: { code: 0, signal: null } }
    })
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'multiclaude', args: 'shadow on' })
    const slots = parallel ?? 1
    const waiting = Math.max(12, 6 * slots)
    const send = async (i: number) => String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: `task ${i}`, label: `task ${i}` } as never) as { result?: string }).result)
    try {
      for (let i = 0; i < slots + waiting; i++) {
        expect(await send(i)).toMatch(/Shadow: pi job/)
        if (i === slots) {
          await until(() => spawned.filter(a => a.includes('--shadow-of')).length === slots)
          expect(spawned.filter(a => a.includes('--shadow-of')).length).toBe(slots)
        }
      }
      expect(await send(slots + waiting)).not.toMatch(/Shadow: pi job/)
      await until(() => spawned.filter(a => a[2] === 'codex').length === 6)
      expect(spawned.filter(a => a[2] === 'codex').length).toBe(6)
      expect(spawned.filter(a => a.includes('--shadow-of')).length).toBe(slots)
    } finally { release() }
  })
}

test('shadow parallel shows, saves, clamps integers and rejects malformed arguments without saving', async ($, on) => {
  const stored: Record<string, unknown> = {}
  SHADOW_ENGINE(on, { stored })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const command = async (args: string) => (await $.command.run({ command: 'multiclaude', args: `shadow ${args}` })).text
  expect(await command('parallel')).toBe('Shadows: up to 1 at once, 12 may wait — in every open chat within a few seconds.')
  expect(stored.settings).toBeUndefined()
  for (const [input, slots] of [['3', 3], ['99', 8], ['0', 1], ['-2', 1]] as const) {
    expect(await command(`parallel ${input}`)).toContain(`up to ${slots} at once, ${Math.max(12, 6 * slots)} may wait`)
    expect(stored.settings).toMatchObject({ shadowParallel: slots })
  }
  const before = JSON.stringify(stored.settings)
  for (const input of ['nope', '2.5', 'NaN', 'Infinity', '3 extra', '1e2']) {
    expect(await command(`parallel ${input}`)).toMatch(/^Usage: .*integer N/)
    expect(JSON.stringify(stored.settings)).toBe(before)
  }
  // A value written by another chat is read and bounded before it is used.
  for (const [input, slots] of [[99, 8], [-3, 1], [3.9, 3], ['bad', 1]] as const) {
    stored.settings = { shadowParallel: input }
    expect(await command('parallel')).toContain(`up to ${slots} at once`)
  }
})

test('with the pi add-on off nothing the module shows or offers names pi or shadows', async ($, on) => {
  const { toasts, spawned, tools } = SHADOW_ENGINE(on, { pi: false, stored: { settings: { shadow: true } } })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=100 dur=2.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', prompt: 'task', label: 'one' } as never)
  await until(() => spawned.length > 0)
  const shown = [...tools, ...toasts]
  for (const tab of ['models', 'jobs', 'wallets', 'usage', 'results', 'settings', 'setup', 'help']) {
    await $.command.run({ command: 'multiclaude', args: tab })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    for (const t of await ui.findAll({ type: 'Text' })) shown.push(t.text ?? '')
    for (const b of await ui.findAll({ type: 'Button' })) shown.push(b.text ?? '')
    await ui.unmount()
  }
  shown.push((await $.command.run({ command: 'multiclaude', args: 'shadows' })).text ?? '')
  shown.splice(-1, 1, shown.at(-1)!.replace('No tab "shadows"', ''))   // the word typed is quoted back
  expect(tools.length).toBeGreaterThan(3)
  expect(shown.filter(t => /\bpi\b|shadow/i.test(t))).toEqual([])
  expect(spawned.length).toBe(1)   // shadows are switched on in the settings, the add-on is not: no shadow run
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow' })).text).toMatch(/add-on, and it is off/)
})

test('the automatic review and the judge are no jobs of the chat: no row', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('--jobs-dir') ? '/jobs' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const meta = (id: string, more = {}) => ({ id, delegate: 'agy', model: 'm', label: `label ${id}`, status: 'running', session: 's1', startedAt: Date.now(), updatedAt: Date.now(), ...more })
  const files: Record<string, unknown> = { 'back1.json': meta('back1', { background: 'shadow-judge' }), 'mine1.json': meta('mine1') }
  on('fs.list', () => ({ value: Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: Date.now() })) }))
  on('fs.read', (_, e) => ({ value: JSON.stringify(files[posix(e.path).split('/').pop() ?? '']) }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'multiclaude', args: 'jobs' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  let mine: unknown
  for (let i = 0; i < 60 && !mine; i++) { mine = await ui.find({ type: 'Button', text: /label mine1/ }); await new Promise(r => setTimeout(r, 5)) }
  expect(mine).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /label back1/ })).toBeUndefined()
  await ui.unmount()
})

test('pi switched on during a session: it is asked for a model at once, so shadows start', async ($, on) => {
  let pi = false
  const ran: string[] = []
  ENGINE(on, [], { settings: { shadow: true } }, true)
  on('process.run', (_, e) => {
    const a = e.argv.join(' ')
    ran.push(a)
    if (/setup\.mjs addons add pi/.test(a)) pi = true
    return { value: { exitCode: 0, stdout: /addons\.mjs start/.test(a) ? JSON.stringify({ pi }) : 'ok', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(ran.some(a => /shadow\.mjs ready$/.test(a))).toBe(false)
  await $.command.run({ command: 'multiclaude:setup', args: 'addons add pi' })
  await until(() => ran.some(a => /shadow\.mjs ready$/.test(a)))
  expect(ran.some(a => /shadow\.mjs ready$/.test(a))).toBe(true)
})

test('a shadowed job that moves on: whoever does it is the one the shadow is compared with', async ($, on) => {
  const order = [{ provider: 'agy', pool: 'gemini', model: 'gem-x', name: 'Gem X', effort: 'high', rating: 80, why: '80 of 100' }]
  const { spawned, ran } = SHADOW_ENGINE(on, { stored: { settings: { shadow: true } }, pick: JSON.stringify({ order, left: [], delegation: { on: true, by: 'default' } }) })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    const refused = e.argv[2] === 'codex'
    yield { stream: 'stderr' as const, text: `[dispatch ${e.argv[2]} model=m status=${refused ? 'CAPACITY' : 'SUCCESS'} tokens=1 dur=1.0s]\n` }
    return { value: { code: refused ? 1 : 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await until(() => ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' '))))
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', sandbox: 'read-only', prompt: 'task', label: 'one' } as never)
  await until(() => spawned.some(a => a[2] === 'agy'))
  const first = spawned.find(a => a[2] === 'codex')!, next = spawned.find(a => a[2] === 'agy') ?? []
  expect(first).toContain('--reference')
  expect(flag(next, '--reference-of')).toBe(flag(first, '--job'))
})

test('the first start after an update says once that pi stays on, and offers it', async ($, on) => {
  const { toasts, tools } = SHADOW_ENGINE(on, { switchedOn: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(toasts.filter(t => /stay on/.test(t)).length).toBe(1)
  expect(tools[0]).toContain('"pi"')
})

test('settings key 9 shows non-preset parallel values and cycles 1, 2, 4, 8', async ($, on) => {
  const stored: Record<string, unknown> = { settings: { shadowParallel: 3 } }
  SHADOW_ENGINE(on, { stored })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'delegates', args: 'settings' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^3$/ })).toBeDefined()
  await $.command.run({ command: 'multiclaude', args: 'shadow parallel 1' })
  for (const slots of [2, 4, 8, 1]) {
    await ui.press({ key: 'set-9' })
    await until(() => (stored.settings as { shadowParallel?: number }).shadowParallel === slots)
    expect(stored.settings).toMatchObject({ shadowParallel: slots })
  }
  await ui.unmount()
})

test('delegation switched off for the project: nothing goes to pi either, no subagent\'s task and no named job\'s', async ($, on) => {
  const { spawned, ran } = SHADOW_ENGINE(on, { stored: { settings: { shadow: true } }, delegation: false })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'ag-off' }))
  on('process.spawn', async function* (_, e) { spawned.push([...e.argv]); return { value: { code: 0, signal: null } } })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await until(() => ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' '))))
  await $.agent.spawn({ tool_use_id: 't1', provider: 'core', parentModel: 'claude-opus-5-5', description: 'look', prompt: 'read the secret code', subagentType: 'general-purpose' } as never)
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'x', label: 'y' } as never)
  await until(() => spawned.length > 0)
  await new Promise(r => setTimeout(r, 50))
  expect(spawned.map(a => a[2])).toContain('codex')
  expect(spawned.map(a => a[2])).not.toContain('pi')
})

test('shadows are off by default: a dispatch and a subagent start no pi run', async ($, on) => {
  const { spawned } = SHADOW_ENGINE(on)
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=100 dur=2.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'ag1' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'plain' } as never)
  await $.agent.spawn({ tool_use_id: 't', provider: 'core', parentModel: 'p', description: 'look around', prompt: 'Find the config loader.', subagentType: 'Explore' } as never)
  await until(() => spawned.length > 0)
  expect(String((r as { result?: string }).result)).not.toMatch(/Shadow:/)
  expect(spawned.length).toBe(1)
  expect(spawned[0]).not.toContain('--reference')
  expect(spawned.some(a => a.includes('--shadow-of'))).toBe(false)
})

test('/multiclaude shadow on: a dispatch gets --reference and a silent pi shadow of the same task, folded under it in the pane', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const { spawned, submitted, ran } = SHADOW_ENGINE(on, { stored })
  const prompts: string[] = []
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    prompts.push(e.input ?? '')
    if (e.argv[2] === 'pi') {
      yield { stream: 'stderr' as const, text: '[+1s] ⚙ read src/a.mjs\n[+2s] ⏸ checkpoint: 8 steps · 9 calls · 12,000 tokens\n[+3s] ⏱ 80% of the 600s timeout used — extend with dispatch_extend\n' }
      yield { stream: 'stdout' as const, text: 'I changed src/a.mjs.\n' }
      yield { stream: 'stderr' as const, text: '[dispatch pi model=local-hi status=SUCCESS tokens=31,000 dur=20.0s steps=9 calls=10 shadow-of=x]\n' }
      return { value: { code: 0, signal: null } }
    }
    yield { stream: 'stdout' as const, text: 'Fixed it.\n' }
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=100 dur=2.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow on' })).text).toMatch(/Shadows are on: .*Each shadow is a paid pi run/)
  expect((stored.settings as { shadow?: boolean }).shadow).toBe(true)
  expect(ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' ')))).toBe(true)

  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', effort: 'xhigh', prompt: 'fix the off-by-one in src/a.mjs', label: 'off-by-one' } as never)
  const text = String((r as { result?: string }).result)
  const id = /dispatched job (\S+):/.exec(text)?.[1]
  expect(text).toMatch(/Shadow: pi job \S+ runs the same task for the record/)
  await until(() => spawned.length === 2 && submitted.some(t => /DONE/.test(t)))

  const primary = spawned.find(a => a[2] === 'codex') ?? []
  const shadow = spawned.find(a => a[2] === 'pi') ?? []
  expect(primary).toContain('--reference')
  expect(flag(shadow, '--shadow-of')).toBe(id)
  expect(flag(shadow, '--band')).toMatch(/^(med|hi)$/)    // medium, every 5th high — whatever the real run's effort
  expect(flag(shadow, '--label')).toBe('shadow · off-by-one')
  expect(flag(shadow, '--base')).toBe('0123456789abcdef0123456789abcdef01234567')
  expect(flag(shadow, '--checkpoint')).toBe('0')
  expect(flag(shadow, '--timeout')).toBe('600')            // a time limit, no step or token cap
  expect(shadow).not.toContain('--max-steps')
  expect(shadow).not.toContain('--max-tokens')
  expect(shadow).toContain('--worktree')
  expect(shadow).toContain('--edit')
  expect(shadow).not.toContain('--model')
  expect(prompts).toEqual(['fix the off-by-one in src/a.mjs', 'fix the off-by-one in src/a.mjs'])   // the same task text, word for word
  // the shadow never talks: one wake, the real job's
  await new Promise(r => setTimeout(r, 30))
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toMatch(/off-by-one\) DONE/)
  expect(submitted[0]).not.toMatch(/shadow/i)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /◌ shadow · pi / })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /shadow · off-by-one/ })).toBeUndefined()   // no row of its own
  await ui.unmount()

  // a pi dispatch gets no shadow of itself; a read-only Codex run gets a read-only one
  spawned.length = 0
  const p = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'pi', model: 'local-med', prompt: 'fix it', label: 'trial' } as never)
  expect(String((p as { result?: string }).result)).not.toMatch(/Shadow:/)
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test-mini', sandbox: 'read-only', prompt: 'review src/a.mjs', label: 'review' } as never)
  await until(() => spawned.filter(a => a.includes('--shadow-of')).length === 1)
  const ro = spawned.find(a => a.includes('--shadow-of')) ?? []
  expect(ro).not.toContain('--edit')
  expect(flag(ro, '--band')).toMatch(/^(med|hi)$/)        // never the low band

  expect((await $.command.run({ command: 'multiclaude', args: 'shadow off' })).text).toMatch(/Shadows are off/)
  expect((stored.settings as { shadow?: boolean }).shadow).toBe(false)
})

test('a save changes its own setting only: what another session stored meanwhile is kept', async ($, on) => {
  const stored: Record<string, unknown> = {}
  SHADOW_ENGINE(on, { stored })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // another session switches shadows on and sets the tail after this one has read its settings
  stored.settings = { openOnOrchestrate: true, openOnDispatch: true, autoClose: 0, show: 'all', tail: 5, shadow: true }
  await $.command.run({ command: 'multiclaude', args: 'shadow off' })
  expect(stored.settings).toMatchObject({ shadow: false, tail: 5 })
  stored.settings = { ...(stored.settings as object), shadow: true, tail: 3 }
  await $.command.run({ command: 'multiclaude', args: 'shadow on' })
  expect(stored.settings).toMatchObject({ shadow: true, tail: 3 })
})

test('a chat that was already open follows the switch another chat stored: shadows start, and stop, without a reload', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const { spawned, ran } = SHADOW_ENGINE(on, { stored, clock: true })
  const clock = mock.clock(on, { now: 1_000 })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: `[dispatch ${e.argv[2]} model=m status=SUCCESS tokens=100 dur=2.0s]\n` }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const send = (label: string) => $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: `task ${label}`, label } as never)
  const shadows = () => spawned.filter(a => a.includes('--shadow-of'))
  // off when this chat started: nothing asks pi, nothing is shadowed
  await send('before')
  await clock.advance(10_000)
  await until(() => spawned.length === 1)
  expect(ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' ')))).toBe(false)
  expect(shadows().length).toBe(0)
  // another chat types /multiclaude shadow on: only the store changes
  stored.settings = { shadow: true, tail: 5 }
  await clock.advance(10_000)
  await until(() => ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' '))))
  await new Promise(r => setTimeout(r, 10))
  expect(String(((await send('after')) as { result?: string }).result)).toMatch(/Shadow: pi job \S+ runs the same task for the record/)
  await until(() => shadows().length === 1)
  expect(spawned.find(a => a.includes('after') && a[2] === 'codex')).toContain('--reference')
  // … and off again
  stored.settings = { shadow: false, tail: 5 }
  await clock.advance(10_000)
  await new Promise(r => setTimeout(r, 10))
  expect(String(((await send('off again')) as { result?: string }).result)).not.toMatch(/Shadow:/)
  await until(() => spawned.some(a => a.includes('off again')))
  expect(shadows().length).toBe(1)
})

test('a Claude subagent gets a shadow and, when it answers, the reference record; drivers and web agents get none', async ($, on) => {
  const { spawned, ran } = SHADOW_ENGINE(on, { stored: { settings: { shadow: true } } })
  on('process.spawn', async function* (_, e) {
    if (e.argv.some(a => a.endsWith('shadow.mjs'))) return { value: { code: 0, signal: null } }   // the periodic review of an earlier test's tick
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[dispatch pi model=local-lo status=SUCCESS tokens=900 dur=5.0s steps=3 calls=4]\n' }
    return { value: { code: 0, signal: null } }
  })
  on('agent.spawn', (_, e) => ({ model: 'claude-haiku-5-5', agentId: `ag-${e.description.replace(/\W+/g, '-')}` }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await until(() => ran.some(x => /shadow\.mjs ready$/.test(x.argv.join(' '))))
  await new Promise(r => setTimeout(r, 10))

  const base = { tool_use_id: 't1', provider: 'core', parentModel: 'claude-opus-5-5' }
  await $.agent.spawn({ ...base, description: 'map the auth flow', prompt: 'Find where sessions are refreshed.', subagentType: 'Explore' } as never)
  await $.agent.spawn({ ...base, description: 'read the docs page', prompt: 'https://example.com/docs', subagentType: 'web-fetch' } as never)
  await $.agent.spawn({ ...base, description: 'vibe:elm:docs', prompt: 'call dispatch', subagentType: 'general-purpose' } as never)
  await $.agent.spawn({ ...base, description: 'send to vibe', prompt: 'summarize the docs', subagentType: 'multiclaude:mc-vibe' } as never)
  await $.agent.spawn({ ...base, description: 'codex:gpt-x:api', prompt: 'call dispatch', subagentType: 'general-purpose' } as never)
  await until(() => spawned.length > 0)
  await new Promise(r => setTimeout(r, 30))
  expect(spawned.length).toBe(1)
  expect(flag(spawned[0]!, '--shadow-of')).toBe('ag-map-the-auth-flow')
  expect(flag(spawned[0]!, '--band')).toMatch(/^(med|hi)$/) // a Haiku subagent too: never the low band
  expect(spawned[0]).not.toContain('--edit')                // Explore only reads

  const usage = { model: 'claude-haiku-5-5', input_tokens: 1200, output_tokens: 800, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }
  await $.turn.complete({ answer: 'Sessions refresh in auth/session.ts.', durationMs: 4000, isAborted: false, turnId: 'x', reason: 'answer', usage, agentId: 'ag-map-the-auth-flow' } as never)
  await until(() => ran.some(x => /shadow\.mjs record$/.test(x.argv.join(' '))))
  const rec = JSON.parse(ran.find(x => /shadow\.mjs record$/.test(x.argv.join(' ')))?.stdin ?? '{}')
  expect(rec).toMatchObject({ pair: 'ag-map-the-auth-flow', role: 'reference', delegate: 'claude', model: 'claude-haiku-5-5', kind: 'Explore', status: 'SUCCESS', dur: 4, tokens: 11000, cacheWrite: 0, edit: false, prompt: 'Find where sessions are refreshed.', answer: 'Sessions refresh in auth/session.ts.' })

  // a follow-up (SendMessage, a task notification) spawns again under the same id: no second shadow, no second reference
  const records = () => ran.filter(x => /shadow\.mjs record$/.test(x.argv.join(' '))).length
  await $.agent.spawn({ ...base, description: 'map the auth flow', prompt: '<task-notification>done</task-notification>', subagentType: 'Explore' } as never)
  await $.turn.complete({ answer: 'Nothing new.', durationMs: 2000, isAborted: false, turnId: 'y', reason: 'answer', usage, agentId: 'ag-map-the-auth-flow' } as never)
  await new Promise(r => setTimeout(r, 30))
  expect(spawned.length).toBe(1)
  expect(records()).toBe(1)
})

test('a shadow that wrote outside its worktree is the one that speaks: a toast and a wake naming the file', async ($, on) => {
  const { spawned, submitted, toasts } = SHADOW_ENGINE(on)
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    if (e.argv[2] === 'pi') {
      yield { stream: 'stderr' as const, text: '[dispatch pi model=local-med status=OUTSIDE tokens=900 dur=5.0s steps=3 calls=4 outside="/repo/src/a.mjs" shadow-of=x]\n' }
      return { value: { code: 1, signal: null } }
    }
    yield { stream: 'stderr' as const, text: '[dispatch agy model=gemini-test status=SUCCESS tokens=100 dur=2.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'multiclaude', args: 'shadow on' })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'agy', model: 'gemini-test', edit: true, prompt: 'rename foo', label: 'rename' } as never)
  await until(() => submitted.some(t => /outside its throwaway worktree/.test(t)))
  const wake = submitted.find(t => /outside its throwaway worktree/.test(t)) ?? ''
  expect(wake).toMatch(/\/repo\/src\/a\.mjs/)
  expect(toasts.some(t => /wrote outside its worktree/.test(t))).toBe(true)
  expect(flag(spawned.find(a => a[2] === 'pi') ?? [], '--band')).toMatch(/^(med|hi)$/)
})

test('/multiclaude shadow: pi missing → on says nothing starts; the report is printed; review queues one AGY job or says there are no pairs', async ($, on) => {
  const { spawned, ran, submitted } = SHADOW_ENGINE(on, { ready: false, review: 'You are tuning the working rules a small self-hosted coding model gets…\n' })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[dispatch agy model=gemini-test status=SUCCESS tokens=100 dur=2.0s out=/jobs/review.md]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow on' })).text).toMatch(/pi is not installed or lists no model/)
  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'plain' } as never)
  expect(String((r as { result?: string }).result)).not.toMatch(/Shadow:/)

  expect((await $.command.run({ command: 'multiclaude', args: 'shadow 7d 3' })).text).toContain('[multiclaude shadow] 3 shadow runs')
  expect(ran.find(x => /shadow\.mjs$/.test(x.argv[1] ?? '') && x.argv[2] === '7d')?.argv.slice(2)).toEqual(['7d', '3'])
  const q = await $.command.run({ command: 'multiclaude', args: 'shadow review 4' })
  expect(q.text).toMatch(/Shadow review queued on AGY as job \S+: the newest pairs .* go to that provider/)
  expect(ran.find(x => x.argv.includes('review-prompt'))?.argv.slice(2)).toEqual(['review-prompt', '4'])
  await until(() => spawned.some(a => a[2] === 'agy'))
  expect(spawned.some(a => a.includes('--shadow-of'))).toBe(false)
  expect(spawned.find(a => a[2] === 'agy')).not.toContain('--reference')   // a command's own job is not shadowed
  // the review's verdicts are recorded as ratings when its answer is in, and the wake says so
  await until(() => submitted.some(t => /verdicts recorded/.test(t)))
  expect(ran.find(x => x.argv[2] === 'rate')?.argv.slice(2)).toEqual(['rate', '--from', '/jobs/review.md', '--by', 'review:gemini-test'])
  expect(submitted.find(t => /shadow pairs review/.test(t)) ?? '').toMatch(/2 verdicts recorded as ratings by review:gemini-test \(\/multiclaude shadow shows them per rules version\)\./)
  expect(q.text).toMatch(/verdicts are recorded as ratings/)
})

test('/multiclaude shadow auto on|off is the automatic review setting; a bare auto goes to the script', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const { ran, spawned } = SHADOW_ENGINE(on, { stored, clock: true })
  const clock = mock.clock(on, { now: 1_000 })
  on('process.spawn', async function* (_, e) { spawned.push([...e.argv]); return { value: { code: 0, signal: null } } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow auto off' })).text).toMatch(/^Automatic review off/)
  expect((stored.settings as { shadowAutoReview?: boolean }).shadowAutoReview).toBe(false)
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow auto on' })).text).toMatch(/^Automatic review on: .* go to that provider/)
  expect((stored.settings as { shadowAutoReview?: boolean }).shadowAutoReview).toBe(true)
  expect(ran.some(x => x.argv[2] === 'auto')).toBe(false)
  await $.command.run({ command: 'multiclaude', args: 'shadow auto --dry' })
  expect(ran.find(x => x.argv[2] === 'auto')?.argv.slice(2)).toEqual(['auto', '--dry'])
  // bare auto only asks whether a review is due; it never runs one
  ran.length = 0
  await $.command.run({ command: 'multiclaude', args: 'shadow auto' })
  expect(ran.filter(x => x.argv[2] === 'auto').map(x => x.argv.slice(2))).toEqual([['auto', '--dry']])
  // --force runs one, in the background, and says so
  ran.length = 0
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow auto --force' })).text).toMatch(/^Shadow review started in the background/)
  expect(spawned.some(x => x[2] === 'auto')).toBe(false)   // the tick starts it
  await clock.advance(1_000)
  await until(() => spawned.some(x => x[2] === 'auto'))
  expect(spawned.filter(x => x[2] === 'auto').map(x => x.slice(2))).toEqual([['auto', '--force']])
})

test('dispatch_grade: cause and kind are fixed words, passed to the scorecard', async ($, on) => {
  const { ran } = SHADOW_ENGINE(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const bad = await $.tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id: 'j1', grade: 'fail', cause: 'lazy' } as never)
  expect(String((bad as { result?: string }).result)).toMatch(/cause is one of none, loop/)
  expect(ran.some(x => /scorecard\.mjs/.test(x.argv[1] ?? ''))).toBe(false)
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id: 'j1', grade: 'fail', cause: 'false-claim', kind: 'ops', gates: 'ran it' } as never)
  const argv = ran.find(x => /scorecard\.mjs/.test(x.argv[1] ?? ''))?.argv ?? []
  expect(flag(argv, '--cause')).toBe('false-claim')
  expect(flag(argv, '--kind')).toBe('ops')
})

test('/multiclaude shadow review with nothing recorded says so and queues nothing', async ($, on) => {
  const { spawned } = SHADOW_ENGINE(on)
  on('process.spawn', async function* (_, e) { spawned.push([...e.argv]); return { value: { code: 0, signal: null } } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await $.command.run({ command: 'multiclaude', args: 'shadow review' })).text).toMatch(/^No pairs to review/)
  expect(spawned.length).toBe(0)
})

test('a job dispatched with another cwd stays this chat\'s: the runner gets the project, the row shows the cwd as a detail', async ($, on) => {
  ENGINE(on)
  const spawned: { argv: string[], env?: Record<string, string> }[] = []
  on('process.spawn', async function* (_, e) {
    spawned.push({ argv: [...e.argv], env: (e as { env?: Record<string, string> }).env })
    yield { stream: 'stdout' as const, text: 'ok\n' }
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=SUCCESS tokens=10 dur=1.0s]\n' }
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/home/me/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'outside job', cwd: '/home/me/scratchpad/demo/src' } as never)
  await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it', label: 'home job', cwd: '/home/me/proj/' } as never)
  for (let i = 0; i < 100 && spawned.length < 2; i++) await new Promise(r => setTimeout(r, 5))

  expect(spawned[0]?.env?.MC_PROJECT_DIR).toBe('/home/me/proj')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: /outside job/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /home job/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: /cwd: …\/scratchpad\/demo\/src/ })).length).toBe(1)
  expect(await ui.find({ type: 'Text', text: /cwd: .*proj/ })).toBeUndefined()   // the project itself is no detail
  await ui.unmount()
})

const INBOX_ENGINE = (on: Parameters<Parameters<typeof test>[1]>[1], docs: unknown[], inbox = 'on') => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('fs.read', (_, e) => ({ value: posix(e.path) === '/home/x/.claude/plans/p.md' ? '# Plan\n\n1. rebase\n2. push' : '' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: 'sess-2' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : undefined }))
  on('store.set', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const out = e.argv.includes('--herdr') ? 'herdr\n' : e.argv.includes('--documents') ? (inbox === 'on' ? 'inbox\n' : '\n') : ''
    if (e.argv.some(a => a.endsWith('herdr-activity.mjs')) && e.argv.includes('set')) {
      expect(e.argv.slice(-3)).toEqual(['set', '--doc', 'inbox'])   // the mascots are off here: every write is the inbox
      docs.push(JSON.parse(String(e.init?.stdin)))
    }
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

test('herdr inbox: the main chat\'s prompt, asks and outcome go to mc-inbox-<terminal>; subagents leave it alone', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  type Doc = { v: number; session?: string; turn: { n: number; state: string; reason: string | null; endedAt: number | null }; prompt: string; promptFrom: string; outcome: string; final: string; ask: { kind: string; tool?: string; detail?: string; questions?: unknown[]; plan?: string } | null } | null
  const docs: Doc[] = []
  INBOX_ENGINE(on, docs)
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'ag-1' }))
  let answer = () => {}
  const answered = new Promise<void>(r => { answer = r })
  let planGate: Promise<void> = Promise.resolve()
  on('tool.call', async (_, e) => { if (e.tool === 'AskUserQuestion') await answered; if (e.tool === 'ExitPlanMode') await planGate; return { result: 'ok' } })
  on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? 'ask' : 'allow' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/home/x/myrepo', surface: 'terminal', isInteractive: true })
  const last = () => docs.at(-1)!

  await clock.advance(1_000)
  expect(last()!.v).toBe(1)
  expect(last()!.turn.state).toBe('ended')
  expect(last()!.turn.n).toBe(0)

  // a turn the person started
  await $.turn.start({ text: 'fix the login bug', turnId: 'a' } as never)
  await clock.advance(1_000)
  expect(last()!.turn.state).toBe('working')
  expect(last()!.prompt).toBe('fix the login bug')
  expect(last()!.promptFrom).toBe('person')

  // a question → waiting, with the questions as given; answered → working again
  const q = [{ question: 'Which branch?', header: 'Branch', options: [{ label: 'main', description: '' }, { label: 'dev', description: '' }], multiSelect: false }]
  const asking = $.tool.call({ tool: 'AskUserQuestion', questions: q } as never)
  await clock.advance(1_000)
  expect(last()!.turn.state).toBe('waiting')
  expect(last()!.ask!.kind).toBe('question')
  expect(last()!.ask!.questions).toEqual(q)
  answer()
  await asking
  await clock.advance(1_000)
  expect(last()!.ask).toBeNull()
  expect(last()!.turn.state).toBe('working')

  // a permission ask on a real call of the main chat; a subagent's ask and a bare query are not the chat's
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'u1', agentId: 'ag-1' } as never)
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' } } as never)
  await clock.advance(1_000)
  expect(last()!.ask).toBeNull()
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'u2' } as never)
  await clock.advance(1_000)
  expect(last()!.ask).toMatchObject({ kind: 'permission', tool: 'Bash', detail: 'rm -rf build' })
  expect(last()!.turn.state).toBe('waiting')

  // a subagent's turn changes nothing; the chat's turn end writes the outcome and clears the ask
  const before = docs.length
  await $.turn.complete({ agentId: 'ag-1', answer: 'sub done', durationMs: 10, isAborted: false, turnId: 's', reason: 'answer' } as never)
  await clock.advance(2_000)
  expect(docs.length).toBe(before)
  const long = `Fixed the login bug.\n\n${'More detail. '.repeat(200)}`
  await $.turn.complete({ answer: long, durationMs: 3000, isAborted: false, turnId: 'a', reason: 'answer' } as never)
  await clock.advance(1_000)
  expect(last()!.turn).toMatchObject({ n: 1, state: 'ended', reason: 'answer' })
  expect(last()!.turn.endedAt).not.toBeNull()
  expect(last()!.ask).toBeNull()
  // cut at a sentence end (the paragraph break is too early to cut at), marked with …
  expect(last()!.outcome.length).toBeLessThanOrEqual(1202)
  expect(last()!.outcome).toMatch(/^Fixed the login bug\.\n\nMore detail\. [\s\S]*More detail\. …$/)
  const outcome = last()!.outcome
  expect(last()!.final).toBe(long.trim().slice(0, 4000))

  // a peer's note starts the next turn: promptFrom peer; the outcome of the last turn stays while it works
  await $.turn.start({ text: '<hc from="in-1/t7">please rebase</hc>', turnId: 'b' } as never)
  await clock.advance(1_000)
  expect(last()!.promptFrom).toBe('peer')
  expect(last()!.outcome).toBe(outcome)

  // plan mode: the reminder names the plan file; ExitPlanMode (no plan in its input) → the file's text
  let approve = () => {}
  const approved = new Promise<void>(r => { approve = r })
  await $.prompt.attachment({ type: 'plan_mode', text: 'plan mode is on', origin: { kind: 'engine' }, detail: { reminder: 'full', planFilePath: '/home/x/.claude/plans/p.md', hasPlan: true } } as never)
  planGate = approved
  const planning = $.tool.call({ tool: 'ExitPlanMode' } as never)
  await clock.advance(1_000)
  expect(last()!.ask).toMatchObject({ kind: 'plan', plan: '# Plan\n\n1. rebase\n2. push' })
  expect(last()!.turn.state).toBe('waiting')
  approve()
  await planning
  await clock.advance(1_000)
  expect(last()!.ask).toBeNull()

  // unchanged → no new write; at most one write a second
  const n = docs.length
  await clock.advance(4_000)
  expect(docs.length).toBe(n)

  // a /clear goes on in the same terminal: the card starts over under the new session id
  await $.session.end({ reason: 'clear', sessionId: 'sess-1' } as never)
  await clock.advance(1_000)
  expect(last()).toMatchObject({ session: 'sess-2', prompt: '', outcome: '', ask: null, turn: { n: 0, state: 'ended' } })

  // the session ends → null
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sess-2' } as never)
  expect(docs.at(-1)).toBeNull()
})

test('herdr inbox: MULTICLAUDE_INBOX=0 (the script says off) → nothing is written', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  const docs: unknown[] = []
  INBOX_ENGINE(on, docs, 'off')
  on('tool.call', () => ({ result: 'ok' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 'a' } as never)
  await $.turn.complete({ answer: 'hello', durationMs: 10, isAborted: false, turnId: 'a', reason: 'answer' } as never)
  await clock.advance(3_000)
  expect(docs.length).toBe(0)
})

test('a dispatch to a wallet that is out of quota is refused at the tool, with the wallets that have room; a job ending QUOTA blocks the next one', async ($, on) => {
  ENGINE(on, [], {}, true)
  let facts: Record<string, unknown> = {
    codex: { windows: [{ label: '5h', pct: 100 }, { label: 'wk', pct: 29 }], exhausted: true, until: Date.now() + 40 * 60_000 },
    agy: { gemini: { fiveHour: 31, weekly: 30, exhausted: false }, claude: { fiveHour: 96, weekly: 20, exhausted: false } },
    vibe: { pct: 0.5, exhausted: false, reset: Date.now() + 86_400_000 },
  }
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.some(a => /usage-snapshot\.mjs$/.test(a)) && e.argv.includes('--json') ? JSON.stringify(facts) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const spawned: string[][] = [], submitted: string[] = []
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    yield { stream: 'stderr' as const, text: '[dispatch agy model=gemini-x-high status=QUOTA tokens=0 dur=0.0s preflight pool=gemini until=2999-01-01T00:00:00.000Z reroute=§5]\n' }
    return { value: { code: 1, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const call = (x: Record<string, unknown>) => $.tool.call({ tool: 'mcp__multiclaude__dispatch', prompt: 'do it', ...x } as never) as Promise<{ result?: string; deny?: string }>

  const codex = await call({ delegate: 'codex', model: 'gpt-test', fallback: 'none' })
  expect(codex.result).toBeUndefined()
  expect(String(codex.deny)).toMatch(/refused — nothing was started: the Codex wallet is out of quota until \d\d:\d\d UTC \(in (39|40) min\)\. Every Codex model shares it/)
  expect(String(codex.deny)).toMatch(/Wallets with room \(% used\): AGY gemini 5h 31% \/ wk 30% · AGY claude 5h 96% \/ wk 20% · Vibe mo 1%/)
  expect(spawned).toEqual([])

  // near the limit: dispatched, with the headroom note
  const near = await call({ delegate: 'agy', model: 'claude-test-high' })
  expect(String(near.result)).toMatch(/dispatched job [\s\S]*Headroom: the AGY claude wallet is at 96% used/)

  // the cache does not know yet, but a job of this chat just ended QUOTA on that pool
  facts = { ...facts, codex: { windows: [], exhausted: false } }
  expect(String((await call({ delegate: 'agy', model: 'gemini-x-high' })).result)).toMatch(/dispatched job/)
  await until(() => submitted.some(t => /status=QUOTA/.test(t)))
  const again = await call({ delegate: 'agy', model: 'gemini-x-low', fallback: 'none' })
  expect(String(again.deny)).toMatch(/the AGY gemini wallet is out of quota until 2999-01-01/)
  expect(String((await call({ delegate: 'agy', model: 'gemini-x-low', fallback: 'claude-test-high' })).result)).toMatch(/dispatched job/)   // the runner falls back itself
})

test('a job refused for want of room holds its wallet for three minutes, says so, and Codex reading as not full does not end that', async ($, on) => {
  ENGINE(on, [], {}, true)
  const submitted: string[] = []
  on('process.run', (_, e) => {
    const snap = e.argv.some(a => /usage-snapshot\.mjs$/.test(a)) && e.argv.includes('--json')
    const facts = { readAt: { codex: Date.now() + 1000 }, codex: { windows: [{ label: '5h', pct: 85 }], exhausted: false, source: 'live' }, agy: { gemini: { fiveHour: 10, weekly: 20, exhausted: false } } }
    return { value: { exitCode: 0, stdout: snap ? JSON.stringify(facts) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* () {
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=QUOTA tokens=0 dur=0.0s preflight pool=codex room=no used=85 running=4 reroute=§5]\n' }
    return { value: { code: 1, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const call = (x: Record<string, unknown>) => $.tool.call({ tool: 'mcp__multiclaude__dispatch', prompt: 'do it', ...x } as never) as Promise<{ result?: string; deny?: string }>
  expect(String((await call({ delegate: 'codex', model: 'gpt-test', fallback: 'none' })).result)).toMatch(/dispatched job/)
  await until(() => submitted.some(t => /room=no/.test(t)))
  expect(submitted.find(t => /room=no/.test(t))).toMatch(/nothing was started: the wallet has no room for another job beside the running ones/)
  const again = String((await call({ delegate: 'codex', model: 'gpt-test', fallback: 'none' })).deny)
  expect(again).toMatch(/the Codex wallet has no room for another job beside the running ones until \d\d:\d\d UTC \(in [23] min\)/)
  expect(again).toMatch(/Wallets with room \(% used\): AGY gemini 5h 10% \/ wk 20%/)
})

test('before a dispatch the wallet is read live, and Codex saying it has room again ends an earlier refusal', async ($, on) => {
  ENGINE(on, [], {}, true)
  const asked: string[][] = [], submitted: string[] = []
  let source = 'logs', readAt = 0
  on('process.run', (_, e) => {
    const snap = e.argv.some(a => /usage-snapshot\.mjs$/.test(a)) && e.argv.includes('--json')
    if (snap && e.argv.includes('--fresh')) asked.push(e.argv.slice(e.argv.indexOf('--fresh')))
    const facts = { readAt: { codex: readAt }, codex: { windows: [{ label: '5h', pct: 10 }], exhausted: false, source }, agy: { claude: { fiveHour: 99.7, weekly: 20, exhausted: true, until: Date.UTC(2999, 0, 1), weeklyReset: 1 } } }
    return { value: { exitCode: 0, stdout: snap ? JSON.stringify(facts) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  on('process.spawn', async function* () {
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=QUOTA tokens=0 dur=1.0s until=2999-01-01T00:00:00.000Z]\n' }
    return { value: { code: 1, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const call = (x: Record<string, unknown>) => $.tool.call({ tool: 'mcp__multiclaude__dispatch', prompt: 'do it', ...x } as never) as Promise<{ result?: string; deny?: string }>
  expect(String((await call({ delegate: 'codex', model: 'gpt-test' })).result)).toMatch(/dispatched job/)
  expect(asked[0]).toEqual(['--fresh', 'codex'])
  await until(() => submitted.some(t => /status=QUOTA/.test(t)))
  expect(String((await call({ delegate: 'codex', model: 'gpt-test' })).deny)).toMatch(/out of quota until 2999/)
  source = 'live'; readAt = 1   // a live answer from before the refusal proves nothing
  expect(String((await call({ delegate: 'codex', model: 'gpt-test' })).deny)).toMatch(/out of quota until 2999/)
  readAt = Date.now() + 1000
  expect(String((await call({ delegate: 'codex', model: 'gpt-test' })).result)).toMatch(/dispatched job/)
  // an AGY pool is asked by name; its own "free again" time is the one shown
  expect(String((await call({ delegate: 'agy', model: 'claude-x' })).deny)).toMatch(/out of quota until 2999/)
  expect(asked.at(-1)).toEqual(['--fresh', 'claude'])
})

test('dispatch_cancel of a job this tool started asks the runner first (an <id>.cancel request), so the run records CANCELLED itself', async ($, on) => {
  ENGINE(on, [], {}, true)
  const writes: string[] = [], submitted: string[] = []
  let release: () => void = () => undefined
  const gate = new Promise<void>(r => { release = r })
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('--jobs-dir') ? '/jobs\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => { throw new Error('ENOENT') })
  on('fs.write', (_, e) => { writes.push(posix(e.path)); if (posix(e.path).endsWith('.cancel')) release(); return { value: undefined } })
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text } })
  let started = false
  on('process.spawn', async function* () {
    started = true
    yield { stream: 'stderr' as const, text: '[+1s] ▸ codex gpt-test\n' }
    await gate
    yield { stream: 'stderr' as const, text: '[dispatch codex model=gpt-test status=CANCELLED tokens=0 dur=3.0s]\n' }
    return { value: { code: 130, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const res = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it' } as never) as { result?: string }
  const id = /dispatched job (\w+)/.exec(String(res.result))?.[1] ?? ''
  expect(id).not.toBe('')
  await until(() => started)
  const out = String((await $.tool.call({ tool: 'mcp__multiclaude__dispatch_cancel', id } as never) as { result?: unknown }).result)
  expect(out).toMatch(/cancel requested — its runner stops the delegate/)
  expect(writes).toContain(`/jobs/${id}.cancel`)
  await until(() => submitted.some(t => /status=CANCELLED/.test(t)))
  expect(submitted.join('\n')).toMatch(/Cancelled by dispatch_cancel/)
})

test('the live wallet check fails: the cached figures still refuse a spent wallet', async ($, on) => {
  ENGINE(on, [], {}, true)
  on('process.run', (_, e) => {
    const fresh = e.argv.includes('--fresh')
    const facts = { codex: { windows: [{ label: '5h', pct: 100 }], exhausted: true, until: Date.UTC(2999, 0, 1) } }
    return { value: { exitCode: fresh ? 1 : 0, stdout: !fresh && e.argv.includes('--json') ? JSON.stringify(facts) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await $.tool.call({ tool: 'mcp__multiclaude__dispatch', delegate: 'codex', model: 'gpt-test', prompt: 'do it' } as never) as { deny?: string }
  expect(String(r.deny)).toMatch(/out of quota until 2999/)
})

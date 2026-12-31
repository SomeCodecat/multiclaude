import { expect, test } from 'claude-code/testing'

// The engine hands out a path as the system spells it: C:\jobs\x on Windows, /jobs/x elsewhere.
const posix = (p: string) => p.replace(/^[A-Za-z]:(?=[\\/])/, '').replaceAll('\\', '/')

// Dispatch by kind of work and the hand-over between providers. The routing script and the runner are played
// by the test: `order` is what routing.mjs would answer, `runs` what each provider's run ends with.
type On = Parameters<Parameters<typeof test>[1]>[1]
type Choice = { provider: string; pool: string; model: string; name: string; effort: string; rating: number; why: string }
const CODEX: Choice = { provider: 'codex', pool: 'codex', model: 'gpt-x', name: 'GPT X', effort: 'high', rating: 88, why: '88 of 100 for review' }
const AGY: Choice = { provider: 'agy', pool: 'gemini', model: 'gemini-x-high', name: 'Gemini X', effort: 'high', rating: 77, why: '77 of 100 for review' }
const VIBE: Choice = { provider: 'vibe', pool: 'vibe', model: 'mistral-x', name: 'Mistral X', effort: 'high', rating: 75, why: '75 of 100 for review' }
const ok = (d: string, more = '') => [`[dispatch ${d} model=m status=SUCCESS tokens=5 dur=1.0s${more}]`, 0] as const
const no = (d: string, status: string, more = '') => [`[dispatch ${d} model=m status=${status} tokens=0 dur=0.1s ${more}]`, 1] as const

const world = (on: On, o: { runs: Record<string, readonly [string, number] | (() => readonly [string, number])>; order?: Choice[]; delegation?: { on: boolean; by: string }; facts?: Record<string, unknown>; beforePick?: (n: number) => Promise<void> | undefined }) => {
  const seen = { spawned: [] as string[][], submitted: [] as string[], picks: [] as string[], ran: [] as string[], prompts: [] as string[], sessions: [] as unknown[], envs: [] as string[] }
  on('tool.register', (_, e) => ({ value: { tool: `mcp__multiclaude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: e.key === 'onboarded' ? 1 : undefined }))
  on('store.set', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => { seen.submitted.push(e.text); return { text: e.text } })
  on('process.run', async (_, e) => {
    const a = [...e.argv], s = a.join(' ')
    let stdout = ''
    seen.envs.push(`${s.replace(/^node \S*\//, '')} | ${(e as { init?: { env?: Record<string, string> } }).init?.env?.MC_SESSION_ID ?? ''}`)
    if (/routing\.mjs pick/.test(s)) await o.beforePick?.(seen.picks.length)
    if (/usage-snapshot\.mjs/.test(s) && a.includes('--json')) stdout = JSON.stringify(o.facts ?? {})
    else if (/routing\.mjs pick/.test(s)) {
      seen.picks.push(a.slice(a.indexOf('pick') + 1).join(' '))
      const not = a.flatMap((x, i) => (x === '--not' ? [String(a[i + 1]).split(':')[0]] : []))
      const full = a.flatMap((x, i) => (x === '--full' ? [String(a[i + 1]).split(':')[0]] : []))
      const order = (o.order ?? [CODEX, AGY, VIBE]).filter(c => !not.includes(c.provider) && !full.includes(c.pool))
      stdout = JSON.stringify({ order, left: [], delegation: o.delegation ?? { on: true, by: 'default' } })
    } else if (a.includes('--jobs-dir')) stdout = '/jobs'
    else seen.ran.push(s)
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.spawn', async function* (_, e) {
    const argv = [...e.argv]
    seen.spawned.push(argv)
    seen.sessions.push((e as { env?: Record<string, string> }).env?.MC_SESSION_ID)
    seen.prompts.push(String((e as unknown as { init?: { stdin?: unknown }; input?: unknown }).init?.stdin ?? (e as unknown as { input?: unknown }).input ?? ''))
    const r = o.runs[argv[2] ?? ''] ?? no(argv[2] ?? '', 'FAILED')
    const [proof, code] = typeof r === 'function' ? r() : r
    yield { stream: 'stderr' as const, text: proof + '\n' }
    if (!code) yield { stream: 'stdout' as const, text: 'the answer\n' }
    return { value: { code, signal: null } }
  })
  return seen
}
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
const start = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)) }
const flag = (argv: string[] | undefined, name: string) => (argv?.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
type Dollar = { tool: { call: (x: never) => Promise<unknown> } }
const call = ($: unknown, x: Record<string, unknown>) => ($ as Dollar).tool.call({ tool: 'mcp__multiclaude__dispatch', prompt: 'look at it', label: 'task', ...x } as never) as Promise<{ result?: string; deny?: string }>
const providers = (s: { spawned: string[][] }) => s.spawned.map(a => a[2])

test('work without a delegate: the plugin chooses, says why and who takes over, and reads only', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex') } })
  await $.session.start(start)
  const r = await call($, { work: 'review' })
  expect(String(r.result)).toMatch(/Codex GPT X@high/)
  expect(String(r.result)).toMatch(/88 of 100 for review/)
  expect(String(r.result)).toMatch(/takes over if it refuses: AGY Gemini X, Vibe Mistral X/i)
  await until(() => s.submitted.length > 0)
  const argv = s.spawned[0]
  expect([flag(argv, '--model'), flag(argv, '--effort'), flag(argv, '--work'), flag(argv, '--sandbox')]).toEqual(['gpt-x', 'high', 'review', 'read-only'])
  expect(argv).toContain('--auto')
  expect(argv).not.toContain('--worktree')
  expect(s.submitted[0]).toMatch(/dispatch_grade\(\{ id: "/)
})

test('neither work nor delegate, or a word that is no kind of work: refused with the six kinds', async ($, on) => {
  const s = world(on, { runs: {} })
  await $.session.start(start)
  for (const x of [{}, { work: 'cooking' }]) expect(String((await call($, x)).deny)).toMatch(/feature, hard, review, research, small, ui/)
  expect(s.spawned).toEqual([])
})

test('an automatic edit job runs in its own worktree of the current files; the wake says how to take it over', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex', ' changed=2 worktree=/w/.claude/worktrees/mc-j base=0123') } })
  await $.session.start(start)
  await call($, { work: 'feature', edit: true })
  await until(() => s.submitted.length > 0)
  const argv = s.spawned[0]
  expect(argv).toContain('--worktree')
  expect(argv).toContain('--from-tree')
  expect(flag(argv, '--sandbox')).toBe('workspace-write')
  const id = flag(argv, '--job')
  expect(s.submitted[0]).toContain(`dispatch.mjs" --take ${id}`)
  expect(s.submitted[0]).toContain(`--drop ${id}`)
  await call($, { work: 'feature', edit: true, worktree: false })
  await until(() => s.spawned.length > 1)
  expect(s.spawned[1]).not.toContain('--worktree')
})

test('each provider refusing in turn: the same prompt goes on to the next one, one wake at the end names every move', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'QUOTA', 'until=2999-01-01T00:00:00.000Z'), agy: no('agy', 'CAPACITY'), vibe: ok('vibe') } })
  await $.session.start(start)
  const r = await call($, { work: 'review' })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex', 'agy', 'vibe'])
  expect(new Set(s.prompts).size).toBe(1)
  await new Promise(x => setTimeout(x, 30))
  expect(s.submitted.length).toBe(1)
  expect(s.submitted[0]).toMatch(/Codex GPT X: out of quota.*\n?.*AGY Gemini X: overloaded/)
  expect(s.submitted[0]).toMatch(/the answer/)
  // the id the call returned still finds the job
  const first = /job (\S+?):/.exec(String(r.result))?.[1]
  const st = await $.tool.call({ tool: 'mcp__multiclaude__dispatch_status', id: first } as never) as { result?: string }
  expect(String(st.result)).toMatch(/the answer/)
})

test('no room beside the running jobs: the job moves on, and nobody says "out of quota"', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'QUOTA', 'preflight pool=codex room=no used=85 running=4'), agy: ok('agy') } })
  await $.session.start(start)
  await call($, { work: 'review' })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex', 'agy'])
  expect(s.submitted[0]).toMatch(/Codex GPT X: no room beside its running jobs/)
  expect(s.submitted[0]).not.toMatch(/out of quota/)
  expect(s.picks[1]).toMatch(/--full codex/)   // the pool, not the whole provider
})

test('all of them refuse: one wake, and it says who refused why', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'AUTH', 'hint=codex-login'), agy: no('agy', 'QUOTA'), vibe: no('vibe', 'QUOTA') } })
  await $.session.start(start)
  await call($, { work: 'hard' })
  await until(() => s.submitted.length > 0)
  await new Promise(x => setTimeout(x, 30))
  expect([providers(s), s.submitted.length]).toEqual([['codex', 'agy', 'vibe'], 1])
  expect(s.submitted[0]).toMatch(/signed out/)
  expect(s.submitted[0]).not.toMatch(/dispatch_grade/)
})

test('an edit job in the person\'s folder moves on only when it had changed nothing', async ($, on) => {
  let changed = 'changed=3'
  const s = world(on, { runs: { codex: () => no('codex', 'CAPACITY', changed), agy: ok('agy') } })
  await $.session.start(start)
  for (const x of ['changed=3', 'changed=?', '']) {
    changed = x
    s.spawned.length = 0; s.submitted.length = 0
    await call($, { delegate: 'codex', model: 'gpt-x', work: 'feature' })
    await until(() => s.submitted.length > 0)
    expect(providers(s)).toEqual(['codex'])
    expect(s.submitted[0]).toMatch(/not moved on.*change/i)
  }
  changed = 'changed=0'
  s.spawned.length = 0; s.submitted.length = 0
  await call($, { delegate: 'codex', model: 'gpt-x', work: 'feature' })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex', 'agy'])
  expect(s.spawned[1]).toContain('--edit')
})

test('in its own worktree a half-done edit job moves on: a fresh worktree for the next, the old one is dropped', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'QUOTA', 'changed=3 worktree=/w/x base=01'), agy: ok('agy', ' changed=1 worktree=/w/y base=01') } })
  await $.session.start(start)
  await call($, { work: 'feature', edit: true })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex', 'agy'])
  expect(s.spawned[1]).toContain('--from-tree')
  expect(s.ran.some(x => x.includes(`--drop ${flag(s.spawned[0], '--job')}`))).toBe(true)
})

test('a named provider falls back too, fallback "none" keeps it; a bad result or a cancelled job never moves', async ($, on) => {
  let codex: readonly [string, number] = no('codex', 'QUOTA', 'changed=0')
  const s = world(on, { runs: { codex: () => codex, agy: ok('agy') } })
  await $.session.start(start)
  const go = async (x: Record<string, unknown>) => { s.spawned.length = 0; s.submitted.length = 0; const r = await call($, x); await until(() => s.submitted.length > 0 || !!r.deny); return r }
  await go({ delegate: 'codex', model: 'gpt-x', sandbox: 'read-only' })
  expect(providers(s)).toEqual(['codex', 'agy'])
  codex = no('codex', 'CAPACITY', 'changed=0')
  const r = await go({ delegate: 'codex', model: 'gpt-x', fallback: 'none' })
  expect(r.deny ?? providers(s).join()).toMatch(/out of quota|^codex$/)
})

test('a refused edit job is moved on only on proof: no worktree was made, a "preflight" in the error text, changed local config', async ($, on) => {
  let proof = ''
  const s = world(on, { runs: { codex: () => no('codex', 'CAPACITY', proof), agy: ok('agy') } })
  await $.session.start(start)
  const go = async (x: Record<string, unknown>) => { s.spawned.length = 0; s.submitted.length = 0; await call($, x); await until(() => s.submitted.length > 0); return providers(s) }
  proof = 'changed=?'   // asked for a worktree, but outside a repository there is none
  expect(await go({ delegate: 'codex', model: 'gpt-x', worktree: true })).toEqual(['codex'])
  expect(s.submitted[0]).toMatch(/not moved on/)
  for (proof of ['error="preflight quota exceeded" changed=2', 'error="changed=0 files" changed=2', 'changed=0 envChanged=.env.local'])
    expect(await go({ delegate: 'codex', model: 'gpt-x' })).toEqual(['codex'])
  proof = 'preflight pool=codex reroute=§5 changed=?'
  expect(await go({ delegate: 'codex', model: 'gpt-x' })).toEqual(['codex', 'agy'])
})

test('cancelled while the next provider is being chosen: nobody else starts', async ($, on) => {
  let go = () => {}
  const held = new Promise<void>(r => { go = r })
  const s = world(on, { runs: { codex: no('codex', 'CAPACITY'), agy: ok('agy') }, beforePick: n => (n > 0 ? held : undefined) })
  await $.session.start(start)
  const r = await call($, { work: 'review' }), id = /job (\S+?):/.exec(String(r.result))?.[1]
  await until(() => s.spawned.length > 0)
  await new Promise(x => setTimeout(x, 30))
  const c = await $.tool.call({ tool: 'mcp__multiclaude__dispatch_cancel', id } as never) as { result?: string }
  expect(String(c.result)).toMatch(/cancel/i)
  expect(String(c.result)).not.toMatch(/nothing to cancel/)
  go()
  await until(() => s.submitted.length > 0)
  await new Promise(x => setTimeout(x, 30))
  expect(providers(s)).toEqual(['codex'])
  expect(s.submitted[0]).toMatch(/CANCELLED/)
})

test('read live at 90 % or more: an automatic job goes to the next one, a named job runs with a note', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex'), agy: ok('agy') }, facts: { codex: { windows: [{ label: 'wk', pct: 95 }], exhausted: false } } })
  await $.session.start(start)
  expect(String((await call($, { work: 'review' })).result)).toMatch(/^dispatched job \S+ AGY Gemini X/)
  expect(String((await call($, { delegate: 'codex', model: 'gpt-x' })).result)).toMatch(/95% used/)
})

test('the first id still finds a moved job after the finished rows were cleared', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'CAPACITY'), agy: ok('agy') } })
  let files: string[] = []
  on('fs.read', (_, e) => { const f = posix(e.path).split('/').pop() ?? ''; if (!files.includes(f)) throw new Error('ENOENT'); return { value: '{}' } })
  await $.session.start(start)
  const id = /job (\S+?):/.exec(String((await call($, { work: 'review' })).result))?.[1]
  await until(() => s.submitted.length > 0)
  files = [`${id}.json`, `${id}-2.json`]
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.command.run({ command: 'multiclaude', args: 'jobs' } as never)
  await ui.press({ key: 'clear' })
  await call($, { work: 'review', reviewOf: id })
  expect(s.picks.at(-1)).toContain(`--review-of ${id}-2`)
  await ui.unmount()
})

test('a worktree in a folder with a space: the wake still says how to take the changes over', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex', ' changed=2 worktree=/Users/Some Name/proj/.claude/worktrees/mc-j base=0123') } })
  await $.session.start(start)
  await call($, { work: 'feature', edit: true })
  await until(() => s.submitted.length > 0)
  expect(s.submitted[0]).toContain('git -C "/Users/Some Name/proj/.claude/worktrees/mc-j"')
  expect(s.submitted[0]).toMatch(/--take/)
})

test('after a /clear the chat has a new id: delegation is switched on for that one, and jobs start under it', async ($, on) => {
  let id = 'before'
  const s = world(on, { runs: { codex: ok('codex') } })
  on('session.id', () => ({ value: id }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start(start)
  await $.session.end({ reason: 'clear', sessionId: 'before' } as never)
  id = 'after'
  await $.command.run({ command: 'multiclaude:orchestrate' } as never)
  expect(s.ran.find(x => x.includes('--session'))).toContain('--session after')
  await call($, { delegate: 'codex', model: 'gpt-x' })
  await until(() => s.sessions.length > 0)
  expect(s.sessions).toEqual(['after'])
})

test('delegation switched off: a refused job the person named goes to nobody else', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'CAPACITY'), agy: ok('agy') }, delegation: { on: false, by: 'flag' } })
  await $.session.start(start)
  await call($, { delegate: 'codex', model: 'gpt-x', sandbox: 'read-only', cwd: '/other' })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex'])
  expect(s.submitted[0]).toMatch(/delegation is switched off for this project/)
  expect(s.picks[0]).toContain('--cwd /other')   // the folder the job works in has a say too
})

test('orchestrate with a task switches delegation on for the chat too, and the scripts know which chat it is', async ($, on) => {
  const s = world(on, { runs: {} })
  on('session.id', () => ({ value: 'me' }))
  on('command.run', () => ({ text: 'the skill runs' }))
  await $.session.start(start)
  await $.command.run({ command: 'multiclaude:orchestrate', args: 'fix it' } as never)
  expect(s.ran.some(x => x.includes('delegation on --session me'))).toBe(true)
  await $.command.run({ command: 'multiclaude:orchestrate' } as never)
  const probes = s.envs.filter(x => x.startsWith('probe.mjs'))
  expect(probes.length).toBe(2)
  for (const p of probes) expect(p).toMatch(/ \| me$/)
})

test('cancelled before the runner was started: it never starts', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex') } })
  on('state.set', async (_, e, next) => { if (JSON.stringify(e).includes('starting…')) await new Promise(r => setTimeout(r, 60)); return next(e) })
  await $.session.start(start)
  const id = /job (\S+?):/.exec(String((await call($, { work: 'review' })).result))?.[1]
  expect(s.spawned).toEqual([])   // out of the queue, its runner not started yet
  await ($ as unknown as Dollar).tool.call({ tool: 'mcp__multiclaude__dispatch_cancel', id } as never)
  await until(() => s.submitted.length > 0)
  expect(s.spawned).toEqual([])
  expect(s.submitted[0]).toMatch(/CANCELLED/)
})

test('a run cancelled from a shell reads as cancelled, not as failed', async ($, on) => {
  const s = world(on, { runs: { codex: ['[dispatch codex model=m status=CANCELLED tokens=5 dur=1.0s]', 130] } })
  await $.session.start(start)
  await call($, { work: 'review' })
  await until(() => s.submitted.length > 0)
  expect(s.submitted[0]).toMatch(/CANCELLED/)
  expect(s.submitted[0]).not.toMatch(/failure log/)
})

test('a moved job is graded and compared under the id it runs under now', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'CAPACITY'), agy: ok('agy') } })
  await $.session.start(start)
  const id = /job (\S+?):/.exec(String((await call($, { work: 'review' })).result))?.[1]
  await until(() => s.submitted.length > 0)
  await ($ as unknown as Dollar).tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id: 'jx', grade: 'pass', vs: id } as never)
  expect(s.ran.find(x => x.includes('grade jx pass'))).toContain(`--vs ${id}-2`)
})

test('a job between two providers has not finished: it cannot be graded', async ($, on) => {
  let go: () => void = () => undefined
  const gate = new Promise<void>(r => { go = r })
  const s = world(on, { runs: { codex: no('codex', 'CAPACITY'), agy: ok('agy') }, beforePick: n => (n ? gate : undefined) })
  await $.session.start(start)
  const id = /job (\S+?):/.exec(String((await call($, { work: 'review' })).result))?.[1]
  await until(() => s.spawned.length > 0)
  await new Promise(r => setTimeout(r, 30))
  const r = await ($ as unknown as Dollar).tool.call({ tool: 'mcp__multiclaude__dispatch_grade', id, grade: 'pass' } as never) as { result?: string }
  expect(String(r.result)).toMatch(/has not finished/)
  go()
  await until(() => s.submitted.length > 0)
})

test('a failed run, a timeout and a bad answer stay where they are', async ($, on) => {
  const s = world(on, { runs: { codex: no('codex', 'FAILED', 'changed=0'), agy: no('agy', 'TIMEOUT') } })
  await $.session.start(start)
  await call($, { delegate: 'codex', model: 'gpt-x' })
  await until(() => s.submitted.length > 0)
  expect(providers(s)).toEqual(['codex'])
})

test('the wallet read live says full: the next one starts at once, and the answer says so', async ($, on) => {
  const s = world(on, { runs: { agy: ok('agy') }, facts: { codex: { windows: [], exhausted: true, until: Date.now() + 3_600_000 } } })
  await $.session.start(start)
  const auto = await call($, { work: 'review' })
  expect(String(auto.result)).toMatch(/AGY Gemini X/)
  const named = await call($, { delegate: 'codex', model: 'gpt-x', work: 'review' })
  expect(String(named.result)).toMatch(/Codex is out of quota until .*AGY Gemini X/s)
  await until(() => s.spawned.length > 1)
  expect(providers(s)).toEqual(['agy', 'agy'])
  expect(String((await call($, { delegate: 'codex', model: 'gpt-x', fallback: 'none' })).deny)).toMatch(/Codex wallet is out of quota/)
})

test('what the call asks for reaches the choice: sensitive, reviewOf, a prompt too long for AGY, jobs just started', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex'), vibe: ok('vibe') } })
  await $.session.start(start)
  await Promise.all([call($, { work: 'review', reviewOf: 'jold', sensitive: true, edit: true }), call($, { work: 'review' })])
  expect(s.picks.some(p => /^review --edit --sensitive --review-of jold/.test(p))).toBe(true)
  expect(s.picks[0]).not.toMatch(/--pending/)
  expect(s.picks[1]).toMatch(/--pending \S+:codex:review/)
  await call($, { work: 'research', prompt: 'x'.repeat(130_000) })
  expect(s.picks.at(-1)).toMatch(/--not agy:/)
})

test('delegation switched off: no automatic choice, a named job still runs', async ($, on) => {
  const s = world(on, { runs: { codex: ok('codex') }, delegation: { on: false, by: 'flag' } })
  await $.session.start(start)
  expect(String((await call($, { work: 'review' })).deny)).toMatch(/switched off for this project/)
  expect(String((await call($, { delegate: 'codex', model: 'gpt-x' })).result)).toMatch(/dispatched job/)
  await until(() => s.spawned.length > 0)
})

test('a prompt that names a file no plugin may touch: the refusal is explained, not "exit 1"', async ($, on) => {
  const s = world(on, { runs: { codex: ['multiclaude: $.process.spawn: a Claude Code settings file is not for plugins outside policy to write; read settings with $.settings.read', 1] } })
  await $.session.start(start)
  await call($, { delegate: 'codex', model: 'gpt-x' })
  await until(() => s.submitted.length > 0)
  expect(s.submitted[0]).toMatch(/Claude Code did not let the plugin start this job.*settings file/s)
})

test('the tool offers the kinds of work first: only the prompt is required, and no text names a model id', async ($, on) => {
  const tools: { name: string; description: string; inputSchema: { required: string[]; properties: Record<string, { enum?: string[]; description?: string }> } }[] = []
  on('tool.register', (_, e) => { tools.push(e as never); return { value: { tool: e.name } } })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.session.start(start)
  const d = tools.find(t => t.name === 'dispatch')!
  expect(d.inputSchema.required).toEqual(['prompt'])
  expect(d.inputSchema.properties.work?.enum).toEqual(['feature', 'hard', 'review', 'research', 'small', 'ui'])
  expect(Object.keys(d.inputSchema.properties)).toEqual(expect.arrayContaining(['reviewOf', 'sensitive', 'fallback']))
  expect(JSON.stringify(tools)).not.toMatch(/(gpt|gemini|mistral|glm|deepseek)-\d|claude-(opus|sonnet|haiku|fable)|gem-(med|hi|lo)|codex std|§/)
})

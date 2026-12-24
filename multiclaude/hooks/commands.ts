import type { EngineInterface } from 'claude-code'
import { enqueueDispatch } from './dispatch'
import { ONBOARDED, forget, readUsageView, runScript, splitArgs, syncAddons } from './loaders'
import { PI_OFF, checkPi, reviewJobs, shadowParallel, shadowWaiting } from './shadows'
import { run, saveSettings, syncSettings } from './state'
import { helpText } from '../scripts/lib/help.mjs'
import { settingsText } from './ui/settings'
import { openWindow, tabOf, tabsNow } from './window'

// The bodies of the typed commands. What they print is for the person alone: it is in no request.
type Said = { text?: string; isTextDisplayOnly?: true }
const say = (text: string): Said => ({ text, isTextDisplayOnly: true })
export const COMMAND_FAILED: Said = say('multiclaude: the command failed. /multiclaude help lists what there is; claude --debug shows why.')

export const COMMANDS = [
  { name: 'multiclaude', description: 'Open the multiclaude window: models, jobs, wallets, usage, results, settings, setup, help', argumentHint: '[tab]', immediate: true as const },
  // the names from before 3.0: they open their tab
  { name: 'delegates', description: 'The Jobs tab of /multiclaude', immediate: true as const, isHidden: true as const },
  { name: 'wallets', description: 'The Wallets tab of /multiclaude', immediate: true as const, isHidden: true as const },
]

/** /multiclaude [tab], /multiclaude accounts …, /multiclaude shadow … */
export async function windowCommand($: EngineInterface, args: string): Promise<Said> {
  const [word = '', ...rest] = splitArgs(args)
  if (word === 'accounts') return accountsCommand($, rest)
  if (word === 'shadow') return shadowCommand($, rest)
  if (word && !tabOf(word)) return say(`No tab "${word.slice(0, 40)}". There are: ${tabsNow().join(', ')}.`)
  const tab = tabOf(word) ?? undefined
  const opened = await openWindow($, tab, { asked: true }).catch(() => ({ isPlaced: false as const }))
  if (opened.isPlaced) return {}
  const t = tab ?? run.tab
  if (t === 'help') return say(helpText({ pi: run.piOn === true }))
  if (t === 'settings') return say(settingsText(run.cfg))
  run.tabDue = null   // nothing is up that would show the figures
  const span = t === 'usage' || t === 'results' ? [(await readUsageView($)).period] : []
  return say((await runScript($, 'show.mjs', [t, ...span], `reading ${t}…`, 180_000)).text)
}

/** /multiclaude:setup opens the Setup tab; with arguments the script answers in the chat. */
export async function setupCommand($: EngineInterface, args: string): Promise<Said> {
  const a = splitArgs(args)
  await $.store.set(ONBOARDED, Date.now()).catch(() => undefined)
  if (!a.length) return windowCommand($, 'setup')
  if (a.length === 1 && /^(companions|addons)$/.test(a[0]!)) {
    const opened = await openWindow($, 'setup', { asked: true }).catch(() => ({ isPlaced: false as const }))
    if (opened.isPlaced) return {}
    run.tabDue = null
    return say((await runScript($, 'setup.mjs', ['addons'], 'reading the add-ons…', 60_000)).text)
  }
  const said = (await runScript($, 'setup.mjs', a, 'checking the multiclaude environment…', 300_000)).text
  await syncAddons($, a)
  return say(said)
}

async function accountsCommand($: EngineInterface, a: string[]): Promise<Said> {
  // `run` needs the terminal and plain `auto` loops forever; neither belongs in a command's output.
  const own = a.includes('--') ? a.slice(0, a.indexOf('--')) : a, what = own.find(x => x !== '--json')   // as accounts.mjs reads them
  if (what === 'run' || (what === 'auto' && !own.includes('--once')))
    return say(`Run this in a terminal instead:\n  node "${$.plugin.root}/scripts/accounts.mjs" ${a.join(' ')}\n(auto-switch already runs inside Claude Code every 60 s: /multiclaude accounts auto --once --dry-run shows its next decision)`)
  const r = await runScript($, 'accounts.mjs', a, 'reading Claude accounts…', 90_000)
  if (what === 'switch' || what === 'add') run.autoNextAt = Date.now() + 20_000
  return say(r.text)
}

// One AGY job reads the failure log against the prompt rules and proposes fixes; its answer wakes the chat.
export async function reviewFailures($: EngineInterface, args: string[]): Promise<string> {
  const r = await runScript($, 'failures.mjs', ['--review-prompt', ...args], 'building the review prompt…', 60_000)
  if (/^\s*NO_FAILURES/.test(r.text)) return `No failed runs to review (${r.text.replace(/^\s*NO_FAILURES\s*/, '')}).`
  if (!/^\s*You are reviewing/.test(r.text)) return r.text   // the script failed: show why
  const q = await enqueueDispatch($, { delegate: 'agy', prompt: r.text.trimStart(), label: 'failure log review' })
  return 'deny' in q ? q.deny : `Failure log review queued on AGY as job ${q.id}. Its report arrives as a message when it finishes.`
}
// One AGY job reads the newest shadow pairs, rates them and proposes changes to the pi working rules.
export async function reviewPairs($: EngineInterface, args: string[]): Promise<string> {
  const r = await runScript($, 'shadow.mjs', ['review-prompt', ...args], 'building the review prompt…', 60_000)
  if (/^\s*NO_PAIRS/.test(r.text)) return `No pairs to review (${r.text.replace(/^\s*NO_PAIRS\s*/, '')}).`
  if (!/^\s*You are tuning/.test(r.text)) return r.text
  const q = await enqueueDispatch($, { delegate: 'agy', prompt: r.text.trimStart(), label: 'shadow pairs review' })
  if ('deny' in q) return q.deny
  reviewJobs.add(q.id)
  return `Shadow review queued on AGY as job ${q.id}: the newest pairs (task, both answers, the shadow's steps) go to that provider. Its verdicts are recorded as ratings of those pi runs; its proposals arrive as a message.`
}

// /multiclaude shadow on|off|parallel [N]|auto [on|off|--force]|review [N]; anything else goes to the script.
async function shadowCommand($: EngineInterface, args: string[]): Promise<Said> {
  if (run.piOn === false) return say(PI_OFF)
  const [what, value] = args
  if (what === 'parallel') {
    if (args.length > 2 || (value !== undefined && (!/^[+-]?\d+$/.test(value) || !Number.isFinite(Number(value))))) return say('Usage: /multiclaude shadow parallel [N] — integer N, clamped to 1–8.')
    if (value !== undefined) await saveSettings($, { shadowParallel: shadowParallel(Number(value)) })
    else await syncSettings($)
    return say(`Shadows: up to ${shadowParallel()} at once, ${shadowWaiting()} may wait — in every open chat within a few seconds.`)
  }
  if (what === 'auto' && (value === 'on' || value === 'off') && args.length === 2) {
    await saveSettings($, { shadowAutoReview: value === 'on' })
    return say(value === 'on'
      ? 'Automatic review on: while shadows are on, the unrated pairs go to one AGY job when 6 wait, at most hourly — or one has waited a day — and its verdicts are recorded as ratings. Task text, both answers and the shadow\'s steps go to that provider; when AGY gives no answer, headless Claude (Haiku, else Sonnet) reads them instead.'
      : 'Automatic review off: unrated pairs wait for a review or a rating by hand (/multiclaude shadows).')
  }
  // Bare `auto` only asks whether a review is due (--dry). A run is long, so `--force` hands it to the tick.
  if (what === 'auto') {
    if (!args.includes('--force')) return say((await runScript($, 'shadow.mjs', [...args.filter(a => a !== '--dry'), '--dry'], 'reading the shadow records…', 60_000)).text)
    if (run.autoReviewBusy || run.autoReviewAsked) return say('An automatic review is already running in this chat.')
    run.autoReviewAsked = args
    return say('Shadow review started in the background: the unrated pairs go to one AGY job, else headless Claude; its verdicts are recorded as ratings. /multiclaude shadows shows them when it is done.')
  }
  if (what === 'on' || what === 'off') {
    await saveSettings($, { shadow: what === 'on' })
    if (what === 'off') return say('Shadows are off: no pi run is started beside an agent. The records stay (/multiclaude shadows).')
    return say(await checkPi($)
      ? `Shadows are on: every Codex / AGY job and every Claude subagent also runs once on pi, up to ${shadowParallel()} at once per chat (${shadowWaiting()} may wait), and both results are recorded — here now, in every other open chat within a few seconds, and in later ones. Each shadow is a paid pi run and nothing of it is used. /multiclaude shadow off stops it everywhere.`
      : 'Shadows are switched on, but pi is not installed or lists no model (pi --list-models), so nothing is started.')
  }
  if (what === 'review') return say(await reviewPairs($, args.slice(1)))
  const r = await runScript($, 'shadow.mjs', args, 'reading the shadow records…', 60_000)
  if (what === 'rate') forget($, 'shadow.mjs')
  return say(r.text)
}

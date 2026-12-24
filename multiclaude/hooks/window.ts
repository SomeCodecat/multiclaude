import type { EngineInterface } from 'claude-code'
import type { Tab, View } from '../types'
import { refreshRouting, refreshSetup, refreshUsage, refreshWallets, readUsageView } from './loaders'
import { disarm } from './ui/confirm'
import { PANE, PANE_TITLE, run, updateView } from './state'

// The window: one pane, one tab up at a time. `view` holds which, and the row opened on it.
const ALL: Tab[] = ['models', 'jobs', 'wallets', 'usage', 'results', 'settings', 'setup', 'help', 'shadows']
export const tabsNow = (): Tab[] => ALL.filter(t => t !== 'shadows' || run.piOn === true)
export const tabOf = (word: string): Tab | null => tabsNow().find(t => t === word.toLowerCase()) ?? null

export async function showTab($: EngineInterface, next: View) {
  await updateView($, () => next).catch(() => undefined)
  run.tab = next.tab
  disarm()
  run.tabDue = next.tab   // the tick reads its figures: a process started by a key press is stopped with the drawing it came from
}
// `asked`: the person typed for it, so the keys go to the window at once. Unasked (a dispatch, orchestration
// starting) an open window stays on the tab the person chose.
export async function openWindow($: EngineInterface, tab?: Tab, o: { asked?: boolean } = {}) {
  const isOpen = !o.asked && (await $.ui.panes().catch(() => [])).some(p => p.id === PANE)
  if (!isOpen) await showTab($, { tab: tab ?? run.tab })
  run.paneOpenedAt = Date.now()
  return $.ui.open({ id: PANE, title: PANE_TITLE, ...(o.asked ? { focus: true as const } : {}) })
}
// The tick: a tab that is up keeps its figures fresh (setup every 5 s, wallets and models every 30 s, usage every 5 min).
export async function refreshShown($: EngineInterface) {
  const now = Date.now(), due = run.tabDue
  run.tabDue = null
  if (due === 'wallets') void refreshWallets($)
  if (due === 'usage') void refreshUsage($, (await readUsageView($)).period)
  if (due === 'setup') void refreshSetup($)
  if (due === 'models') void refreshRouting($)
  const wallets = now >= run.walletsNextAt, usage = now >= run.usageNextAt, setup = run.setupIn <= 0
  if (wallets) run.walletsNextAt = now + 30_000
  if (usage) run.usageNextAt = now + 300_000
  if (setup || run.tab !== 'setup') run.setupIn = Infinity   // the read itself says when the next one is
  if (!(await $.ui.panes()).some(p => p.id === PANE)) return
  if (wallets && run.tab === 'wallets') void refreshWallets($)
  if (wallets && run.tab === 'models') void refreshRouting($)
  if (setup && run.tab === 'setup') void refreshSetup($)
  if (usage && run.tab === 'usage') void refreshUsage($, (await readUsageView($)).period)
}

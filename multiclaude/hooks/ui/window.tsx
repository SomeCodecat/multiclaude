import type { EngineInterface } from 'claude-code'
import type { Tab } from '../../types'
import { readView, run } from '../state'
import type { PaneRender } from '../state'
import { showTab, tabsNow } from '../window'
import { helpTab } from './help'
import { jobsTab } from './jobs'
import { frame, note } from './kit'
import type { TabView, Ui } from './kit'
import { modelsTab } from './models'
import { resultsTab } from './results'
import { settingsTab } from './settings'
import { setupTab } from './setup'
import { shadowsTab } from './shadows'
import { usageTab } from './usage'
import { walletsTab } from './wallets'

// Named calls: the engine follows `$` only into a function it can see.
function draw($: EngineInterface, e: PaneRender, ui: Ui, tab: Tab): Promise<TabView> {
  switch (tab) {
    case 'models': return modelsTab($, e, ui)
    case 'wallets': return walletsTab($, e, ui)
    case 'usage': return usageTab($, e, ui)
    case 'results': return resultsTab($, e, ui)
    case 'settings': return settingsTab($, e, ui)
    case 'setup': return setupTab($, e, ui)
    case 'help': return helpTab($, e, ui)
    case 'shadows': return shadowsTab($, e, ui)
    default: return jobsTab($, e, ui)
  }
}

export async function drawWindow($: EngineInterface, e: PaneRender) {
  const ui = $.ui.resolve(e)
  run.paneFocused = e.props.isFocused
  const tabs = tabsNow()
  const v = await readView($)
  const tab = tabs.includes(v.tab) ? v.tab : tabs[0]!
  const view = await draw($, e, ui, tab).catch((err: unknown) => ({
    state: 'this tab could not be drawn', tone: 'bad' as const, keys: [],
    body: note(ui, 'error', err instanceof Error ? err.message : String(err), 'The other tabs still work ([ and ]).'),
  }))
  return frame(ui, { tab, tabs, columns: e.props.bodyColumns, view, keysFirst: e.props.placement === 'inline', go: t => { void showTab($, { tab: t }).catch(() => undefined) } })
}

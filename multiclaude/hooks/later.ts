import type { EngineInterface } from 'claude-code'
import { reviewFailures, reviewPairs } from './commands'
import { rateRun, refreshSetup, refreshUsage, refreshWallets, runSetupAsked, switchDelegation } from './loaders'
import { checkPi } from './shadows'
import { run, syncSteer, syncWalletRows } from './state'

// What a key press asked for (`later(…)` in state.ts), done by the tick: a process started by the press itself
// is stopped when the window is drawn again.
export function runLater($: EngineInterface) {
  for (const x of run.later.splice(0)) {
    if (x.do === 'wallets') void refreshWallets($, { refresh: true })
    else if (x.do === 'account') void accountAction($, x.said, x.args)
    else if (x.do === 'usage') void refreshUsage($, x.period, { scan: x.scan })
    else if (x.do === 'review-failures') void reviewFailures($, [x.period]).then(t => $.ui.toast(t.split('\n')[0]!)).catch(() => undefined)
    else if (x.do === 'review-pairs') void reviewPairs($, []).then(t => $.ui.toast(t.split('\n')[0]!)).catch(() => undefined)
    else if (x.do === 'rate') void rateRun($, x.id, x.grade)
    else if (x.do === 'check-pi') void checkPi($)
    else if (x.do === 'wallet-rows') void syncWalletRows($)
    else if (x.do === 'steer') void syncSteer($)
    else if (x.do === 'delegation') void switchDelegation($, x.on)
    else if (x.do === 'look') void refreshSetup($, { fresh: true })
    else if (x.do === 'setup') void runSetupAsked($, x.id, x.args)
  }
}
async function accountAction($: EngineInterface, said: string, args: string[]) {
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/accounts.mjs`, ...args], { timeoutMs: 60_000 })
    $.ui.toast(r.exitCode === 0 ? said : `Claude accounts: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  } catch (err) { $.ui.toast(`Claude accounts: ${err instanceof Error ? err.message : String(err)}`) }
  run.autoNextAt = Date.now() + 20_000
  await refreshWallets($)
}

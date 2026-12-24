import type { EngineInterface } from 'claude-code'
import type { PiSpend, UsageRow, UsageView } from '../../types'
import { PERIOD_ORDER, USAGE_VIEW_KEY, bar, dollars, pctColor, readUsage, readUsageView, readWallets, refreshUsage, refreshWallets, shortUntil, updateUsageView } from '../loaders'
import { delegateOf, run } from '../state'
import { PI, PI_LOGO, VIBE, modelColor } from './colors'
import { HELP } from './help'
import { tokens as tok } from '../../scripts/lib/format.mjs'
import type { PaneRender } from '../state'

export async function drawWallets($: EngineInterface, e: PaneRender) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const w = await readWallets($)
  if (!w) return <Box flexDirection="column"><Text dimColor>Reading wallets…</Text></Box>
  // one row per wallet: name column, then 5h and wk side by side (thin bars, % used, short reset)
  const NAME = 15
  const BW = Math.max(4, Math.min(14, Math.floor((e.props.bodyColumns - NAME - 22) / 2)))
  const cell = (v: number | null | undefined, at: number | null | undefined, color: string) => {
    if (v === undefined) return <Text>{' '.repeat(BW + 11)}</Text>
    const [full, empty] = bar(v, BW)
    return (
      <Box flexDirection="row">
        <Text color={color}>{full}</Text>
        <Text dimColor>{empty}</Text>
        <Text color={pctColor(v)}>{v == null ? '    –' : String(Math.round(v)).padStart(4) + '%'}</Text>
        <Text dimColor>{(' ' + shortUntil(at)).padEnd(6)}</Text>
      </Box>
    )
  }
  const fit = (t: string, n: number) => (t.length > n - 1 ? t.slice(0, n - 2) + '…' : t).padEnd(n)
  const row = (color: string, name: JSX.Element, five: number | null | undefined, fiveAt: number | null | undefined, wk: number | null | undefined, wkAt?: number | null) => (
    <Box flexDirection="row">{name}{cell(five, fiveAt, color)}<Text>{'  '}</Text>{cell(wk, wkAt, color)}</Box>
  )
  const CLAUDE = '#d97757', CODEX = '#10a37f'
  const agyColor = (pool: string) => (pool === 'claude' ? CLAUDE : pool === 'argon' ? '#c678dd' : '#4285f4')
  const label = (t: string, color?: string, extra: Record<string, unknown> = {}) => <Text color={color} {...extra}>{fit(t, NAME)}</Text>
  const switchTo = (slot: string) => () => {
    void $.process.run(['node', `${$.plugin.root}/scripts/accounts.mjs`, 'switch', slot], { timeoutMs: 60_000 })
      .then(r => { $.ui.toast(r.exitCode === 0 ? `Claude account → #${slot}` : `switch failed: ${(r.stderr || r.stdout).trim().split('\n').pop()}`); run.autoNextAt = Date.now() + 20_000; return refreshWallets($) })
      .catch(() => undefined)
  }
  const age = w.ageSec == null ? 'no cache yet' : w.ageSec < 90 ? `${w.ageSec}s old` : `${Math.round(w.ageSec / 60)}m old`
  const head = (t: string, color: string, note = '') => (
    <Box flexDirection="row"><Text color={color} bold>{t}</Text><Text dimColor>{note ? '  ' + note : ''}</Text></Box>
  )
  const codexWin = (re: RegExp) => w.codex.find(x => re.test(x.label))?.pct
  // pi spend: $ = what the provider reported per run, ≈$ = (partly) tokens at list price
  const piMoney = (b: PiSpend) => `${b.approx ? '≈' : ''}$${b.usd > 0 && b.usd < 0.01 ? b.usd.toFixed(4) : b.usd.toFixed(2)}`
  const multi = w.accounts.length > 1
  // ── usage section: tokens + ≈ API spend, combined (total) or split (input · cached · output)
  const u = await readUsage($)
  const uv = await readUsageView($)
  const setView = (patch: Partial<UsageView>) => () => {
    const nv = { ...uv, ...patch }
    void updateUsageView($, () => nv).then(() => $.store.set(USAGE_VIEW_KEY, nv)).catch(() => undefined)
    if (patch.period) void refreshUsage($, patch.period, { scan: false })
  }
  const COL = 8
  const cols = uv.split ? ['input', 'cached', 'output', '≈ $'] : ['in+out', '≈ $']
  const UN = Math.max(14, Math.min(30, e.props.bodyColumns - cols.length * COL - 1))
  const nums = (r: UsageRow) => (uv.split ? [tok(r.input), tok(r.cached), tok(r.out), dollars(r)] : [tok(r.total), dollars(r)]).map(t => t.padStart(COL)).join('')
  const urow = (key: string, name: string, r: UsageRow, color?: string, extra: Record<string, unknown> = {}) => (
    <Box key={key} flexDirection="row"><Text color={color} {...extra}>{fit(name, UN)}</Text><Text>{nums(r)}</Text></Box>
  )
  const walletColor = (wl: string) => (wl === 'claude' ? CLAUDE : wl === 'codex' ? CODEX : wl === 'pi' ? PI : wl === 'vibe' ? VIBE : '#4285f4')
  const periodText = !u ? '' : u.period === 'today' ? 'today' : u.period === 'all' ? `all, since ${u.from ?? '—'}` : `${u.period}, from ${u.from ?? '—'}`
  const splitAccounts = u ? u.accounts.filter(a => u.accounts.filter(b => b.wallet === a.wallet).length > 1) : []
  const usageSection = (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text bold>Usage</Text>
        <Text dimColor>{`  ${u && u.period === uv.period ? periodText : uv.period}${run.usageBusy ? ' · counting…' : ''}  `}</Text>
        <Button key="period" hotkey="p" label={`period: ${uv.period}`} plain onPress={setView({ period: PERIOD_ORDER[(PERIOD_ORDER.indexOf(uv.period) + 1) % PERIOD_ORDER.length] })} />
        <Text>{'  '}</Text>
        <Button key="split" hotkey="i" label={uv.split ? 'in / out split' : 'in+out combined'} plain onPress={setView({ split: !uv.split })} />
      </Box>
      {!u
        ? <Text dimColor>{run.usageBusy ? ' counting tokens (the first scan reads the whole history)…' : ' no figures yet'}</Text>
        : <Box flexDirection="column">
          {u.error && <Text color="warning">{` tracker: ${u.error}`}</Text>}
          <Text dimColor>{' '.repeat(UN) + cols.map(c => c.padStart(COL)).join('')}</Text>
          {urow('all', 'ALL', u.totals, undefined, { bold: true })}
          {u.wallets.map(x => urow(`w-${x.wallet}`, ` ${x.wallet}`, x, walletColor(x.wallet)))}
          {splitAccounts.length > 0 && <Box flexDirection="column"><Text>{' '}</Text><Text dimColor>by account</Text></Box>}
          {splitAccounts.map(a => urow(`a-${a.wallet}-${a.label}`, ` ${a.wallet} ${a.label.split('@')[0] ?? a.label}`, a, walletColor(a.wallet), a.label === 'unattributed' ? { dimColor: true } : {}))}
          {u.models.length > 0 && <Box flexDirection="column"><Text>{' '}</Text><Text dimColor>by model</Text></Box>}
          {u.models.slice(0, 10).map(m => urow(`m-${m.wallet}-${m.model}`, ` ${m.tier || m.model}${m.priced ? '' : ' (no $)'}`, m, modelColor(m.wallet === 'claude' ? 'claude' : delegateOf(m.wallet), m.model, m.family)))}
          {u.modelCount > 10 && <Text dimColor>{` … ${u.modelCount - 10} more — /multiclaude:usage ${u.period}`}</Text>}
          <Text>{' '}</Text>
          <Text dimColor>≈ $ = API list price of the same tokens, not a bill</Text>
        </Box>}
    </Box>
  )
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text dimColor>{`% used · ${age}  `}</Text>
        <Button key="refresh" hotkey="r" label="refresh" plain onPress={() => { void refreshWallets($, { refresh: true }) }} />
        <Text>{'   '}</Text>
        <Button key="help" hotkey="h" label="help" plain onPress={() => { void $.ui.open({ id: HELP, title: 'multiclaude help' }).catch(() => undefined) }} />
      </Box>
      <Text dimColor>{' '.repeat(NAME) + '5h'.padEnd(BW + 13) + 'wk'}</Text>
      {head('Claude', '#d97757', [w.claude && w.claude.pool > 1 ? `pool of ${w.claude.pool}` : '', w.claude?.auto ? 'auto-switch' : '', multi ? 'key = switch' : ''].filter(Boolean).join(' · '))}
      {w.claude
        ? row(CLAUDE, label(multi ? ' pool (mean)' : ' account'), w.claude.fiveHour.pct, w.claude.fiveHour.resetsAt, w.claude.sevenDay.pct)
        : <Text dimColor> no figures yet</Text>}
      {multi && w.accounts.map(a => row(CLAUDE,
        a.active || a.disabled || !/^\d$/.test(a.slot)
          ? label(`${a.active ? '▶' : ' '}${a.slot} ${a.label.split('@')[0] ?? a.label}`, a.active ? '#d97757' : undefined, { bold: a.active, dimColor: a.disabled })
          : <Box flexDirection="row" width={NAME}><Text>{' '}</Text><Button key={`switch-${a.slot}`} hotkey={a.slot} label={fit(a.label.split('@')[0] ?? a.label, NAME - 4).trimEnd()} plain onPress={switchTo(a.slot)} /></Box>,
        a.fiveHour.pct, a.fiveHour.resetsAt, a.sevenDay.pct, a.sevenDay.resetsAt,
      ))}
      <Text>{' '}</Text>
      {head('Codex', '#10a37f')}
      {w.codex.length
        ? row(CODEX, label(` plan${w.codexOut ? ' ✗' : ''}`, w.codexOut ? CODEX : undefined), codexWin(/5h|hour/i), null, codexWin(/wk|week/i) ?? (codexWin(/5h|hour/i) === undefined ? w.codex[0]?.pct : undefined))
        : w.codexOut
          ? row(CODEX, label(' plan ✗', CODEX), undefined, null, 100)
          : <Text dimColor> no figures</Text>}
      {w.codexOut ? <Text color="#e03131">{` out of quota${w.codexOut.until ? ` until ${new Date(w.codexOut.until).toISOString().slice(5, 16).replace('T', ' ')} UTC` : ''} — dispatch refuses Codex`}</Text> : null}
      <Text>{' '}</Text>
      {head('AGY', '#4285f4')}
      {w.agy.length
        ? w.agy.map(p => row(agyColor(p.pool),
          label(` ${p.pool}${p.exhausted ? ' ✗' : ''}`, agyColor(p.pool)),
          p.fiveHour ?? undefined, null, p.weekly))
        : <Text dimColor> no figures</Text>}
      {w.vibe ? (
        <Box flexDirection="column">
          <Text>{' '}</Text>
          {head(w.vibe.name || 'Mistral Vibe', VIBE, w.vibe.pct == null ? `budget unknown${w.vibe.budgetError ? ` · read failed: ${w.vibe.budgetError.kind}` : w.vibe.signedIn === false ? ' · signed out' : ''}` : `monthly${w.vibe.payg ? ' · PAYG on' : ''}${w.vibe.exhausted ? ' · exhausted' : ''}${w.vibe.stale && w.vibe.budgetAt ? ` · as of ${new Date(w.vibe.budgetAt).toISOString().slice(11, 16)} UTC (read failed: ${w.vibe.budgetError?.kind ?? '?'})` : ''}`)}
          {w.vibe.pct == null
            ? <Text wrap="wrap">{` today ${w.vibe.today.runs} runs · ${tok(w.vibe.today.tokens)} tok / 7d ${w.vibe.d7.runs} runs · ${tok(w.vibe.d7.tokens)} tok`}</Text>
            : <Box flexDirection="row">{label(' all models', VIBE)}{cell(w.vibe.pct, null, VIBE)}<Text dimColor>{(w.vibe.used != null && w.vibe.amount ? `${w.vibe.currency === 'EUR' ? '€' : w.vibe.currency === 'USD' ? '$' : (w.vibe.currency ?? '') + ' '}${w.vibe.used.toFixed(2)} of ${Math.round(w.vibe.amount)} · ` : '') + (w.vibe.reset ? 'reset ' + new Date(w.vibe.reset).toISOString().slice(0, 10) : '')}</Text></Box>}
        </Box>
      ) : null}
      {w.pi ? (
        <Box flexDirection="column">
          <Text>{' '}</Text>
          {head('pi', PI, `trial · no quota${w.pi.installed ? '' : ' · CLI not found here'}`)}
          <Box flexDirection="row">
            {label(' unlimited', PI)}
            {PI_LOGO.map((k, i) => <Text color={k}>{'█'.repeat(Math.floor(BW / 3) + (i < BW % 3 ? 1 : 0))}</Text>)}
            <Text color={PI}>{'    ∞'}</Text>
            <Text>{`  ${piMoney(w.pi.today)} today · ${piMoney(w.pi.d7)} 7d`}</Text>
            <Text dimColor>{` · ${w.pi.d7.runs} run${w.pi.d7.runs === 1 ? '' : 's'}`}</Text>
          </Box>
        </Box>
      ) : null}
      <Text>{' '}</Text>
      {usageSection}
    </Box>
  )
}

import type { EngineInterface } from 'claude-code'
import type { PiSpend, Wallets } from '../../types'
import { readWallets, refreshWallets, shortUntil } from '../loaders'
import { run } from '../state'
import type { PaneRender } from '../state'
import { tokens, usd } from '../../scripts/lib/format.mjs'
import { TONES, cell, gap, meter, note, section } from './kit'
import type { Key, Ui } from './kit'

type Part = { pct: number | null; at?: number | null } | undefined
const money = (b: PiSpend) => `${b.approx ? '≈' : ''}${usd(b.usd)}`
const clock = (ms: number) => new Date(ms).toISOString().slice(5, 16).replace('T', ' ') + ' UTC'

export async function walletsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text, Button } = ui
  const w: Wallets | null = await readWallets($)
  const keys: Key[] = [{ do: 'refresh', onPress: () => { void refreshWallets($, { refresh: true }) } }]
  if (!w) return { state: 'reading the wallets…', keys, body: note(ui, 'loading', 'Reading the wallets') }
  const accounts = (...a: string[]) => $.process.run(['node', `${$.plugin.root}/scripts/accounts.mjs`, ...a], { timeoutMs: 60_000 })
  const act = (said: string, ...a: string[]) => () => {
    void accounts(...a).then(r => {
      $.ui.toast(r.exitCode === 0 ? said : `Claude accounts: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
      run.autoNextAt = Date.now() + 20_000
      return refreshWallets($)
    }).catch(() => undefined)
  }
  // name · 5 h bar · week bar, each with its reset; the bars share what the pane has left
  const NAME = 16, BAR = Math.max(4, Math.min(24, Math.floor((e.props.bodyColumns - NAME - 28) / 2)))
  const part = (p: Part) => p
    ? <Box flexDirection="row">{meter(ui, p.pct, BAR, 'used')}<Text dimColor>{(' ' + shortUntil(p.at)).padEnd(8)}</Text></Box>
    : <Text>{' '.repeat(BAR + 13)}</Text>
  const line = (name: string | JSX.Element, five: Part, week: Part) => (
    <Box flexDirection="row">{typeof name === 'string' ? <Text>{cell(name, NAME)}</Text> : name}{part(five)}<Text> </Text>{part(week)}</Box>
  )
  const many = w.accounts.length > 1
  const win = (re: RegExp): Part => { const x = w.codex.find(y => re.test(y.label)); return x && { pct: x.pct, at: x.reset } }
  const age = w.ageSec == null ? 'no figures yet' : w.ageSec < 90 ? `${w.ageSec} s old` : `${Math.round(w.ageSec / 60)} min old`
  if (many) keys.push({ do: 'auto', label: `auto-switch ${w.claude?.auto ? 'off' : 'on'}`, onPress: act(`Claude auto-switch is ${w.claude?.auto ? 'off' : 'on'}`, 'config', 'set', 'auto.enabled', w.claude?.auto ? 'false' : 'true') })
  return {
    state: `used % · ${age}${many ? ` · auto-switch ${w.claude?.auto ? 'on' : 'off'}` : ''}${run.walletsBusy ? ' · reading…' : ''}`,
    keys,
    body: (
      <Box flexDirection="column">
        <Text dimColor>{' '.repeat(NAME) + '5 hours'.padEnd(BAR + 14) + 'week'}</Text>
        {section(ui, 'Claude', many ? `pool of ${w.claude?.pool ?? w.accounts.length} · a number switches the login` : '')}
        {w.claude ? line(many ? ' all (mean)' : ' account', { pct: w.claude.fiveHour.pct, at: w.claude.fiveHour.resetsAt }, { pct: w.claude.sevenDay.pct }) : note(ui, 'empty', ' no figures yet')}
        {many && w.accounts.map(a => {
          const name = a.label.split('@')[0] ?? a.label
          return line(a.active || a.disabled || !/^\d$/.test(a.slot)
            ? <Text bold={a.active} dimColor={a.disabled}>{cell(`${a.active ? '▶' : ' '}${a.slot}: ${name}`, NAME)}</Text>
            : <Box flexDirection="row" width={NAME}><Text>{' '}</Text><Button key={`switch-${a.slot}`} hotkey={a.slot} label={cell(name, NAME - 4).trimEnd()} plain onPress={act(`Claude account → #${a.slot}`, 'switch', a.slot)} /></Box>,
            { pct: a.fiveHour.pct, at: a.fiveHour.resetsAt }, { pct: a.sevenDay.pct, at: a.sevenDay.resetsAt })
        })}
        {gap(ui)}
        {section(ui, 'Codex')}
        {w.codex.length ? line(' plan', win(/5h|hour/i), win(/wk|week/i) ?? { pct: w.codex[0]!.pct, at: w.codex[0]!.reset }) : w.codexOut ? null : note(ui, 'empty', ' no figures: Codex is not installed or has not run yet')}
        {w.codexOut ? <Text color={TONES.bad} wrap="wrap">{` out of quota${w.codexOut.until ? ` until ${clock(w.codexOut.until)}` : ''}: no job is sent to it`}</Text> : null}
        {gap(ui)}
        {section(ui, 'AGY')}
        {w.agy.length ? w.agy.map(p => (
          <Box flexDirection="column">
            {line(` ${p.pool}`, p.fiveHour == null ? undefined : { pct: p.fiveHour, at: p.fiveHourReset }, { pct: p.weekly, at: p.weeklyReset })}
            {p.exhausted ? <Text color={TONES.bad}>{`   out of quota: no job is sent to its ${p.pool} models`}</Text> : null}
          </Box>
        )) : note(ui, 'empty', ' no figures: AGY is not installed or not signed in')}
        {w.vibe ? (
          <Box flexDirection="column">
            {gap(ui)}
            {section(ui, w.vibe.name || 'Mistral Vibe', w.vibe.pct == null ? `budget unknown${w.vibe.signedIn === false ? ' · signed out' : w.vibe.budgetError ? ` · read failed: ${w.vibe.budgetError.kind}` : ''}` : `per month${w.vibe.reset ? ` · resets ${new Date(w.vibe.reset).toISOString().slice(0, 10)}` : ''}${w.vibe.payg ? ' · PAYG on' : ''}${w.vibe.exhausted ? ' · used up' : ''}${w.vibe.stale ? ` · read ${w.vibe.budgetAt ? shortAgo(w.vibe.budgetAt) : 'earlier'}` : ''}`)}
            {w.vibe.pct == null
              ? <Text wrap="wrap">{` today ${w.vibe.today.runs} runs · ${tokens(w.vibe.today.tokens)} tokens / 7 days ${w.vibe.d7.runs} runs · ${tokens(w.vibe.d7.tokens)} tokens`}</Text>
              : <Box flexDirection="row"><Text>{cell(' all models', NAME)}</Text>{meter(ui, w.vibe.pct, BAR, 'used')}<Text dimColor>{w.vibe.used != null && w.vibe.amount ? `  ${coin(w.vibe.currency)}${Math.round(w.vibe.used)} of ${coin(w.vibe.currency)}${Math.round(w.vibe.amount)}` : ''}</Text></Box>}
          </Box>
        ) : null}
        {w.pi ? (
          <Box flexDirection="column">
            {gap(ui)}
            {section(ui, 'pi', `no quota${w.pi.installed ? '' : ' · not found on this machine'}`)}
            <Text>{`${cell(' spent', NAME)}${money(w.pi.today)} today · ${money(w.pi.d7)} in 7 days · ${w.pi.d7.runs} run${w.pi.d7.runs === 1 ? '' : 's'}`}</Text>
          </Box>
        ) : null}
      </Box>
    ),
  }
}
const coin = (c?: string) => (c === 'EUR' ? '€' : c === 'USD' ? '$' : c ? `${c} ` : '')
const shortAgo = (at: number) => `${Math.max(1, Math.round((Date.now() - at) / 60_000))} min ago`

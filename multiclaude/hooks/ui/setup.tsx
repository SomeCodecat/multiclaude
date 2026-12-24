import type { EngineInterface } from 'claude-code'
import { companionAction, readCompanions, refreshCompanions } from '../loaders'
import { HELP } from './help'
import type { PaneRender } from '../state'

export async function drawSetup($: EngineInterface, e: PaneRender) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const c = await readCompanions($)
  if (!c) return <Box flexDirection="column"><Text dimColor>Reading the companions…</Text></Box>
  const NAME = 14, STATE = 26
  const fit = (t: string, n: number) => (t.length > n - 1 ? t.slice(0, n - 2) + '…' : t).padEnd(n)
  const rows = c.list.map((x, i) => {
    const key = String(i + 1)
    const act = x.installed ? 'remove' : 'install'
    const busy = c.busy === x.name
    const heading = x.section && x.section !== c.list[i - 1]?.section ? x.section : ''
    return (
      <Box key={x.name} flexDirection="column">
        {heading && i > 0 && <Text>{' '}</Text>}
        {heading && <Text bold>{` ${heading}`}</Text>}
        <Box flexDirection="row">
          <Text color={x.enabled ? 'success' : undefined} bold={x.enabled}>{` ${x.enabled ? '✓' : '·'} ${fit(x.name, NAME)}`}</Text>
          <Text dimColor={!x.enabled} color={x.enabled && /missing|not found/.test(x.state) ? 'warning' : undefined}>{fit(x.state, STATE)}</Text>
          {busy
            ? <Text color="warning">{`${act === 'install' ? 'installing' : 'removing'}…`}</Text>
            : c.busy
              ? <Text dimColor>{`${key} ${act}`}</Text>
              : <Button key={`act-${x.name}`} hotkey={key} label={act} plain onPress={() => { void companionAction($, act === 'install' ? 'add' : 'remove', x.name).catch(() => undefined) }} />}
        </Box>
        <Text dimColor wrap="wrap">{`     ${x.what}`}</Text>
      </Box>
    )
  })
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text dimColor>{'optional — nothing in multiclaude needs them  '}</Text>
        <Button key="refresh" hotkey="r" label="refresh" plain onPress={() => { void refreshCompanions($) }} />
        <Text>{'   '}</Text>
        <Button key="help" hotkey="h" label="help" plain onPress={() => { void $.ui.open({ id: HELP, title: 'multiclaude help' }).catch(() => undefined) }} />
      </Box>
      <Text>{' '}</Text>
      {rows}
      <Text>{' '}</Text>
      {c.note && <Text wrap="wrap">{` ${c.note}`}</Text>}
      {c.error && <Text color="warning" wrap="wrap">{` ${c.error}`}</Text>}
      <Text dimColor wrap="wrap">{c.cli
        ? ' plugins install and uninstall through the claude CLI; a change loads at the next Claude Code start'
        : ' no claude CLI on PATH: install adds the plugin to settings.json (Claude Code installs it at its next start), remove disables it there'}</Text>
      <Text dimColor wrap="wrap">{' ccstatusline: install = setup apply --ccstatusline, remove = our own status line back (its config file stays); settings.json is backed up before every write'}</Text>
    </Box>
  )
}

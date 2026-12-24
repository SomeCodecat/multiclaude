import type { EngineInterface } from 'claude-code'
import { openWallets } from '../loaders'
import { openPane } from '../state'
import { HELP_SECTIONS } from './help'
import type { HelpRow } from './help'
import type { PaneRender } from '../state'

export async function drawHelp($: EngineInterface, e: PaneRender) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const wide = e.props.bodyColumns >= 100
  const NAME = 34
  const item = (r: HelpRow, i: number) => (
    <Box key={`${r.name}-${i}`} flexDirection="column">
      <Box flexDirection="row">
        <Text color="#56b6c2" bold>{`  ${r.name}`}</Text>
        {r.args && <Text dimColor>{` ${r.args}`}</Text>}
      </Box>
      <Text wrap="wrap">{`      ${r.what}`}</Text>
    </Box>
  )
  const keyRow = (r: HelpRow, i: number) => (
    <Box key={`${r.name}-${i}`} flexDirection={wide ? 'row' : 'column'}>
      <Box width={wide ? NAME : undefined}><Text color="#56b6c2" bold>{`  ${r.name}`}</Text></Box>
      <Text wrap="wrap">{wide ? r.what : `      ${r.what}`}</Text>
    </Box>
  )
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text dimColor>{'open  '}</Text>
        <Button key="delegates" hotkey="d" label="Delegates" plain onPress={() => { void openPane($, { mode: 'list' }).catch(() => undefined) }} />
        <Text>{'   '}</Text>
        <Button key="wallets" hotkey="w" label="Wallets" plain onPress={() => { void openWallets($).catch(() => undefined) }} />
      </Box>
      {HELP_SECTIONS.map(([title, rows]) => (
        <Box key={title} flexDirection="column">
          <Text>{' '}</Text>
          <Text bold>{title}</Text>
          {rows.map(title === 'Commands' ? item : keyRow)}
        </Box>
      ))}
    </Box>
  )
}

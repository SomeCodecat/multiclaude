import type { EngineInterface } from 'claude-code'
import { helpSections } from '../../scripts/lib/help.mjs'
import { run } from '../state'
import type { PaneRender } from '../state'
import { gap, indent, section } from './kit'
import type { Ui } from './kit'

export async function helpTab(_$: EngineInterface, _e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  return {
    state: 'commands, keys, files', keys: [],
    body: (
      <Box flexDirection="column">
        {helpSections({ pi: run.piOn === true }).map(({ title, rows }, i) => (
          <Box flexDirection="column">
            {i > 0 ? gap(ui) : null}
            {section(ui, title)}
            {rows.map(r => (
              <Box flexDirection="column">
                <Text wrap="wrap">{` ${r.name}`}{r.args ? <Text dimColor>{` ${r.args}`}</Text> : null}</Text>
                {indent(ui, r.what)}
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    ),
  }
}

import type { EngineInterface } from 'claude-code'

// An action that spends a provider's quota says so first: the first press changes the key's text,
// a second within 10 s does it.
let armed: { id: string; until: number } | null = null
/** Leaving a tab takes the question back. */
export const disarm = () => { armed = null }
export function confirmed($: EngineInterface, id: string, label: string, warning: string, act: () => void): { label: string; onPress: () => void } {
  const on = armed?.id === id && armed.until > Date.now()   // only the key that was drawn with the warning acts
  return {
    label: on ? warning : label,
    onPress: () => {
      if (on && armed?.id === id && armed.until > Date.now()) { armed = null; act() } else armed = { id, until: Date.now() + 10_000 }
      $.ui.invalidate('ui.render')
    },
  }
}

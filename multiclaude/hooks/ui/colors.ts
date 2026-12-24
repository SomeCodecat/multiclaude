import type { EngineInterface } from 'claude-code'
import type { Job } from '../../types'

// ── colour code: one hue per model family, shade by tier ──
// codex/GPT green · Gemini blue (Pro deep, Flash light, Lite pale) · Claude orange
// (Mythos red, Fable red-orange, Opus deep, Sonnet mid, Haiku pale) · Argon violet ·
// pi coral, its logo colour (whatever self-hosted model it runs).
export const VIBE = '#ffae28'
export const PI = '#f09082'   // the coral of pi's logo: pi's one colour
export const PI_LOGO = [PI, '#4d9abf', '#f1be58'] as const   // coral · steel blue · amber: the ∞ wallet bar and the legend swatch
export const MODEL_LEGEND: [string, string][] = [['codex', '#10a37f'], ['gemini', '#4285f4'], ['claude', '#d97757'], ['argon', '#c678dd'], ['pi', PI]]
// A family keeps its colour across model versions, catalog reordering and
// sessions. The wallet keeps its own colour regardless of the active family.
export const VIBE_COLORS = [VIBE, '#6ea8fe', '#c678dd', '#6fcf97', '#e5a46b', '#a8c7fa', '#10a37f', '#4285f4', '#d97757']
export const vibeColor = (family: string) => {
  let hash = 0
  for (const c of family) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return VIBE_COLORS[hash % VIBE_COLORS.length] ?? VIBE
}
export const modelColor = (delegate: Job['delegate'], model: string, family?: string) => {
  const m = model.toLowerCase()
  if (delegate === 'vibe') return family ? vibeColor(family) : VIBE
  if (delegate === 'pi') return PI
  if (/argon/.test(m)) return '#c678dd'
  if (/mythos/.test(m)) return '#e03131'
  if (/fable/.test(m)) return '#e0603a'
  if (/opus/.test(m)) return '#d97757'
  if (/sonnet/.test(m)) return '#e5a46b'
  if (/haiku/.test(m)) return '#eac7a1'
  if (/claude/.test(m)) return '#d97757'
  if (/gemini|flash/.test(m)) return /lite/.test(m) ? '#a8c7fa' : /flash/.test(m) ? '#6ea8fe' : '#4285f4'
  if (delegate === 'codex' || /^(gpt|o\d|codex)/.test(m)) return /mini|nano|spark/.test(m) ? '#6fcf97' : '#10a37f'
  return 'subtle'
}
export const statusColor = (s: Job['status']) =>
  s === 'running' ? 'warning' : s === 'queued' ? 'subtle' : s === 'done' ? 'success' : s === 'cancelled' ? 'inactive' : 'error'
export const statusMark = (s: Job['status']) => (s === 'running' ? '●' : s === 'queued' ? '○' : s === 'done' ? '✓' : s === 'cancelled' ? '–' : '✗')

// ── colour for the chat commands' output (scripts print plain text) ──
// Colour for the chat commands' output (terminal only; scripts print plain text).
// Every % the scripts print is USED: green < 60 ≤ yellow < 85 ≤ red, as on the status line.
export const INK = { ok: '#5fb760', warn: '#d7af00', bad: '#e06c75', dim: '#7f848e', rule: '#4b5263', accent: '#56b6c2', money: '#e5c07b' }
export const WALLET_INK: Record<string, string> = { codex: '#10a37f', claude: '#d97757', agy: '#4285f4', gemini: '#6ea8fe', argon: '#c678dd', vibe: VIBE, pi: PI }
export const fg = (hex: string, t: string) => {
  const n = parseInt(hex.slice(1), 16)
  return `\x1b[38;2;${n >> 16};${(n >> 8) & 255};${n & 255}m${t}\x1b[39m`
}
export const bold = (t: string) => `\x1b[1m${t}\x1b[22m`
export const usedInk = (v: number) => (v >= 85 ? INK.bad : v >= 60 ? INK.warn : INK.ok)
export function paintWords(s: string): string {
  const cut = s.indexOf(' // ')
  const head = cut >= 0 ? s.slice(0, cut) : s
  const tail = cut >= 0 ? fg(INK.dim, s.slice(cut)) : ''
  const firstPct = /(\d+(?:\.\d+)?)%/.exec(head)
  const out = head
    .replace(/(█+)(░*)|(░+)/g, (_m: string, full?: string, rest?: string, empty?: string) =>
      empty ? fg(INK.rule, empty) : fg(firstPct ? usedInk(+firstPct[1]) : INK.accent, full ?? '') + (rest ? fg(INK.rule, rest) : ''))
    .replace(/(\d+(?:\.\d+)?)%/g, (m: string, v: string) => bold(fg(usedInk(+v), m)))
    .replace(/\$\d[\d,]*(?:\.\d+)?/g, (m: string) => fg(INK.money, m))
    .replace(/\b(?:claude|gpt|gemini|o\d)-[a-z0-9][a-z0-9.-]*/g, (m: string) => {
      const c = modelColor(/^(gpt|o\d)/.test(m) ? 'codex' : 'claude', m)
      return c.startsWith('#') ? fg(c, m) : m
    })
    .replace(/^(\s*)(CODEX|CLAUDE|AGY|VIBE)\b/, (_m: string, sp: string, w: string) => sp + fg(WALLET_INK[w.toLowerCase()], w))
    .replace(/^(\s{2,4})(claude|codex|agy|gemini|argon|vibe)(?= )/, (_m: string, sp: string, w: string) => sp + fg(WALLET_INK[w], w))
    .replace(/▶|\[ACTIVE\]|\(active\)/g, (m: string) => bold(fg(INK.ok, m)))
    .replace(/\b(ON|present|enabled)\b/g, (m: string) => fg(INK.ok, m))
    .replace(/\b(OFF|missing|absent|disabled)\b/g, (m: string) => fg(INK.bad, m))
    .replace(/\b(resets?(?: in)?|next reset|↻) (\d+[dhms][\dhms]*)|\b(\d+[dhms][\dhms]*) left\b|\((?:read|showing data from) [^)]*\)/g, (m: string) => fg(INK.dim, m))
  return out + tail
}
export function paintLine(l: string): string {
  if (!l.trim()) return l
  let m: RegExpExecArray | null
  // Scorecard and usage rows start with the delegate and the tier.
  if ((m = /^(\s+)vibe ([\w.-]+)(.*)$/.exec(l))) return m[1] + fg(VIBE, 'vibe') + ' ' + fg(vibeColor(m[2].split('-')[0] || ''), m[2]) + paintWords(m[3])
  if (/^\s*[═─]{8,}\s*$/.test(l)) return fg(INK.rule, l)
  if ((m = /^(\s*)▌ (.*)$/.exec(l))) return `${m[1]}${fg(INK.accent, '▌')} ${bold(paintWords(m[2]))}`
  if ((m = /^(\s{2}multiclaude \w+)( .*)$/.exec(l))) return bold(fg(INK.accent, m[1])) + fg(INK.dim, m[2])
  if ((m = /^(\[multiclaude [^\]]*\])(.*)$/.exec(l))) return bold(fg(INK.accent, m[1])) + paintWords(m[2])
  if ((m = /^(By \w+|ALL)(\b.*)$/.exec(l))) return bold(m[1]) + paintWords(m[2])
  if ((m = /^(\s*)fix: (.*)$/.exec(l))) return `${m[1]}${fg(INK.warn, 'fix:')} ${bold(m[2])}`
  if ((m = /^(\s*)✓ (.*)$/.exec(l))) return `${m[1]}${fg(INK.ok, '✓')} ${paintWords(m[2])}`
  if ((m = /^(\s*)✗ (.*)$/.exec(l))) return `${m[1]}${fg(INK.bad, '✗ ' + m[2])}`
  if ((m = /^(\s*)([·=]) (.*)$/.exec(l))) return `${m[1]}${fg(INK.dim, `${m[2]} ${m[3]}`)}`
  if ((m = /^(\s*)\+ (.*)$/.exec(l))) return `${m[1]}${fg(INK.ok, '+')} ${m[2]}`
  if (/^\s*(stale \(skip\)|\(bare ID)/.test(l)) return fg(INK.dim, l)
  if ((m = /^(\s*)(\S+:)( .*)$/.exec(l)) && /^\s{2}\S/.test(l) && m[2].length < 16) return `${m[1]}${fg(INK.dim, m[2])}${paintWords(m[3])}`
  return paintWords(l)
}
export const paint = (text: string) => (text.includes('\x1b[') ? text : text.split('\n').map(paintLine).join('\n'))
// The terminal draws these escapes; the app and phones show command text as is,
// so colour only when every surface attached to the session is a terminal.
export async function shown($: EngineInterface, r: { text: string, context?: readonly string[] }) {
  try {
    const s = await $.session.surfaces()
    return s.length > 0 && s.every(x => x === 'terminal') ? { ...r, text: paint(r.text) } : r
  } catch { return r }
}

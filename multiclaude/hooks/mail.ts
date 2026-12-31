// What a job has to tell the chat: its result, or a question while it runs. A chat at rest gets it at once, as a
// turn of its own. While the chat works it waits until the tool calls under way are done and then enters the
// running turn, several together: nothing piles up behind a long turn. A result the chat has read by then
// (dispatch_status, the answer file) is not told again, only what is still asked of it.
import type { EngineInterface } from 'claude-code'
import { isLive, readJobs } from './state'

export type Mail = {
  /** The whole message. */
  text: string
  /** The same for a chat that has read the answer: without it. */
  brief?: string
  /** What the job's end still asks for (a hint, taking the changes over, the grade): dispatch_status adds it. */
  ask?: string
  /** The answer, to know it again in what a tool call returned. */
  answer?: string
  /** About a running job: worth nothing once that has ended. */
  whileLive?: boolean
}
const box = new Map<string, Mail & { read?: boolean }>()
const chat = { turn: false, tools: 0, quietTicks: 0 }
// The engine takes no prompt from inside a tool.call hook: the job that brought the mail waits here until the tool
// calls under way are done. While the model writes its next one nothing is lost by waiting for that one too.
let quiet: (() => void) | undefined
let waiting = false, refused = false
// What tool calls that named a job returned last: a chat can read the answer file before the module hears of the end.
const seen = new Map<string, string>()

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '')
const names = (text: string, id: string) => new RegExp(`(?<![\\w.-])${id.replace(/[.\\-]/g, '\\$&')}(?![\\w-])`).test(text)
/** Is this answer in that text? By its longest line, letters only: quoting, line numbers and wrapping do not count. */
function holds(answer: string, got: string) {
  const line = answer.split('\n').map(l => letters(l.slice(0, 300))).reduce((a, b) => (b.length > a.length ? b : a), '')
  return line.length >= 12 && letters(got).includes(line.slice(0, 80))
}

export function mail($: EngineInterface, id: string, m: Mail) {
  const got = seen.get(id)
  seen.delete(id)
  box.set(id, { ...m, read: Boolean(got && m.answer && holds(m.answer, got)) })
  void whenQuiet($)
}
async function whenQuiet($: EngineInterface) {
  if (waiting) return
  waiting = true
  if (chat.turn) await new Promise<void>(r => { quiet = r })
  waiting = false
  await deliver($)
}
/** dispatch_status has shown the result: what is still asked, and no message any more. */
export function takeAsk(id: string) {
  const m = box.get(id)
  if (!m || m.whileLive) return ''
  box.delete(id)
  return m.ask ?? ''
}
/** The chat graded it, so it has read it. */
export const graded = (id: string) => { if (!box.get(id)?.whileLive) box.delete(id) }

export const turnBegan = () => { chat.turn = true; chat.tools = 0; chat.quietTicks = 0 }
export function turnEnded($: EngineInterface) { chat.turn = false; chat.tools = 0; quiet?.(); void deliver($) }
export const toolBegan = () => { chat.tools++; chat.quietTicks = 0 }
/** A tool call of the chat itself is done. `known`: the jobs of this chat. */
export function toolEnded(input: unknown, result: unknown, known: Iterable<string>) {
  chat.tools = Math.max(0, chat.tools - 1)
  try {
    const asked = JSON.stringify(input) ?? ''
    let got: string | undefined
    const back = () => (got ??= (JSON.stringify(result) ?? '').slice(0, 400_000))
    for (const [id, m] of box) if (!m.read && m.answer && (holds(m.answer, back()) || (letters(m.answer).length < 12 && names(asked, id) && asked.includes(`${id}.md`)))) m.read = true
    for (const id of known) if (!box.has(id) && names(asked, id)) seen.set(id, back())
    while (seen.size > 8) seen.delete(seen.keys().next().value!)
  } catch { /* told in full, then */ }
  if (!chat.tools) quiet?.()
}
/** Every second: a turn can end without a word (an interrupt), and a prompt can be refused. Then it is told all the same. */
export async function mailTick($: EngineInterface) {
  if (!box.size || ++chat.quietTicks % 5) return
  if (chat.turn) try { if ((await $.session.info()).state?.status === 'idle') return turnEnded($) } catch { /* the turn's end does it */ }
  if (!chat.turn || refused) await deliver($)
}

async function deliver($: EngineInterface) {
  refused = false
  if (!box.size) return
  const all = [...box]
  box.clear()
  const live = new Set(all.some(([, m]) => m.whileLive) ? (await readJobs($).catch(() => [])).filter(isLive).map(j => j.id) : [])
  const texts = all.filter(([id, m]) => !m.whileLive || live.has(id)).map(([, m]) => (m.read && m.brief !== undefined ? m.brief : m.text)).filter(Boolean)
  if (!texts.length) return
  const text = texts.length === 1 ? texts[0] : `${texts.length} messages from your jobs:\n\n${texts.join('\n\n———\n\n')}`
  void $.prompt.submit(chat.turn ? { text, wait: false } : { text }).catch(() => { refused = true; for (const [id, m] of all) if (!box.has(id)) box.set(id, m) })
}

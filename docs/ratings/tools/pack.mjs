// Evidence pack: one file per model. Selection never looks at sentiment: exact version + AI context + opinion/task words, one comment per person, then ordered by a hash of the id.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
const MAX = 26, h = s => createHash('sha256').update(String(s)).digest('hex')
const L = readFileSync('corpus/hn.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
const RE = { 'gemini-4-neon': /\bneon\b/i, 'gemini-4-carbon': /\bcarbon\b/i, 'gemini-4-hydrogen': /\bhydrogen\b/i, 'gpt-6.2-sol': /6\.2[\s-]*sol|sol[\s-]*6\.2/i, 'gpt-6.2-astra': /6\.2[\s-]*astra|astra[\s-]*6\.2/i, 'gpt-6.3-astra': /6\.3/i, 'gpt-6.1-terra': /\bterra\b/i, 'gpt-6-luna': /\bluna\b/i, 'claude-opus-5.6': /opus[\s-]*5\.6/i, 'claude-opus-5.5': /opus[\s-]*5\.5/i, 'claude-sonnet-5.6': /sonnet[\s-]*5\.6/i, 'claude-sonnet-5.5': /sonnet[\s-]*5\.5/i, 'claude-haiku-5.5': /haiku[\s-]*5\.5/i, 'claude-fable-5.2': /fable/i, 'mistral-large-4': /mistral[\s-]*large[\s-]*4/i, 'mistral-flash-5': /mistral[\s-]*flash/i, 'glm-5.3': /glm[\s-]*5\.3/i, 'deepseek-v4.1-flash': /v?4\.1[\s-]*flash|deepseek[\s-]*v?4\.1/i }
const AI = /gemini|google|antigravity|opus|sonnet|fable|haiku|claude|codex|gpt|openai|\bllm|model|mistral|deepseek|\bglm|agent/i
const OP = /\b(better|worse|best|worst|good|great|bad|terrible|excellent|impress|disappoint|prefer|use[sd]?|using|switch|replac|tried|find|found|feel|seems|works?|fail|ignor|struggl|love|hate|smart|dumb|fast|slow|cheap|expensive|review|refactor|bug|plan|implement|frontend|docs?|quality|reliable|instruction)/i
const ME = /\b(I|I'm|I've|I'd|my|we|we've|our)\b/
const near = (x, re) => { const i = x.text.search(re); return x.text.slice(Math.max(0, i - 420), i + 580) }
mkdirSync('evidence', { recursive: true }); const stats = []
for (const [m, re] of Object.entries(RE)) {
  const pool = L.filter(x => re.test(x.text) && AI.test(x.text) && OP.test(near(x, re)) && ME.test(near(x, re))); const seen = new Set(), pick = []
  for (const x of pool.sort((a, b) => (h(a.id) < h(b.id) ? -1 : 1))) { if (seen.has(x.author)) continue; seen.add(x.author); pick.push(x) }
  const use = pick.slice(0, MAX)
  const body = use.map(x => { const i = x.text.search(re), s = Math.max(0, i - 420), t = x.text.slice(s, s + 1000).replace(/\s+/g, ' ').trim(); return `[${x.id}] ${x.date} person ${h(x.author).slice(0, 6)}\n${s ? '… ' : ''}${t}${s + 1000 < x.text.length ? ' …' : ''}\n` }).join('\n')
  writeFileSync(`evidence/${m}.md`, `# ${m}\nPublic Hacker News comments, ${use.length} of ${pick.length} people who mention it in a first-person account. Link: https://news.ycombinator.com/item?id=<id>\n\n${body}`)
  stats.push([m, pick.length, use.length, body.length])
}
console.table(stats.map(([model, people, used, chars]) => ({ model, people, used, chars }))); console.log('total chars', stats.reduce((n, s) => n + s[3], 0))

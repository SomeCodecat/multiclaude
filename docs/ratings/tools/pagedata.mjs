import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const M = JSON.parse(readFileSync('matrix.json')), R = JSON.parse(readFileSync('reddit-links.json')), H = Object.fromEntries(readFileSync('corpus/hn.jsonl', 'utf8').trim().split('\n').map(JSON.parse).map(x => [x.id, x]))
const NAME = { 'gemini-4-neon': 'neon', 'gemini-4-carbon': 'carbon', 'gemini-4-hydrogen': 'hydrogen', 'gpt-6.2-sol': 'sol', 'gpt-6.2-astra': 'astra', 'gpt-6.3-astra': '6\\.3|astra', 'gpt-6.1-terra': 'terra', 'gpt-6-luna': 'luna', 'claude-opus-5.6': '5\\.6|opus', 'claude-opus-5.5': '5\\.5|opus', 'claude-sonnet-5.6': '5\\.6|sonnet', 'claude-sonnet-5.5': '5\\.5|sonnet', 'claude-haiku-5.5': 'haiku', 'claude-fable-5.2': 'fable', 'mistral-large-4': 'large|mistral', 'mistral-flash-5': 'flash|mistral', 'glm-5.3': 'glm', 'deepseek-v4.1-flash': '4\\.1|deepseek' }
const notes = readdirSync('evidence').filter(f => /^notes-(?!reddit)/.test(f)).flatMap(f => readFileSync('evidence/' + f, 'utf8').split('\n')), cut = (s, n = 230) => (s = s.replace(/\s+/g, ' ').trim(), s.length > n ? s.slice(0, n).replace(/\s\S*$/, '') + ' …' : s)
const refs = {}, red = new Set()
const add = (id, m) => { const k = String(id).match(/\d{7,9}/)?.[0] || String(id), key = k + '|' + m; if (refs[key]) return key
  if (R[k]) { red.add(k); refs[key] = { q: cut(R[k].quote), r: k }; return key }
  const i = notes.findIndex((l, i) => l.includes(k) && /["“]/.test(l + (notes[i + 1] || ''))), q = i >= 0 && (((notes[i].match(/["“]([^"”]{15,})["”]/) || [])[1]) || ((notes[i + 1] || '').match(/["“]([^"”]{15,})["”]/) || [])[1])
  const t = H[k]?.text, at = t ? Math.max(0, t.search(new RegExp(NAME[m], 'i'))) : 0, s = t ? Math.max(0, t.lastIndexOf('. ', at) + 1) : 0
  const own = t && (at - s > 130 ? '… ' + t.slice(t.indexOf(' ', at - 100) + 1) : t.slice(s)); refs[key] = { q: cut(own || q || ''), u: /^\d+$/.test(k) ? `https://news.ycombinator.com/item?id=${k}` : k }; return key }
const cells = M.cells.map(c => ({ m: c.model, k: c.kind, a: c.mean, n: c.people, t: c.thin, lo: c.min, hi: c.max, j: Object.fromEntries(Object.entries(c.by).map(([j, x]) => [j, x.s])), r: [...new Set(Object.values(c.by).flatMap(x => x.ids))].map(i => add(i, c.model)).slice(0, 5) }))
const used = new Set(cells.flatMap(c => c.r)); for (const k of Object.keys(refs)) if (!used.has(k)) delete refs[k]
const todo = [...new Set(Object.values(refs).filter(x => x.r).map(x => x.r))].filter(k => R[k].url?.startsWith('https://vertexaisearch')); console.log('refs', used.size, 'reddit to resolve', todo.length)
const run = spawnSync('xargs', ['-P', '4', '-I{}', 'sh', '-c', 'k={}; u=$(jq -r ".[\\"$k\\"].url" reddit-links.json); echo "$k $(curl -s -m 10 -o /dev/null -w "%{redirect_url}" "$u")"'], { input: todo.join('\n'), encoding: 'utf8', timeout: 100000 })
const real = Object.fromEntries(run.stdout.trim().split('\n').map(l => l.split(' ')).filter(x => /^https:\/\/www\.reddit\.com/.test(x[1] || '')))
for (const x of Object.values(refs)) if (x.r) { if (real[x.r]) x.u = real[x.r]; x.s = 'Reddit'; delete x.r } else x.s = /ycombinator/.test(x.u) ? 'Hacker News' : 'Web'
console.log('resolved', Object.keys(real).length, 'no quote', Object.values(refs).filter(x => !x.q).length)
const out = { cells, refs, lean: M.lean, verdict: M.verdict, models: M.models, kinds: M.kinds }; writeFileSync('page-data.json', JSON.stringify(out)); console.log('bytes', JSON.stringify(out).length)

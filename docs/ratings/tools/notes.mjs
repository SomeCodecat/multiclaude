// Notes -> judge evidence: only the quoted findings. Researchers' takeaways, inferences, counts, benchmark sections and sentiment labels are dropped.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
const dir = 'research_notes/Coding model user ratings/', unlabel = l => l.replace(/\s*[·|]\s*(\*\*)?(positive|mixed|negative|\+|−|-|±)(\*\*)?(?=\s*[·|])/gi, '').replace(/\[(link|Source|HN)\]\((https?:[^)]+)\)/g, '$2')
for (const f of readdirSync(dir)) {
  let sec = '', sub = '', out = []
  for (const l of readFileSync(dir + f, 'utf8').split('\n')) {
    if (/^## /.test(l)) { sec = l; sub = ''; if (!/benchmark|summary table|method/i.test(l)) out.push(l.replace(/^## .*?(\d|Q\d)?[.:]?\s/, '## ')); continue }
    if (/^### /.test(l)) { sub = l; if (/Takeaway|Inferences|Gaps|Summary table|Rough rating/i.test(l)) continue; if (!/^### Cited Findings$/.test(l)) out.push(l); continue }
    if (!sec || /benchmark|summary table|method|vendor claims/i.test(sec) || /Takeaway|Inferences|Gaps|Summary table|Rough rating/i.test(sub) || /^\|/.test(l)) continue
    if (l.trim()) out.push(unlabel(l))
  }
  writeFileSync('evidence/notes-' + f, out.join('\n') + '\n')
}
const R = homedir() + '/.cache/multiclaude/', src = { claude: 'jobs/ju6eyp3op.md', gemini: 'research-out/reddit-gemini.md', gpt: 'research-out/reddit-gpt.md', mistral: 'research-out/reddit-mistral.md' }
const links = {}
for (const [k, p] of Object.entries(src)) {
  if (!existsSync(R + p)) { console.log('missing', k); continue }
  const seen = new Set(), out = []; let n = 0
  for (let l of readFileSync(R + p, 'utf8').split('\n')) {
    if (/^## [2-9]/.test(l)) break
    if (/^#{1,4} /.test(l)) { out.push(l); continue }
    if (!/reddit|\br\//i.test(l) || !/["“]/.test(l) || /Hacker News/.test(l)) continue
    const q = (l.match(/["“]([^"”]{12,})["”]/) || [])[1]; if (!q || seen.has(q)) continue; seen.add(q); n++; links[`${k}-reddit-${String(n).padStart(3, '0')}`] = { url: (l.match(/https?:[^)\s|]+/) || [])[0], quote: q }
    out.push(`(${k}-reddit-${String(n).padStart(3, '0')}) ` + unlabel(l).replace(/\[[^\]]*\]\(https?:[^)]*\)/g, '').replace(/https?:\S+/g, '').replace(/[`(]*\bu\/[\w-]+`?/g, 'a user').replace(/— `[^`]+`/g, '— a user').replace(/\|?\s*\*\*(positive|mixed|negative)\*\*\s*\|?/gi, ' ').replace(/\s+/g, ' '))
  }
  writeFileSync(`evidence/notes-reddit-${k}.md`, `# Reddit opinions found through a search engine\nShort excerpts as the search showed them; the pages could not be opened. The same person may appear twice. Reference them by the id in brackets, e.g. ${k}-reddit-001.\n\n${out.join('\n')}\n`); console.log(k, 'reddit records', n)
}

writeFileSync('reddit-links.json', JSON.stringify(links, null, 1))

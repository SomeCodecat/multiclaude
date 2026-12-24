// Collect public comments about each model (HN search API) into one JSONL. No account, generic client.
import { writeFileSync } from 'node:fs'
const SINCE = Date.UTC(2026, 8, 1) / 1000
const Q = {
  'gemini-4-neon': ['"Gemini 4 Neon"', 'Neon Antigravity', 'Neon Opus', 'Neon Codex', 'Neon Sol'], 'gemini-4-carbon': ['"Gemini 4 Carbon"', 'Carbon Neon', 'Carbon Opus'], 'gemini-4-hydrogen': ['"Gemini 4 Hydrogen"', 'Hydrogen Neon', 'Hydrogen Gemini'],
  'gpt-6.2-sol': ['"6.2 Sol"', 'Sol Astra', 'Sol Codex', 'Sol Opus'], 'gpt-6.2-astra': ['"6.2 Astra"', 'Astra Codex', 'Astra Opus'], 'gpt-6.3-astra': ['"6.3 Astra"', '"GPT-6.3"'], 'gpt-6.1-terra': ['"6.1 Terra"', 'Terra Codex', 'Terra Sol'], 'gpt-6-luna': ['"6 Luna"', 'Luna Codex', 'Luna Sol'],
  'claude-opus-5.6': ['"Opus 5.6"'], 'claude-opus-5.5': ['"Opus 5.5"'], 'claude-sonnet-5.6': ['"Sonnet 5.6"'], 'claude-sonnet-5.5': ['"Sonnet 5.5"'], 'claude-haiku-5.5': ['"Haiku 5.5"'], 'claude-fable-5.2': ['"Fable 5.2"', 'Fable Opus'],
  'mistral-large-4': ['"Mistral Large 4"'], 'mistral-flash-5': ['"Mistral Flash"', '"Mistral Vibe"'], 'glm-5.3': ['"GLM 5.3"', '"GLM-5.3"'], 'deepseek-v4.1-flash': ['"DeepSeek V4.1"', '"V4.1 Flash"'],
}
const clean = s => String(s || '').replace(/<p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&').trim()
const seen = new Map(); const jobs = []; const errs = []
for (const [m, qs] of Object.entries(Q)) for (const q of qs) jobs.push({ m, q, page: 0 })
const save = () => writeFileSync(process.argv[2] + '/hn.jsonl', [...seen.values()].sort((a, b) => a.date < b.date ? 1 : -1).map(x => JSON.stringify(x)).join('\n') + '\n')
const work = async () => { for (let j; (j = jobs.shift());) { try {
  const u = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(j.q)}&tags=comment&numericFilters=created_at_i>${SINCE}&hitsPerPage=100&page=${j.page}&advancedSyntax=true`
  const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw Error(r.status)
  for (const h of (await r.json()).hits) { const t = clean(h.comment_text); if (t.length < 60) continue
    const e = seen.get(h.objectID) || { id: h.objectID, url: `https://news.ycombinator.com/item?id=${h.objectID}`, date: h.created_at.slice(0, 10), author: h.author, story: h.story_title, text: t.slice(0, 2500), hits: [] }
    if (!e.hits.includes(j.m)) e.hits.push(j.m); seen.set(h.objectID, e) } save() } catch (e) { errs.push(j.q + ': ' + e.message) } } }
await Promise.all(Array.from({ length: 6 }, work))
save()
const n = {}; for (const e of seen.values()) for (const m of e.hits) n[m] = (n[m] || 0) + 1
console.log('comments', seen.size, n, 'errors', errs.slice(0, 5))

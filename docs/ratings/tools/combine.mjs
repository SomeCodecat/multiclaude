// node combine.mjs : judges/{gpt,claude,gemini,mistral}.json -> matrix.json. A score counts only if at least one cited reference really is in the evidence.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
const JUDGES = { gpt: 'gpt-', claude: 'claude-', gemini: 'gemini-', mistral: 'mistral-' }
const KINDS = ['overall', 'features', 'hard', 'review', 'research', 'small', 'frontend', 'reliability', 'value']
const files = readdirSync('evidence').filter(f => f.endsWith('.md')), text = Object.fromEntries(files.map(f => [f, readFileSync('evidence/' + f, 'utf8')]))
const MODELS = files.filter(f => !f.startsWith('notes-')).map(f => f.slice(0, -3)), notes = files.filter(f => f.startsWith('notes-')).map(f => text[f]).join('\n')
const known = (m, id) => { const r = String(id).trim(), n = r.match(/(\d{7,9})\D*$/)?.[1]; return n ? new RegExp(`\\b${n}\\b`).test(text[m + '.md'] + notes) : r.length > 12 && notes.includes(r.replace(/^<|>$/g, '')) }
const parse = s => JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1))
const J = {}, report = {}
for (const j of Object.keys(JUDGES)) {
  if (!existsSync(`judges/${j}.json`)) continue
  const raw = parse(readFileSync(`judges/${j}.json`, 'utf8')), r = report[j] = { scored: 0, kept: 0, noRef: 0, badRef: 0, outOfRange: 0, missing: 0 }; J[j] = { ...raw, s: {} }
  for (const m of MODELS) for (const k of KINDS) {
    const c = raw.scores?.[m]?.[k]; if (c === undefined) { r.missing++; continue }
    if (c === null || c.s === null || c.s === undefined) continue
    r.scored++; const ids = c.ids || [], ok = ids.filter(i => known(m, i)); r.badRef += ids.length - ok.length
    if (typeof c.s !== 'number' || c.s < 0 || c.s > 100) { r.outOfRange++; continue }
    if (!ok.length) { r.noRef++; continue }
    r.kept++; (J[j].s[m] ??= {})[k] = { s: c.s, n: c.n || 0, ids: ok }
  }
}
const avg = a => a.reduce((x, y) => x + y, 0) / a.length, cells = []
for (const m of MODELS) for (const k of KINDS) {
  const by = Object.fromEntries(Object.keys(J).filter(j => J[j].s[m]?.[k]).map(j => [j, J[j].s[m][k]])), v = Object.values(by).map(c => c.s)
  cells.push({ model: m, kind: k, mean: v.length ? Math.round(avg(v)) : null, judges: v.length, min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null, people: v.length ? Math.max(...Object.values(by).map(c => c.n)) : 0, by })
}
// Own-vendor lean: judge's score minus the mean of the other judges on the same cell, own models against all other models.
const lean = Object.entries(JUDGES).filter(([j]) => J[j]).map(([j, pre]) => {
  const d = own => cells.filter(c => c.by[j] && c.judges > 1 && c.model.startsWith(pre) === own).map(c => c.by[j].s - avg(Object.entries(c.by).filter(([o]) => o !== j).map(([, x]) => x.s)))
  const a = d(true), b = d(false); return { judge: j, own: a.length ? +avg(a).toFixed(1) : null, ownCells: a.length, others: b.length ? +avg(b).toFixed(1) : null, otherCells: b.length }
})
writeFileSync('matrix.json', JSON.stringify({ models: MODELS, kinds: KINDS, cells, lean, report, verdict: Object.fromEntries(Object.keys(J).map(j => [j, J[j].verdict])), surprises: Object.fromEntries(Object.keys(J).map(j => [j, J[j].surprises])), limits: Object.fromEntries(Object.keys(J).map(j => [j, J[j].limits])) }, null, 1))
console.table(report); console.table(lean)
console.table(Object.fromEntries(MODELS.map(m => [m, Object.fromEntries(KINDS.map(k => { const c = cells.find(x => x.model === m && x.kind === k); return [k, c.mean === null ? '' : `${c.mean} (${c.judges})`] }))])))

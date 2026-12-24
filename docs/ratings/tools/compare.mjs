// node compare.mjs <old run folder> <new run folder>: what changed between two rating runs (mean scores, 5 points or more).
import { readFileSync } from 'node:fs'
const [a, b] = process.argv.slice(2).map(d => JSON.parse(readFileSync(d + '/matrix.json', 'utf8')))
if (!a || !b) { console.error('usage: node compare.mjs <old run folder> <new run folder>'); process.exit(2) }
const old = new Map(a.cells.map(c => [c.model + '|' + c.kind, c.mean]))
console.log('new models:', b.models.filter(m => !a.models.includes(m)).join(', ') || 'none', '· gone:', a.models.filter(m => !b.models.includes(m)).join(', ') || 'none')
const moved = b.cells.map(c => ({ c, was: old.get(c.model + '|' + c.kind) })).filter(x => x.was != null && x.c.mean != null && Math.abs(x.c.mean - x.was) >= 5)
for (const { c, was } of moved.sort((x, y) => Math.abs(y.c.mean - y.was) - Math.abs(x.c.mean - x.was))) console.log(`${c.model.padEnd(22)} ${c.kind.padEnd(12)} ${Math.round(was)} -> ${Math.round(c.mean)}${c.thin ? '  (little evidence)' : ''}`)
if (!moved.length) console.log('no score moved by 5 points or more')

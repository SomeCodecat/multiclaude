// node to-models.mjs <matrix.json> <models.json> <date>: put a run's scores into the plugin's model table.
// Names, texts and match patterns in models.json stay as they are; a model that is new in the matrix is added
// with empty ones, to be filled in by hand.
import { readFileSync, writeFileSync } from 'node:fs'
const [matrixFile, tableFile, asOf] = process.argv.slice(2)
const matrix = JSON.parse(readFileSync(matrixFile, 'utf8')), table = JSON.parse(readFileSync(tableFile, 'utf8'))
const KIND = { features: 'feature', hard: 'hard', review: 'review', research: 'research', small: 'small', frontend: 'ui', overall: 'overall', reliability: 'reliability', value: 'value' }
for (const id of matrix.models) {
  let m = table.models.find((x) => x.id === id)
  if (!m) table.models.push(m = { id, match: '', provider: '', name: id, good: '', watch: '' })
  const cells = matrix.cells.filter((c) => c.model === id && c.mean !== null)
  m.ratings = Object.fromEntries(cells.map((c) => [KIND[c.kind], c.mean]))
  m.thin = cells.filter((c) => c.thin).map((c) => KIND[c.kind])
  m.people = cells.find((c) => c.kind === 'overall')?.people ?? 0
}
table.asOf = asOf
writeFileSync(tableFile, '{\n' + Object.entries(table).filter(([k]) => k !== 'models').map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join('')
  + '  "models": [\n' + table.models.map((m) => '    ' + JSON.stringify(m)).join(',\n') + '\n  ]\n}\n')

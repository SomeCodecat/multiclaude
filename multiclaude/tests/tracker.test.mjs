// node --test tests/tracker.test.mjs — bounded piece reading in lib/tracker.mjs and tracker.mjs:
// small pieces match one read, multi-byte UTF-8 survives piece borders, dedupe works across pieces,
// unfinished last lines wait until complete, and over-long lines are skipped without stopping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { newLines, priceTranscripts } from '../scripts/lib/tracker.mjs';

const TRACKER = fileURLToPath(new URL('../scripts/tracker.mjs', import.meta.url));
const NOW = new Date().toISOString();
const FAKE_PRICES = {
  fetchedAt: Date.now(),
  lookup: (model) => (model === 'claude-sonnet-4-6' ? { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 } : null),
};

const claudeLine = (id, req, { input = 100, output = 50, cacheRead = 20, cacheWrite = 10, model = 'claude-sonnet-4-6', text = 'ok' } = {}) => JSON.stringify({
  type: 'assistant',
  timestamp: NOW,
  requestId: req,
  message: {
    id,
    model,
    content: [{ type: 'text', text }],
    usage: {
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
    },
  },
});

const codexCtx = (model = 'gpt-5-codex') => JSON.stringify({
  type: 'turn_context',
  timestamp: NOW,
  payload: { model },
});

const codexTok = (input, cached, output, reasoning = 0) => JSON.stringify({
  type: 'event_msg',
  timestamp: NOW,
  payload: {
    type: 'token_count',
    info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning } },
  },
});

function sandbox(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-trk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const claudeDir = path.join(dir, 'claude');
  const codexDir = path.join(dir, 'codex');
  const cache = path.join(dir, 'cache');
  const config = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  for (const d of [
    path.join(claudeDir, 'projects', 'p1'),
    path.join(codexDir, 'sessions', '2026'),
    path.join(cache, 'multiclaude'),
    path.join(config, 'multiclaude'),
    path.join(data, 'multiclaude', 'accounts'),
  ]) mkdirSync(d, { recursive: true });
  const env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: data,
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: codexDir,
    MULTICLAUDE_ACCOUNTS_DIR: path.join(data, 'multiclaude', 'accounts'),
    MULTICLAUDE_CREDMAN_FAKE: path.join(dir, 'credman.json'),
    MULTICLAUDE_PRICES: 'off',
  };
  const run = (args = ['today', '--json'], extra = {}) => {
    const r = spawnSync(process.execPath, [TRACKER, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { dir, claudeDir, codexDir, cache, env, run };
}

test('a file read in many small pieces gives the same totals as in one (scan and priceTranscripts)', (t) => {
  const claudeLines = Array.from({ length: 12 }, (_, i) => claudeLine(`m${i}`, `r${i}`, { input: 100 + i * 10, output: 25 + i, cacheRead: 15, cacheWrite: 5, text: `step-${i}-${'x'.repeat(20)}` }));
  const codexLines = [codexCtx('gpt-5.4'), codexTok(500, 100, 80, 10), codexTok(1200, 300, 200, 30), codexTok(1200, 300, 200, 30)];

  const a = sandbox(t), b = sandbox(t);
  for (const s of [a, b]) {
    writeFileSync(path.join(s.claudeDir, 'projects', 'p1', 'sess.jsonl'), claudeLines.join('\n') + '\n');
    writeFileSync(path.join(s.codexDir, 'sessions', '2026', 's.jsonl'), codexLines.join('\n') + '\n');
  }
  const whole = a.run(['today', '--json']);
  const chunked = b.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '180', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });

  assert.deepEqual(chunked.totals, whole.totals);
  assert.deepEqual(chunked.wallets, whole.wallets);
  assert.deepEqual(chunked.models, whole.models);
  assert.equal(chunked.scan.counted.claude, 12);
  assert.equal(chunked.scan.counted.codex, 2);

  const f = path.join(a.claudeDir, 'projects', 'p1', 'sess.jsonl');
  const [pWhole] = priceTranscripts([f], FAKE_PRICES);
  const [pChunked] = priceTranscripts([f], FAKE_PRICES, { chunkBytes: 180, maxLineBytes: 4096 });
  assert.deepEqual(pChunked, pWhole);
  assert.equal(pChunked.calls, 12);
});

test('multi-byte UTF-8 characters at a piece border survive without corruption', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-trk-utf8-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const sample = 'café € 日本語 🚀🔥✨';
  // Shift padding by 0..7 bytes so 2-, 3- and 4-byte UTF-8 sequences land across every possible piece border.
  const raw = Array.from({ length: 8 }, (_, pad) => claudeLine(`u${pad}`, `ru${pad}`, { text: 'a'.repeat(pad) + sample + 'b'.repeat(pad) }));
  const file = path.join(dir, 'utf8.jsonl');
  writeFileSync(file, raw.join('\n') + '\n', 'utf8');

  for (const chunkBytes of [32, 64, 97, 150]) {
    const state = { files: {} };
    const got = [];
    for (const chunk of newLines(state, file, { chunkBytes, maxLineBytes: 4096 })) got.push(...chunk.lines);
    assert.deepEqual(got, raw, `chunkBytes=${chunkBytes}`);
    assert.ok(got.every((l) => !l.includes('\uFFFD') && l.includes(sample)));
  }

  const [whole] = priceTranscripts([file], FAKE_PRICES);
  const [small] = priceTranscripts([file], FAKE_PRICES, { chunkBytes: 64, maxLineBytes: 4096 });
  assert.deepEqual(small, whole);
  assert.equal(small.calls, 8);
});

test('a message written twice across two pieces counts once', (t) => {
  const s = sandbox(t);
  const file = path.join(s.claudeDir, 'projects', 'p1', 'dup.jsonl');
  const filler = Array.from({ length: 4 }, (_, i) => claudeLine(`mid${i}`, `rmid${i}`, { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, text: 'z'.repeat(80) }));
  const lines = [
    claudeLine('dup-msg', 'req-1', { input: 500, output: 200, cacheRead: 0, cacheWrite: 0, text: 'first-block' }),
    ...filler,
    claudeLine('dup-msg', 'req-1', { input: 500, output: 200, cacheRead: 0, cacheWrite: 0, text: 'second-block' }),
  ];
  writeFileSync(file, lines.join('\n') + '\n');

  // Chunk size forces first and second copies into separate pieces.
  const out = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '200', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });
  assert.equal(out.scan.counted.claude, 5);
  assert.equal(out.totals.in, 540);
  assert.equal(out.totals.out, 220);

  // A third copy arriving on a later scan is still deduped via persisted rec.seen.
  appendFileSync(file, claudeLine('dup-msg', 'req-1', { input: 500, output: 200, cacheRead: 0, cacheWrite: 0, text: 'third-block' }) + '\n');
  const out2 = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '200', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });
  assert.equal(out2.scan.counted.claude, 0);
  assert.equal(out2.totals.in, 540);

  const [priced] = priceTranscripts([file], FAKE_PRICES, { chunkBytes: 200, maxLineBytes: 4096 });
  assert.equal(priced.calls, 5);
  assert.equal(priced.in, 540);
});

test('an unfinished last line is counted only once it is complete, and a truncated file resets', (t) => {
  const s = sandbox(t);
  const file = path.join(s.claudeDir, 'projects', 'p1', 'grow.jsonl');
  const l1 = claudeLine('g1', 'rg1', { input: 100, output: 40, cacheRead: 0, cacheWrite: 0 });
  const l2 = claudeLine('g2', 'rg2', { input: 200, output: 60, cacheRead: 0, cacheWrite: 0 });
  const split = Math.floor(l2.length / 2);

  writeFileSync(file, l1 + '\n' + l2.slice(0, split));
  const r1 = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '80', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });
  assert.equal(r1.scan.counted.claude, 1);
  assert.equal(r1.totals.in, 100);
  assert.equal(r1.totals.out, 40);

  // Scanning again while still unfinished changes nothing.
  const r2 = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '80', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });
  assert.equal(r2.scan.counted.claude, 0);
  assert.equal(r2.totals.in, 100);

  // Completing the line makes it count on the next scan.
  appendFileSync(file, l2.slice(split) + '\n');
  const r3 = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '80', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '4096' });
  assert.equal(r3.scan.counted.claude, 1);
  assert.equal(r3.totals.in, 300);
  assert.equal(r3.totals.out, 100);

  // priceTranscripts still counts a complete JSON line at EOF without a trailing newline.
  const noNl = path.join(s.dir, 'no-nl.jsonl');
  writeFileSync(noNl, l1);
  const [p] = priceTranscripts([noNl], FAKE_PRICES, { chunkBytes: 80, maxLineBytes: 4096 });
  assert.equal(p.calls, 1);
  assert.equal(p.in, 100);

  // Shrinking/rewriting a file resets the byte offset cleanly.
  const state = { files: {} };
  const f = path.join(s.dir, 'shrink.jsonl');
  writeFileSync(f, 'line-one\nline-two\n');
  const first = [...newLines(state, f, { chunkBytes: 8, maxLineBytes: 64 })].flatMap((c) => c.lines);
  assert.deepEqual(first, ['line-one', 'line-two']);
  writeFileSync(f, 'short\n');
  const after = [...newLines(state, f, { chunkBytes: 8, maxLineBytes: 64 })].flatMap((c) => c.lines);
  assert.deepEqual(after, ['short']);
});

test('a line longer than the piece grows up to the cap; an over-long line is skipped and what follows is counted', (t) => {
  const s = sandbox(t);
  const file = path.join(s.claudeDir, 'projects', 'p1', 'long.jsonl');
  const before = claudeLine('b1', 'rb1', { input: 111, output: 11, cacheRead: 0, cacheWrite: 0, text: 'before' });
  // Longer than chunkBytes (128) but within maxLineBytes (512): must NOT be lost.
  const medium = claudeLine('m1', 'rm1', { input: 222, output: 22, cacheRead: 0, cacheWrite: 0, text: 'M'.repeat(160) });
  // Strictly longer than maxLineBytes (512): must be skipped without looping.
  const huge = claudeLine('h1', 'rh1', { input: 9999, output: 9999, cacheRead: 0, cacheWrite: 0, text: 'H'.repeat(1500) });
  const after = claudeLine('a1', 'ra1', { input: 333, output: 33, cacheRead: 0, cacheWrite: 0, text: 'after' });

  assert.ok(Buffer.byteLength(medium) > 128 && Buffer.byteLength(medium) <= 512);
  assert.ok(Buffer.byteLength(huge) > 512);

  writeFileSync(file, [before, medium, huge, after].join('\n') + '\n');

  const out = s.run(['today', '--json'], { MULTICLAUDE_TRACKER_CHUNK_BYTES: '128', MULTICLAUDE_TRACKER_MAX_LINE_BYTES: '512' });
  assert.equal(out.scan.counted.claude, 3);
  assert.equal(out.totals.in, 111 + 222 + 333);
  assert.equal(out.totals.out, 11 + 22 + 33);

  // priceTranscripts obeys the same cap and continues counting after the skipped line.
  const [p] = priceTranscripts([file], FAKE_PRICES, { chunkBytes: 128, maxLineBytes: 512 });
  assert.equal(p.calls, 3);
  assert.equal(p.in, 111 + 222 + 333);
  assert.equal(p.out, 11 + 22 + 33);

  // An unfinished over-long line at EOF does not loop or advance past its incomplete body;
  // once its newline and a valid line arrive, the over-long line is skipped and the next line counts.
  const f2 = path.join(s.dir, 'unfin-huge.jsonl');
  writeFileSync(f2, 'ok1\n' + 'X'.repeat(800));
  const st = { files: {} };
  assert.deepEqual([...newLines(st, f2, { chunkBytes: 64, maxLineBytes: 200 })].flatMap((c) => c.lines), ['ok1']);
  assert.equal(st.files[f2].off, 4);
  appendFileSync(f2, 'Y'.repeat(300) + '\nok2\n');
  assert.deepEqual([...newLines(st, f2, { chunkBytes: 64, maxLineBytes: 200 })].flatMap((c) => c.lines), ['ok2']);
});

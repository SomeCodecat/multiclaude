// node --test tests/herdr-mod.test.mjs — the Herdr add-on's own tests (tests/herdr-mod/*.test.mjs), each in a process of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('./herdr-mod/', import.meta.url));
test('the mod for the Herdr app', { concurrency: 6 }, async (t) => {
  await Promise.all(readdirSync(DIR).filter((f) => f.endsWith('.test.mjs')).map((f) => t.test(f, async () => {
    const r = await new Promise((done) => execFile(process.execPath, ['--no-deprecation', DIR + f], { timeout: 90_000 }, (e, out, err) => done({ code: e ? e.code ?? 1 : 0, out: out + err })));
    assert.equal(r.code, 0, r.out.split('\n').filter((l) => !/^ok /.test(l)).slice(0, 30).join('\n'));
  })));
});

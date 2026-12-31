import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/usage-snapshot.mjs', import.meta.url));
const advise = `Subagent cost: this subagent names no model, so it runs on this chat's model. Pass model "haiku" for lookups, searches and mechanical edits, "sonnet" for ordinary work; keep this chat's model only for a task that needs it.`;
const enforce = 'Subagent cost: this subagent names no model; from a Fable / Mythos / Opus chat it will run on sonnet (a read-only search agent on haiku). Name a model to choose otherwise.';
const workflow = "Workflow cost: every node is a Claude model on Claude's quota, this chat's model when it names none. Also with ultracode on, nodes are messengers: model 'haiku' and one `dispatch.mjs auto` command each, so the work goes to the other providers (orchestrate §7). A node does the work itself only when nobody has room.";

function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-snapshot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'multiclaude');
  // Hold the refresh lock so cold and stale cases never start a network worker.
  mkdirSync(path.join(dir, 'refresh.lock'), { recursive: true });
  const wallet = path.join(dir, 'usage.txt');
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: home, MULTICLAUDE_USAGE_TTL: '300', MULTICLAUDE_HOOK_WAIT: '0' };
  // Use real files for stdio so the CLI can run in sandboxes that disallow child-process pipes.
  const [stdin, stdout, stderr] = ['in', 'out', 'err'].map(name => path.join(home, name));
  function run(args, input) {
    writeFileSync(stdin, input ?? '');
    const stdio = [openSync(stdin, 'r'), openSync(stdout, 'w'), openSync(stderr, 'w')];
    let r;
    try { r = spawnSync(process.execPath, [script, ...args], { env, stdio, timeout: 10_000 }); }
    finally { stdio.forEach(fd => closeSync(fd)); }
    assert.ifError(r.error);
    const err = readFileSync(stderr, 'utf8');
    assert.equal(r.status, 0, err);
    assert.equal(err, '');
    return readFileSync(stdout, 'utf8');
  }
  function set(mode) {
    run(['--steer', mode]);
    assert.equal(readFileSync(path.join(dir, 'steer'), 'utf8').trim(), mode);
  }
  function hook(input, event = 'PreToolUse') {
    const result = JSON.parse(run(['--hook', event], input));
    assert.equal(result.suppressOutput, true);
    assert.equal(result.hookSpecificOutput.hookEventName, event);
    return result.hookSpecificOutput.additionalContext;
  }
  const call = (tool_name, tool_input = {}) => hook(JSON.stringify({ tool_name, tool_input }));
  return { set, hook, call, wallet, run, dir, env };
}

test('Vibe mo shares the available status line space, within the three widgets, and no ∞ for an unknown budget', (t) => {
  const { dir, run, env } = fixture(t);
  env.MULTICLAUDE_WALLET_ROWS = 'on';
  const facts = { at: Date.now(), claude: { fiveHour: 24, sevenDay: 42 }, codex: { windows: [{ label: 'wk', pct: 15 }] },
    agy: { gemini: { fiveHour: 22, weekly: 46 } }, vibe: { pct: 30, reset: Date.parse('2099-01-03T00:00:00Z') } };
  const display = (width) => {
    writeFileSync(path.join(dir, 'usage.json'), JSON.stringify(facts));
    return run(['--statusline'], JSON.stringify({ terminal_width: width })).replace(/\x1b\[[0-9;]*m/g, '').trim();
  };
  for (const width of [70, 120]) {
    const rows = display(width).split('\n');
    assert.ok(rows.length <= 3 && rows.every((r) => r.length <= width - 6), rows.join('\n'));
    assert.match(rows.join('\n'), /Vibe mo [█░]+ 30% 01-03/);
  }
  facts.vibe = { pct: null, today: { runs: 1, tokens: 10 }, d7: { runs: 4, tokens: 40 } };
  assert.match(display(120), /Vibe \?.*10 tok today.*40 tok 7d/);
  assert.doesNotMatch(display(120), /∞/);
});

test('PreToolUse defaults to advise and follows --steer without changing the wallet snapshot', t => {
  const { set, call, wallet } = fixture(t);
  writeFileSync(wallet, 'wallets\n');
  assert.equal(call('Agent'), 'wallets\n' + advise);
  assert.equal(call('Workflow'), 'wallets\n' + workflow);
  set('enforce');
  for (const tool of ['Agent', 'Task']) {
    assert.equal(call(tool, { model: null }), 'wallets\n' + enforce);
    assert.equal(call(tool, { model: 'opus' }), 'wallets');
  }
  assert.equal(call('Workflow'), 'wallets\n' + workflow);
  assert.equal(call('mcp__multiclaude__dispatch'), 'wallets');
  set('off');
  for (const tool of ['Agent', 'Task', 'Workflow']) assert.equal(call(tool), 'wallets');
  set('advise');
  assert.equal(call('Task', { model: '' }), 'wallets\n' + advise);
  assert.equal(call('Agent', { model: 'haiku' }), 'wallets');
  assert.equal(readFileSync(wallet, 'utf8'), 'wallets\n');
});

test('PreToolUse advice also accompanies cold and stale snapshots', t => {
  const { call, wallet } = fixture(t);
  const cold = call('Agent');
  assert.match(cold, /^\[multiclaude wallets @ /);
  assert.ok(cold.endsWith('\n' + advise));
  writeFileSync(wallet, 'wallets\n');
  const old = new Date(Date.now() - 600_000);
  utimesSync(wallet, old, old);
  assert.equal(call('Agent'), 'wallets [snapshot 10 min old — refreshing]\n' + advise);
});

test('absent or malformed input and SessionStart leave the wallet line alone', t => {
  const { hook, wallet } = fixture(t);
  writeFileSync(wallet, 'wallets\n');
  for (const input of [undefined, 'not JSON', 'null', '{}']) assert.equal(hook(input), 'wallets');
  assert.equal(hook('{"tool_name":"Agent","tool_input":{}}', 'SessionStart'), 'wallets');
});

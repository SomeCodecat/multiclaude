#!/usr/bin/env node
// multiclaude version — plugin version, contract versions, capabilities and file integrity check.
//
//   version.mjs           short plain text
//   version.mjs --json    machine-readable JSON (v: 1)
//   version.mjs --write   write checksums.json for the current plugin version
import { formatVersion, pluginInfo, writeManifest } from './lib/version.mjs';

const args = process.argv.slice(2);
let json = false, write = false;
for (const a of args) {
  if (a === '--json') json = true;
  else if (a === '--write') write = true;
  else {
    process.stderr.write(`version: unknown argument ${a}\nusage: version.mjs [--json] [--write]\n`);
    process.exit(2);
  }
}

if (write) {
  const res = writeManifest();
  if (json) process.stdout.write(JSON.stringify({ version: res.version, count: res.count, path: res.path }) + '\n');
  else process.stdout.write(`wrote checksums.json (${res.version}, ${res.count} files)\n`);
  process.exit(0);
}

const info = pluginInfo();
process.stdout.write((json ? JSON.stringify(info) : formatVersion(info)) + '\n');

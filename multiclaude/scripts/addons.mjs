#!/usr/bin/env node
// addons.mjs start [--shadows]   the module at session start: the first-start check, then what is on, as JSON
// addons.mjs pi [on|off]         switch the pi add-on, or say whether it is on
import { migratePi, piOn, setPi } from './lib/addons.mjs';

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'start') {
  const pi = migratePi(process.env, { shadowsOn: process.argv.includes('--shadows') });
  console.log(JSON.stringify({ pi: piOn(), switchedOn: pi === 'switched-on' }));
} else if (cmd === 'pi' && (!arg || arg === 'on' || arg === 'off')) {
  if (arg) setPi(arg === 'on');
  console.log(`pi and shadow runs: ${piOn() ? 'on' : 'off'}`);
} else {
  console.error('usage: addons.mjs start [--shadows] | pi [on|off]');
  process.exit(2);
}

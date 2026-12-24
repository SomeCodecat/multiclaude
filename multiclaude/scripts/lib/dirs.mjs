// Where multiclaude keeps its files. One place, so a script and a test agree on every platform.
//   cache   figures, job files, logs: can be deleted any time
//   config  what the person set: flags, pi.json, prices.json
//   data    what must survive: accounts, shadow records, the status-line launcher
import path from 'node:path';
import os from 'node:os';

const home = (env) => env.HOME && process.platform !== 'win32' ? env.HOME : os.homedir();
const base = (env, xdg, unix) => (process.platform === 'win32'
  ? env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  : env[xdg] || path.join(home(env), ...unix));
export const cacheDir = (env = process.env) => path.join(env.XDG_CACHE_HOME || path.join(home(env), '.cache'), 'multiclaude');
export const configDir = (env = process.env) => path.join(base(env, 'XDG_CONFIG_HOME', ['.config']), 'multiclaude');
export const dataDir = (env = process.env) => path.join(base(env, 'XDG_DATA_HOME', ['.local', 'share']), 'multiclaude');

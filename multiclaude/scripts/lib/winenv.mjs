// Windows USER environment variables (HKCU\Environment) through PowerShell: the WSLENV step of setup.
// The value travels in a single-quoted PowerShell string ('' escapes '); null = unreadable.
import { run } from './mc.mjs';

const psq = (v) => `'${String(v).replace(/'/g, "''")}'`;
export function winUserEnv(name) {
  const r = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `[Environment]::GetEnvironmentVariable(${psq(name)}, 'User')`], { timeout: 20000 });
  return r.ok ? r.stdout.trim() : null;
}
export function setWinUserEnv(name, value) {
  return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `[Environment]::SetEnvironmentVariable(${psq(name)}, ${psq(value)}, 'User')`], { timeout: 30000 }).ok;
}

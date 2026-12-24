// How numbers read, everywhere: one format each for money, tokens, percent, time and periods.

/** `$0.0042`, `$0.42`, `$125`; `≈` in front when it is a list price, not a bill. */
export function usd(n, { approx = false } = {}) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '–';
  return `${approx ? '≈' : ''}$${n > 0 && n < 0.01 ? n.toFixed(4) : n >= 100 ? n.toFixed(0) : n.toFixed(2)}`;
}
/** `950`, `1.2k`, `3.4M`, `1.20B` */
export function tokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '–';
  return n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n));
}
/** A percentage as given (0–100): `9.5%` below ten when it is not whole, else `63%`; `–` when unknown. */
export function percent(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '–';
  return (n > 0 && n < 9.95 && !Number.isInteger(n) ? n.toFixed(1) : String(Math.round(n))) + '%';
}
/** `45s`, `12m`, `2h05m`, `3d04h` */
export function duration(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '–';
  const s = Math.max(0, Math.floor(sec)), two = (n) => String(n).padStart(2, '0');
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m`
    : s < 86400 ? `${Math.floor(s / 3600)}h${two(Math.floor((s % 3600) / 60))}m`
      : `${Math.floor(s / 86400)}d${two(Math.floor((s % 86400) / 3600))}h`;
}
/** The one period syntax: `today`, `all`, `<n>h`, `<n>d`. `ms` = how far back (null = everything);
 *  `today` starts at local midnight. null when it is none of these. */
export function parsePeriod(s, now = Date.now()) {
  const key = String(s ?? '7d').toLowerCase();
  if (key === 'all') return { key, ms: null, sinceMs: 0 };
  if (key === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return { key, ms: now - d.getTime(), sinceMs: d.getTime() }; }
  const m = /^([1-9]\d{0,4})([hd])$/.exec(key);
  if (!m) return null;
  const ms = +m[1] * (m[2] === 'h' ? 3600_000 : 86400_000);
  return { key, ms, sinceMs: now - ms };
}
export const PERIOD_HELP = 'today, 24h, 7d, 30d, all (or any <n>h / <n>d)';
export function median(list) {
  const l = list.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  return l.length ? (l.length % 2 ? l[(l.length - 1) / 2] : (l[l.length / 2 - 1] + l[l.length / 2]) / 2) : null;
}
/** Fixed width, cut with `…` when too long. */
export const pad = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t.padEnd(n); };
export const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t; };
/** `12-24 18:05`, local time */
export const stampShort = (ts) => { const d = new Date(ts), z = (n) => String(n).padStart(2, '0'); return `${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
/** ` until 2026-12-26 05:07 UTC`, or nothing */
export const untilUtc = (t) => (t ? ` until ${new Date(t).toISOString().replace('T', ' ').slice(0, 16)} UTC` : '');

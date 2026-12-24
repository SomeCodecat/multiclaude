// Credentials out of anything that is written to disk or handed on: shadow records, ratings, the herdr inbox.
// Anything that looks like a credential is replaced: tool output can carry env dumps, key files, tokens on
// command lines.
const SCRUB = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[redacted private key]'],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, '[redacted key]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, '[redacted token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted token]'],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, '[redacted token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted token]'],
  [/\bA[KS]IA[0-9A-Z]{16}\b/g, '[redacted key id]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted jwt]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 [redacted]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):[^\s/@]+@/gi, '$1:[redacted]@'],
  // a token alone as the userinfo (https://<token>@host); a short name (ssh://git@host) stays
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]{16,}@/gi, '$1[redacted]@'],
  // NAME=value / "name": "value" where the name says secret. A quoted value always goes; an unquoted
  // one stays when it is plainly code and no secret: a call or an index, a number, a keyword, an env lookup
  // or a field of a well-known object (`const tokens = count(input)`, `max_tokens: 400000`,
  // `apiKey = process.env.API_KEY`, `token = this.token`). When in doubt it goes: a record that lost a
  // harmless string is the cheaper mistake.
  [/((?:^|[^A-Za-z0-9])["']?[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|passphrase|api[_-]?key|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_.-]*["']?\s*[=:]\s*)("[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"',;]{6,})/gi,
    (m, name, value) => (/^["']/.test(value) || !CODE_VALUE.test(value) ? `${name}[redacted]` : m)],
];
const CODE_VALUE = /[()[\]{}]|^\d+(?:\.\d+)?$|^(?:true|false|null|none|undefined)$|^(?:process\.env|os\.environ|import\.meta\.env|env)\.|^(?:this|self|config|cfg|conf|options|opts|settings|args|params|props|ctx|req|request|state)(?:\.[A-Za-z_$][\w$]*)+$/i;
export function scrub(s) {
  if (typeof s !== 'string' || !s) return s;
  let out = s;
  for (const [re, to] of SCRUB) out = out.replace(re, to);
  return out;
}
const cap = (s, n) => (s.length > n ? `${s.slice(0, n)}\n… [${s.length - n} more characters cut]` : s);
/** Scrubbed text, at most `n` characters. */
export const clean = (s, n) => (s == null ? null : cap(scrub(String(s)), n));

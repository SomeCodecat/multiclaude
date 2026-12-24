
// ── /multiclaude:help: one pane with every command, pane hotkey and model tool ──
// The same data prints as text where the pane cannot be placed (and is the
// skills/help/SKILL.md fallback's content; keep both in step).
export const HELP = 'multiclaude-help'
/** `pi`: shown only with the pi add-on on. */
export type HelpRow = { name: string, args?: string, what: string, pi?: true }
export const HELP_COMMANDS: HelpRow[] = [
  { name: '/multiclaude:orchestrate', args: '[task]', what: 'Route work to Codex / AGY / Vibe first. Without a task, show a status card and turn on delegation for this chat from your next message, with no model turn spent.' },
  { name: '/multiclaude:setup', args: '[companions | apply [--dry-run | --companions | --preferences | --full | --no-statusline | --ccstatusline]]', what: 'Check the environment (read-only), or add what is missing: plugin wiring and the status line. Add-only, with a backup. "companions" opens a pane to install / remove the optional companions.' },
  { name: '/multiclaude:probe', args: '[--smoke]', what: 'Available delegates, bands and Vibe tiers with their model ids.' },
  { name: '/multiclaude:quota', what: 'Used % and resets per wallet: Codex, Claude (each account), AGY pools, Vibe monthly.' },
  { name: '/multiclaude:usage', args: '[today | 7d | 30d | all]', what: 'Tokens and ≈ API $ per wallet, account and model.' },
  { name: '/multiclaude:failures', args: '[N] [--since 7d] | review', what: 'Failed delegate runs and what to change; review asks AGY to propose prompt fixes.' },
  { name: '/multiclaude:scorecard', args: '[7d | 30d | all] [--delegate name]', what: 'How each delegate × model does: runner outcomes, the orchestrator\'s grades, bake-offs and an informational verdict per Vibe model.' },
  { pi: true, name: '/multiclaude:shadow', args: '[7d | 30d | all] | on | off | parallel [N] | slots [N] | pair <id> | rate <id> <grade> [--cause c] [--kind k] | auto [on | off | --force] | judge [on | off] | rules | review [N]', what: 'Shadow runs: with it on, every Codex / AGY job (dispatch tool, Bash runner, forwarder) and every Claude subagent also runs once on pi, for the record only. Shows how pi did per rules version beside the real agents, with every rating and where pi fell short (cause, task kind); rate records yours; auto shows whether the automatic review (AGY, while shadows are on) is due, auto on|off switches it; judge on|off the judge that extends or stops a shadow at its time limit; review asks AGY for verdicts and changes to the pi working rules.' },
  { name: '/multiclaude:accounts', args: 'list | add | switch [id] | auto --once | config …', what: 'Several Claude logins pooled as one wallet: add, switch, auto-switch (off by default; it balances the accounts\' weekly usage and leaves an account at its 5h or weekly line).' },
  { name: '/delegates', args: '[settings]', what: 'Pane: live Codex / AGY / Vibe jobs and Claude subagents.' },
  { name: '/wallets', what: 'Pane: usage bars per wallet and account, Vibe monthly, token usage and ≈ API spend.' },
  { name: '/multiclaude:help', what: 'This help.' },
]
export const HELP_KEYS: HelpRow[] = [
  { name: 'Delegates', what: '1–9 open a job · b back · x cancel · e +5 min · s settings (… 7 wallet rows in the status line on/off · 0 subagent steering) · t scorecard (p period) · c clear finished · h help' },
  { name: 'Wallets', what: 'r refresh · 1–9 switch Claude account · p period · i in / out split · h help' },
  { name: 'Setup', what: '1–6 install / remove a companion (superpowers, claude-mem, codex and agy plugins, ccstatusline; herdr: herdr-mascots) · r refresh · h help' },
  { name: 'Help', what: 'd Delegates · w Wallets' },
  { name: 'focus', what: 'ctrl+x tab moves focus into a pane; its hotkeys work while it has focus' },
]
export const HELP_TOOLS: HelpRow[] = [
  { name: 'dispatch', what: 'start a Codex / AGY / Vibe job (non-blocking); the answer wakes the chat' },
  { name: 'dispatch_status', what: 'progress, live transcript, the full answer' },
  { name: 'dispatch_cancel · dispatch_extend', what: 'stop a job (also a runner job started from Bash) · add time (the runner extends a still-working run twice by itself; offered at 80 % after that, or at once for a quiet run; again after each extension)' },
  { name: 'dispatch_grade', what: 'the orchestrator\'s verdict on a finished job after its gates: pass · rework · fail, with the cause of a rework / fail and the task kind (for now required for Vibe, excluding infrastructure failures)' },
]
export const HELP_NOTES: HelpRow[] = [
  { name: 'subagent steering', what: 'Setting 0 cycles off → advise → enforce. Advise (default) suggests cheaper models for Agent, Task and Workflow. Enforce also chooses a model when a Fable, Mythos or Opus chat leaves it out. Explore, Plan and mythos-review get Haiku, other agents get Sonnet. Explicit choices and mc-* forwarders stay unchanged. Job details show each change.' },
  { name: 'status line', what: 'Model | Ctx | git branch | (+ins,-del), then the wallets as usage bars stretched to the width: Claude 5h / wk (+ account pool) and Codex on one row, the Antigravity pools below (separate rows when narrow), Vibe mo where it fits. Every % is USED, green → yellow (60) → red (85); 5h windows count down, weekly ones show weekday + hour. Installed by /multiclaude:setup apply; apply --ccstatusline puts ccstatusline\'s configurable session line on top. Inside herdr the wallet rows hide themselves (MULTICLAUDE_WALLET_ROWS=on shows them).' },
  { name: 'herdr', what: 'Inside herdr (HC_TERMINAL_SOCKET names a herdr socket) multiclaude steps aside: herdr\'s panels show the jobs and wallets, so no pane opens by itself (/delegates, /wallets still open one) and the status line has no wallet rows. MULTICLAUDE_HERDR=0|1 forces it off / on. The herdr-mascots companion (Setup pane, herdr section) publishes what the chat, each subagent and each delegate job is doing as the herdr-core document mc-activity-<terminal>; a herdr-app mod draws a mascot per agent (docs/herdr-mascots.md). Inside herdr every chat also publishes its inbox card, mc-inbox-<terminal>: the last prompt, what the last turn answered and what it waits on from you (a question, a permission, a plan) — on by default, it draws nothing here; MULTICLAUDE_INBOX=0 turns it off (docs/herdr-inbox.md). Claude Code in WSL under a Windows herdr only knows it is inside herdr when WSLENV forwards HC_TERMINAL_SOCKET/u:HC_TERMINAL_ID/u:HC_SCOPE/u: /multiclaude:setup flags it, setup apply on Windows adds them to the user WSLENV (restart herdr). In WSL, herdr-mascots and the inbox reach herdr through hc.exe (WSL interop).' },
  { name: 'bands', what: 'codex mech · std · hard · max — agy opus · sonnet · gem-top · gem-alt · gem-hi · gem-med · gem-lo — vibe one tier per model (ids: /multiclaude:probe)' },
  { name: 'Vibe', what: 'Mistral Vibe shares one monthly wallet. Pick a tier or id from the probe. Default covers second implementations and ordinary work when Codex / AGY are tight. Everyday handles mechanical work, the smallest first-party tier handles bulk summaries. Use other families for second opinions, bake-offs or explicit requests. Credit family and publisher. Keep hard tasks, security and architecture elsewhere. Edits are unsandboxed, use worktree: true. Grade each result per model for now.' },
  { pi: true, name: 'pi (trial)', what: 'Optional trial delegate: the pi harness on a self-hosted model, listed by the probe when pi is installed. No quota: the wallets show ∞ and its spend. Bands lo · med · hi. Small coding tasks only. The runner stops a looping run (same call 3×, same reply twice, 4 tool errors in a row, step / token cap → LOOP), a checkpoint every 8 tool steps wakes the chat to judge it, and every result is gated and graded (dispatch_grade). /multiclaude:scorecard gives the verdict after 5 graded runs: VIABLE · MARGINAL · NOT VIABLE.' },
  { pi: true, name: 'shadows', what: 'Off by default (setting 8 or /multiclaude:shadow on). A shadow is a pi run of a task another agent is doing for real: 1–8 at once per chat (default 1; /multiclaude:shadow parallel N), max(12, 6 × parallel) waiting, a shell in a sandbox (bubblewrap on Linux, or your own sandbox command from pi.json) or, as the weaker fallback, behind the guard (no OS sandbox: logins, pushes, deploys and writes outside the worktree refused), the medium pi band (every 5th on high), works only in a throwaway worktree made from a snapshot of the real agent\'s tree (in bubblewrap at the real path, the live checkout hidden), a judge (AGY, else Haiku) at its time limit that extends it up to 40 min or stops it, never a wake, never a grade, not on the scorecard. Both ends are recorded on this machine only (~/.local/share/multiclaude/shadow/records.jsonl, secrets scrubbed; settings 8 and 9 of the Delegates pane): prompt, answer, patch, and for pi every step with its timing and the version of the working rules it got. Your own rules go in ~/.config/multiclaude/pi-rules.md (one "- rule" per line; every pi run gets them). Each shadow is a paid pi run.' },
  { pi: true, name: 'ratings', what: 'Every judgement of a pi run is kept beside those records (ratings.jsonl): each dispatch_grade, each verdict of a /multiclaude:shadow review or of the automatic review (one AGY job when 6 unrated pairs wait, at most hourly, while shadows are on), each /multiclaude:shadow rate <id> <pass|rework|fail>. A rating carries a cause (loop · misread · knowledge · broke · unfinished · false-claim · gave-up · tooling · infra · env — infra and env are not the model and count for nobody; none for a pass) and a task kind, so the summary shows where pi falls short. pi runs of their own are recorded like shadows, so a rating keeps the run it judged. Only dispatch_grade counts on the scorecard.' },
  { name: 'cost', what: 'Every finished job has a dollar figure on its proof line and in the Delegates pane: cost=$… is what the provider billed, cost≈$… the run\'s tokens at API list price — a comparison figure, never a bill. A Claude subagent row gets ≈$… from its transcript the same way, and the pane sums the rows it lists. No price known for the model: no figure. MULTICLAUDE_PRICES=off keeps the price table off the network.' },
  { name: 'files', what: '~/.cache/multiclaude (jobs 14 days, failures.jsonl, runs.jsonl + grades.jsonl for the scorecard, tracker.json) · ~/.local/share/multiclaude (accounts, status-line launcher, ratings.jsonl) · ~/.config/multiclaude (prices.json overrides)' },
]
export const helpSections = (pi: boolean): [string, HelpRow[]][] => ([['Commands', HELP_COMMANDS], ['Pane hotkeys', HELP_KEYS], ['Tools the model calls', HELP_TOOLS], ['Good to know', HELP_NOTES]] as [string, HelpRow[]][]).map(([title, rows]) => [title, rows.filter(r => pi || !r.pi)])
export function helpText(pi: boolean): string {
  const out = ['[multiclaude help]', '']
  for (const [title, rows] of helpSections(pi)) {
    out.push(`▌ ${title}`)
    for (const r of rows) out.push(`  ${r.name}${r.args ? ' ' + r.args : ''}`, `      ${r.what}`)
    out.push('')
  }
  return out.join('\n').trimEnd()
}

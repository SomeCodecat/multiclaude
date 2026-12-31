// What multiclaude has: its commands, the window's tabs and keys, the tools the model calls, and the
// notes worth knowing. One source for the Help tab, its text print and scripts/show.mjs. No Node here:
// the hooks module imports it. `pi: true` = shown only with the pi add-on on.
const COMMANDS = [
  { name: '/multiclaude', args: '[tab]', what: 'This window. A tab name opens it there: models, jobs, wallets, usage, results, settings, setup, help.' },
  { name: '/multiclaude:orchestrate', args: '[task]', what: 'On by default for larger tasks; o on the Models tab switches it off for a project. Hand work to Codex, AGY and Vibe first. Without a task: on for this chat from your next message.' },
  { name: '/multiclaude:setup', what: 'The Setup tab. In words ("fix my setup") Claude does it with you.' },
  { name: '/multiclaude accounts', args: 'add | switch [id] | config …', what: 'Several Claude logins used as one wallet. Adding a login needs the terminal once.' },
  { pi: true, name: '/multiclaude shadow', args: 'on | off | parallel N | pair <id> | rate <id> <grade> | auto … | judge … | slots N | review', what: 'Shadow runs from the command line; the Shadows tab has the same.' },
];
const KEYS = [
  { name: '[ ]', what: 'the tab before, the tab after' },
  { name: '1 – 9, 0', what: 'open or change that row' },
  { name: 'b', what: 'back to the list' },
  { name: 'last line', what: 'the letters that work on this tab; a letter means the same on every tab' },
  { name: 'ctrl+x tab', what: 'gives the window the keyboard when it does not have it; Escape gives it back' },
];
const TOOLS = [
  { name: 'dispatch', what: 'starts a job on Codex, AGY or Vibe and returns at once; the answer wakes the chat' },
  { name: 'dispatch_status', what: 'progress, live transcript, the full answer' },
  { name: 'dispatch_cancel, dispatch_extend', what: 'stop a job, give it more time' },
  { name: 'dispatch_grade', what: 'Claude\'s verdict after checking a result: pass, rework or fail. The Results tab adds them up' },
];
const NOTES = [
  { name: 'costs', what: '$ is what a provider billed. ≈ $ is the API list price of the same tokens, to compare with, never a bill.' },
  { name: 'wallets', what: 'Every % is used, not left. A provider that is full gets no jobs until its window is back.' },
  { name: 'status line', what: 'Model, context, branch and changes, then the wallets as bars. Settings, 7 switches the wallet rows off.' },
  { name: 'who does what', what: 'The Models tab: for each kind of work the models with their rating, your own grades and who takes the next job. Claude names the kind of work, the plugin picks the model; a provider that refuses hands the job to the next.' },
  { name: 'subagent steering', what: 'Settings, 0: off, advise (a cost hint) or enforce (a cheaper model when a top-tier chat names none).' },
  { pi: true, name: 'pi', what: 'An add-on on trial: small coding tasks on a model of your own. Claude checks on a pi job every 8 steps and grades each result.' },
  { pi: true, name: 'shadow runs', what: 'pi does the task another agent is doing, for the record only. Records and ratings stay in ~/.local/share/multiclaude/shadow, secrets removed.' },
  { name: 'herdr', what: 'Inside herdr nothing opens by itself and the wallet rows stay hidden: herdr shows both. It gets what each agent does, the chat\'s inbox and the wallets to draw. Settings, 1 and 2 switch the first two off. /multiclaude:setup addons add herdr puts a window for chats, jobs and limits into the herdr app.' },
  { name: 'files', what: '~/.cache/multiclaude (jobs for 30 days, transcripts for 14, logs, figures) · ~/.local/share/multiclaude (accounts, ratings) · ~/.config/multiclaude (your own prices and settings)' },
];
/** @returns {{ title: string, rows: { name: string, args?: string, what: string, pi?: boolean }[] }[]} */
export const helpSections = ({ pi = false } = {}) =>
  [{ title: 'Commands', rows: COMMANDS }, { title: 'Keys', rows: KEYS }, { title: 'Tools Claude calls', rows: TOOLS }, { title: 'Good to know', rows: NOTES }]
    .map((s) => ({ ...s, rows: s.rows.filter((r) => pi || !('pi' in r)) }));

export function helpText({ pi = false } = {}) {
  const out = [];
  for (const { title, rows } of helpSections({ pi })) {
    out.push(title);
    for (const r of rows) out.push(`  ${r.name}${r.args ? ' ' + r.args : ''}`, `      ${r.what}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}

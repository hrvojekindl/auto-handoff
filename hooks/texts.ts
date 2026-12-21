/**
 * What the plugin says: to Claude (wrap-up, reminder, resume, compaction
 * instructions) and to the person (notices), and where a handoff is written.
 */

/** The handoff file's sections, in order; each is a `## ` heading. */
export const SECTIONS = [
  'Goal',
  'Status',
  'Next step',
  'Remaining plan / todos',
  'Decisions and why',
  'Files',
  'Verification state',
  'Gotchas',
  'Waiting on the user?',
  'Pointers',
] as const

const GUIDE: Record<(typeof SECTIONS)[number], string> = {
  'Goal':
    "The user's original request, quoted verbatim where you can, and every standing instruction they gave, verbatim (for example \"go full auto\", constraints, preferences, things they said not to do).",
  'Status': 'What is done and working, concretely.',
  'Next step': 'The exact next action, specific enough to start on without rereading anything else.',
  'Remaining plan / todos': 'Everything left after the next step, in order, including your current todo list items and their status.',
  'Decisions and why':
    'Decisions made in this session and the reason for each, including approaches considered and rejected, and calls the user made.',
  'Files': 'Files created or changed, and the key files to read first, with one line each on why.',
  'Verification state':
    'The build/test/lint commands that matter and their last results; what is verified and what is not.',
  'Gotchas': 'What was tried and failed, traps, surprising behaviour, anything a fresh session would otherwise rediscover.',
  'Waiting on the user?':
    'Yes or no. If yes: exactly what question or decision is pending. Also list background processes still running (command, purpose, how to check on them) and directories added with /add-dir.',
  'Pointers': 'Plan/spec/design files, the git branch, issue links, earlier handoff files.',
}

function template(): string {
  return SECTIONS.map(s => `## ${s}\n<${GUIDE[s]}>`).join('\n\n')
}

export function wrapUpText(args: { path: string; percent?: number; reason: 'threshold' | 'manual' }): string {
  const why =
    args.reason === 'manual'
      ? 'The user ran /handoff now: hand this session off to a fresh one now.'
      : `The context window is at ${args.percent}%. To keep the quality of your work, this session is being handed off to a fresh one automatically.`

  return [
    `[auto-handoff] ${why}`,
    '',
    'Do not ask the user anything about this; it is automatic and they may be away.',
    '',
    '1. Finish the step you are on, then start no new step. Leave nothing half-done: complete or revert any partial edit, and let running subagents report back before you write the handoff. Leave background processes (dev servers, watchers, long jobs) running.',
    `2. Write the handoff to this exact path (create the file; the folder exists or will be created): ${args.path}`,
    '   Write it for a fresh Claude that has none of this conversation: it will read only this file and the repository. Be specific: names, paths, commands, numbers. Keep the user\'s own words verbatim where they matter.',
    '   Use these sections:',
    '',
    template(),
    '',
    '3. Then end your turn with one line saying the handoff is written. The session will then be cleared and resumed from the file automatically.',
  ].join('\n')
}

export function reminderText(path: string): string {
  return [
    '[auto-handoff] The handoff file was not written.',
    `Write it now to ${path}, with the sections listed in the earlier [auto-handoff] message, then end your turn with one line saying it is written.`,
    'Do not start any other work and do not ask the user.',
  ].join('\n')
}

/**
 * Beside a prompt that is not the person's (a background task's notification,
 * say) arriving once the handoff is written: its turn runs, then the clear.
 */
export function clearingText(path: string): string {
  return [
    `[auto-handoff] The handoff is already written to ${path}, and this session is cleared and resumed from it as soon as this turn ends.`,
    'Start no new work. If this message changes something the handoff says (a result, a finished task, a new problem), update the handoff file to match; then end your turn with one line.',
  ].join('\n')
}

export function resumeText(path: string): string {
  return [
    '[auto-handoff] This is a fresh session continuing earlier work after an automatic context handoff.',
    '',
    `1. Read ${path} in full before anything else.`,
    '2. Check that the state it describes still holds (for example `git status`, the files it lists, the tests it names). Restart background processes it lists if they are needed and no longer running; re-add directories it lists with /add-dir.',
    '3. Continue from "Next step", following the Goal section\'s standing instructions exactly as the earlier session did. If it was working autonomously, keep going, making decisions with your best judgement, until the task is complete.',
    '4. If the "Waiting on the user?" section says yes, do not continue: summarise where things stand in a few lines and ask that question.',
  ].join('\n')
}

export function continueText(path?: string): string {
  return [
    '[auto-handoff] The automatic handoff was called off, so carry on in this session: it is compacted automatically if it fills up.',
    ...(path === undefined ? [] : [`Anything you already wrote for the handoff is at ${path}.`]),
    "Continue your task from where you stopped, following the user's standing instructions exactly as before. Do not write another handoff.",
    'If the task is complete, or you are waiting on the user, say so in one line and stop.',
  ].join('\n')
}

export const COMPACT_INSTRUCTIONS = [
  'Write the summary as a handoff for a fresh session that will see nothing else.',
  "Keep the user's original goal and every standing instruction verbatim (for example \"go full auto\").",
  'Keep the decisions made and why, what is done, the exact next step, the remaining todos, the files changed, the last build/test results, and the traps already found.',
].join(' ')

export function handoffPathOf(root: string, now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${root.replace(/\/+$/, '')}/.claude/handoffs/${stamp}.md`
}

export function notice(text: string): string {
  return `auto-handoff: ${text}`
}

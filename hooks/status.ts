/**
 * The mark at the end of the person's status line: whether the plugin is
 * active and what it is doing, at a glance. No mark at all means the plugin
 * is not loaded, or is turned off.
 */

const DIM = '\x1b[2m'
const YELLOW = '\x1b[33m'
const RED = '\x1b[31m'
const RESET = '\x1b[0m'

/** Between the line and the mark: a bar, as status lines commonly separate their parts. */
const SEPARATOR = ' │ '

const WATCHING = `${DIM}⇄ handoff${RESET}`

/** The phases that say something other than "watching". */
const MARKS: Record<string, string> = {
  wrapping: `${YELLOW}⇄ wrapping up${RESET}`,
  reminded: `${YELLOW}⇄ wrapping up${RESET}`,
  clearing: `${YELLOW}⇄ clearing${RESET}`,
  stood_down: `${RED}⇄ handoff off${RESET}`,
}

/**
 * The mark for a phase of the machine (machine.ts): dim while watching
 * (`armed`, `paused`, `resumed`, none saved yet), yellow while a handoff is
 * under way, red once the plugin has stood down for the session.
 *
 * @param phase the saved phase; anything unknown counts as watching
 * @returns the label, with its colour, for the status line
 */
export function markOf(phase: string | undefined): string {
  return (phase !== undefined && Object.hasOwn(MARKS, phase) ? MARKS[phase] : undefined) ?? WATCHING
}

/** The room the status line has, as the engine hands it (StatusLine props). */
export type Room = { columns: number; maxRows: number }

/** SGR styles and OSC 8 links: drawn, but take no columns. */
const ESCAPES = /\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g

/** Columns a line takes: one per character once escapes are dropped (wide characters undercount). */
function widthOf(line: string): number {
  return [...line.replace(ESCAPES, '')].length
}

/**
 * The status line with the mark added: at the end of its last line where it
 * fits, else on a row of its own where one is spare, else at the end anyway.
 *
 * The engine cuts a rewritten line at `maxRows` (one passed on unchanged is
 * not cut), so a line with no row to spare is left as the command printed it.
 *
 * @param text what the person's status line command printed; null before
 *   its first output, with no command, or where managed settings draw it
 * @param mark from markOf
 * @param room the row's columns and the rows the line may take
 * @returns the text to draw (trailing newlines dropped, so the mark never sits
 *   on an empty row), or undefined to leave the line as it is
 */
export function withMark(text: string | null, mark: string, room: Room): string | undefined {
  const line = (text ?? '').replace(/\n+$/, '')
  if (line === '') return room.maxRows >= 1 ? mark : undefined
  const lines = line.split('\n')
  if (lines.length > room.maxRows) return undefined
  const appended = `${line}${SEPARATOR}${mark}`
  const isFitting = widthOf(lines.at(-1) ?? '') + widthOf(SEPARATOR) + widthOf(mark) <= room.columns
  if (isFitting || lines.length + 1 > room.maxRows) return appended
  return `${line}\n${mark}`
}

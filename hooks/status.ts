/**
 * The mark at the end of the person's status line: how full the context is,
 * whether the plugin is active and what it is doing, at a glance. Turned off,
 * it stays, dim, and says so; no mark at all means the plugin is not loaded.
 */

const DIM = '\x1b[2m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const ORANGE = '\x1b[38;5;208m'
const RED = '\x1b[31m'
const RESET = '\x1b[0m'

/** Between the line and the mark: a bar, as status lines commonly separate theirs. The mark's own parts, all the plugin's, are joined by a space. */
const SEPARATOR = ' │ '

/** The fill bar's segments: one per ten points. */
const SEGMENTS = 10

/**
 * The context fill as a bar of ten segments and its percentage, coloured by
 * how near the handoff threshold it is: green, yellow from 50%, orange from
 * 10 points short of the threshold, red from the threshold on; dim, with no
 * colour, while the plugin is off.
 *
 * @param percent the fill, as `/context` shows it; drawn within 0..100
 * @param threshold the threshold in force
 * @param isDim the plugin is off: no threshold colours
 */
export function barOf(percent: number, threshold: number, isDim = false): string {
  const used = Math.max(0, Math.min(100, Math.round(percent)))
  const filled = Math.floor(used / (100 / SEGMENTS))
  const bar = `${'█'.repeat(filled)}${'░'.repeat(SEGMENTS - filled)}`
  const colour = isDim ? DIM : used >= threshold ? RED : used >= threshold - 10 ? ORANGE : used >= 50 ? YELLOW : GREEN
  return `${colour}${bar} ${used}%${RESET}`
}

const WATCHING = `${DIM}⇄ handoff${RESET}`

/** The mark while the plugin is off for the session and no handoff is under way. */
export const OFF_MARK = `${DIM}⇄ off${RESET}`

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

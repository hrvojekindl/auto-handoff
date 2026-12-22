/**
 * `/handoff` and what follows it: say where the plugin stands and how to use
 * it, hand off now, turn the plugin off or on for this session, or set or read
 * this session's threshold. What it asks for and what it answers, apart from
 * the engine; register.ts carries it out.
 */

import { isUnderWay, type Phase } from './machine'
import { MAX_THRESHOLD, MIN_THRESHOLD, MIN_TOKENS, clampThreshold, fillName, nameOf, nameWhileOff, percentAt, readThreshold } from './threshold'

/** What `/handoff <args>` asks for. An order for the threshold without one asks what it is. */
export type Order =
  | { kind: 'help' }
  | { kind: 'now' }
  | { kind: 'off' }
  | { kind: 'on' }
  | { kind: 'threshold'; threshold?: number; isClamped?: true }
  | { kind: 'unknown'; args: string }

/**
 * Reads what was typed after `/handoff`: nothing or `help` (how to use it),
 * `now`, `off`, `on`, `threshold`, `threshold <n>` or a bare `<n>`, a
 * percentage or tokens (threshold.ts).
 */
export function orderOf(args: string): Order {
  const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const [first, ...rest] = words
  if (first === undefined) return { kind: 'help' }
  if (rest.length === 0 && (first === 'help' || first === 'now' || first === 'off' || first === 'on')) return { kind: first }
  if (first === 'threshold' && rest.length === 0) return { kind: 'threshold' }
  const read = readThreshold((first === 'threshold' ? rest : words).join(' '))
  return read === undefined ? { kind: 'unknown', args: args.trim() } : { kind: 'threshold', ...read }
}

/**
 * What `/handoff` changed for this session, over the person's settings (the
 * plugin's `enabled` and `threshold`); a value left out follows the setting.
 */
export type Overrides = { isOff?: boolean; threshold?: number }

/** Overrides as kept in `$.state` or a pending record: only well-formed values. */
export function overridesOf(value: unknown): Overrides | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v = value as Record<string, unknown>
  return {
    ...(typeof v.isOff === 'boolean' ? { isOff: v.isOff } : {}),
    ...(typeof v.threshold === 'number' && Number.isFinite(v.threshold) ? { threshold: clampThreshold(v.threshold) } : {}),
  }
}

/** Where the plugin stands for this session, as an answer tells it. */
export type Standing = {
  isOff: boolean
  /** A percentage or tokens (threshold.ts). */
  threshold: number
  /** The threshold was set with `/handoff`, not taken from the settings. */
  isOwnThreshold: boolean
  /** The context fill now; undefined when it could not be read. */
  percent?: number
  /** The context's tokens now; undefined when not measured. */
  tokens?: number
  /** For a threshold in tokens: the window in force; while off, the one it would get. */
  window?: number
}

const ON_AGAIN = '`/handoff on` turns it back on.'

/** The threshold as an answer names it. */
function thresholdName(s: Standing): string {
  return (s.isOff ? nameWhileOff(s.threshold, s.window)?.name : undefined) ?? nameOf(s.threshold, s.window)
}

/** The fill now as the status line shows it, led by its tokens beside a threshold in tokens: `45%`, `286k, 50%`. */
function fillOf(s: Standing & { percent: number }): string {
  const tokens = s.tokens === undefined ? undefined : fillName(s.threshold, s.tokens)
  return tokens === undefined ? `${s.percent}%` : `${tokens}, ${s.percent}%`
}

function isMeasured(s: Standing): s is Standing & { percent: number } {
  return s.percent !== undefined
}

function nowOf(s: Standing): string {
  const whileOff = s.isOff ? nameWhileOff(s.threshold, s.window, s.tokens) : undefined
  if (whileOff !== undefined) return whileOff.now
  if (!isMeasured(s)) return ''
  return ` (now ${fillOf(s)}${s.percent >= percentAt(s.threshold) ? ', past it already' : ''})`
}

function whenOf(s: Standing): string {
  return `hands off when the context reaches ${thresholdName(s)}${nowOf(s)}`
}

export function offAnswer(args: { wasOff: boolean; phase: Phase }): string {
  if (args.phase === 'clearing') return `off for this session; the clear already under way still goes through. ${ON_AGAIN}`
  if (args.phase === 'wrapping' || args.phase === 'reminded') {
    return `off for this session; the handoff under way is called off (Claude may still finish writing its file). ${ON_AGAIN}`
  }
  if (args.wasOff) return `already off for this session. ${ON_AGAIN}`
  return `off for this session: no automatic handoff, and Claude Code compacts as usual. ${ON_AGAIN} \`/handoff now\` still hands off.`
}

export function onAnswer(args: { wasOn: boolean } & Standing): string {
  return `${args.wasOn ? 'already on' : 'on for this session'}: ${whenOf(args)}`
}

export function thresholdAnswer(order: Extract<Order, { kind: 'threshold' }>, s: Standing): string {
  if (order.threshold === undefined) {
    const from = s.isOwnThreshold ? 'set for this session' : 'from your settings'
    if (s.isOff) return `off for this session (\`/handoff on\` turns it on); its threshold is ${thresholdName(s)}${nowOf(s)}, ${from}`
    return `${whenOf(s)}, ${from}`
  }
  const isLowest = s.threshold === MIN_THRESHOLD || s.threshold === MIN_TOKENS
  const bound = !order.isClamped ? '' : isLowest ? ', the lowest it goes' : ', the highest it goes'
  const off = s.isOff ? '. The plugin is off for this session; `/handoff on` turns it on.' : ''
  return `threshold for this session: ${thresholdName(s)}${bound}${nowOf(s)}${off}`
}

/** What each form of `/handoff` does, one markdown list item a line. */
const USAGE = [
  '- `/handoff now` hands off to a fresh session now',
  '- `/handoff off` and `/handoff on` turn automatic handoffs off and on for this session',
  `- \`/handoff threshold 60\` sets this session's threshold, a percentage of the window (${MIN_THRESHOLD} to ${MAX_THRESHOLD})`,
  `- \`/handoff threshold 400k\` sets it in tokens (${MIN_TOKENS / 1_000}k or more), and sizes the auto-compact window for it`,
  '- `/handoff threshold` shows it',
  '',
  'What these set lasts until you quit Claude Code; your saved settings (`/config`) stay as they are.',
].join('\n')

/** Where the plugin stands in this session, as the first line of `/handoff` alone. */
function standingLine(s: Standing & { phase: Phase }): string {
  if (s.phase === 'clearing') return 'a handoff is under way — the session is about to be cleared and resumed'
  if (isUnderWay(s.phase)) return 'a handoff is under way — Claude is finishing the step it is on and writing the handoff file'
  const from = s.isOwnThreshold ? 'set for this session' : 'from your settings'
  if (s.isOff) return `off for this session — its threshold is ${thresholdName(s)}${nowOf(s)}, ${from}`
  if (s.phase === 'stood_down') {
    return `stood down — this session is left to compaction until the context drops below ${thresholdName(s)}${isMeasured(s) ? ` (now ${fillOf(s)})` : ''}`
  }
  return `on — ${whenOf(s)}, ${from}`
}

/** `/handoff` alone: where the plugin stands, then how to use it. */
export function helpAnswer(s: Standing & { phase: Phase }): string {
  return `${standingLine(s)}\n\n${USAGE}`
}

export function unknownAnswer(args: string): string {
  return `\`/handoff ${args}\` is not an option.\n\n${USAGE}`
}

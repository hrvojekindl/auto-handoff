/**
 * `/handoff` and what follows it: say where the plugin stands and how to use
 * it, hand off now, turn the plugin off or on for this session, or set or read
 * this session's threshold. What it asks for and what it answers, apart from
 * the engine; register.ts carries it out.
 */

import { isUnderWay, type Phase } from './machine'

export const MIN_THRESHOLD = 10
export const MAX_THRESHOLD = 94

/** A threshold brought into MIN_THRESHOLD..MAX_THRESHOLD, a whole percent. */
export function clampThreshold(n: number): number {
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Math.round(n)))
}

/** What `/handoff <args>` asks for. A threshold without `percent` asks what it is. */
export type Order =
  | { kind: 'help' }
  | { kind: 'now' }
  | { kind: 'off' }
  | { kind: 'on' }
  | { kind: 'threshold'; percent?: number; isClamped?: true }
  | { kind: 'unknown'; args: string }

const PERCENT = /^(\d{1,3})\s*%?$/

/**
 * Reads what was typed after `/handoff`: nothing or `help` (how to use it),
 * `now`, `off`, `on`, `threshold`, `threshold <n>` or a bare `<n>`.
 */
export function orderOf(args: string): Order {
  const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const [first, ...rest] = words
  if (first === undefined) return { kind: 'help' }
  if (rest.length === 0 && (first === 'help' || first === 'now' || first === 'off' || first === 'on')) return { kind: first }
  if (first === 'threshold' && rest.length === 0) return { kind: 'threshold' }
  const match = PERCENT.exec((first === 'threshold' ? rest : words).join(' '))
  if (match === null) return { kind: 'unknown', args: args.trim() }
  const asked = Number(match[1])
  const percent = clampThreshold(asked)
  return percent === asked ? { kind: 'threshold', percent } : { kind: 'threshold', percent, isClamped: true }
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
  threshold: number
  /** The threshold was set with `/handoff`, not taken from the settings. */
  isOwnThreshold: boolean
  /** The context fill now; undefined when it could not be read. */
  percent?: number
}

const ON_AGAIN = '`/handoff on` turns it back on.'

function nowOf(s: Standing): string {
  if (s.percent === undefined) return ''
  return s.percent >= s.threshold ? ` (now ${s.percent}%, past it already)` : ` (now ${s.percent}%)`
}

function whenOf(s: Standing): string {
  return `hands off when the context reaches ${s.threshold}%${nowOf(s)}`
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
  if (order.percent === undefined) {
    const from = s.isOwnThreshold ? 'set for this session' : 'from your settings'
    if (s.isOff) return `off for this session (\`/handoff on\` turns it on); its threshold is ${s.threshold}%${nowOf(s)}, ${from}`
    return `${whenOf(s)}, ${from}`
  }
  const bound = !order.isClamped ? '' : s.threshold === MIN_THRESHOLD ? ', the lowest it goes' : ', the highest it goes'
  const off = s.isOff ? '. The plugin is off for this session; `/handoff on` turns it on.' : ''
  return `threshold for this session: ${s.threshold}%${bound}${nowOf(s)}${off}`
}

/** What each form of `/handoff` does, one markdown list item a line. */
const USAGE = [
  '- `/handoff now` hands off to a fresh session now',
  '- `/handoff off` and `/handoff on` turn automatic handoffs off and on for this session',
  `- \`/handoff threshold 60\` sets this session's threshold (${MIN_THRESHOLD} to ${MAX_THRESHOLD}); \`/handoff threshold\` shows it`,
  '',
  'What these set lasts until you quit Claude Code; your saved settings (`/config`) stay as they are.',
].join('\n')

/** Where the plugin stands in this session, as the first line of `/handoff` alone. */
function standingLine(s: Standing & { phase: Phase }): string {
  if (s.phase === 'clearing') return 'a handoff is under way — the session is about to be cleared and resumed'
  if (isUnderWay(s.phase)) return 'a handoff is under way — Claude is finishing the step it is on and writing the handoff file'
  const from = s.isOwnThreshold ? 'set for this session' : 'from your settings'
  if (s.isOff) return `off for this session — its threshold is ${s.threshold}%${nowOf(s)}, ${from}`
  if (s.phase === 'stood_down') {
    return `stood down — this session is left to compaction until the context drops below ${s.threshold}%${s.percent === undefined ? '' : ` (now ${s.percent}%)`}`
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

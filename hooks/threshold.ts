/**
 * The handoff threshold: a percentage of the auto-compact window, or a number
 * of tokens. Both are kept as one number, which its size tells apart: a
 * percentage stays under 100, a token count starts at MIN_TOKENS. For tokens
 * the plugin sizes the window (window.ts) so that they sit at TOKENS_PERCENT
 * of it: whatever the threshold, the watch works in percent.
 */

export const MIN_THRESHOLD = 10
export const MAX_THRESHOLD = 94
/** Where a threshold in tokens sits in its window: the default threshold, with its room for the wrap-up. */
export const TOKENS_PERCENT = 70
/**
 * The least token threshold. Claude Code compacts 33k short of the window: in
 * one of less than 110k, that comes before TOKENS_PERCENT of it.
 */
export const MIN_TOKENS = 100_000

const PERCENT = /^(\d{1,3})\s*%?$/
const TOKENS = /^(\d+(?:\.\d+)?)\s*([km])(?:\s*tokens?)?$|^(\d{4,})$/i

function isTokens(threshold: number): boolean {
  return threshold >= 1_000
}

function clampPercent(n: number): number {
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Math.round(n)))
}

function clampTokens(n: number): number {
  return Math.max(MIN_TOKENS, Math.round(n))
}

/** A kept threshold brought into its own range: MIN_THRESHOLD..MAX_THRESHOLD percent, or MIN_TOKENS up. */
export function clampThreshold(n: number): number {
  return isTokens(n) ? clampTokens(n) : clampPercent(n)
}

/** A threshold as it was written, brought into its range; `isClamped` when that moved it. */
export type Reading = { threshold: number; isClamped?: true }

function reading(asked: number, threshold: number): Reading {
  return threshold === asked ? { threshold } : { threshold, isClamped: true }
}

/**
 * Reads a threshold: one to three digits, with or without `%`, are a
 * percentage; `400k`, `0.4m` or four digits and more are tokens. Undefined for
 * anything else.
 */
export function readThreshold(text: string): Reading | undefined {
  const percent = PERCENT.exec(text)
  if (percent !== null) return reading(Number(percent[1]), clampPercent(Number(percent[1])))
  const tokens = TOKENS.exec(text)
  if (tokens === null) return undefined
  const [, amount, unit, plain] = tokens
  const asked = plain !== undefined ? Number(plain) : Math.round(Number(amount) * (unit?.toLowerCase() === 'm' ? 1_000_000 : 1_000))
  return reading(asked, clampTokens(asked))
}

/** The percentage of the window at which a threshold hands off. */
export function percentAt(threshold: number): number {
  return isTokens(threshold) ? TOKENS_PERCENT : threshold
}

/** The window a threshold in tokens needs, a whole thousand; undefined for a percentage, which takes the window as it is. */
export function windowFor(threshold: number): number | undefined {
  return isTokens(threshold) ? Math.ceil((threshold * 100) / TOKENS_PERCENT / 1_000) * 1_000 : undefined
}

/** `400k`, `162.5k`, `1m`. */
function short(tokens: number): string {
  return tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(2))}m` : `${Number((tokens / 1_000).toFixed(1))}k`
}

/** The context's tokens now as an answer names them, to the thousand; undefined beside a percentage, which is told in percent alone. */
export function fillName(threshold: number, tokens: number): string | undefined {
  return isTokens(threshold) ? short(Math.round(tokens / 1_000) * 1_000) : undefined
}

/**
 * A threshold as an answer names it. Tokens come with the percentage the
 * status line shows there, and, where the window (`window`) is not the one
 * they need, as what it hands off at instead.
 */
export function nameOf(threshold: number, window?: number): string {
  const wanted = windowFor(threshold)
  if (wanted === undefined) return `${threshold}%`
  if (window === undefined || window === wanted) return `${short(threshold)} tokens, ${TOKENS_PERCENT}% of the window`
  const why = window < wanted ? 'is too small' : 'could not be sized'
  return `${short(reachedIn(window))} tokens, ${TOKENS_PERCENT}% of the ${short(window)} window, which ${why} for ${short(threshold)}`
}

/** The tokens at which a token threshold hands off in `window`. */
function reachedIn(window: number): number {
  return (window * TOKENS_PERCENT) / 100
}

/**
 * A threshold in tokens as an answer names it while the plugin is off, with
 * the context's `tokens` now: in tokens alone, since the window, and so the
 * percentage on the status line, is the person's own. `window` is the one the
 * threshold would get. Undefined for a percentage.
 */
export function nameWhileOff(threshold: number, window?: number, tokens?: number): { name: string; now: string } | undefined {
  const wanted = windowFor(threshold)
  if (wanted === undefined) return undefined
  const isShort = window !== undefined && window < wanted
  const at = isShort ? reachedIn(window) : threshold
  return {
    name: isShort ? nameOf(threshold, window) : `${short(threshold)} tokens`,
    now: tokens === undefined ? '' : ` (now ${fillName(threshold, tokens)}${tokens >= at ? ', past it already' : ''})`,
  }
}

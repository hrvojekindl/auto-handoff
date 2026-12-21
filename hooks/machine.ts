/**
 * The handoff's decisions, apart from the engine: a state, an input, the next
 * state and what to do. The wiring (register.ts) feeds it and carries out the
 * actions.
 */

/**
 * - `armed`: watching for the threshold.
 * - `paused`: the person interrupted a wrap-up or wrote during one; only a turn
 *   that ends above the threshold triggers again.
 * - `wrapping`: Claude was asked to wrap up and write the handoff.
 * - `reminded`: the wrap-up turn ended with no handoff; one reminder sent.
 * - `clearing`: the handoff is written; the session is being swapped.
 * - `resumed`: the fresh session was handed the resume prompt; `steps` counts
 *   its main-loop steps until it settles.
 * - `stood_down`: gave up for this session; compaction handles it.
 */
export type Phase = 'armed' | 'paused' | 'wrapping' | 'reminded' | 'clearing' | 'resumed' | 'stood_down'

/**
 * `handoffPath`, `requestedAt` and `reply` are set by the wiring when it asks
 * for the wrap-up; `reply` is what Claude wrote before it (reply.ts).
 */
export type State = { phase: Phase; handoffPath?: string; requestedAt?: number; steps?: number; reply?: string }

export type Input =
  | { kind: 'step'; percent: number }
  | { kind: 'turnEnd'; percent: number; isAborted: boolean; isHandoffWritten: boolean }
  | { kind: 'turnStart' }
  | { kind: 'manual' }
  | { kind: 'cleared'; isOk: boolean }
  /** A message from the person (typed, or through Remote Control). */
  | { kind: 'personPrompt' }
  /** `/handoff off` and `/handoff on`: the person turned the plugin off or on for this session. */
  | { kind: 'off' }
  | { kind: 'on' }

export type Action =
  | { kind: 'wrapUp'; isMidTurn: boolean; reason: 'threshold' | 'manual'; percent?: number }
  | { kind: 'remind' }
  | { kind: 'clearAndResume' }
  /** The plugin stopped Claude's work and is giving up: tell it to carry on. */
  | { kind: 'continueWork' }
  | { kind: 'notice'; text: string }

export type Outcome = { state: State; actions: Action[] }

/** Past this fill, auto-compaction always runs: the session must not hit the hard limit. */
export const CEILING = 95

/**
 * A resumed session re-arms only this many points below the threshold: one
 * that starts nearer has too little room to get anything done before it would
 * hand off again.
 */
export const RE_ARM_MARGIN = 10

/**
 * A resumed session re-arms no sooner than this many main-loop steps: a step's
 * fill is measured before its own result, so the first steps do not yet count
 * the handoff the session was told to read first.
 */
export const RESUME_SETTLE_STEPS = 3

const UNDER_WAY: readonly Phase[] = ['wrapping', 'reminded', 'clearing']

/** True while a handoff is under way (wrap-up asked for, or the clear pending). */
export function isUnderWay(phase: Phase): boolean {
  return UNDER_WAY.includes(phase)
}

/**
 * Whether an input reaches the machine while the plugin is off for the
 * session: the fill no longer counts, but a handoff already under way (one
 * `/handoff` asked for, say) runs its course.
 */
export function isHeard(phase: Phase, input: Input, isOff: boolean): boolean {
  if (!isOff || UNDER_WAY.includes(phase)) return true
  return input.kind !== 'step' && input.kind !== 'turnEnd'
}

export function initial(): State {
  return { phase: 'armed' }
}

export function step(state: State, input: Input, threshold: number): Outcome {
  const to = (phase: Phase, ...actions: Action[]): Outcome => {
    const { steps: _, reply, ...rest } = state
    // The reply rides with a handoff until the fresh session shows it; one
    // called off has no use for it (and the state is saved at every step).
    const isKept = reply !== undefined && (UNDER_WAY.includes(phase) || phase === 'resumed')
    return { state: { ...rest, ...(isKept ? { reply } : {}), phase }, actions }
  }
  const stay: Outcome = { state, actions: [] }
  const notice = (text: string): Action => ({ kind: 'notice', text })

  switch (input.kind) {
    case 'manual':
      if (UNDER_WAY.includes(state.phase)) return to(state.phase, notice('a handoff is already under way'))
      return to('wrapping', { kind: 'wrapUp', isMidTurn: false, reason: 'manual' })

    case 'off':
      // A clear under way goes through: its session would be left without a resume.
      if (state.phase === 'wrapping' || state.phase === 'reminded') return to('armed')
      return stay

    case 'on':
      return state.phase === 'stood_down' ? to('armed') : stay

    case 'personPrompt':
      if (!UNDER_WAY.includes(state.phase)) return stay
      return to('paused', notice('a message arrived during the handoff; handing off again once a turn ends above the threshold'))

    // Not the person's (theirs come as personPrompt): a background task's
    // notification, say. Its turn runs, and the clear waits for it to end.
    case 'turnStart':
      if (state.phase !== 'clearing') return stay
      return { state, actions: [notice('a turn started before the clear (a background task, say); clearing once it ends')] }

    case 'cleared':
      if (state.phase !== 'clearing') return stay
      return input.isOk
        ? to('resumed')
        : to('stood_down', notice('could not start a fresh session; leaving this one to compaction'), { kind: 'continueWork' })

    case 'step':
    case 'turnEnd': {
      const isAbove = input.percent >= threshold
      const isTurnEnd = input.kind === 'turnEnd'
      const isAborted = input.kind === 'turnEnd' && input.isAborted
      const isWritten = input.kind === 'turnEnd' && input.isHandoffWritten

      switch (state.phase) {
        case 'armed':
          if (!isAbove) return stay
          return to(
            'wrapping',
            { kind: 'wrapUp', isMidTurn: !isTurnEnd, reason: 'threshold', percent: input.percent },
            notice(`context at ${input.percent}%: asking Claude to wrap up and write a handoff`),
          )

        case 'paused':
          if (!isAbove) return to('armed')
          if (!isTurnEnd || isAborted) return stay
          return to(
            'wrapping',
            { kind: 'wrapUp', isMidTurn: false, reason: 'threshold', percent: input.percent },
            notice(`context at ${input.percent}%: asking Claude to wrap up and write a handoff`),
          )

        case 'wrapping':
        case 'reminded':
          if (!isTurnEnd) return stay
          if (isAborted) return to('paused', notice('handoff interrupted; will try again when a turn ends above the threshold'))
          if (isWritten) return to('clearing', { kind: 'clearAndResume' })
          if (state.phase === 'wrapping') return to('reminded', { kind: 'remind' })
          return to('stood_down', notice('no handoff was written; leaving this session to compaction'), { kind: 'continueWork' })

        case 'clearing':
          return stay

        case 'resumed': {
          if (isAbove) {
            return to('stood_down', notice(`the fresh session is already at ${input.percent}%; not handing off again until it drops below the threshold`))
          }
          const steps = isTurnEnd ? RESUME_SETTLE_STEPS : (state.steps ?? 0) + 1
          if (steps >= RESUME_SETTLE_STEPS && input.percent <= threshold - RE_ARM_MARGIN) return to('armed')
          return { state: { ...state, steps }, actions: [] }
        }

        case 'stood_down':
          return isAbove ? stay : to('armed')
      }
    }
  }
}

/**
 * What to do with a compaction of the main loop: refuse a summary computed
 * ahead of time (`precompute`), so the compaction that comes is computed when
 * it runs; hold off the automatic one while a handoff is under way (below
 * CEILING), else write its summary as a handoff. A person's or a plugin's
 * compaction, a subagent's, and any while the plugin is off for the session
 * and no handoff is under way pass untouched.
 *
 * A precomputed summary has been seen installed during a wrap-up, past the
 * hold-off (Claude Code 2.1.347 to 2.1.353, Opus), and it is never written as
 * a handoff, since it was computed before the instructions could reach it.
 */
export function compactVerdict(phase: Phase, trigger: string, isMain: boolean, percent: number, isOff = false): 'veto' | 'enrich' | 'pass' {
  if (!isMain) return 'pass'
  const isUnder = UNDER_WAY.includes(phase)
  if (isOff && !isUnder) return 'pass'
  if (trigger === 'precompute') return 'veto'
  if (trigger !== 'auto') return 'pass'
  if (isUnder && percent < CEILING) return 'veto'
  return 'enrich'
}

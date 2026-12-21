import { describe, expect, test, tier } from 'claude-code/testing'

import { CEILING, RESUME_SETTLE_STEPS, compactVerdict, initial, isHeard, step } from '../hooks/machine'
import type { Phase, State } from '../hooks/machine'

tier('user')

const THR = 70
const at = (phase: Phase): State => ({ phase })
const kinds = (actions: { kind: string }[]) => actions.map(a => a.kind)

describe('machine', () => {
  test('starts armed', () => {
    expect(initial()).toEqual({ phase: 'armed' })
  })

  test('armed: a step below the threshold changes nothing', () => {
    const r = step(at('armed'), { kind: 'step', percent: 69 }, THR)
    expect(r.state.phase).toBe('armed')
    expect(r.actions).toEqual([])
  })

  test('armed: a step at the threshold wraps up mid-turn', () => {
    const r = step(at('armed'), { kind: 'step', percent: 70 }, THR)
    expect(r.state.phase).toBe('wrapping')
    expect(r.actions[0]).toEqual({ kind: 'wrapUp', isMidTurn: true, reason: 'threshold', percent: 70 })
    expect(kinds(r.actions)).toEqual(['wrapUp', 'notice'])
  })

  test('armed: a turn ending above the threshold wraps up in a new turn', () => {
    const r = step(at('armed'), { kind: 'turnEnd', percent: 75, isAborted: false, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('wrapping')
    expect(r.actions[0]).toEqual({ kind: 'wrapUp', isMidTurn: false, reason: 'threshold', percent: 75 })
  })

  test('paused: a step above the threshold does not trigger', () => {
    const r = step(at('paused'), { kind: 'step', percent: 80 }, THR)
    expect(r.state.phase).toBe('paused')
    expect(r.actions).toEqual([])
  })

  test('paused: a turn ending above the threshold wraps up in a new turn', () => {
    const r = step(at('paused'), { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('wrapping')
    expect(r.actions[0]).toEqual({ kind: 'wrapUp', isMidTurn: false, reason: 'threshold', percent: 80 })
  })

  test('paused: an interrupted turn ending above the threshold stays paused', () => {
    const r = step(at('paused'), { kind: 'turnEnd', percent: 80, isAborted: true, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('paused')
    expect(r.actions).toEqual([])
  })

  for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
    test(`manual from ${phase} wraps up in a new turn`, () => {
      const r = step(at(phase), { kind: 'manual' }, THR)
      expect(r.state.phase).toBe('wrapping')
      expect(r.actions[0]).toEqual({ kind: 'wrapUp', isMidTurn: false, reason: 'manual' })
    })
  }

  test('manual while a handoff is under way changes nothing', () => {
    for (const phase of ['wrapping', 'reminded', 'clearing'] as const) {
      const r = step(at(phase), { kind: 'manual' }, THR)
      expect(r.state.phase).toBe(phase)
      expect(kinds(r.actions)).toEqual(['notice'])
    }
  })

  test('interrupt pauses: an aborted wrap-up turn pauses with a notice', () => {
    for (const phase of ['wrapping', 'reminded'] as const) {
      const r = step(at(phase), { kind: 'turnEnd', percent: 80, isAborted: true, isHandoffWritten: false }, THR)
      expect(r.state.phase).toBe('paused')
      expect(kinds(r.actions)).toEqual(['notice'])
    }
  })

  test('wrapping: handoff written clears and resumes', () => {
    const r = step(at('wrapping'), { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: true }, THR)
    expect(r.state.phase).toBe('clearing')
    expect(kinds(r.actions)).toEqual(['clearAndResume'])
  })

  test('wrapping: no handoff sends one reminder', () => {
    const r = step(at('wrapping'), { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('reminded')
    expect(kinds(r.actions)).toEqual(['remind'])
  })

  test('reminded: handoff written clears and resumes', () => {
    const r = step(at('reminded'), { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: true }, THR)
    expect(r.state.phase).toBe('clearing')
    expect(kinds(r.actions)).toEqual(['clearAndResume'])
  })

  test('no handoff after reminder: stands down with a notice and tells Claude to carry on', () => {
    const r = step(at('reminded'), { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('stood_down')
    expect(kinds(r.actions)).toEqual(['notice', 'continueWork'])
  })

  test('wrapping: steps do not re-trigger', () => {
    const r = step(at('wrapping'), { kind: 'step', percent: 85 }, THR)
    expect(r.state.phase).toBe('wrapping')
    expect(r.actions).toEqual([])
  })

  test('clearing: cleared ok resumes', () => {
    const r = step(at('clearing'), { kind: 'cleared', isOk: true }, THR)
    expect(r.state.phase).toBe('resumed')
    expect(r.actions).toEqual([])
  })

  test('clearing: cleared not ok stands down with a notice and tells Claude to carry on', () => {
    const r = step(at('clearing'), { kind: 'cleared', isOk: false }, THR)
    expect(r.state.phase).toBe('stood_down')
    expect(kinds(r.actions)).toEqual(['notice', 'continueWork'])
  })

  test("a person's message during a handoff pauses it with a notice", () => {
    for (const phase of ['wrapping', 'reminded', 'clearing'] as const) {
      const r = step(at(phase), { kind: 'personPrompt' }, THR)
      expect(r.state.phase).toBe('paused')
      expect(kinds(r.actions)).toEqual(['notice'])
    }
  })

  test("a person's message outside a handoff changes nothing", () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      const r = step(at(phase), { kind: 'personPrompt' }, THR)
      expect(r.state).toEqual(at(phase))
      expect(r.actions).toEqual([])
    }
  })

  test('clearing: turn ends and steps are ignored', () => {
    const a = step(at('clearing'), { kind: 'turnEnd', percent: 90, isAborted: false, isHandoffWritten: true }, THR)
    const b = step(at('clearing'), { kind: 'step', percent: 90 }, THR)
    expect([a.state.phase, b.state.phase]).toEqual(['clearing', 'clearing'])
    expect([...a.actions, ...b.actions]).toEqual([])
  })

  // The person's own messages come as personPrompt; a turn that starts by
  // itself is a background task's, a loop's or another session's.
  test("clearing: a turn that is not the person's (a background task's) keeps the clear, with a notice", () => {
    const state: State = { phase: 'clearing', handoffPath: '/h.md', requestedAt: 1, reply: 'Done.' }
    const r = step(state, { kind: 'turnStart' }, THR)
    expect(r.state).toEqual(state)
    expect(kinds(r.actions)).toEqual(['notice'])
  })

  test('turnStart outside clearing changes nothing', () => {
    for (const phase of ['armed', 'paused', 'wrapping', 'reminded', 'resumed', 'stood_down'] as const) {
      const r = step(at(phase), { kind: 'turnStart' }, THR)
      expect(r.state.phase).toBe(phase)
      expect(r.actions).toEqual([])
    }
  })

  test('loop guard: a resumed session already above the threshold stands down', () => {
    const a = step(at('resumed'), { kind: 'step', percent: 72 }, THR)
    expect(a.state.phase).toBe('stood_down')
    expect(kinds(a.actions)).toEqual(['notice'])
    const b = step(at('resumed'), { kind: 'turnEnd', percent: 72, isAborted: false, isHandoffWritten: false }, THR)
    expect(b.state.phase).toBe('stood_down')
    expect(kinds(b.actions)).toEqual(['notice'])
  })

  test('resumed: re-arms only once 10 points below the threshold', () => {
    const settled: State = { phase: 'resumed', steps: RESUME_SETTLE_STEPS }
    const near = step(settled, { kind: 'step', percent: 61 }, THR)
    expect(near.state.phase).toBe('resumed')
    expect(near.actions).toEqual([])
    const clear = step(settled, { kind: 'step', percent: 60 }, THR)
    expect(clear.state).toEqual({ phase: 'armed' })
  })

  test("resumed: the first steps do not re-arm, the handoff's own read not yet measured", () => {
    expect(RESUME_SETTLE_STEPS).toBe(3)
    let s: State = at('resumed')
    for (let i = 1; i < RESUME_SETTLE_STEPS; i++) {
      s = step(s, { kind: 'step', percent: 5 }, THR).state
      expect(s.phase).toBe('resumed')
    }
    expect(step(s, { kind: 'step', percent: 5 }, THR).state.phase).toBe('armed')
  })

  test('resumed: an oversized handoff measured at the next step stands down, not hands off again', () => {
    const s = step(at('resumed'), { kind: 'step', percent: 5 }, THR).state
    const r = step(s, { kind: 'step', percent: 75 }, THR)
    expect(r.state.phase).toBe('stood_down')
    expect(kinds(r.actions)).toEqual(['notice'])
  })

  test('resumed: a fresh session near the threshold stands down when it crosses, not hands off again', () => {
    let s: State = at('resumed')
    s = step(s, { kind: 'step', percent: 65 }, THR).state
    const r = step(s, { kind: 'step', percent: 70 }, THR)
    expect(r.state.phase).toBe('stood_down')
    expect(kinds(r.actions)).toEqual(['notice'])
  })

  test('below the threshold re-arms from a settled resume, stood_down and paused', () => {
    for (const phase of ['resumed', 'stood_down', 'paused'] as const) {
      const from: State = phase === 'resumed' ? { phase, steps: RESUME_SETTLE_STEPS } : at(phase)
      const a = step(from, { kind: 'step', percent: 5 }, THR)
      expect(a.state.phase).toBe('armed')
      expect(a.actions).toEqual([])
      const b = step(at(phase), { kind: 'turnEnd', percent: 5, isAborted: false, isHandoffWritten: false }, THR)
      expect(b.state.phase).toBe('armed')
    }
  })

  test('stood_down: above the threshold stays down', () => {
    const r = step(at('stood_down'), { kind: 'turnEnd', percent: 90, isAborted: false, isHandoffWritten: false }, THR)
    expect(r.state.phase).toBe('stood_down')
    expect(r.actions).toEqual([])
  })

  test('step keeps the handoff path the wiring stored', () => {
    const s: State = { phase: 'wrapping', handoffPath: '/p/h.md', requestedAt: 5 }
    const r = step(s, { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: true }, THR)
    expect(r.state).toEqual({ phase: 'clearing', handoffPath: '/p/h.md', requestedAt: 5 })
  })

  test('the kept reply goes with the handoff to the clear and the resume', () => {
    const s: State = { phase: 'wrapping', handoffPath: '/p/h.md', requestedAt: 5, reply: 'Done.' }
    const clearing = step(s, { kind: 'turnEnd', percent: 80, isAborted: false, isHandoffWritten: true }, THR).state
    expect(clearing.reply).toBe('Done.')
    expect(step(clearing, { kind: 'cleared', isOk: true }, THR).state.reply).toBe('Done.')
  })

  test('a handoff called off forgets the reply it kept', () => {
    const s: State = { phase: 'wrapping', handoffPath: '/p/h.md', requestedAt: 5, reply: 'Done.' }
    const paused = step(s, { kind: 'turnEnd', percent: 80, isAborted: true, isHandoffWritten: false }, THR).state
    expect(paused).toEqual({ phase: 'paused', handoffPath: '/p/h.md', requestedAt: 5 })
    const down = step({ ...s, phase: 'clearing' }, { kind: 'cleared', isOk: false }, THR).state
    expect(down.reply).toBeUndefined()
  })
})

describe('compactVerdict', () => {
  test('ceiling is 95', () => {
    expect(CEILING).toBe(95)
  })

  test('vetoes auto compaction of the main loop while a handoff is under way', () => {
    for (const phase of ['wrapping', 'reminded', 'clearing'] as const) {
      expect(compactVerdict(phase, 'auto', true, 94)).toBe('veto')
    }
  })

  test('ceiling: at or past 95% compaction runs, enriched', () => {
    expect(compactVerdict('wrapping', 'auto', true, 95)).toBe('enrich')
    expect(compactVerdict('wrapping', 'auto', true, 96)).toBe('enrich')
  })

  test('enriches auto compaction of the main loop otherwise', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      expect(compactVerdict(phase, 'auto', true, 92)).toBe('enrich')
    }
  })

  test('passes manual and plugin compactions untouched', () => {
    for (const trigger of ['manual', 'plugin']) {
      expect(compactVerdict('wrapping', trigger, true, 50)).toBe('pass')
    }
  })

  // A summary computed ahead of time has been seen installed past the veto,
  // and it never carries the handoff instructions: none is computed while on.
  test('vetoes a precompute of the main loop in every phase', () => {
    for (const phase of ['armed', 'paused', 'wrapping', 'reminded', 'clearing', 'resumed', 'stood_down'] as const) {
      expect(compactVerdict(phase, 'precompute', true, 81)).toBe('veto')
    }
  })

  test('a precompute is vetoed past the ceiling too: the compaction itself then runs, computed live', () => {
    expect(compactVerdict('wrapping', 'precompute', true, 96)).toBe('veto')
  })

  test('passes subagent compactions untouched', () => {
    expect(compactVerdict('wrapping', 'auto', false, 50)).toBe('pass')
    expect(compactVerdict('armed', 'precompute', false, 85)).toBe('pass')
  })
})

describe('machine, /handoff off and on', () => {
  const STEP = { kind: 'step', percent: 90 } as const
  const TURN_END = { kind: 'turnEnd', percent: 90, isAborted: false, isHandoffWritten: true } as const

  test('off during a wrap-up calls it off: armed again, the reply dropped', () => {
    for (const phase of ['wrapping', 'reminded'] as const) {
      const r = step({ phase, handoffPath: '/h.md', requestedAt: 1, reply: 'Done.' }, { kind: 'off' }, THR)
      expect(r.state.phase).toBe('armed')
      expect(r.state.reply).toBeUndefined()
      expect(r.actions).toEqual([])
    }
  })

  test('off while clearing lets the clear go through', () => {
    const state: State = { phase: 'clearing', handoffPath: '/h.md', reply: 'Done.' }
    expect(step(state, { kind: 'off' }, THR)).toEqual({ state, actions: [] })
  })

  test('off when no handoff is under way changes nothing', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      expect(step(at(phase), { kind: 'off' }, THR)).toEqual({ state: at(phase), actions: [] })
    }
  })

  test('on after a stand-down watches again', () => {
    const r = step(at('stood_down'), { kind: 'on' }, THR)
    expect(r.state.phase).toBe('armed')
    expect(r.actions).toEqual([])
  })

  test('on anywhere else changes nothing', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'wrapping', 'reminded', 'clearing'] as const) {
      expect(step(at(phase), { kind: 'on' }, THR)).toEqual({ state: at(phase), actions: [] })
    }
  })

  test('off: the fill is not heard, so nothing hands off on its own', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      expect(isHeard(phase, STEP, true)).toBe(false)
      expect(isHeard(phase, TURN_END, true)).toBe(false)
    }
  })

  test('off: a handoff under way (a /handoff asked for) still runs its course', () => {
    for (const phase of ['wrapping', 'reminded', 'clearing'] as const) {
      expect(isHeard(phase, STEP, true)).toBe(true)
      expect(isHeard(phase, TURN_END, true)).toBe(true)
    }
  })

  test('off: everything else is still heard', () => {
    for (const input of [{ kind: 'manual' }, { kind: 'personPrompt' }, { kind: 'turnStart' }, { kind: 'on' }] as const) {
      expect(isHeard('armed', input, true)).toBe(true)
    }
  })

  test('on: everything is heard', () => {
    expect(isHeard('armed', STEP, false)).toBe(true)
    expect(isHeard('armed', TURN_END, false)).toBe(true)
  })

  test('off: auto compaction passes untouched, unless a handoff is under way', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      expect(compactVerdict(phase, 'auto', true, 92, true)).toBe('pass')
    }
    expect(compactVerdict('wrapping', 'auto', true, 92, true)).toBe('veto')
  })

  test('off: a precompute passes untouched, unless a handoff is under way', () => {
    for (const phase of ['armed', 'paused', 'resumed', 'stood_down'] as const) {
      expect(compactVerdict(phase, 'precompute', true, 85, true)).toBe('pass')
    }
    expect(compactVerdict('wrapping', 'precompute', true, 85, true)).toBe('veto')
  })
})

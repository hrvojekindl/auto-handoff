import { describe, expect, test, tier } from 'claude-code/testing'

import { helpAnswer, offAnswer, onAnswer, orderOf, overridesOf, thresholdAnswer, unknownAnswer } from '../hooks/command'

tier('user')

const ON = { isOff: false, threshold: 70, isOwnThreshold: false, percent: 45 }

describe('/handoff, what was asked', () => {
  test('nothing after the name, or help: how to use it', () => {
    expect(orderOf('')).toEqual({ kind: 'help' })
    expect(orderOf('   ')).toEqual({ kind: 'help' })
    expect(orderOf('help')).toEqual({ kind: 'help' })
  })

  test('now: hand off now, in any case and spacing', () => {
    expect(orderOf('now')).toEqual({ kind: 'now' })
    expect(orderOf(' NOW ')).toEqual({ kind: 'now' })
  })

  test('off and on, in any case and spacing', () => {
    expect(orderOf('off')).toEqual({ kind: 'off' })
    expect(orderOf(' OFF ')).toEqual({ kind: 'off' })
    expect(orderOf('on')).toEqual({ kind: 'on' })
    expect(orderOf('On')).toEqual({ kind: 'on' })
  })

  test('threshold alone asks what it is', () => {
    expect(orderOf('threshold')).toEqual({ kind: 'threshold' })
  })

  test('threshold with a number, or a bare number, sets it; a % sign is fine', () => {
    for (const args of ['threshold 60', 'threshold 60%', 'threshold 60 %', '60', '60%', 'Threshold  60']) {
      expect(orderOf(args)).toEqual({ kind: 'threshold', percent: 60 })
    }
  })

  test('a number outside 10..94 is brought into it, and says so', () => {
    expect(orderOf('threshold 5')).toEqual({ kind: 'threshold', percent: 10, isClamped: true })
    expect(orderOf('99')).toEqual({ kind: 'threshold', percent: 94, isClamped: true })
  })

  test('anything else is not understood', () => {
    expect(orderOf('threshold abc')).toEqual({ kind: 'unknown', args: 'threshold abc' })
    expect(orderOf('bogus')).toEqual({ kind: 'unknown', args: 'bogus' })
    expect(orderOf('off now')).toEqual({ kind: 'unknown', args: 'off now' })
    expect(orderOf('now please')).toEqual({ kind: 'unknown', args: 'now please' })
    expect(orderOf('6.5')).toEqual({ kind: 'unknown', args: '6.5' })
  })
})

describe('/handoff, the session overrides as kept', () => {
  test('nothing kept reads as nothing', () => {
    expect(overridesOf(undefined)).toBeUndefined()
    expect(overridesOf(null)).toBeUndefined()
    expect(overridesOf('off')).toBeUndefined()
  })

  test('only well-formed values are taken; a threshold is brought into 10..94', () => {
    expect(overridesOf({ isOff: true, threshold: 60 })).toEqual({ isOff: true, threshold: 60 })
    expect(overridesOf({ isOff: 'yes', threshold: '60' })).toEqual({})
    expect(overridesOf({ threshold: 120 })).toEqual({ threshold: 94 })
  })
})

describe('/handoff, the answers', () => {
  test('off', () => {
    const text = offAnswer({ wasOff: false, phase: 'armed' })
    expect(text).toContain('off for this session')
    expect(text).toContain('compacts as usual')
    expect(text).toContain('/handoff on')
  })

  test('off says how to hand off by hand', () => {
    expect(offAnswer({ wasOff: false, phase: 'armed' })).toContain('`/handoff now`')
  })

  test('off, when it already was', () => {
    expect(offAnswer({ wasOff: true, phase: 'armed' })).toContain('already off')
  })

  test('off during a wrap-up calls it off', () => {
    for (const phase of ['wrapping', 'reminded'] as const) {
      expect(offAnswer({ wasOff: false, phase })).toContain('handoff under way is called off')
    }
  })

  test('off while clearing: the clear still goes through', () => {
    expect(offAnswer({ wasOff: false, phase: 'clearing' })).toContain('clear already under way still goes through')
  })

  test('on: the threshold and the fill now', () => {
    expect(onAnswer({ wasOn: false, ...ON })).toBe('on for this session: hands off when the context reaches 70% (now 45%)')
    expect(onAnswer({ wasOn: true, ...ON })).toContain('already on')
  })

  test('on, past the threshold already', () => {
    expect(onAnswer({ wasOn: false, ...ON, percent: 80 })).toContain('(now 80%, past it already)')
  })

  test('on, the fill unknown', () => {
    expect(onAnswer({ wasOn: false, ...ON, percent: undefined })).toBe('on for this session: hands off when the context reaches 70%')
  })

  test('threshold set', () => {
    expect(thresholdAnswer({ kind: 'threshold', percent: 60 }, { ...ON, threshold: 60, isOwnThreshold: true })).toBe(
      'threshold for this session: 60% (now 45%)',
    )
  })

  test('threshold set out of range says where it went', () => {
    const low = thresholdAnswer({ kind: 'threshold', percent: 10, isClamped: true }, { ...ON, threshold: 10 })
    expect(low).toContain('10%, the lowest it goes')
    const high = thresholdAnswer({ kind: 'threshold', percent: 94, isClamped: true }, { ...ON, threshold: 94 })
    expect(high).toContain('94%, the highest it goes')
  })

  test('threshold set while off says it is off', () => {
    expect(thresholdAnswer({ kind: 'threshold', percent: 60 }, { ...ON, isOff: true, threshold: 60 })).toContain('/handoff on')
  })

  test('threshold asked: where it is and where it comes from', () => {
    expect(thresholdAnswer({ kind: 'threshold' }, ON)).toBe('hands off when the context reaches 70% (now 45%), from your settings')
    expect(thresholdAnswer({ kind: 'threshold' }, { ...ON, threshold: 60, isOwnThreshold: true })).toContain('set for this session')
    expect(thresholdAnswer({ kind: 'threshold' }, { ...ON, isOff: true })).toContain('off for this session')
  })

  test('not understood: what it can do', () => {
    const text = unknownAnswer('bogus')
    expect(text).toContain('`/handoff bogus`')
    for (const form of ['/handoff now', '/handoff off', '/handoff on', '/handoff threshold']) expect(text).toContain(form)
  })
})

describe('/handoff alone: where it stands, then how to use it', () => {
  const firstLine = (text: string) => text.split('\n')[0] ?? ''

  test('on: the threshold, the fill now and where the threshold comes from', () => {
    expect(firstLine(helpAnswer({ ...ON, phase: 'armed' }))).toBe(
      'on — hands off when the context reaches 70% (now 45%), from your settings',
    )
    expect(firstLine(helpAnswer({ ...ON, threshold: 60, isOwnThreshold: true, phase: 'armed' }))).toContain('set for this session')
  })

  test('on, the fill unknown', () => {
    expect(firstLine(helpAnswer({ ...ON, percent: undefined, phase: 'armed' }))).toBe(
      'on — hands off when the context reaches 70%, from your settings',
    )
  })

  test('off for this session', () => {
    const line = firstLine(helpAnswer({ ...ON, isOff: true, phase: 'armed' }))
    expect(line.startsWith('off for this session')).toBe(true)
    expect(line).toContain('70%')
  })

  test('stood down: left to compaction until the fill drops below the threshold', () => {
    expect(firstLine(helpAnswer({ ...ON, percent: 85, phase: 'stood_down' }))).toBe(
      'stood down — this session is left to compaction until the context drops below 70% (now 85%)',
    )
  })

  test('a handoff under way says so, the wrap-up and the clear alike', () => {
    for (const phase of ['wrapping', 'reminded'] as const) {
      expect(firstLine(helpAnswer({ ...ON, phase }))).toContain('writing the handoff file')
    }
    expect(firstLine(helpAnswer({ ...ON, phase: 'clearing' }))).toContain('cleared and resumed')
    // Turned off while clearing: the clear still goes through, so that is what it says.
    expect(firstLine(helpAnswer({ ...ON, isOff: true, phase: 'clearing' }))).toContain('cleared and resumed')
  })

  test('every form, each on a line of its own', () => {
    const lines = helpAnswer({ ...ON, phase: 'armed' }).split('\n')
    for (const form of ['`/handoff now`', '`/handoff off`', '`/handoff on`', '`/handoff threshold 60`', '`/handoff threshold`']) {
      expect(lines.some(l => l.startsWith('- ') && l.includes(form))).toBe(true)
    }
  })
})

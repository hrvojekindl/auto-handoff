import { describe, expect, test, tier } from 'claude-code/testing'

import { clampThreshold, nameOf, percentAt, readThreshold, windowFor } from '../hooks/threshold'

tier('user')

describe('threshold, as it is written', () => {
  test('one to three digits are a percentage, brought into 10..94', () => {
    expect(readThreshold('60')).toEqual({ threshold: 60 })
    expect(readThreshold('60 %')).toEqual({ threshold: 60 })
    expect(readThreshold('5')).toEqual({ threshold: 10, isClamped: true })
    expect(readThreshold('400')).toEqual({ threshold: 94, isClamped: true })
  })

  test('k, m or four digits and more are tokens', () => {
    for (const text of ['400k', '400K', '400 k', '0.4m', '400000', '400k tokens']) {
      expect(readThreshold(text)).toEqual({ threshold: 400_000 })
    }
    expect(readThreshold('1m')).toEqual({ threshold: 1_000_000 })
    expect(readThreshold('162.5k')).toEqual({ threshold: 162_500 })
  })

  test('tokens go no lower than 100k', () => {
    expect(readThreshold('100k')).toEqual({ threshold: 100_000 })
    expect(readThreshold('70k')).toEqual({ threshold: 100_000, isClamped: true })
    expect(readThreshold('0.5k')).toEqual({ threshold: 100_000, isClamped: true })
  })

  test('the least still comes before Claude Code compacts, 33k short of the window', () => {
    const { threshold } = readThreshold('1000')!
    expect((windowFor(threshold)! * percentAt(threshold)) / 100).toBeLessThan(windowFor(threshold)! - 33_000)
  })

  test('anything else is not a threshold', () => {
    for (const text of ['', 'abc', '6.5', '6.5%', '400k%', '4000%', '-5', '4x']) expect(readThreshold(text)).toBeUndefined()
  })
})

describe('threshold, as it is kept', () => {
  test('a percentage and a token count are each brought into their own range', () => {
    expect(clampThreshold(120)).toBe(94)
    expect(clampThreshold(3)).toBe(10)
    expect(clampThreshold(64.6)).toBe(65)
    expect(clampThreshold(5_000)).toBe(100_000)
    expect(clampThreshold(400_000)).toBe(400_000)
  })
})

describe('threshold, against the window', () => {
  test('tokens sit at 70% of a window sized for them; a percentage sizes none', () => {
    expect(percentAt(400_000)).toBe(70)
    expect(windowFor(400_000)).toBe(572_000)
    expect(windowFor(100_000)).toBe(143_000)
    expect(windowFor(700_000)).toBe(1_000_000)
    expect(percentAt(60)).toBe(60)
    expect(windowFor(60)).toBeUndefined()
  })
})

describe('threshold, as an answer names it', () => {
  test('a percentage', () => {
    expect(nameOf(70)).toBe('70%')
  })

  test('tokens, with the percentage the status line shows', () => {
    expect(nameOf(400_000)).toBe('400k tokens, 70% of the window')
    expect(nameOf(400_000, 572_000)).toBe('400k tokens, 70% of the window')
    expect(nameOf(162_500)).toBe('162.5k tokens, 70% of the window')
  })

  test('tokens the window is too small for: what is reached instead', () => {
    expect(nameOf(400_000, 200_000)).toBe('140k tokens, 70% of the 200k window, which is too small for 400k')
    expect(nameOf(800_000, 1_000_000)).toBe('700k tokens, 70% of the 1m window, which is too small for 800k')
  })

  test('tokens in a larger window than the one sized for them, which was refused: what is reached instead', () => {
    expect(nameOf(400_000, 1_000_000)).toBe('700k tokens, 70% of the 1m window, which could not be sized for 400k')
  })
})

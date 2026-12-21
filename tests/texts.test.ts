import { describe, expect, test, tier } from 'claude-code/testing'

import {
  COMPACT_INSTRUCTIONS,
  SECTIONS,
  clearingText,
  handoffPathOf,
  notice,
  reminderText,
  resumeText,
  wrapUpText,
} from '../hooks/texts'

tier('user')

const PATH = '/p/.claude/handoffs/2026-12-10-070509.md'

describe('texts', () => {
  test('handoffPathOf: project .claude/handoffs, local date-time, zero-padded', () => {
    expect(handoffPathOf('/p', new Date(2026, 11, 10, 7, 5, 9))).toBe(PATH)
  })

  test('handoffPathOf: a trailing slash on the root is not doubled', () => {
    expect(handoffPathOf('/p/', new Date(2026, 11, 10, 7, 5, 9))).toBe(PATH)
  })

  test('the template has the ten sections', () => {
    expect(SECTIONS).toEqual([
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
    ])
  })

  test('wrapUpText names the path, the fill and every section', () => {
    const text = wrapUpText({ path: PATH, percent: 71, reason: 'threshold' })
    expect(text).toContain(PATH)
    expect(text).toContain('71%')
    for (const s of SECTIONS) expect(text).toContain(`## ${s}`)
  })

  test('wrapUpText keeps Claude autonomous and at a clean cut', () => {
    const text = wrapUpText({ path: PATH, percent: 71, reason: 'threshold' })
    expect(text).toContain('Do not ask the user')
    expect(text).toContain('Finish the step you are on')
    expect(text).toContain('verbatim')
    expect(text).toContain('background')
  })

  test('wrapUpText for a manual handoff does not cite a fill', () => {
    const text = wrapUpText({ path: PATH, reason: 'manual' })
    expect(text).toContain(PATH)
    expect(text).toContain('/handoff')
    expect(text).not.toContain('undefined')
  })

  test('reminderText names the path', () => {
    expect(reminderText(PATH)).toContain(PATH)
  })

  test('clearingText names the path, says the clear follows this turn, and asks for nothing new', () => {
    const text = clearingText(PATH)
    expect(text).toContain(PATH)
    expect(text).toContain('cleared')
    expect(text).toContain('Start no new work')
    expect(text).toContain('end your turn')
  })

  test('resumeText names the path and says how to continue', () => {
    const text = resumeText(PATH)
    expect(text).toContain(PATH)
    expect(text).toContain('Next step')
    expect(text).toContain('until the task is complete')
    expect(text).toContain('Waiting on the user?')
  })

  test('COMPACT_INSTRUCTIONS asks the summary to keep the handoff essentials', () => {
    for (const s of ['goal', 'decisions', 'next step', 'verbatim']) {
      expect(COMPACT_INSTRUCTIONS.toLowerCase()).toContain(s)
    }
  })

  test('notice is prefixed', () => {
    expect(notice('x')).toBe('auto-handoff: x')
  })
})

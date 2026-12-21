import { describe, expect, test, tier } from 'claude-code/testing'

import { markOf, withMark } from '../hooks/status'

tier('user')

const DIM = (s: string) => `\x1b[2m${s}\x1b[0m`
const YELLOW = (s: string) => `\x1b[33m${s}\x1b[0m`
const RED = (s: string) => `\x1b[31m${s}\x1b[0m`

/** A wide window with rows to spare. */
const ROOM = { columns: 200, maxRows: 5 }

describe('status mark', () => {
  test('watching phases show the dim mark', () => {
    for (const phase of ['armed', 'paused', 'resumed', undefined, 'something-new']) {
      expect(markOf(phase)).toBe(DIM('⇄ handoff'))
    }
  })

  test('a handoff under way shows yellow', () => {
    expect(markOf('wrapping')).toBe(YELLOW('⇄ wrapping up'))
    expect(markOf('reminded')).toBe(YELLOW('⇄ wrapping up'))
    expect(markOf('clearing')).toBe(YELLOW('⇄ clearing'))
  })

  test('a stand-down shows red', () => {
    expect(markOf('stood_down')).toBe(RED('⇄ handoff off'))
  })

  test('the mark goes at the end of the line', () => {
    expect(withMark('A │ B', 'M', ROOM)).toBe('A │ B │ M')
  })

  test('no text: the mark alone', () => {
    expect(withMark(null, 'M', ROOM)).toBe('M')
    expect(withMark('', 'M', ROOM)).toBe('M')
  })

  test('several lines: the mark ends the last', () => {
    expect(withMark('one\ntwo', 'M', ROOM)).toBe('one\ntwo │ M')
  })

  test('a trailing newline does not leave the mark on an empty row', () => {
    expect(withMark('A\n', 'M', ROOM)).toBe('A │ M')
    expect(withMark('A\n\n', 'M', ROOM)).toBe('A │ M')
  })

  test('a line too long for the mark puts it on a row of its own', () => {
    const line = 'x'.repeat(97)
    expect(withMark(line, 'M', { columns: 100, maxRows: 5 })).toBe(`${line}\nM`)
  })

  test('colours and links do not count toward the width', () => {
    const line = `\x1b[32m${'x'.repeat(80)}\x1b[0m \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\`
    const mark = markOf('armed')
    expect(withMark(line, mark, { columns: 100, maxRows: 5 })).toBe(`${line} │ ${mark}`)
  })

  test('too long and no spare row: the mark still ends the line', () => {
    const line = 'x'.repeat(97)
    expect(withMark(line, 'M', { columns: 100, maxRows: 1 })).toBe(`${line} │ M`)
  })

  test('no row to spare: the line is left as it is', () => {
    expect(withMark('A', 'M', { columns: 100, maxRows: 0 })).toBeUndefined()
    expect(withMark(null, 'M', { columns: 100, maxRows: 0 })).toBeUndefined()
  })

  test('more lines than rows: the line is left as it is, uncut', () => {
    expect(withMark('a\nb\nc', 'M', { columns: 100, maxRows: 2 })).toBeUndefined()
  })
})

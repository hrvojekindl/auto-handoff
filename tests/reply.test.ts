import { describe, expect, test } from 'claude-code/testing'

import { replyOf, replyTextOf } from '../hooks/reply'

const said = (uuid: string, text: string) => ({ role: 'assistant' as const, text, uuid })
const asked = (uuid: string, text: string) => ({ role: 'user' as const, text, uuid })
const result = (uuid: string) => ({ role: 'user' as const, text: '', uuid })

describe('reply', () => {
  test("what Claude wrote after the person's message, oldest first, a blank line apart", () => {
    const rows = [said('a0', 'old answer'), asked('p1', 'fix the bug'), said('a1', 'Looking.'), result('r1'), said('a2', 'Fixed it.')]
    expect(replyOf(rows, 'p1')).toBe('Looking.\n\nFixed it.')
  })

  test('tool-only messages and blank text are left out', () => {
    const rows = [asked('p1', 'go'), said('a1', ''), result('r1'), said('a2', '  \n'), said('a3', 'Done.')]
    expect(replyOf(rows, 'p1')).toBe('Done.')
  })

  test('no message from the person on record: everything Claude wrote in the rows', () => {
    const rows = [asked('p0', 'resume from the handoff'), said('a1', 'Reading it.'), said('a2', 'Carrying on.')]
    expect(replyOf(rows, undefined)).toBe('Reading it.\n\nCarrying on.')
  })

  test("a message older than the rows read: they all came after it", () => {
    const rows = [said('a1', 'One.'), said('a2', 'Two.')]
    expect(replyOf(rows, 'gone')).toBe('One.\n\nTwo.')
  })

  test('nothing written since the message: no reply', () => {
    expect(replyOf([said('a0', 'old'), asked('p1', 'hi')], 'p1')).toBeUndefined()
    expect(replyOf([], undefined)).toBeUndefined()
  })

  test('over the budget: the newest messages that fit, whole, under a note that earlier text was left out', () => {
    const rows = [asked('p1', 'go'), said('a1', 'x'.repeat(30)), said('a2', 'y'.repeat(30)), said('a3', 'z'.repeat(30))]
    expect(replyOf(rows, 'p1', 70)).toBe(`_… earlier text left out_\n\n${'y'.repeat(30)}\n\n${'z'.repeat(30)}`)
  })

  test('a newest message longer than the budget keeps its end, from the start of a line', () => {
    const long = ['first line here', 'second line', 'third line', 'last line'].join('\n')
    expect(replyOf([said('a1', long)], undefined, 26)).toBe('_… earlier text left out_\n\nthird line\nlast line')
  })

  test('a cut inside a code block opens the block again', () => {
    const long = ['intro text', '```ts', 'const a = 1', 'const b = 2', '```', 'after'].join('\n')
    expect(replyOf([said('a1', long)], undefined, 30)).toBe('_… earlier text left out_\n\n```\nconst b = 2\n```\nafter')
  })

  test('the row draws the text kept in its data; without it (a hook dropped it), the row\'s own text', () => {
    expect(replyTextOf({ text: 'header line', data: { text: 'line one\n\n- two' } })).toBe('line one\n\n- two')
    expect(replyTextOf({ text: 'the row text' })).toBe('the row text')
    expect(replyTextOf({ text: 'the row text', data: { text: 3 } })).toBe('the row text')
    // The row's text leads with the header, which the drawing puts on a line of its own.
    expect(replyTextOf({ text: 'Before the handoff, Claude wrote:\n\nthe reply' })).toBe('the reply')
  })
})

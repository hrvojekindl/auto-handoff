/**
 * The last reply: what Claude wrote since the person's last message, kept
 * when a handoff starts and shown at the top of the fresh session, so the
 * person reads on where the clear would have wiped the screen.
 */

/** How much of it is kept, in characters: the newest part. */
export const REPLY_CHARS = 8_000

/** How many of the newest transcript rows are read for it. */
export const REPLY_ROWS = 400

/** Heads the row the reply is shown in. */
export const REPLY_HEADER = 'Before the handoff, Claude wrote:'

/** Leads a reply whose older part was left out. */
const CUT_NOTE = '_… earlier text left out_'

const FENCE = /^\s*(```|~~~)/

type Row = { role: string; text: string; uuid?: string }

/** The end of one long message, from the start of a line, a code block it cuts into opened again. */
function tailOf(text: string, budget: number): string {
  let start = text.length - budget
  if (text[start - 1] !== '\n') {
    const line = text.indexOf('\n', start)
    if (line !== -1) start = line + 1
  }
  const tail = text.slice(start)
  const fences = tail.split('\n').filter(l => FENCE.test(l)).length
  return fences % 2 === 1 ? `\`\`\`\n${tail}` : tail
}

/**
 * What Claude wrote after the person's last message, its text messages a
 * blank line apart, oldest first, trimmed to the newest `budget` characters
 * (whole messages, or the end of the newest one alone).
 *
 * @param rows the newest rows of the transcript, oldest first
 * @param since the uuid of the person's last message; when it is not among
 *   the rows (none on record, or older than them), every row counts
 * @returns the text, or undefined when Claude wrote none
 */
export function replyOf(rows: readonly Row[], since: string | undefined, budget = REPLY_CHARS): string | undefined {
  const from = since === undefined ? -1 : rows.findIndex(r => r.uuid === since)
  const texts = rows
    .slice(from + 1)
    .filter(r => r.role === 'assistant' && r.text.trim() !== '')
    .map(r => r.text.trim())
  if (texts.length === 0) return undefined

  const kept: string[] = []
  let size = 0
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i]!
    const added = text.length + (kept.length === 0 ? 0 : 2)
    if (size + added > budget) break
    kept.unshift(text)
    size += added
  }
  if (kept.length === 0) return `${CUT_NOTE}\n\n${tailOf(texts.at(-1)!, budget)}`
  return kept.length < texts.length ? `${CUT_NOTE}\n\n${kept.join('\n\n')}` : kept.join('\n\n')
}

/**
 * What the reply's row draws: the reply kept in its data, or, where a hook
 * dropped the data, the row's own text.
 */
export function replyTextOf(props: { text: string; data?: unknown }): string {
  const kept = (props.data as { text?: unknown } | undefined)?.text
  if (typeof kept === 'string') return kept
  return props.text.startsWith(REPLY_HEADER) ? props.text.slice(REPLY_HEADER.length).trim() : props.text
}

/** The row's own text: what an export, or a session without the plugin, shows. */
export function replyRowTextOf(reply: string): string {
  return `${REPLY_HEADER}\n\n${reply}`
}

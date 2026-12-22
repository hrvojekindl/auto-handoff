import type { EngineInterface } from 'claude-code'

import { stashPending } from './pending'
import type { Pending } from './pending'

/** How long to wait between attempts to swap the session. */
export const RETRY_MS = 2_000
/** How long attempts may fail while the session is not busy before giving up. */
export const GIVE_UP_MS = 60_000

type ClearArgs = {
  /** True while the session is busy (a turn or a background agent runs). */
  isBusy: () => boolean
  /** True once the clear should no longer happen (the person wrote, say). */
  isCancelled: () => boolean
  log: (text: string) => void
  /** The resume this clear owes, as it stands: stashed just before each attempt to run it. */
  stash: () => Omit<Pending, 'at'>
}

async function modeOf($: EngineInterface): Promise<string | undefined> {
  try {
    const { value } = await $.state.get({ plugin: 'engine', key: 'mode' })
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Starts a fresh session by running `/clear`, as if the person typed it, once
 * the session is idle. (`$.session.load` takes only a saved id or rows to keep,
 * so it cannot start an empty session.)
 *
 * Waits without limit while it is busy; retries every RETRY_MS while the
 * command is refused; gives up after GIVE_UP_MS of refusals while not busy.
 * Stashes the resume it owes right before each attempt, so the record is
 * fresh however long the wait was. Reports a permission mode the clear changed.
 *
 * @returns true once `/clear` ran; false when cancelled or given up
 */
export async function clearSession($: EngineInterface, args: ClearArgs): Promise<boolean> {
  let refusedMs = 0

  for (;;) {
    if (args.isCancelled()) return false

    if (args.isBusy()) {
      await $.clock.sleep(RETRY_MS)
      continue
    }

    const before = await modeOf($)
    let why: string
    try {
      await stashPending($, { ...args.stash(), at: await $.clock.now() })
      await $.command.run({ command: 'clear' })
      const after = await modeOf($)
      if (before !== undefined && after !== undefined && before !== after) {
        args.log(`the permission mode changed from ${before} to ${after} with the fresh session`)
      }
      return true
    } catch (err) {
      why = err instanceof Error ? err.message : String(err)
    }

    if (refusedMs >= GIVE_UP_MS) {
      args.log(`could not start a fresh session (${why})`)
      return false
    }
    await $.clock.sleep(RETRY_MS)
    refusedMs += RETRY_MS
  }
}

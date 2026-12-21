import type { EngineInterface } from 'claude-code'

import type { Overrides } from './command'

/**
 * A resume owed to a fresh session, kept in the plugin's store across the
 * `/clear`: a plugin reload the engine held until the session went idle lands
 * right there, and ends the instance that ran the clear before it can submit.
 * Whichever instance claims the record submits the resume.
 *
 * The store is shared by every Claude Code process of the config dir, so each
 * record is keyed by the session that cleared, and lives only for seconds: it
 * is written just before the clear runs and claimed just after.
 */
export type Pending = {
  path: string
  root: string
  fromSession: string
  at: number
  /** What Claude wrote before the handoff, to show at the top of the fresh session (reply.ts). */
  reply?: string
  /** What `/handoff` set for this session (command.ts), for a copy of the plugin loaded after the clear. */
  overrides?: Overrides
}

const PREFIX = 'pending-resume:'
/** How long a pending resume stays claimable. */
export const PENDING_TTL_MS = 30_000

export function pendingKeyOf(sessionId: string): string {
  return `${PREFIX}${sessionId}`
}

function isPending(value: unknown): value is Pending {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.path === 'string' &&
    typeof v.root === 'string' &&
    typeof v.fromSession === 'string' &&
    typeof v.at === 'number' &&
    (v.reply === undefined || typeof v.reply === 'string') &&
    (v.overrides === undefined || (typeof v.overrides === 'object' && v.overrides !== null))
  )
}

export async function stashPending($: EngineInterface, pending: Pending): Promise<void> {
  await $.store.set(pendingKeyOf(pending.fromSession), pending)
}

/** True while the session `sessionId` has a resume stashed: its clear was issued. */
export async function hasPending($: EngineInterface, sessionId: string): Promise<boolean> {
  return isPending(await $.store.get(pendingKeyOf(sessionId)))
}

export async function dropPending($: EngineInterface, sessionId: string): Promise<void> {
  await $.store.delete(pendingKeyOf(sessionId))
}

export type Claim = { kind: 'claimed'; pending: Pending } | { kind: 'wait' } | { kind: 'none' }

type ClaimArgs = {
  root: string
  /** The session asking: a record it stashed itself waits for the clear to land. */
  sessionId: string
  now: number
  /** The session that cleared, when known (the instance that ran the clear); else every record is looked at. */
  from?: string
}

/**
 * Claims a pending resume for this session: one from this project, younger
 * than PENDING_TTL_MS, whose clear has happened (the session id moved on).
 * Stale records met on the way are removed.
 *
 * @returns `claimed` (the record is gone: submit the resume), `wait` (the
 *   record is this session's own and the clear has not landed yet), or `none`
 */
export async function claimPending($: EngineInterface, args: ClaimArgs): Promise<Claim> {
  const keys = args.from === undefined ? (await $.store.keys()).filter(k => k.startsWith(PREFIX)) : [pendingKeyOf(args.from)]
  let isWaiting = false
  for (const key of keys) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    if (!isPending(value) || value.root !== args.root) continue
    if (args.now - value.at > PENDING_TTL_MS) {
      await $.store.delete(key, { ifVersion: version })
      continue
    }
    if (value.fromSession === args.sessionId) {
      isWaiting = true
      continue
    }
    const { isDeleted } = await $.store.delete(key, { ifVersion: version })
    if (isDeleted) return { kind: 'claimed', pending: value }
  }
  return isWaiting ? { kind: 'wait' } : { kind: 'none' }
}

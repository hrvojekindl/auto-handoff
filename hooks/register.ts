import type { EngineInterface, On, PluginOptions, RenderElement } from 'claude-code'

import { clearSession } from './clear'
import { helpAnswer, offAnswer, onAnswer, orderOf, overridesOf, thresholdAnswer, unknownAnswer } from './command'
import type { Order, Overrides, Standing } from './command'
import { compactVerdict, initial, isHeard, isUnderWay, step } from './machine'
import { claimPending, dropPending, hasPending } from './pending'
import { REPLY_HEADER, REPLY_ROWS, replyOf, replyRowTextOf, replyTextOf } from './reply'
import { CHECK_MS, fingerprintOf, look } from './selfupdate'
import { barOf, markOf, OFF_MARK, withMark } from './status'
import type { Watch } from './selfupdate'
import { MAX_THRESHOLD, clampThreshold, percentAt, readThreshold, windowFor } from './threshold'
import type { Action, Input, Phase, State } from './machine'
import { COMPACT_INSTRUCTIONS, clearingText, continueText, handoffPathOf, notice, reminderText, resumeText, wrapUpText } from './texts'
import { holdWindow } from './window'

const DEFAULT_THRESHOLD = 70
/** How often, and how many times, a resume waits for the clear's new session id. */
const CLAIM_RETRY_MS = 1_000
const CLAIM_ATTEMPTS = 10
/** How often a reminder looks again for an idle session. */
const REMIND_RETRY_MS = 1_000

/** How long a handoff file is kept: one older is removed at the next wrap-up. */
const KEEP_MS = 30 * 86_400_000
/** The names the plugin gives handoff files (texts.ts handoffPathOf); only these are ever removed. */
const HANDOFF_NAME = /^\d{4}-\d{2}-\d{2}-\d{6}\.md$/

/** How long a read of the compaction window is reused. */
const WINDOW_TTL_MS = 60_000

const PHASES: readonly Phase[] = ['armed', 'paused', 'wrapping', 'reminded', 'clearing', 'resumed', 'stood_down']

/**
 * What the hooks share for one Claude Code process; `window` caches the
 * compaction window, keyed by the model's window, which a model switch moves.
 * `isActive` is set at `session.start`: only a person's terminal session is
 * handed off, never a `-p` run or the SDK.
 */
type Ctx = {
  state: State
  isActive: boolean
  isBusy: boolean
  /** The person's settings (`enabled`, `threshold`, `fillBar`), as the plugin was loaded with them. */
  settings: { isOff: boolean; threshold: number; hasFillBar: boolean }
  /**
   * What `/handoff` set for this session, over the settings. Kept here, which
   * outlasts a `/clear`; in `$.state`, which outlasts a reload; and in the
   * pending record, for a copy loaded right after the handoff's own clear.
   */
  overrides: Overrides
  window?: { model: number; compact: number; readAt: number }
  /** The last resize of the window (fitWindow), done or under way: a new promise each. */
  fitting: Promise<void>
  /** The plugin's own code, watched for changes (see selfupdate.ts). */
  code?: Watch
}

/** The `threshold` setting, a percentage or tokens (threshold.ts), brought into its range; default 70. */
export function thresholdOf(value: unknown): number {
  const read = typeof value === 'string' ? readThreshold(value.trim()) : undefined
  if (read !== undefined) return read.threshold
  // Not a threshold as written: the number it starts with, as a percentage.
  const n = typeof value === 'number' ? value : Math.min(MAX_THRESHOLD, Number.parseInt(String(value ?? ''), 10))
  if (!Number.isFinite(n)) return DEFAULT_THRESHOLD
  return clampThreshold(n)
}

/** Whether the plugin is off for this session: `/handoff off`, or `enabled: false` with no `/handoff on`. */
function isOffNow(ctx: Ctx): boolean {
  return ctx.overrides.isOff ?? ctx.settings.isOff
}

function thresholdNow(ctx: Ctx): number {
  return ctx.overrides.threshold ?? ctx.settings.threshold
}

function hasOverrides(ctx: Ctx): boolean {
  return Object.keys(ctx.overrides).length > 0
}

/** The window the plugin sizes for this session: for a threshold in tokens, while on. */
function windowNow(ctx: Ctx): number | undefined {
  return ctx.isActive && !isOffNow(ctx) ? windowFor(thresholdNow(ctx)) : undefined
}

/**
 * Sizes the auto-compact window for the threshold in force, or gives the
 * person's back (window.ts). One at a time, each for what is in force when its
 * turn comes: hooks run side by side, and two at once could leave the window
 * sized with nothing kept to give back. Call it in the same step as the change
 * it follows, before any await: the fill is then measured after it (percentOf).
 */
function fitWindow($: EngineInterface, ctx: Ctx): Promise<void> {
  const before = ctx.fitting
  ctx.fitting = (async () => {
    await before
    try {
      if (!(await holdWindow($, windowNow(ctx)))) return
      $.ui.invalidate('ui.render')
    } catch (err) {
      log($, `the auto-compact window could not be sized for the threshold: ${err instanceof Error ? err.message : String(err)}`)
    }
    ctx.window = undefined
  })()
  return ctx.fitting
}

/**
 * The auto-compact window in force. It comes from a `summary` breakdown,
 * estimated locally but not free, so it is read once a minute, or when the
 * model's window (`model`) changes, or the plugin sizes it anew. A resize is
 * waited for, and a read that one overtook is made again.
 */
async function compactWindowOf($: EngineInterface, ctx: Ctx, model: number): Promise<number | undefined> {
  for (;;) {
    const { fitting } = ctx
    await fitting
    const now = await $.clock.now()
    const held = ctx.window
    const isFresh = held !== undefined && held.model === model && now - held.readAt < WINDOW_TTL_MS
    const compact = isFresh ? held.compact : (await $.session.usage({ breakdown: 'summary' })).context.breakdown?.rawMaxTokens
    if (ctx.fitting !== fitting) continue
    if (compact === undefined || compact <= 0) return undefined
    if (!isFresh) ctx.window = { model, compact, readAt: now }
    return compact
  }
}

/**
 * The context fill as `/context` and the status line show it: tokens over the
 * auto-compact window. (`context.percent` is over the model's whole window,
 * which can be far larger: 1M against a 400k compaction window.)
 */
async function percentOf($: EngineInterface, ctx: Ctx): Promise<number> {
  const { context } = await $.session.usage()
  const compact = await compactWindowOf($, ctx, context.window)
  if (context.tokens === undefined || compact === undefined) return context.percent ?? 0
  return Math.round((100 * context.tokens) / compact)
}

/** A transcript notice; the engine leads it with the plugin's name. */
function log($: EngineInterface, text: string): void {
  $.ui.log(text)
}

function debug($: EngineInterface, err: unknown): void {
  $.ui.log(notice(`error: ${err instanceof Error ? err.message : String(err)}`), { to: 'debug' })
}

/**
 * Submits a prompt as a turn of its own, from a timer rather than the hook:
 * a hook that holds a turn or a command (tool.call, command.run) may not
 * submit, since the prompt would wait on it.
 */
function submitLater($: EngineInterface, text: string): void {
  $.clock.after(0, () => {
    void $.prompt.submit({ text }).catch(err => debug($, err))
  })
}

/**
 * Submits the reminder once the session is idle, and only while the handoff
 * still waits on it. Submitted while another turn runs (a background task's),
 * it would be queued behind it; should that turn write the handoff, the
 * reminder would then ask Claude, after the fact, for a handoff already there.
 */
function remindWhenIdle($: EngineInterface, ctx: Ctx, text: string): void {
  const attempt = (): void => {
    if (ctx.state.phase !== 'reminded') return
    if (ctx.isBusy) {
      $.clock.after(REMIND_RETRY_MS, attempt)
      return
    }
    void $.prompt.submit({ text }).catch(err => debug($, err))
  }
  $.clock.after(0, attempt)
}

/**
 * Keeps the state where a reloaded copy of the plugin finds it: `$.state`
 * lasts through a hot reload (not through `/clear`, which starts it empty, so
 * the overrides are written again at each save).
 */
async function save($: EngineInterface, ctx: Ctx): Promise<void> {
  try {
    await $.state.set({ plugin: 'auto-handoff', key: 'progress' }, JSON.parse(JSON.stringify(ctx.state)))
    if (hasOverrides(ctx)) await $.state.set({ plugin: 'auto-handoff', key: 'overrides' }, { ...ctx.overrides })
  } catch (err) {
    debug($, err)
  }
}

/** The state an earlier copy of the plugin saved in this session, if any. */
async function restore($: EngineInterface): Promise<State | undefined> {
  try {
    const { value } = await $.state.get({ plugin: 'auto-handoff', key: 'progress' })
    if (value === undefined || !PHASES.includes(value.phase as Phase)) return undefined
    return { ...value, phase: value.phase as Phase }
  } catch (err) {
    debug($, err)
    return undefined
  }
}

/** The overrides an earlier copy of the plugin saved in this session, if any. */
async function restoreOverrides($: EngineInterface): Promise<Overrides | undefined> {
  try {
    return overridesOf((await $.state.get({ plugin: 'auto-handoff', key: 'overrides' })).value)
  } catch (err) {
    debug($, err)
    return undefined
  }
}

/**
 * Steps the machine and carries out its actions.
 *
 * @returns texts for the model to read after the current tool result (a
 *   mid-turn wrap-up); a hook outside a tool call has nowhere to put them
 */
async function apply($: EngineInterface, ctx: Ctx, input: Input): Promise<string[]> {
  // Off for the session, the fill is not heard; the save below still runs.
  const outcome = isHeard(ctx.state.phase, input, isOffNow(ctx))
    ? step(ctx.state, input, percentAt(thresholdNow(ctx)))
    : { state: ctx.state, actions: [] }
  ctx.state = outcome.state
  const context: string[] = []
  for (const action of outcome.actions) {
    const text = await perform($, ctx, action)
    if (text !== undefined) context.push(text)
  }
  await save($, ctx)
  return context
}

async function perform($: EngineInterface, ctx: Ctx, action: Action): Promise<string | undefined> {
  switch (action.kind) {
    case 'notice':
      log($, action.text)
      return

    case 'wrapUp': {
      const now = await $.clock.now()
      const path = handoffPathOf(await $.session.root(), new Date(now))
      // Read before the wrap-up is asked for, so its own words are not in it.
      ctx.state = { ...ctx.state, handoffPath: path, requestedAt: now, reply: await replyNow($) }
      const ignore = path.replace(/[^/]+$/, '.gitignore')
      if (!(await $.fs.exists(ignore))) await $.fs.write(ignore, '*\n')
      $.clock.after(0, () => {
        void pruneHandoffs($, path.replace(/\/[^/]+$/, ''), now)
      })
      const text = wrapUpText({ path, percent: action.percent, reason: action.reason })
      // A tool.call hook may not submit a prompt (it would wait on its own
      // turn): mid-turn, the text rides on the tool result as context.
      if (action.isMidTurn) return text
      submitLater($, text)
      return
    }

    case 'remind': {
      if (ctx.state.handoffPath === undefined) return
      remindWhenIdle($, ctx, reminderText(ctx.state.handoffPath))
      return
    }

    case 'continueWork':
      submitLater($, continueText(ctx.state.handoffPath))
      return

    case 'clearAndResume':
      // From a timer: a command run inside the turn.complete hook would wait on it.
      $.clock.after(0, () => {
        void clearAndResume($, ctx)
      })
      return
  }
}

/**
 * Removes the plugin's own handoff files (named as handoffPathOf names them)
 * over KEEP_MS old from the handoffs folder. A file of any other name, a link
 * and a folder are left alone; a removal that fails is skipped.
 */
async function pruneHandoffs($: EngineInterface, dir: string, now: number): Promise<void> {
  try {
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'file' || entry.isLink || !HANDOFF_NAME.test(entry.name) || now - entry.mtimeMs <= KEEP_MS) continue
      await $.fs.remove(`${dir}/${entry.name}`).catch(err => debug($, err))
    }
  } catch (err) {
    debug($, err)
  }
}

/**
 * Runs `/clear` once the session is idle, then resumes from the handoff. A
 * copy restored mid-clear by a reload skips the clear when the copy before it
 * already issued it (its resume is stashed). Any failure stands down.
 */
async function clearAndResume($: EngineInterface, ctx: Ctx): Promise<void> {
  try {
    const path = ctx.state.handoffPath
    if (path === undefined) throw new Error('no handoff path')
    const root = await $.session.root()
    const from = await $.session.id()
    const isIssued = await hasPending($, from)
    const isOk =
      isIssued ||
      (await clearSession($, {
        isBusy: () => ctx.isBusy,
        isCancelled: () => ctx.state.phase !== 'clearing',
        log: text => log($, text),
        stash: () => ({ path, root, fromSession: from, reply: ctx.state.reply, ...(hasOverrides(ctx) ? { overrides: ctx.overrides } : {}) }),
      }))
    if (ctx.state.phase !== 'clearing' || !isOk) {
      await dropPending($, from)
      if (ctx.state.phase === 'clearing') await apply($, ctx, { kind: 'cleared', isOk: false })
      return
    }
    await apply($, ctx, { kind: 'cleared', isOk: true })
    await resumeIfClaimed($, ctx, root, from, 0)
  } catch (err) {
    debug($, err)
    if (ctx.state.phase === 'clearing') await apply($, ctx, { kind: 'cleared', isOk: false })
  }
}

/** The phase the plugin last saved in this session; none before its first save or after a clear. */
async function phaseOf($: EngineInterface): Promise<string | undefined> {
  try {
    return (await $.state.get({ plugin: 'auto-handoff', key: 'progress' })).value?.phase
  } catch {
    return undefined
  }
}

async function resume($: EngineInterface, ctx: Ctx, path: string, reply: string | undefined): Promise<void> {
  ctx.state = { phase: 'resumed', handoffPath: path }
  await save($, ctx)
  if (reply !== undefined) await showReply($, reply)
  log($, `handoff written to ${path}; resuming in a fresh session`)
  await $.prompt.submit({ text: resumeText(path) })
}

/**
 * What Claude wrote since the person's last message (reply.ts), read from the
 * newest rows of the transcript; undefined when there is none or it can't be read.
 */
async function replyNow($: EngineInterface): Promise<string | undefined> {
  try {
    const since = (await $.state.get({ plugin: 'auto-handoff', key: 'since' })).value
    const rows = await $.session.messages({ last: REPLY_ROWS })
    if ('deny' in rows) return undefined
    return replyOf(rows, since)
  } catch (err) {
    debug($, err)
    return undefined
  }
}

/**
 * Shows the reply at the top of the fresh session: a notice row, which the
 * model never reads, drawn by the `lastreply` hook. Never stops the resume.
 */
async function showReply($: EngineInterface, reply: string): Promise<void> {
  try {
    const r = await $.session.append({
      message: {
        type: 'system',
        name: 'auto-handoff.lastreply',
        content: [{ type: 'text', text: replyRowTextOf(reply) }],
        data: { text: reply },
      },
    })
    if (r.deny !== undefined) debug($, new Error(`the last reply was not shown: ${r.deny}`))
  } catch (err) {
    debug($, err)
  }
}

/** Notes the person's message, so the last reply is what Claude wrote after it. */
async function noteSince($: EngineInterface, uuid: string): Promise<void> {
  try {
    await $.state.set({ plugin: 'auto-handoff', key: 'since' }, uuid)
  } catch (err) {
    debug($, err)
  }
}

/**
 * Submits the resume prompt when this instance claims the pending record:
 * after its own clear (`from`, the session it cleared), or after a reload that
 * ended the instance that ran it (`from` unknown). Waits (up to CLAIM_ATTEMPTS
 * × CLAIM_RETRY_MS) for the clear's new session; its own record still
 * unclaimed then, it resumes anyway.
 */
async function resumeIfClaimed($: EngineInterface, ctx: Ctx, root: string, from: string | undefined, attempt: number): Promise<void> {
  const claim = await claimPending($, { root, sessionId: await $.session.id(), now: await $.clock.now(), from })
  if (claim.kind === 'wait' && attempt < CLAIM_ATTEMPTS) {
    $.clock.after(CLAIM_RETRY_MS, () => {
      void resumeIfClaimed($, ctx, root, from, attempt + 1).catch(err => debug($, err))
    })
    return
  }
  if (claim.kind === 'claimed') {
    // What this copy holds is at least as new as the record.
    if (!hasOverrides(ctx)) ctx.overrides = overridesOf(claim.pending.overrides) ?? ctx.overrides
    await fitWindow($, ctx)
    return resume($, ctx, claim.pending.path, claim.pending.reply)
  }
  if (claim.kind === 'wait' && from !== undefined && ctx.state.handoffPath !== undefined) {
    await dropPending($, from)
    await resume($, ctx, ctx.state.handoffPath, ctx.state.reply)
  }
}

/**
 * At load, and at a reload: picks up the state an earlier copy saved, carries
 * on a clear it was in the middle of, or claims a resume it left behind.
 */
async function resumeAfterLoad($: EngineInterface, ctx: Ctx): Promise<void> {
  const restored = await restore($)
  if (restored !== undefined) ctx.state = restored
  ctx.overrides = (await restoreOverrides($)) ?? ctx.overrides
  await fitWindow($, ctx)
  // The status line was drawn at the start, before these were known.
  $.ui.invalidate('ui.render')
  if (ctx.state.phase === 'clearing') return clearAndResume($, ctx)
  await resumeIfClaimed($, ctx, await $.session.root(), undefined, 0)
}

/** Starts watching the plugin's own files; a settled change reloads the plugins. */
async function watchCode($: EngineInterface, ctx: Ctx): Promise<void> {
  const now = await fingerprintOf($)
  ctx.code = { loaded: now, seen: now }
  $.clock.every(CHECK_MS, () => {
    void checkCode($, ctx).catch(err => debug($, err))
  })
}

async function checkCode($: EngineInterface, ctx: Ctx): Promise<void> {
  if (ctx.code === undefined) return
  const seen = look(ctx.code, await fingerprintOf($))
  ctx.code = seen.watch
  if (!seen.isChanged || ctx.isBusy || isUnderWay(ctx.state.phase)) return
  ctx.code = { ...ctx.code, loaded: ctx.code.seen }
  log($, 'its code changed on disk; reloading plugins')
  await $.command.run({ command: 'reload-plugins' })
}

/** A message the person sent: typed, or through Remote Control; not a command. */
function isPersons(e: { origin?: { kind: string }; command?: unknown; isMeta?: true }): boolean {
  const kind = e.origin?.kind
  return (kind === 'composer' || kind === 'bridge') && e.command === undefined && e.isMeta === undefined
}

async function isHandoffWritten($: EngineInterface, ctx: Ctx): Promise<boolean> {
  const { handoffPath, requestedAt } = ctx.state
  if (handoffPath === undefined || requestedAt === undefined) return false
  try {
    const stat = await $.fs.stat(handoffPath)
    return stat.kind === 'file' && stat.size > 0 && stat.mtimeMs >= requestedAt - 2_000
  } catch {
    return false
  }
}

/**
 * The handoff is written and the clear follows the turn under way. Not from
 * the phase alone: a prompt the engine takes off its queue as the wrap-up turn
 * ends can come while that turn's end is still being handled, the phase still
 * `wrapping`.
 */
async function isClearNext($: EngineInterface, ctx: Ctx): Promise<boolean> {
  const { phase } = ctx.state
  if (phase === 'clearing') return true
  return (phase === 'wrapping' || phase === 'reminded') && (await isHandoffWritten($, ctx))
}

async function registerCommand($: EngineInterface): Promise<void> {
  try {
    await $.command.register({
      name: 'handoff',
      description: 'How auto-handoff stands and how to use it; /handoff now hands off to a fresh session now',
      argumentHint: '[now|off|on|threshold N|Nk]',
    })
  } catch (err) {
    debug($, err)
  }
}

/**
 * Where the plugin stands for this session, for an answer to `/handoff`; the
 * fill is left out before the session's first response, which measures it.
 */
async function standingOf($: EngineInterface, ctx: Ctx): Promise<Standing> {
  const isOff = isOffNow(ctx)
  const wanted = windowFor(thresholdNow(ctx))
  let percent: number | undefined
  let tokens: number | undefined
  let window: number | undefined
  try {
    const { context } = await $.session.usage()
    tokens = context.tokens
    percent = tokens !== undefined ? await percentOf($, ctx) : undefined
    if (wanted !== undefined) window = isOff ? Math.min(wanted, context.window) : await compactWindowOf($, ctx, context.window)
  } catch (err) {
    debug($, err)
  }
  return {
    isOff,
    threshold: thresholdNow(ctx),
    isOwnThreshold: ctx.overrides.threshold !== undefined,
    ...(percent === undefined ? {} : { percent }),
    ...(tokens === undefined ? {} : { tokens }),
    ...(window === undefined ? {} : { window }),
  }
}

/** The fill bar for the status line; none before the session's first response, which measures it. */
async function fillBarOf($: EngineInterface, ctx: Ctx, isDim: boolean): Promise<string | undefined> {
  try {
    if ((await $.session.usage()).context.tokens === undefined) return undefined
    return barOf(await percentOf($, ctx), percentAt(thresholdNow(ctx)), isDim)
  } catch (err) {
    debug($, err)
    return undefined
  }
}

/** Carries out `/handoff <args>` (command.ts); the answer. */
async function answerTo($: EngineInterface, ctx: Ctx, order: Order): Promise<string> {
  switch (order.kind) {
    case 'help':
      return helpAnswer({ phase: ctx.state.phase, ...(await standingOf($, ctx)) })

    case 'now': {
      if (isUnderWay(ctx.state.phase)) return 'a handoff is already under way'
      await watch($, ctx, async () => ({ kind: 'manual' }))
      return 'asking Claude to write a handoff; the session is cleared and resumed once it is written'
    }

    case 'off': {
      const was = { wasOff: isOffNow(ctx), phase: ctx.state.phase }
      ctx.overrides = { ...ctx.overrides, isOff: true }
      await fitWindow($, ctx)
      await watch($, ctx, async () => ({ kind: 'off' }))
      $.ui.invalidate('ui.render')
      return offAnswer(was)
    }

    case 'on': {
      const wasOn = !isOffNow(ctx)
      ctx.overrides = { ...ctx.overrides, isOff: false }
      await fitWindow($, ctx)
      await watch($, ctx, async () => ({ kind: 'on' }))
      $.ui.invalidate('ui.render')
      return onAnswer({ wasOn, ...(await standingOf($, ctx)) })
    }

    case 'threshold':
      if (order.threshold !== undefined) {
        ctx.overrides = { ...ctx.overrides, threshold: order.threshold }
        await fitWindow($, ctx)
        await save($, ctx)
      }
      return thresholdAnswer(order, await standingOf($, ctx))

    case 'unknown':
      return unknownAnswer(order.args)
  }
}

async function watch($: EngineInterface, ctx: Ctx, input: () => Promise<Input>): Promise<string[]> {
  try {
    return await apply($, ctx, await input())
  } catch (err) {
    debug($, err)
    return []
  }
}

async function verdictOf($: EngineInterface, ctx: Ctx, trigger: string, isMain: boolean): Promise<'veto' | 'enrich' | 'pass'> {
  try {
    return compactVerdict(ctx.state.phase, trigger, isMain, await percentOf($, ctx), isOffNow(ctx))
  } catch (err) {
    debug($, err)
    return 'pass'
  }
}

/**
 * Registers the auto-handoff hooks: the threshold watch on the main loop's
 * tool calls and turn ends, the compaction veto and instructions, `/handoff`,
 * and the clear-and-resume that follows a written handoff.
 *
 * @param on the engine's registrar
 * @param options the person's `userConfig` values (`enabled`, `threshold`)
 */
export function register(on: On, options: PluginOptions): void {
  const ctx: Ctx = {
    state: initial(),
    isActive: false,
    isBusy: false,
    settings: { isOff: options.enabled === false, threshold: thresholdOf(options.threshold), hasFillBar: options.fillBar !== false },
    overrides: {},
    fitting: Promise.resolve(),
  }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    ctx.isActive = e.surface === 'terminal' && e.isInteractive
    if (!ctx.isActive) {
      // Started from a session whose window the plugin sized: not for this one.
      await fitWindow($, ctx)
      return r
    }
    // A status line drawn before this (at a reload, say) has no mark yet.
    $.ui.invalidate('ui.render')
    await registerCommand($)
    await watchCode($, ctx)
    $.clock.after(0, () => {
      void resumeAfterLoad($, ctx).catch(err => debug($, err))
    })
    return r
  })

  // Turned off in a running session (disabled, removed): the window goes back.
  on('session.end', { reason: 'unload' }, async ($, e, next) => {
    ctx.isActive = false
    await fitWindow($, ctx)
    return next(e)
  })

  on('command.run', { command: 'handoff' }, async ($, e, next) => {
    if (!ctx.isActive) return next(e)
    // The engine leads a plugin command's output with the plugin's name.
    return { text: await answerTo($, ctx, orderOf(e.args ?? '')) }
  })

  on('session.state', ($, e, next) => {
    ctx.isBusy = e.status === 'busy'
    return next(e)
  })

  // The mark at the end of the status line: the fill bar, then the phase.
  // Reading the saved progress subscribes the line, so each save (every step
  // of the machine, after each tool call and turn end, off or on) redraws it
  // with the fill as it stands. Off for the session, and no handoff under way,
  // the bar and the mark stay, dim, the mark saying off.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (!ctx.isActive) return next(e)
    const phase = await phaseOf($)
    const isOff = isOffNow(ctx) && !(phase !== undefined && isUnderWay(phase as Phase))
    const bar = ctx.settings.hasFillBar ? await fillBarOf($, ctx, isOff) : undefined
    const label = isOff ? OFF_MARK : markOf(phase)
    const mark = bar === undefined ? label : `${bar} ${label}`
    const text = withMark(e.props.text, mark, e.props)
    return text === undefined ? next(e) : next({ ...e, props: { ...e.props, text } })
  })

  // The person's message calls a handoff under way off. Any other prompt once
  // the handoff is written (a background task's notification, say) gets its
  // turn, and the clear follows it: Claude is told so beside the prompt.
  on('prompt.submit', async ($, e, next) => {
    if (!ctx.isActive) return next(e)
    if (isPersons(e)) {
      await watch($, ctx, async () => ({ kind: 'personPrompt' }))
      return next(e)
    }
    const path = ctx.state.handoffPath
    if (path === undefined || e.command !== undefined || !(await isClearNext($, ctx))) return next(e)
    return next({ ...e, context: [...(e.context ?? []), clearingText(path)] })
  })

  // The person's message as the transcript keeps it: the last reply starts after it.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    const r = await next(e)
    if (ctx.isActive && e.agentId === undefined && isPersons({ origin: e.origin, isMeta: e.message.isMeta })) {
      await noteSince($, e.uuid)
    }
    return r
  })

  // The last reply's row at the top of a fresh session: a dim header, then the
  // reply drawn as a reply is. Drawn whether or not this session is active: a
  // resumed transcript brings the row back.
  on('ui.render', { plugin: 'auto-handoff', component: 'lastreply' }, ($, e) => {
    const { Box, Text, Markdown } = $.ui.resolve(e)
    return h(
      Box,
      { flexDirection: 'column' },
      h(Text, { dimColor: true }, REPLY_HEADER),
      h(Markdown, { text: replyTextOf(e.props) }),
    ) as RenderElement
  })

  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (ctx.isActive && e.agentId === undefined) await watch($, ctx, async () => ({ kind: 'turnStart' }))
    return r
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (!ctx.isActive || e.agentId !== undefined || r.deny !== undefined) return r
    const context = await watch($, ctx, async () => ({ kind: 'step', percent: await percentOf($, ctx) }))
    if (context.length === 0) return r
    return { ...r, context: [...(r.context ?? []), ...context] }
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (ctx.isActive && e.agentId === undefined) {
      await watch($, ctx, async () => ({
        kind: 'turnEnd',
        percent: await percentOf($, ctx),
        isAborted: e.isAborted,
        isHandoffWritten: await isHandoffWritten($, ctx),
      }))
    }
    return r
  })

  on('session.compact', async ($, e, next) => {
    if (!ctx.isActive) return next(e)
    const verdict = await verdictOf($, ctx, e.trigger, e.agentId === undefined)
    if (verdict === 'veto') return { skip: e.trigger === 'precompute' ? 'auto-handoff computes no summary ahead of time' : 'auto-handoff in progress' }
    if (verdict === 'enrich') {
      return next({ ...e, instructions: [e.instructions, COMPACT_INSTRUCTIONS].filter(Boolean).join('\n\n') })
    }
    return next(e)
  })
}

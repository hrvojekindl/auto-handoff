import type { On, RenderElement } from 'claude-code'
import { describe, expect, mock, test, tier } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { thresholdOf } from '../hooks/register'

tier('user')

const SESSION = { surface: 'terminal', isInteractive: true, cwd: '/work' } as const
const DIR = '/work/.claude/handoffs'
const SUMMARY = [{ role: 'user', text: 'summary', toolUses: [] }] as never
const TURN_END = { answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const
/** A background task's notification, as the engine submits it once the session is idle. */
const NOTIFICATION = { text: '<task-notification>build finished</task-notification>', origin: { kind: 'task-notification' }, wait: false } as never as {
  text: string
  origin: { kind: 'task-notification' }
  wait: false
}

type Hold = { reached: () => void; until: Promise<void> }

/** A hold for the world's double, the promise that it was reached, and its release. */
function hold(): { hold: Hold; reached: Promise<void>; release: () => void } {
  let reach = (): void => {}
  let release = (): void => {}
  const reached = new Promise<void>(r => (reach = r))
  const until = new Promise<void>(r => (release = r))
  return { hold: { reached: reach, until }, reached, release }
}

declare function setTimeout(run: () => void, ms: number): unknown
/** Real time enough for a hook that is not held to run its course. */
const aWhile = (): Promise<void> => new Promise(r => setTimeout(r, 20))

const WINDOW_VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'

type World = {
  percent: number
  submitted: { text: string; wait?: boolean }[]
  clears: number
  logs: string[]
  files: Map<string, { data: string; mtimeMs: number }>
  mode: string
  modeAfterLoad?: string
  refuseClear?: boolean
  sessionId: string
  breakdowns: number
  modelWindow: number
  /** The plugin's saved progress, as `$.state` keeps it across a reload. */
  progress?: unknown
  failIds?: boolean
  /** The plugin's own files, and the handoffs folder, by folder, as `$.fs.list` gives them. */
  sources: Map<string, { name: string; kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number; isLink: boolean }[]>
  /** The paths the plugin removed. */
  removed: string[]
  /** Removals fail: every one, or only the one at this path. */
  refuseRemove?: true | string
  reloads: number
  /** The status line text the engine was last handed to draw. */
  statusText?: string | null
  /** The clear leaves the session id as it was. */
  keepId?: boolean
  root: string
  clock: ReturnType<typeof mock.clock>
  /** The transcript, oldest first, as `$.session.messages` reads it. */
  rows: { role: 'user' | 'assistant'; text: string; toolUses: never[]; uuid: string }[]
  /** The rows the plugin appended, with how many prompts had been submitted then. */
  appended: { type: string; name?: string; text: string; data?: unknown; submittedBefore: number }[]
  /** The plugin's own rows are refused. */
  refuseAppend?: boolean
  /** The plugin's other `$.state` values, by key. */
  kept: Map<string, unknown>
  /** The slash commands the plugin declared. */
  commands: { name: string; description: string; argumentHint?: string }[]
  /** No response yet: the context has not been measured. */
  isUnmeasured?: boolean
  /** The next `$.fs.stat` says it is reached, then waits: a hook still in flight when another fires. */
  holdStat?: Hold
  /** The process's environment; the compaction window follows its variable, as the engine has it. */
  env: Map<string, string>
  /** The engine holds the plugin's writes to the environment. */
  refuseEnv?: boolean
  /** The next write of the window's variable, or read of the window (a breakdown), says it is reached, then waits. */
  holdEnv?: Hold
  holdBreakdown?: Hold
}

/**
 * Answers the engine beneath the plugin from memory. `stored` seeds the
 * plugin's store; `false` leaves the store to the test (seenStore).
 */
function world(on: On, percent = 10, stored: Record<string, unknown> | false = {}, now = 0): World {
  if (stored !== false) mock.store(on, stored)
  const w: World = {
    percent,
    submitted: [],
    clears: 0,
    logs: [],
    files: new Map(),
    mode: 'bypassPermissions',
    sessionId: 's1',
    sources: new Map([
      ['hooks', [source('register.ts'), source('machine.ts')]],
      ['types', [source('index.d.ts')]],
      ['.claude-plugin', [source('plugin.json')]],
    ]),
    reloads: 0,
    removed: [],
    root: '/work',
    breakdowns: 0,
    modelWindow: 1_000_000,
    clock: mock.clock(on, { now }),
    rows: [],
    appended: [],
    kept: new Map(),
    commands: [],
    env: new Map(),
  }
  on('env.get', (_$, e) => ({ value: w.env.get(e.name) }))
  on('env.set', async (_$, e) => {
    const held = e.name === WINDOW_VAR ? w.holdEnv : undefined
    if (held) {
      w.holdEnv = undefined
      held.reached()
      await held.until
    }
    if (w.refuseEnv) return { value: { deny: 'held by the organization' } }
    if (e.value === undefined) w.env.delete(e.name)
    else w.env.set(e.name, e.value)
    return { value: {} }
  })
  on('session.messages', (_$, e) => {
    const last = (e as { last?: number }).last
    return { value: last === undefined ? w.rows : w.rows.slice(-last) } as never
  })
  on('session.append', (_$, e, next) => {
    const { message } = e
    if (e.door !== 'note') return next(e)
    if (w.refuseAppend) return { deny: 'appends are off' }
    const text = message.content.map(b => (b.type === 'text' ? b.text : '')).join('')
    w.appended.push({ type: message.type, name: message.name, text, data: message.data, submittedBefore: w.submitted.length })
    return next(e)
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  // As the engine has it: `context.percent` is over the model's 1M window; the
  // compaction window (400k here, unless the variable sizes it) only comes
  // with a breakdown. `w.percent` is of 400k.
  on('session.usage', async (_$, e) => {
    if (w.isUnmeasured) return { value: { startedAt: 0, context: { window: w.modelWindow }, rateLimits: [] } }
    const tokens = w.percent * 4000
    const isBreakdown = Boolean((e as { breakdown?: string } | undefined)?.breakdown)
    if (isBreakdown) w.breakdowns += 1
    const compact = Math.min(w.modelWindow, Number(w.env.get(WINDOW_VAR) ?? 400_000))
    const breakdown = isBreakdown
      ? ({ rawMaxTokens: compact, maxTokens: compact, totalTokens: tokens, percentage: (100 * tokens) / compact } as never)
      : undefined
    const held = isBreakdown ? w.holdBreakdown : undefined
    if (held) {
      w.holdBreakdown = undefined
      held.reached()
      await held.until
    }
    return {
      value: {
        startedAt: 0,
        context: { window: w.modelWindow, tokens, percent: Math.round((100 * tokens) / w.modelWindow), breakdown },
        rateLimits: [],
      },
    }
  })
  on('session.root', () => ({ value: w.root }))
  on('session.id', () => {
    if (w.failIds) throw new Error('no session id')
    return { value: w.sessionId }
  })
  on('prompt.submit', (_$, e) => {
    w.submitted.push({ text: e.text, wait: (e as { wait?: boolean }).wait })
    return { text: e.text, context: e.context }
  })
  on('command.run', { command: 'clear' }, () => {
    if (w.refuseClear) throw new Error('a dialog is open')
    w.clears += 1
    if (!w.keepId) w.sessionId = `s${w.clears + 1}`
    if (w.modeAfterLoad) w.mode = w.modeAfterLoad
    return { text: '' }
  })
  on('state.get', (_$, e, next) => {
    const { plugin, key } = e as { plugin: string; key: string }
    if (plugin === 'engine' && key === 'mode') return { value: { value: w.mode, version: 1 } }
    if (plugin === 'auto-handoff' && key === 'progress') return { value: { value: w.progress, version: 1 } }
    if (plugin === 'auto-handoff') return { value: { value: w.kept.get(key), version: 1 } }
    return next(e)
  })
  on('state.set', (_$, e, next) => {
    const { plugin, key, value } = e as { plugin: string; key: string; value: unknown }
    if (plugin !== 'auto-handoff') return next(e)
    if (key !== 'progress') {
      w.kept.set(key, value)
      return { value: { isSet: true, version: 2 } }
    }
    w.progress = value
    return { value: { isSet: true, version: 2 } }
  })
  on('ui.log', (_$, e) => {
    w.logs.push((e as { text: string }).text)
    return { value: undefined }
  })
  on('fs.write', (_$, e) => {
    const { path, text } = e as { path: string; text: string }
    w.files.set(path, { data: text, mtimeMs: Number.MAX_SAFE_INTEGER })
    return { value: undefined }
  })
  on('fs.list', (_$, e) => {
    const path = (e as { path?: string }).path ?? ''
    const dir = [...w.sources.keys()].find(d => path.endsWith(`/${d}`))
    return { value: (dir === undefined ? undefined : w.sources.get(dir)) ?? [] }
  })
  on('fs.remove', (_$, e) => {
    const { path } = e as { path: string }
    if (w.refuseRemove === true || w.refuseRemove === path) throw new Error('EPERM')
    w.removed.push(path)
    return { value: undefined }
  })
  on('command.run', { command: 'reload-plugins' }, () => {
    w.reloads += 1
    return { text: '' }
  })
  on('fs.exists', (_$, e) => ({ value: w.files.has((e as { path: string }).path) }))
  on('fs.stat', async (_$, e) => {
    const hold = w.holdStat
    w.holdStat = undefined
    if (hold) {
      hold.reached()
      await hold.until
    }
    const f = w.files.get((e as { path: string }).path)
    if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return { value: { kind: 'file', size: f.data.length, mtimeMs: f.mtimeMs, isLink: false } }
  })
  on('tool.call', () => ({ result: 'ran' }))
  on('turn.complete', () => ({ text: '' }))
  on('command.register', (_$, e) => {
    const spec = e as { name: string; description: string; argumentHint?: string }
    w.commands.push(spec)
    return { value: { command: spec.name } }
  })
  // The engine's own status line. It draws `text` with its colours; a Text a
  // hook returns may not hold escape sequences, so this one notes the text it
  // was handed and draws it plain.
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    const { text } = e.props as { text: string | null }
    w.statusText = text
    const { Text } = $.ui.resolve(e)
    return h(Text, null, (text ?? '').replace(/\x1b\[[0-9;]*m/g, '')) as RenderElement
  })
  return w
}

/**
 * The plugin's store, as mock.store keeps it, with every value written to it
 * noted: for a test that looks at a record the plugin wrote and then removed.
 */
function seenStore(on: On): unknown[] {
  const held = new Map<string, { value: unknown; version: number }>()
  const written: unknown[] = []
  let version = 0
  const isStale = (key: string, ifVersion?: number) => ifVersion !== undefined && (held.get(key)?.version ?? 0) !== ifVersion
  // Answered with its version, as the engine reads a store; it drops the version for a plain read.
  on('store.get', (_$, e) => {
    const entry = held.get((e as { key: string }).key)
    return { value: entry?.value, version: entry?.version ?? 0 }
  })
  on('store.set', (_$, e) => {
    const { key, value, ifVersion } = e as { key: string; value: unknown; ifVersion?: number }
    if (isStale(key, ifVersion)) return { value: { isSet: false, version: held.get(key)?.version ?? 0 } }
    version += 1
    held.set(key, { value, version })
    written.push(value)
    return { value: { isSet: true, version } }
  })
  on('store.delete', (_$, e) => {
    const { key, ifVersion } = e as { key: string; ifVersion?: number }
    if (isStale(key, ifVersion) || !held.has(key)) return { value: { isDeleted: false, version: held.get(key)?.version ?? 0 } }
    held.delete(key)
    return { value: { isDeleted: true, version: 0 } }
  })
  on('store.keys', () => ({ value: [...held.keys()] }))
  return written
}

function source(name: string) {
  return { name, kind: 'file' as const, size: 100, mtimeMs: 1, isLink: false }
}

const LINE = { text: 'A │ B' as string | null, isManaged: false, isWorking: false, maxRows: 5, columns: 200 }

/** The status line text the terminal is handed to draw, through the plugin. */
async function statusLine($: Engine, w: World, props: Partial<typeof LINE> = {}): Promise<string | null | undefined> {
  w.statusText = undefined
  const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: { ...LINE, ...props } })
  await ui.unmount()
  return w.statusText
}

/** Saves one of the plugin's files: a new time and size. */
function edit(w: World, dir = 'hooks', name = 'register.ts') {
  const entries = w.sources.get(dir)!
  w.sources.set(dir, entries.map(e => (e.name === name ? { ...e, mtimeMs: e.mtimeMs + 1, size: e.size + 1 } : e)))
}

const PATH_RE = /\/work\/\.claude\/handoffs\/[0-9-]+\.md/
const pathIn = (texts: readonly string[] = []) => texts.join('\n').match(PATH_RE)?.[0]
type Ran = { context?: readonly string[] }

describe('register', () => {
  test('thresholdOf: default 70, parses, clamps 10..94', () => {
    expect(thresholdOf(undefined)).toBe(70)
    expect(thresholdOf('abc')).toBe(70)
    expect(thresholdOf('80')).toBe(80)
    expect(thresholdOf(65)).toBe(65)
    expect(thresholdOf('3')).toBe(10)
    expect(thresholdOf('99')).toBe(94)
  })

  test('thresholdOf: tokens', () => {
    expect(thresholdOf('400k')).toBe(400_000)
    expect(thresholdOf(' 0.4M ')).toBe(400_000)
    expect(thresholdOf(400_000)).toBe(400_000)
    expect(thresholdOf('20k')).toBe(100_000)
    // Not a threshold as written: read as the number it starts with, a percentage.
    expect(thresholdOf('4000%')).toBe(94)
  })

  test('below threshold nothing happens', async ($, on) => {
    const w = world(on, 50)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    expect(w.submitted).toEqual([])
  })

  test('threshold crossed mid-turn submits wrap-up', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    expect(w.submitted).toEqual([])
    expect(ran.context?.length).toBe(1)
    expect(ran.context?.[0]).toContain('[auto-handoff]')
    expect(ran.context?.[0]).toContain(`${DIR}/`)
    expect(w.files.get(`${DIR}/.gitignore`)?.data).toBe('*\n')
    expect(w.logs.some(l => l.startsWith('context at 71%'))).toBe(true)
    expect(w.logs.some(l => l.startsWith('auto-handoff:'))).toBe(false)
  })

  test('turn end with handoff written clears and resumes', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    const path = pathIn(ran.context)!
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    const resume = w.submitted.at(-1)!
    expect(resume.text).toContain(path)
    expect(resume.text).toContain('fresh session')
  })

  test('a changed permission mode after the clear is reported', async ($, on) => {
    const w = world(on, 71)
    w.modeAfterLoad = 'default'
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.logs.some(l => l.includes('bypassPermissions') && l.includes('default'))).toBe(true)
  })

  test('turn end without a handoff sends one reminder', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    expect(w.submitted.length).toBe(1)
    expect(w.submitted[0]?.text).toContain('was not written')
    expect(w.clears).toBe(0)
  })

  test('auto compaction vetoed while wrapping', async ($, on) => {
    const w = world(on, 71)
    on('session.compact', () => ({ messages: SUMMARY }))
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    const r = await $.session.compact({ trigger: 'auto', messages: SUMMARY })
    expect(r).toEqual({ skip: 'auto-handoff in progress' })
  })

  test('auto compaction enriched when armed', async ($, on) => {
    const w = world(on, 50)
    let told: string | undefined
    on('session.compact', (_$, e) => {
      told = e.instructions
      return { messages: SUMMARY }
    })
    await $.session.start(SESSION)
    await $.session.compact({ trigger: 'auto', messages: SUMMARY })
    await w.clock.settle()
    expect(told).toContain('handoff')
  })

  test('a summary computed ahead of time is refused, so none waits to be installed', async ($, on) => {
    const w = world(on, 81)
    let isComputed = false
    on('session.compact', () => {
      isComputed = true
      return { messages: SUMMARY }
    })
    await $.session.start(SESSION)
    const r = await $.session.compact({ trigger: 'precompute', messages: SUMMARY })
    await w.clock.settle()
    expect(r.skip).toBeDefined()
    expect(isComputed).toBe(false)
  })

  test('subagent events ignored', async ($, on) => {
    const w = world(on, 90)
    let told: string | undefined = 'untouched'
    on('session.compact', (_$, e) => {
      told = e.instructions
      return { messages: SUMMARY }
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make', agentId: 'a1' } as never)
    await $.turn.complete({ ...TURN_END, agentId: 'a1' })
    await $.session.compact({ trigger: 'auto', messages: SUMMARY, agentId: 'a1' })
    await w.clock.settle()
    expect(w.submitted).toEqual([])
    expect(told).toBeUndefined()
  })

  test('a headless run (-p, SDK) is left alone', async ($, on) => {
    const w = world(on, 90)
    let told: string | undefined = 'untouched'
    on('session.compact', (_$, e) => {
      told = e.instructions
      return { messages: SUMMARY }
    })
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await $.turn.complete(TURN_END)
    await $.session.compact({ trigger: 'auto', messages: SUMMARY })
    await w.clock.settle()
    expect(ran.context).toBeUndefined()
    expect(w.submitted).toEqual([])
    expect(w.files.size).toBe(0)
    expect(told).toBeUndefined()
  })

  test('the reminder waits while the session is busy, then is sent', async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    await $.session.state({ status: 'busy' } as never)
    await $.turn.complete(TURN_END)
    await w.clock.advance(10_000)
    expect(w.submitted).toEqual([])
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.submitted).toHaveLength(1)
    expect(w.submitted[0]?.text).toContain('was not written')
  })

  test('a reminder still waiting when another turn writes the handoff is never sent; the clear goes ahead', async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    // A background task's turn takes the session as the wrap-up turn ends, and writes the handoff.
    await $.session.state({ status: 'busy' } as never)
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete({ ...TURN_END, turnId: 't2' })
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.submitted.some(s => s.text.includes('was not written'))).toBe(false)
    expect(w.clears).toBe(1)
  })

  test('no handoff after the reminder: stands down and tells Claude to carry on', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    expect(w.submitted).toHaveLength(2)
    expect(w.submitted[1]?.text).toContain('carry on')
    expect(w.clears).toBe(0)
  })

  test("a message from the person during the wrap-up stops the clear; the handoff is asked for again", async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    await $.prompt.submit({ text: 'also rename the flag', origin: { kind: 'composer' }, wait: false } as never)
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(0)
    expect(w.logs.some(l => l.includes('a message arrived during the handoff'))).toBe(true)
    expect(w.submitted.at(-1)?.text).toContain('being handed off')
  })

  test("the plugin's own prompts do not count as the person's", async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await handedOff($, w)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
  })

  test('an error in the clear stands down instead of sticking', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    w.failIds = true
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(0)
    expect(w.logs.some(l => l.includes('leaving this one to compaction'))).toBe(true)
    expect(w.submitted.at(-1)?.text).toContain('carry on')
    expect(await slash($, 'now')).toContain('asking Claude to write a handoff')
  })

  test('/handoff now starts a handoff', async ($, on) => {
    const w = world(on, 20)
    await $.session.start(SESSION)
    // The engine leads a plugin command's output with the plugin's name.
    expect(await slash($, 'now')).toBe('asking Claude to write a handoff; the session is cleared and resumed once it is written')
    await w.clock.settle()
    expect(w.submitted.length).toBe(1)
    expect(w.submitted[0]?.text).toContain('/handoff')
  })

  test('/handoff alone starts nothing: it says where things stand and how to use it', async ($, on) => {
    const w = world(on, 20)
    await $.session.start(SESSION)
    const text = await slash($)
    await w.clock.settle()
    expect(text.split('\n')[0]).toBe('on — hands off when the context reaches 70% (now 20%), from your settings')
    expect(text).toContain('`/handoff now`')
    expect(w.submitted).toEqual([])
    expect(w.clears).toBe(0)
  })

  test('/handoff now during a wrap-up says one is under way, and asks for nothing more', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
    const logged = w.logs.length
    expect(await slash($, 'now')).toBe('a handoff is already under way')
    await w.clock.settle()
    expect(w.submitted).toEqual([])
    expect(w.logs.slice(logged)).toEqual([])
  })

  test('/handoff alone during a wrap-up says one is under way', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    expect((await slash($)).split('\n')[0]).toContain('a handoff is under way')
    await w.clock.settle()
    expect(w.submitted).toEqual([])
  })
})

/** Crosses the threshold mid-turn, writes the handoff, ends the turn. */
async function handedOff($: Engine, w: World) {
  const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
  await w.clock.settle()
  const path = pathIn(ran.context)!
  w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
  await $.turn.complete(TURN_END)
  return path
}

describe('register, old handoffs', () => {
  const DAY = 86_400_000
  const NOW = Date.UTC(2026, 11, 21, 12)
  const entry = (name: string, days: number, kind: 'file' | 'dir' | 'other' = 'file', isLink = false) => ({
    name,
    kind,
    size: 10,
    mtimeMs: NOW - days * DAY,
    isLink,
  })

  test('a wrap-up removes its own handoff files over 30 days old, and keeps newer ones and other names', async ($, on) => {
    const w = world(on, 71, {}, NOW)
    w.sources.set('handoffs', [
      entry('2026-11-01-101010.md', 50),
      entry('2026-11-21-120000.md', 30.5),
      entry('2026-12-01-101010.md', 20),
      entry('2026-11-02-090000-ledger.md', 49),
      entry('notes.md', 60),
      entry('.gitignore', 60),
    ])
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    expect(pathIn(ran.context)).toBeDefined()
    expect(w.removed.sort()).toEqual([`${DIR}/2026-11-01-101010.md`, `${DIR}/2026-11-21-120000.md`])
  })

  test('a link or a folder with a handoff name is left alone', async ($, on) => {
    const w = world(on, 71, {}, NOW)
    w.sources.set('handoffs', [entry('2026-10-01-101010.md', 80, 'other', true), entry('2026-10-02-101010.md', 80, 'dir')])
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    expect(w.removed).toEqual([])
  })

  test('a removal that fails does not stop the wrap-up', async ($, on) => {
    const w = world(on, 71, {}, NOW)
    w.refuseRemove = true
    w.sources.set('handoffs', [entry('2026-10-01-101010.md', 80)])
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    const path = pathIn(ran.context)!
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
  })

  test('a removal that fails does not stop the others', async ($, on) => {
    const w = world(on, 71, {}, NOW)
    w.refuseRemove = `${DIR}/2026-10-01-101010.md`
    w.sources.set('handoffs', [entry('2026-10-01-101010.md', 80), entry('2026-10-02-101010.md', 79)])
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    expect(w.removed).toEqual([`${DIR}/2026-10-02-101010.md`])
  })
})

describe('register, measuring', () => {
  test('the compaction window is read once, not on every tool call', async ($, on) => {
    const w = world(on, 30)
    await $.session.start(SESSION)
    for (let i = 0; i < 5; i++) await $.tool.call({ tool: 'Bash', command: 'make' })
    expect(w.breakdowns).toBe(1)
  })

  test('it is read again after a minute', async ($, on) => {
    const w = world(on, 30)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.advance(61_000)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    expect(w.breakdowns).toBe(2)
  })

  test('it is read again when the model window changes', async ($, on) => {
    const w = world(on, 30)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    w.modelWindow = 200_000
    await $.tool.call({ tool: 'Bash', command: 'make' })
    expect(w.breakdowns).toBe(2)
  })
})

describe('register, clearing', () => {
  test('a refused /clear is retried, then given up after 60 s with a notice', async ($, on) => {
    const w = world(on, 71)
    w.refuseClear = true
    await $.session.start(SESSION)
    await handedOff($, w)
    await w.clock.advance(65_000)
    expect(w.clears).toBe(0)
    expect(w.logs.filter(l => l.includes('could not start a fresh session ('))).toHaveLength(1)
    expect(w.logs.some(l => l.includes('leaving this one to compaction'))).toBe(true)
    expect(w.submitted.some(s => s.text.includes('fresh session continuing'))).toBe(false)
  })

  test("a background task's turn before the clear holds it until the turn ends, and Claude is told", async ($, on) => {
    const w = world(on, 71)
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    const path = await handedOff($, w)
    await $.session.state({ status: 'busy' } as never)
    const entered = await $.prompt.submit(NOTIFICATION)
    await $.turn.start({ text: NOTIFICATION.text, turnId: 't2' })
    await w.clock.advance(5_000)
    expect(w.clears).toBe(0)
    expect(entered.context?.join('\n')).toContain(path)
    expect(entered.context?.join('\n')).toContain('cleared')
    await $.turn.complete({ ...TURN_END, turnId: 't2' })
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.filter(x => x.text.includes(path) && x.text.includes('fresh session continuing'))).toHaveLength(1)
  })

  test("a background task's prompt that arrives while the wrap-up turn's end is still being handled is told too", async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    const path = pathIn(ran.context)!
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    let release = () => {}
    let reached = () => {}
    const isReached = new Promise<void>(resolve => (reached = resolve))
    w.holdStat = { reached, until: new Promise<void>(resolve => (release = resolve)) }
    const ending = $.turn.complete(TURN_END)
    await isReached
    await $.session.state({ status: 'busy' } as never)
    const entered = await $.prompt.submit(NOTIFICATION)
    release()
    await ending
    expect(entered.context?.join('\n')).toContain(path)
    await $.turn.complete({ ...TURN_END, turnId: 't2' })
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
  })

  test("a background task's prompt during the wrap-up, before the handoff is written, is passed on as it is", async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await w.clock.settle()
    const entered = await $.prompt.submit(NOTIFICATION)
    expect(entered.context).toBeUndefined()
  })

  test('a message from the person before the clear still calls it off', async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    await handedOff($, w)
    await $.session.state({ status: 'busy' } as never)
    await $.prompt.submit({ text: 'wait, one more thing', origin: { kind: 'composer' }, wait: false } as never)
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(0)
    expect(w.logs.some(l => l.includes('a message arrived during the handoff'))).toBe(true)
  })

  test("a background task's prompt with no clear pending is passed on as it is", async ($, on) => {
    const w = world(on, 50)
    await $.session.start(SESSION)
    const entered = await $.prompt.submit(NOTIFICATION)
    await w.clock.settle()
    expect(entered.context).toBeUndefined()
  })

  test('a refused clear tells Claude to carry on in this session', async ($, on) => {
    const w = world(on, 71)
    w.refuseClear = true
    await $.session.start(SESSION)
    await handedOff($, w)
    await w.clock.advance(65_000)
    expect(w.submitted.at(-1)?.text).toContain('carry on')
  })

  test('a clear after a long busy wait still resumes', async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' } as never)
    const path = await handedOff($, w)
    await w.clock.advance(600_000)
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.filter(x => x.text.includes(path) && x.text.includes('fresh session continuing'))).toHaveLength(1)
  })

  test('a resume is still sent when the session id never changes after the clear', async ($, on) => {
    const w = world(on, 71)
    w.keepId = true
    await $.session.start(SESSION)
    const path = await handedOff($, w)
    await w.clock.advance(15_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.filter(x => x.text.includes(path) && x.text.includes('fresh session continuing'))).toHaveLength(1)
  })

  test('the clear waits while the session is busy', async ($, on) => {
    const w = world(on, 71)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' } as never)
    await handedOff($, w)
    await w.clock.advance(600_000)
    expect(w.clears).toBe(0)
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
  })
})

describe('register, resume across a reload', () => {
  const pending = (over: Record<string, unknown> = {}) => ({
    'pending-resume:s1': { path: '/work/.claude/handoffs/2026-12-10-091409.md', root: '/work', fromSession: 's1', at: 0, ...over },
  })

  test('the normal path resumes once and leaves no pending record', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const path = await handedOff($, w)
    await w.clock.advance(5_000)
    const resumes = () => w.submitted.filter(s => s.text.includes(path) && s.text.includes('fresh session continuing'))
    expect(resumes()).toHaveLength(1)
    w.sessionId = 's9'
    await $.session.start(SESSION)
    await w.clock.advance(15_000)
    expect(resumes()).toHaveLength(1)
  })

  test('a plugin loaded after the clear claims the pending record and resumes', async ($, on) => {
    const w = world(on, 5, pending())
    w.sessionId = 's2'
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.submitted).toHaveLength(1)
    expect(w.submitted[0]?.text).toContain('2026-12-10-091409.md')
    expect(w.logs.some(l => l.includes('resuming in a fresh session'))).toBe(true)
  })

  test('a pending record waits for the session id to change, then resumes', async ($, on) => {
    const w = world(on, 5, pending())
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.submitted).toEqual([])
    w.sessionId = 's2'
    await w.clock.advance(2_000)
    expect(w.submitted).toHaveLength(1)
  })

  test('a stale pending record (over 30 seconds old) is dropped, not resumed', async ($, on) => {
    const w = world(on, 5, pending({ at: -31_000 }))
    w.sessionId = 's2'
    await $.session.start(SESSION)
    await w.clock.advance(15_000)
    expect(w.submitted).toEqual([])
  })

  test("another project's pending record is left alone", async ($, on) => {
    const w = world(on, 5, pending({ root: '/elsewhere' }))
    w.sessionId = 's2'
    await $.session.start(SESSION)
    await w.clock.advance(15_000)
    expect(w.submitted).toEqual([])
  })
})

describe('register, another process', () => {
  test("the instance that cleared resumes its own handoff and leaves another process's record alone", async ($, on) => {
    const other = { path: '/elsewhere/.claude/handoffs/other.md', root: '/elsewhere', fromSession: 'p2', at: 0 }
    const w = world(on, 71, { 'pending-resume:p2': other })
    await $.session.start(SESSION)
    const path = await handedOff($, w)
    await w.clock.advance(15_000)
    const resumes = w.submitted.filter(x => x.text.includes('fresh session continuing'))
    expect(resumes).toHaveLength(1)
    expect(resumes[0]?.text).toContain(path)
    // The other project's record is still there for its own session to claim.
    w.root = '/elsewhere'
    w.sessionId = 'p3'
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.submitted.at(-1)?.text).toContain('other.md')
  })
})

describe('register, after a reload', () => {
  const P = '/work/.claude/handoffs/2026-12-10-091409.md'

  test('progress is saved where a reloaded copy reads it', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(w.progress).toEqual({ phase: 'wrapping', handoffPath: pathIn(ran.context), requestedAt: 0 })
  })

  test('a reload during the wrap-up keeps the handoff going', async ($, on) => {
    const w = world(on, 71)
    w.progress = { phase: 'wrapping', handoffPath: P, requestedAt: 0 }
    w.files.set(P, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.session.start(SESSION)
    await w.clock.settle()
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.filter(x => x.text.includes(P) && x.text.includes('fresh session continuing'))).toHaveLength(1)
  })

  test('a reload while clearing runs the clear the old copy was waiting to run', async ($, on) => {
    const w = world(on, 71)
    w.progress = { phase: 'clearing', handoffPath: P, requestedAt: 0 }
    await $.session.start(SESSION)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.filter(x => x.text.includes(P))).toHaveLength(1)
  })

  test('a reload after the old copy issued the clear does not clear again', async ($, on) => {
    const w = world(on, 71, { 'pending-resume:s1': { path: P, root: '/work', fromSession: 's1', at: 0 } })
    w.progress = { phase: 'clearing', handoffPath: P, requestedAt: 0 }
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.submitted).toEqual([])
    w.sessionId = 's2'
    await w.clock.advance(2_000)
    expect(w.clears).toBe(0)
    expect(w.submitted.filter(x => x.text.includes(P))).toHaveLength(1)
  })
})

describe('register, auto update', () => {
  test("a change to the plugin's code reloads the plugins once it has settled", async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    edit(w)
    await w.clock.advance(30_000)
    expect(w.reloads).toBe(0)
    await w.clock.advance(30_000)
    expect(w.reloads).toBe(1)
    expect(w.logs.some(l => l.includes('reloading'))).toBe(true)
    await w.clock.advance(120_000)
    expect(w.reloads).toBe(1)
  })

  test('an edit still going on is waited out', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    edit(w)
    await w.clock.advance(30_000)
    edit(w, 'types', 'index.d.ts')
    await w.clock.advance(30_000)
    expect(w.reloads).toBe(0)
    await w.clock.advance(30_000)
    expect(w.reloads).toBe(1)
  })

  test('no change, no reload', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await w.clock.advance(300_000)
    expect(w.reloads).toBe(0)
  })

  test('the reload waits while the session is busy', async ($, on) => {
    const w = world(on, 10)
    on('session.state', (_$, e) => ({ status: e.status }))
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' } as never)
    edit(w)
    await w.clock.advance(120_000)
    expect(w.reloads).toBe(0)
    await $.session.state({ status: 'idle' } as never)
    await w.clock.advance(30_000)
    expect(w.reloads).toBe(1)
  })

  test('the reload waits while a handoff is under way', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    edit(w)
    await w.clock.advance(120_000)
    expect(w.reloads).toBe(0)
  })

  test('a headless run does not watch', async ($, on) => {
    const w = world(on, 10)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    edit(w)
    await w.clock.advance(120_000)
    expect(w.reloads).toBe(0)
  })
})

describe('register, status mark', () => {
  test('a watching session ends the status line with the fill bar and the mark', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[32m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
  })

  test('fillBar: false leaves the bar out', { options: { fillBar: false } }, async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m⇄ handoff\x1b[0m')
  })

  test('before the first response the fill is not known: the mark alone', async ($, on) => {
    const w = world(on, 10)
    w.isUnmeasured = true
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m⇄ handoff\x1b[0m')
  })

  test("the bar's colours follow the threshold in force", { options: { threshold: '60' } }, async ($, on) => {
    const w = world(on, 55)
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toContain('\x1b[38;5;208m█████░░░░░ 55%\x1b[0m')
    await slash($, 'threshold 80')
    expect(await statusLine($, w)).toContain('\x1b[33m█████░░░░░ 55%\x1b[0m')
  })

  test('a handoff under way shows wrapping up', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    expect(await statusLine($, w)).toContain('\x1b[33m⇄ wrapping up')
  })

  test('a stand-down shows the red mark', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    w.progress = { phase: 'stood_down' }
    expect(await statusLine($, w)).toContain('\x1b[31m⇄ handoff off')
  })

  test('/handoff off dims the line; /handoff on brings the colours back', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'off')
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ off\x1b[0m')
    await slash($, 'on')
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[32m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
  })

  test('off with fillBar: false: the off mark alone', { options: { enabled: false, fillBar: false } }, async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m⇄ off\x1b[0m')
  })

  test('off before the first response: the off mark alone', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 10)
    w.isUnmeasured = true
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m⇄ off\x1b[0m')
  })

  test('off over a stood-down session shows off', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'off')
    w.progress = { phase: 'stood_down' }
    const line = await statusLine($, w)
    expect(line).toContain('\x1b[2m⇄ off')
    expect(line).not.toContain('\x1b[31m')
  })

  test('a handoff asked for while off shows wrapping up, in colour', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'now')
    const line = await statusLine($, w)
    expect(line).toContain('\x1b[33m⇄ wrapping up')
    expect(line).toContain('\x1b[32m█')
  })

  test('no status output: the mark alone', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w, { text: null })).toBe('\x1b[32m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
  })

  test('no row to spare: the line is left as the command printed it', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w, { maxRows: 0 })).toBe('A │ B')
  })

  test('a status line drawn before the session started gets the mark once it starts', async ($, on) => {
    const w = world(on, 10)
    const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: LINE })
    expect(w.statusText).toBe('A │ B')
    await $.session.start(SESSION)
    await ui.find({ type: 'Text' })
    expect(w.statusText).toBe('A │ B │ \x1b[32m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
    await ui.unmount()
  })

  test('a reloaded copy turned off with /handoff off redraws the line as off once that is restored', async ($, on) => {
    const w = world(on, 10)
    w.kept.set('overrides', { isOff: true })
    const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: LINE })
    await $.session.start(SESSION)
    await w.clock.settle()
    await ui.find({ type: 'Text' })
    expect(w.statusText).toBe('A │ B │ \x1b[2m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ off\x1b[0m')
    await ui.unmount()
  })

  test('a reloaded copy turned on with /handoff on redraws the line in colour once that is restored', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 10)
    w.kept.set('overrides', { isOff: false })
    const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: LINE })
    await $.session.start(SESSION)
    await w.clock.settle()
    await ui.find({ type: 'Text' })
    expect(w.statusText).toBe('A │ B │ \x1b[32m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
    await ui.unmount()
  })

  test('a copy loaded after the clear redraws the line with the choices the handoff carried', async ($, on) => {
    const record = { path: '/work/.claude/handoffs/2026-12-10-091409.md', root: '/work', fromSession: 's1', at: 0, overrides: { isOff: true } }
    const w = world(on, 5, { 'pending-resume:s1': record })
    w.sessionId = 's2'
    const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: LINE })
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    await ui.find({ type: 'Text' })
    expect(w.statusText).toBe('A │ B │ \x1b[2m░░░░░░░░░░ 5%\x1b[0m \x1b[2m⇄ off\x1b[0m')
    await ui.unmount()
  })

  test('a headless run leaves the status line alone', async ($, on) => {
    const w = world(on, 10)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    expect(await statusLine($, w)).toBe('A │ B')
  })
})

const said = (uuid: string, text: string) => ({ role: 'assistant' as const, text, toolUses: [] as never[], uuid })

/** The person's message, as the transcript keeps it and the engine appends it. */
async function personSays($: Engine, w: World, uuid: string, text: string) {
  w.rows.push({ role: 'user', text, toolUses: [], uuid })
  await $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text }] },
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid,
  } as never)
}

describe('register, the last reply', () => {
  test("the fresh session opens with what Claude wrote since the person's last message", async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    w.rows.push(said('a0', 'An answer to an earlier question.'))
    await personSays($, w, 'p1', 'fix the login bug')
    w.rows.push(said('a1', 'Found it: the token check was inverted.'), said('a2', 'Running the tests now.'))
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await w.clock.settle()
    // The wrap-up's own words are not the reply.
    w.rows.push(said('a3', 'Handoff written.'))
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)

    expect(w.appended).toHaveLength(1)
    const row = w.appended[0]!
    expect(row.type).toBe('system')
    expect(row.name).toBe('auto-handoff.lastreply')
    expect(row.data).toEqual({ text: 'Found it: the token check was inverted.\n\nRunning the tests now.' })
    expect(row.text).toContain('Running the tests now.')
    const resumeAt = w.submitted.findIndex(s => s.text.includes('fresh session continuing'))
    expect(resumeAt).toBeGreaterThanOrEqual(row.submittedBefore)
  })

  test('a handoff at the end of a turn keeps that turn\'s answer', async ($, on) => {
    const w = world(on, 50)
    await $.session.start(SESSION)
    await personSays($, w, 'p1', 'what does the flag do?')
    w.rows.push(said('a1', 'It turns the cache off.'))
    w.percent = 72
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    const path = pathIn(w.submitted.map(s => s.text))!
    w.rows.push(said('a2', 'Handoff written.'))
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.appended.map(r => r.data)).toEqual([{ text: 'It turns the cache off.' }])
  })

  test("the person's last message, recorded by an earlier copy of the plugin, still bounds the reply", async ($, on) => {
    const w = world(on, 71)
    w.kept.set('since', 'p1')
    w.rows.push(said('a0', 'Before.'), { role: 'user', text: 'go on', toolUses: [], uuid: 'p1' }, said('a1', 'After.'))
    await $.session.start(SESSION)
    await handedOff($, w)
    await w.clock.advance(5_000)
    expect(w.appended.map(r => r.data)).toEqual([{ text: 'After.' }])
  })

  test('nothing written since the person\'s message: no row, and the session still resumes', async ($, on) => {
    const w = world(on, 20)
    await $.session.start(SESSION)
    await personSays($, w, 'p1', 'hand off now please')
    await slash($, 'now')
    await w.clock.settle()
    const path = pathIn(w.submitted.map(s => s.text))!
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.appended).toEqual([])
    expect(w.submitted.at(-1)?.text).toContain('fresh session continuing')
  })

  test('a plugin loaded after the clear shows the reply the clearing copy kept', async ($, on) => {
    const record = { path: '/work/.claude/handoffs/2026-12-10-091409.md', root: '/work', fromSession: 's1', at: 0, reply: 'Fixed it.' }
    const w = world(on, 5, { 'pending-resume:s1': record })
    w.sessionId = 's2'
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.appended.map(r => r.data)).toEqual([{ text: 'Fixed it.' }])
    expect(w.submitted).toHaveLength(1)
  })

  test('a refused row does not stop the resume', async ($, on) => {
    const w = world(on, 71)
    w.refuseAppend = true
    await $.session.start(SESSION)
    w.rows.push(said('a1', 'Working.'))
    await handedOff($, w)
    await w.clock.advance(5_000)
    expect(w.submitted.at(-1)?.text).toContain('fresh session continuing')
  })
})

describe('register, disabled', () => {
  test('disabled does nothing', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 90)
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'make' })
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    expect(w.submitted).toEqual([])
  })

  test('disabled: the bar and the mark stay, dim, the mark saying off', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[2m█░░░░░░░░░ 10%\x1b[0m \x1b[2m⇄ off\x1b[0m')
  })
})

/** Runs `/handoff <args>` as the person types it; the answer's text. */
async function slash($: Engine, args = ''): Promise<string> {
  const { text } = await $.command.run({ command: 'handoff', args, origin: { kind: 'composer' } } as never)
  return text ?? ''
}

describe('register, /handoff off, on and threshold', () => {
  test('/handoff is offered with its options', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    const spec = w.commands.find(c => c.name === 'handoff')
    expect(spec?.argumentHint).toContain('now')
    expect(spec?.argumentHint).toContain('off')
    expect(spec?.argumentHint).toContain('threshold')
  })

  test('off: the fill no longer hands off', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await slash($, 'off')).toContain('off for this session')
    w.percent = 90
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    expect(ran.context).toBeUndefined()
    expect(w.submitted).toEqual([])
  })

  test('off: compaction runs as usual, with no handoff instructions', async ($, on) => {
    const w = world(on, 50)
    let told: string | undefined = 'untouched'
    on('session.compact', (_$, e) => {
      told = e.instructions
      return { messages: SUMMARY }
    })
    await $.session.start(SESSION)
    await slash($, 'off')
    await $.session.compact({ trigger: 'auto', messages: SUMMARY })
    await w.clock.settle()
    expect(told).toBeUndefined()
  })

  test('on again: the mark is back, and the threshold hands off', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'off')
    expect(await slash($, 'on')).toBe('on for this session: hands off when the context reaches 70% (now 10%)')
    expect(await statusLine($, w)).toContain('⇄ handoff')
    w.percent = 71
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test('off during a wrap-up calls it off: the handoff file appearing clears nothing', async ($, on) => {
    const w = world(on, 71)
    await $.session.start(SESSION)
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(await slash($, 'off')).toContain('called off')
    w.files.set(pathIn(ran.context)!, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(0)
    expect(w.submitted).toEqual([])
  })

  test('/handoff now still hands off while off, and the fresh session stays off', async ($, on) => {
    const w = world(on, 20)
    await $.session.start(SESSION)
    await slash($, 'off')
    expect(await slash($, 'now')).toContain('asking Claude to write a handoff')
    await w.clock.settle()
    const path = pathIn(w.submitted.map(s => s.text))!
    w.files.set(path, { data: '# handoff', mtimeMs: Number.MAX_SAFE_INTEGER })
    await $.turn.complete(TURN_END)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.at(-1)?.text).toContain('fresh session continuing')
    const sent = w.submitted.length
    w.percent = 5
    for (let i = 0; i < 4; i++) await $.tool.call({ tool: 'Bash', command: 'ls' })
    w.percent = 90
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    await $.turn.complete(TURN_END)
    await w.clock.settle()
    expect(ran.context).toBeUndefined()
    expect(w.submitted).toHaveLength(sent)
  })

  test('threshold: a lower one for this session hands off sooner', async ($, on) => {
    const w = world(on, 55)
    await $.session.start(SESSION)
    expect(await slash($, 'threshold 50')).toBe('threshold for this session: 50% (now 55%, past it already)')
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test('a bare number sets it too', async ($, on) => {
    const w = world(on, 55)
    await $.session.start(SESSION)
    await slash($, '50')
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test('threshold alone tells where it stands', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await slash($, 'threshold')).toBe('hands off when the context reaches 70% (now 10%), from your settings')
    expect(w.submitted).toEqual([])
  })

  test("the settings' threshold counts while the session has none of its own", { options: { threshold: '60' } }, async ($, on) => {
    const w = world(on, 61)
    await $.session.start(SESSION)
    expect(await slash($, 'threshold')).toContain('60%')
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test("the session's threshold wins over the settings'", { options: { threshold: '60' } }, async ($, on) => {
    const w = world(on, 70)
    await $.session.start(SESSION)
    await slash($, 'threshold 80')
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(ran.context).toBeUndefined()
    expect(await slash($, 'threshold')).toContain('set for this session')
  })

  test('before the first response the fill is not known, so none is given', async ($, on) => {
    const w = world(on, 0)
    w.isUnmeasured = true
    await $.session.start(SESSION)
    expect(await slash($, 'threshold')).toBe('hands off when the context reaches 70%, from your settings')
  })

  test('not understood: says what it can do, and changes nothing', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    expect(await slash($, 'bogus')).toContain('not an option')
    await w.clock.settle()
    expect(w.submitted).toEqual([])
    expect(w.kept.get('overrides')).toBeUndefined()
  })

  test('enabled: false in the settings: off until /handoff on', { options: { enabled: false } }, async ($, on) => {
    const w = world(on, 90)
    await $.session.start(SESSION)
    expect(await slash($, 'threshold')).toContain('off for this session')
    const before = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(before.context).toBeUndefined()
    await slash($, 'on')
    const after = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(after.context)).toBeDefined()
  })
})

describe('register, /handoff choices last the session', () => {
  test('they are kept where a reloaded copy reads them', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'off')
    await slash($, 'threshold 60')
    expect(w.kept.get('overrides')).toEqual({ isOff: true, threshold: 60 })
  })

  test('a reloaded copy picks them up', async ($, on) => {
    const w = world(on, 55)
    w.kept.set('overrides', { threshold: 50 })
    await $.session.start(SESSION)
    await w.clock.settle()
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test('a clear that emptied the session state gets them written back at the next step', async ($, on) => {
    const w = world(on, 10)
    await $.session.start(SESSION)
    await slash($, 'off')
    w.kept.delete('overrides')
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(w.kept.get('overrides')).toEqual({ isOff: true })
  })

  test('they ride the handoff: the pending record carries them', async ($, on) => {
    const stashed = seenStore(on)
    const w = world(on, 71, false)
    await $.session.start(SESSION)
    await slash($, 'threshold 65')
    await handedOff($, w)
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(w.submitted.at(-1)?.text).toContain('fresh session continuing')
    expect(stashed.map(v => (v as { overrides?: unknown }).overrides)).toEqual([{ threshold: 65 }])
  })

  test('a copy loaded after the clear takes them from the pending record', async ($, on) => {
    const record = { path: '/work/.claude/handoffs/2026-12-10-091409.md', root: '/work', fromSession: 's1', at: 0, overrides: { isOff: true } }
    const w = world(on, 5, { 'pending-resume:s1': record })
    w.sessionId = 's2'
    await $.session.start(SESSION)
    await w.clock.advance(1_000)
    expect(w.submitted).toHaveLength(1)
    expect(w.kept.get('overrides')).toEqual({ isOff: true })
    w.percent = 90
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(ran.context).toBeUndefined()
  })
})

describe('register, a threshold in tokens', () => {
  const TOKENS = { options: { threshold: '400k' } }
  /** Starts a session, up to the timer that restores what an earlier copy kept. */
  async function start($: Engine, w: World) {
    await $.session.start(SESSION)
    await w.clock.settle()
  }

  test('sizes the window so that it sits at 70%, and hands off there', TOKENS, async ($, on) => {
    const w = world(on, 98)
    await start($, w)
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    // 392k of 572k is 69%; 400k is 70%.
    const before = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(before.context).toBeUndefined()
    w.percent = 100
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
    expect(w.logs.some(l => l.startsWith('context at 70%'))).toBe(true)
  })

  test('the bar measures against that window, its colours against 70%', TOKENS, async ($, on) => {
    const w = world(on, 100)
    await start($, w)
    expect(await statusLine($, w)).toBe('A │ B │ \x1b[31m███████░░░ 70%\x1b[0m \x1b[2m⇄ handoff\x1b[0m')
  })

  test('a percentage leaves the window alone', async ($, on) => {
    const w = world(on, 10)
    await start($, w)
    await slash($, 'threshold 60')
    await slash($, 'off')
    await slash($, 'on')
    expect([...w.env]).toEqual([])
  })

  test('off gives the window back, on sizes it again', TOKENS, async ($, on) => {
    const w = world(on, 40)
    await start($, w)
    await slash($, 'off')
    expect([...w.env]).toEqual([])
    expect(await statusLine($, w)).toContain('40%')
    expect(await slash($, 'on')).toBe(
      'on for this session: hands off when the context reaches 400k tokens, 70% of the window (now 160k, 28%)',
    )
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
  })

  test('asked while off: what it would hand off at once on, not at 70% of the window as it is', TOKENS, async ($, on) => {
    const w = world(on, 75)
    await start($, w)
    await slash($, 'off')
    expect(await slash($, 'threshold')).toContain('its threshold is 400k tokens (now 300k), from your settings')
    w.modelWindow = 200_000
    w.percent = 25
    expect(await slash($, 'threshold')).toContain('140k tokens, 70% of the 200k window, which is too small for 400k (now 100k)')
  })

  test("a window the person's own variable set comes back", TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.env.set(WINDOW_VAR, '300000')
    await start($, w)
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    await slash($, 'threshold 500k')
    expect(w.env.get(WINDOW_VAR)).toBe('715000')
    await slash($, 'threshold 60')
    expect([...w.env]).toEqual([[WINDOW_VAR, '300000']])
  })

  test('for this session: sizes the window and says what it means', async ($, on) => {
    const w = world(on, 55)
    await start($, w)
    expect(await slash($, 'threshold 400k')).toBe('threshold for this session: 400k tokens, 70% of the window (now 220k, 38%)')
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    expect(w.kept.get('overrides')).toEqual({ threshold: 400_000 })
  })

  test('the line on screen follows the window at once', async ($, on) => {
    const w = world(on, 55)
    await start($, w)
    const ui = await $.ui.mount({ plugin: 'auto-handoff', surface: 'terminal', component: 'StatusLine', props: LINE })
    expect(w.statusText).toContain('55%')
    await slash($, 'threshold 400k')
    await ui.find({ type: 'Text' })
    expect(w.statusText).toContain('38%')
    await ui.unmount()
  })

  test("a model too small for it: 70% of that model's own window, and the answer says so", TOKENS, async ($, on) => {
    const w = world(on, 34)
    w.modelWindow = 200_000
    await start($, w)
    expect(await slash($, 'threshold')).toBe(
      'hands off when the context reaches 140k tokens, 70% of the 200k window, which is too small for 400k (now 136k, 68%), from your settings',
    )
    w.percent = 35
    const ran = (await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran
    expect(pathIn(ran.context)).toBeDefined()
  })

  test("a reloaded copy does not take the window an earlier copy sized for the person's", TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.env.set(WINDOW_VAR, '572000')
    w.env.set('AUTO_HANDOFF_WINDOW_WAS', '')
    await start($, w)
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    await slash($, 'off')
    expect([...w.env]).toEqual([])
  })

  test('a reloaded copy turned off with /handoff off leaves the window as the person has it', TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.kept.set('overrides', { isOff: true })
    await start($, w)
    expect([...w.env]).toEqual([])
  })

  test('a copy loaded after the clear sizes the window the handoff carried', async ($, on) => {
    const w = world(on, 10, {
      'pending-resume:s0': { path: `${DIR}/a.md`, root: '/work', fromSession: 's0', at: 0, overrides: { threshold: 400_000 } },
    })
    await start($, w)
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
  })

  test('disabled: the window is left alone', { options: { enabled: false, threshold: '400k' } }, async ($, on) => {
    const w = world(on, 10)
    await start($, w)
    expect([...w.env]).toEqual([])
  })

  test('a headless run started from the session puts the old window back for itself', TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.env.set(WINDOW_VAR, '572000')
    w.env.set('AUTO_HANDOFF_WINDOW_WAS', '300000')
    await $.session.start({ ...SESSION, isInteractive: false })
    await w.clock.settle()
    expect([...w.env]).toEqual([[WINDOW_VAR, '300000']])
  })

  test('a window the engine will not let it size: says what it hands off at', TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.refuseEnv = true
    await start($, w)
    expect(await slash($, 'threshold')).toContain('280k tokens, 70% of the 400k window, which is too small for 400k')
    expect(w.logs.some(l => l.startsWith('the auto-compact window could not be sized') && l.includes('held by the organization'))).toBe(true)
  })

  test('a window read begun before a resize is not kept after it, nor answered', async ($, on) => {
    const w = world(on, 75)
    await start($, w)
    const slow = hold()
    w.holdBreakdown = slow.hold
    const call = $.tool.call({ tool: 'Bash', command: 'make' }) as Promise<Ran>
    await slow.reached
    const answer = slash($, 'threshold 400k')
    await aWhile()
    slow.release()
    // 300k tokens: 75% of the 400k window, 52% of the one sized for the threshold.
    expect((await call).context).toBeUndefined()
    expect(await answer).toContain('(now 300k, 52%)')
    expect(((await $.tool.call({ tool: 'Bash', command: 'make' })) as Ran).context).toBeUndefined()
  })

  test('off while the window is still being sized: it is given back all the same', TOKENS, async ($, on) => {
    const w = world(on, 10)
    const slow = hold()
    w.holdEnv = slow.hold
    await $.session.start(SESSION)
    const settled = w.clock.settle()
    await slow.reached
    const off = slash($, 'off')
    await aWhile()
    slow.release()
    await off
    await settled
    expect([...w.env]).toEqual([])
  })

  test('on while the window is still being given back: it is sized, and off gives it back again', TOKENS, async ($, on) => {
    const w = world(on, 10)
    w.env.set(WINDOW_VAR, '300000')
    await start($, w)
    const slow = hold()
    w.holdEnv = slow.hold
    const off = slash($, 'off')
    await slow.reached
    const again = slash($, 'on')
    await aWhile()
    slow.release()
    await off
    await again
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    await slash($, 'off')
    expect([...w.env]).toEqual([[WINDOW_VAR, '300000']])
  })

  test('off typed while the clear is waiting stays off after it, in the record too', async ($, on) => {
    const stashed = seenStore(on)
    const w = world(on, 101, false)
    w.refuseClear = true
    await start($, w)
    await slash($, 'threshold 400k')
    await handedOff($, w)
    await w.clock.settle()
    await slash($, 'off')
    w.refuseClear = false
    await w.clock.advance(5_000)
    expect(w.clears).toBe(1)
    expect(stashed.map(v => (v as { overrides?: unknown }).overrides)).toEqual([
      { threshold: 400_000 },
      { threshold: 400_000, isOff: true },
    ])
    expect(w.kept.get('overrides')).toEqual({ threshold: 400_000, isOff: true })
    expect([...w.env]).toEqual([])
  })

  test('off typed between the clear and the resume stays off', async ($, on) => {
    const w = world(on, 101)
    w.keepId = true
    await start($, w)
    await slash($, 'threshold 400k')
    await handedOff($, w)
    await w.clock.settle()
    expect(w.clears).toBe(1)
    await slash($, 'off')
    // The clear's new session is there now: the resume claims the record.
    w.sessionId = 's2'
    await w.clock.advance(5_000)
    expect(w.submitted.at(-1)?.text).toContain('fresh session continuing')
    expect(w.kept.get('overrides')).toEqual({ threshold: 400_000, isOff: true })
    expect([...w.env]).toEqual([])
  })

  test('the plugin turned off in a running session gives the window back; a /clear does not', TOKENS, async ($, on) => {
    const w = world(on, 10)
    on('session.end', () => ({ sessionId: 's1' }) as never)
    await start($, w)
    await $.session.end({ reason: 'clear' } as never)
    expect(w.env.get(WINDOW_VAR)).toBe('572000')
    await $.session.end({ reason: 'unload' } as never)
    expect([...w.env]).toEqual([])
  })
})

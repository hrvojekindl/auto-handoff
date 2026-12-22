import type { EngineInterface } from 'claude-code'

/**
 * Sizes Claude Code's auto-compact window for a threshold in tokens, through
 * the variable it reads the window from: for this process only, on any model
 * (one too small for it uses its own maximum), the person's settings untouched.
 *
 * What the variable held before is kept in a second one, empty when it was
 * unset. In the environment, both outlast a reload of the plugin, and a
 * `claude` started from the session can tell the window is not the person's.
 *
 * @param window the window to hold; undefined gives the person's back
 * @returns whether the window changed
 */
export async function holdWindow($: EngineInterface, window: number | undefined): Promise<boolean> {
  const was = await $.env.get('AUTO_HANDOFF_WINDOW_WAS')
  if (window === undefined) {
    if (was === undefined) return false
    must(await $.env.set('CLAUDE_CODE_AUTO_COMPACT_WINDOW', was === '' ? undefined : was))
    must(await $.env.set('AUTO_HANDOFF_WINDOW_WAS', undefined))
    return true
  }
  const held = await $.env.get('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
  if (was !== undefined && held === String(window)) return false
  if (was === undefined) must(await $.env.set('AUTO_HANDOFF_WINDOW_WAS', held ?? ''))
  must(await $.env.set('CLAUDE_CODE_AUTO_COMPACT_WINDOW', String(window)))
  return true
}

function must(r: { deny?: string }): void {
  if (r.deny !== undefined) throw new Error(`the auto-compact window could not be set: ${r.deny}`)
}

/**
 * The auto-handoff plugin's contract: the value it keeps in `$.state`, which
 * the host holds for the session across a hot reload of the plugin's code.
 */
declare module 'claude-code' {
  interface PluginState {
    'auto-handoff': {
      /** Where the handoff stands: the machine's state, as plain data. */
      progress: { phase: string; handoffPath?: string; requestedAt?: number; steps?: number; reply?: string }
      /** The transcript row of the person's last message: what Claude wrote after it is the last reply. */
      since: string
      /** What `/handoff off`, `on` and `threshold` set for this session, over the person's settings. */
      overrides: { isOff?: boolean; threshold?: number }
    }
  }

  interface PluginComponents {
    'auto-handoff': {
      /** The row at the top of a fresh session that shows the last reply (`auto-handoff.lastreply`). */
      lastreply: { text: string; data?: unknown }
    }
  }
}

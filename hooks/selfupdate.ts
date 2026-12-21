import type { EngineInterface } from 'claude-code'

/**
 * Keeps a running session on the plugin's current code. Run from a folder
 * (`--plugin-dir`, or a marketplace that points at a local folder), the plugin
 * is read from that folder at each session start, but a session already
 * running keeps the copy it loaded; `/reload-plugins` swaps it. The plugin
 * looks at its own files every CHECK_MS and reloads once a change has stood
 * still for a whole check. An install from GitHub is a copy that does not
 * change in place, so there it never fires.
 */

/** How often the plugin looks at its own files. */
export const CHECK_MS = 30_000

/** The folders whose files make up the plugin's code and manifest. */
const DIRS = ['hooks', 'types', '.claude-plugin'] as const

/** The plugin's files as they stand on disk: each one's path, time and size. */
export async function fingerprintOf($: EngineInterface): Promise<string> {
  const parts: string[] = []
  for (const dir of DIRS) {
    try {
      for (const entry of await $.fs.list(`${$.plugin.root}/${dir}`)) {
        if (entry.kind === 'file') parts.push(`${dir}/${entry.name}:${entry.mtimeMs}:${entry.size}`)
      }
    } catch {
      // A folder that is not there is part of the fingerprint by its absence.
    }
  }
  return parts.sort().join('\n')
}

/** `loaded`: the code this copy runs; `seen`: what the last look found. */
export type Watch = { loaded: string; seen: string }

/**
 * One look at the code: reload only when it differs from what is loaded and
 * matches the previous look (an edit across several files has settled).
 */
export function look(watch: Watch, now: string): { watch: Watch; isChanged: boolean } {
  const isChanged = now !== watch.loaded && now === watch.seen
  return { watch: { ...watch, seen: now }, isChanged }
}

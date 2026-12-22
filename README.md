# auto-handoff

A Claude Code plugin that keeps long sessions sharp. When the context window
fills to a threshold, Claude finishes the step it is on and writes a handoff
file. The plugin then clears the session and resumes from that file, with no
keystrokes.

## Why

Claude Code's auto-compaction fires near the end of the window, wherever
Claude happens to be (mid-edit included), and replaces the conversation with a
generic summary. Constraints you set early get lost, and work can drift after
a compaction. The usual workaround is manual: stop at a clean point, ask
Claude for a handoff note, `/clear`, and point the fresh session at the note.

This plugin does that for you, sooner and at a clean cut, and Claude writes
the note while it still has the whole session in view. Auto-compaction stays
as the safety net.

## Requirements

- Claude Code 2.1.347 or later (the plugin is a hooks module, a "mod"; tested
  up to 2.1.353)
- An interactive terminal session. In `claude -p` and the SDK the plugin does
  nothing, and compaction behaves as default.

## Install

```sh
claude plugin marketplace add hrvojekindl/auto-handoff
claude plugin install auto-handoff@auto-handoff
```

Or inside Claude Code: `/plugin marketplace add hrvojekindl/auto-handoff`,
then `/plugin install auto-handoff@auto-handoff`.

New sessions load it, and your status line ends with the context fill and a
dim `⇄ handoff` while it is on. Type `/handoff` to see where it stands.

There is nothing to configure: it runs on its defaults (on, threshold 70%,
fill bar shown).
If the install says its options are not yet set, that only means you haven't
changed them; see [Settings](#settings) to do so.

## What happens

1. **Watch.** After each of the main session's tool calls and at the end of
   each turn, the plugin reads the context fill (`/context`'s percentage).
2. **Wrap up.** At the threshold (default **70%**), Claude is told to finish
   the current step, start nothing new, leave nothing half-done, and write a
   handoff file. Mid-turn, the instruction rides on the tool result Claude is
   reading; if Claude was idle, it arrives as a new turn.
3. **Clear.** When that turn ends with the file written, the plugin runs
   `/clear`, once the session is idle (background agents finish first).
4. **Resume.** The fresh session is told to read the handoff, check that the
   state it describes still holds, and carry on the same way until the task
   is complete. If the handoff says Claude was waiting on you, it asks you
   instead.

The fresh session opens with what Claude wrote since your last message, up to
the wrap-up (its newest 8,000 characters). It sits under a dim "Before the
handoff, Claude wrote:" line, drawn like a reply, so you can read on where the
clear would have wiped the screen. It is for you only: the new Claude never
reads it (it has the handoff file). It stays in the transcript, so `--resume`
shows it too.

### The handoff file

Handoffs go to `<project>/.claude/handoffs/YYYY-MM-DD-HHMMSS.md`, with these
sections:

- Goal: your request and every standing instruction, verbatim (such as
  "go full auto")
- Status: what is done and working
- Next step: the exact next action
- Remaining plan / todos
- Decisions and why: including approaches rejected
- Files: what changed, and what to read first
- Verification state: the commands that matter and their last results
- Gotchas: what failed, and the traps found
- Waiting on the user?: also background processes and added directories
- Pointers: plans, branches, issues, earlier handoffs

The handoffs folder gets its own `.gitignore` (`*`), so handoffs are never
committed and your `.gitignore` is untouched.

Handoff files are kept for 30 days: each wrap-up removes the plugin's own
handoff files older than that from the folder. Only files named as above are
removed; anything else you keep there is left alone.

### When it does not hand off

- **You step in.** If you interrupt the wrap-up, or send a message while a
  handoff is under way (typed, queued, or through Remote Control), nothing is
  cleared. Your message is answered in the session that has the context, and
  the plugin hands off again when a later turn ends above the threshold.
  A background task that reports in once the handoff is written doesn't stop
  it: Claude gets that turn, told to add anything new to the handoff file and
  start nothing else, and the session is cleared when the turn ends.
- **No handoff gets written.** If Claude writes no handoff even after one
  reminder, or `/clear` can't run, the plugin stands down. Claude carries on
  in the same session, and Claude Code compacts as usual when the window fills
  up, with summary instructions that keep the same essentials as a handoff.
- **No chain of handoffs.** A resumed session re-arms only after its first few
  steps (so the handoff it read counts) and once it is 10 points below the
  threshold. One that starts above the threshold stands down instead.

While a handoff is under way, the plugin holds auto-compaction off, up to 95%
of the window. While the plugin is on, and during any handoff, it also stops
Claude Code from computing a compaction summary ahead of time, so an automatic
compaction, when one runs, is computed then, with instructions that keep what
a handoff keeps. (It may take a minute where a summary computed ahead would
have been instant.) A `/compact` of your own is left as it is. Only the main
session is watched: subagents compact as they always do.

### The status mark

Your status line ends with the context fill and a mark that shows what the
plugin is doing, for example `█████░░░░░ 52% ⇄ handoff`.

The fill bar has ten segments, one per ten points, and the percentage. It is
green, then yellow from 50%, orange from 10 points short of the threshold, and
red from the threshold on. It shows once the session's first response has
measured the fill, and is redrawn after each tool call and turn. If your own
status line already shows the fill, turn the plugin's off with the `fillBar`
setting.

| Mark | Meaning |
| --- | --- |
| `⇄ handoff` (dim) | watching |
| `⇄ wrapping up`, `⇄ clearing` (yellow) | a handoff is under way |
| `⇄ handoff off` (red) | stood down for this session; compaction takes over |
| `⇄ off` (dim, with a dim fill bar) | turned off for this session (in your settings, or with `/handoff off`) |

Turned off, the fill bar and the mark stay, dimmed, so you still see how full
the context is: `█████░░░░░ 52% ⇄ off`. No mark at all means the plugin isn't
loaded. In a window too narrow for it, the mark moves to a row of its own.

## Settings

Set them in `/config`, with `/plugin configure auto-handoff@auto-handoff`, or
in `settings.json`:

```json
{ "pluginConfigs": { "auto-handoff@auto-handoff": { "options": { "enabled": true, "threshold": "70", "fillBar": true } } } }
```

- `enabled`: `false` turns the plugin off, leaving plain auto-compaction; the
  status line keeps the fill and a dim `⇄ off`. `/handoff on` still turns it
  on for one session. To show nothing at all, disable the plugin instead
  (`claude plugin disable auto-handoff@auto-handoff`).
- `threshold`: percent of the context window, 10 to 94, or a number of tokens,
  such as `"400k"` (see [below](#a-threshold-in-tokens)).
- `fillBar`: `false` leaves the fill bar out of the status line; the `⇄` mark
  stays.

(Run from source with `--plugin-dir`, the key is `auto-handoff`.) These
settings apply to every new session. To change them only for the session you
are in, use `/handoff`.

### Choosing a threshold

The fill is measured as `/context` and the status line show it: against the
auto-compact window, not the model's full window.

The default, 70%, leaves room for the wrap-up. Finishing a step and writing
the handoff usually adds 2 to 4 points of fill, and sometimes up to 8.
Claude Code's own compaction fires 33k tokens before the end of that window:
at about 92% of a 400k window. The plugin holds it off during a wrap-up, but
only up to 95%: past that, the session is compacted before the clear. A
wrap-up that starts at 90% can get there. Stay at 80% or below.

### A threshold in tokens

With `"threshold": "400k"`, or `/handoff threshold 400k` for one session, the
handoff comes at about 400k tokens, whatever the size of the auto-compact
window. (`0.4m` and `400000` work too; 100k is the least.) The plugin sizes
that window so that your threshold sits at 70% of it: 572k for 400k. The
percentage in the status line and in `/context` is of that window.

- It works on every model. One whose context is too small for that window
  uses its own maximum and hands off at 70% of it: at 140k with a 200k
  context, at 700k at most with 1M. `/handoff` says so when that is the case.
- Your settings aren't touched. The plugin sets
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in the running session, so sizes you saved
  with `/autocompact` are ignored meanwhile, and `/autocompact` can't change
  the window. Subagents get the same window, and so does a `claude` started
  from the session, unless it has the plugin too.
- `/handoff off`, or a threshold in percent, gives you your own window back.
  If the context is fuller than that window allows, Claude Code compacts it.

## `/handoff`

- `/handoff`: shows where the plugin stands (on or off, the threshold and how
  full the context is now, or the handoff under way) and how to use it. It
  starts nothing.
- `/handoff now`: hands off now, whatever the fill: wrap-up, handoff file,
  clear, resume. It works while the plugin is off, too.
- `/handoff off`: no automatic handoffs in this session, so Claude Code
  compacts as usual. Typed during a wrap-up, it calls that handoff off.
- `/handoff on`: turns it back on.
- `/handoff threshold 60` (or `/handoff 60`): sets this session's threshold,
  10 to 94 percent.
- `/handoff threshold 400k` (or `/handoff 400k`): sets it in tokens, and sizes
  the auto-compact window for it.
- `/handoff threshold`: shows the threshold, where it comes from, and how full
  the context is now.

What these set lasts until you quit Claude Code: through the plugin's own
handoffs, a `/clear` of yours, and plugin reloads. New sessions follow your
settings again. Your saved settings are never changed.

## Update and remove

```sh
claude plugin marketplace update auto-handoff
claude plugin update auto-handoff@auto-handoff   # then restart Claude Code
```

```sh
claude plugin uninstall auto-handoff@auto-handoff
claude plugin marketplace remove auto-handoff
```

## Develop

```sh
git clone https://github.com/hrvojekindl/auto-handoff
cd auto-handoff
claude plugin test .       # unit tests: state machine, texts, wiring
claude plugin validate .   # manifest and hooks checks
claude --plugin-dir .      # run from source
```

Each time Claude Code loads the plugin from your folder (`--plugin-dir`), it
writes the plugin API's type declarations to `.claude-plugin/types/`
(gitignored). Then `npx -p typescript@5.7 tsc -p .` (TypeScript 5.4 or newer)
type-checks the hooks and tests.

| File | What it does |
| --- | --- |
| `hooks/machine.ts` | The handoff state machine: a state and an input in, the next state and actions out. No engine calls. |
| `hooks/register.ts` | The wiring: feeds engine events to the machine and carries out its actions. |
| `hooks/command.ts` | `/handoff`: what it asks for and what it answers. |
| `hooks/threshold.ts` | The threshold, in percent or tokens: how it is read, bounded and named. |
| `hooks/window.ts` | Sizes the auto-compact window for a threshold in tokens, and gives yours back. |
| `hooks/texts.ts` | What Claude is told: the wrap-up, the reminder, the note on a turn before the clear, the resume, and the compaction instructions. |
| `hooks/clear.ts`, `hooks/pending.ts` | The clear, and the resume it owes, kept across a plugin reload. |
| `hooks/reply.ts` | The last reply shown at the top of the fresh session. |
| `hooks/status.ts` | The status line mark and fill bar. |
| `hooks/selfupdate.ts` | Reloads a running session when the plugin's files change. |
| `types/index.d.ts` | The state the plugin keeps and the row it draws, for the engine's types. |

Run from a folder (`--plugin-dir`, or a marketplace added from a local path), a
running session picks up your edits by itself. The plugin checks its files
every 30 seconds. Once a change has settled, and the session is idle with no
handoff under way, it runs `/reload-plugins`. So if you install from a local
clone, that folder is live in every session: make your changes in a git
worktree, and merge them when the tests pass.

## License

[MIT](LICENSE)

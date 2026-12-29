# clawhip — plan

Desktop app (Linux) to work with several Claude Code sessions in parallel.

```
┌──────────────┬───────────────────────────────┬──────────────────┐
│ Sessions     │  Session terminal              │  Artifacts       │
│ ● api-gw     │  (real claude CLI, xterm.js)   │  📄 report.pdf   │
│ ○ pipeline   │                                │  🌐 report.html  │
│ ● clawhip    │                                │  📝 PLAN.md      │
│ [+ new]      │                                │                  │
└──────────────┴───────────────────────────────┴──────────────────┘
```

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Center panel | Embedded terminal running the real `claude` CLI | Keeps slash commands, skills, permissions, MCP and plugins without reimplementing anything |
| Stack | Electron + React + TypeScript (Vite) | `node-pty` and `xterm.js` run in the same runtime; it is the shortest path |
| Persistence | Restore with `claude --resume <id>` | Simple. If the app closes or the computer restarts, sessions are relaunched |

## Architecture

```
Electron main (Node)
├── SessionStore      ~/.config/clawhip/sessions.json  (list of open sessions)
├── PtyManager        one node-pty per session → `claude --resume <id>` in its cwd
├── TranscriptWatcher reads ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
│                     → extracts artifacts (tool_use Write/Edit/NotebookEdit)
├── ArtifactOpener    xdg-open / rules per extension
└── IPC  ⇄  Renderer (React)
             ├── Sidebar          (list, state, new, close, rename)
             ├── TerminalPane     (one xterm.js per session, hidden/visible)
             └── ArtifactsPanel   (files of the active session)
```

### Data model (`sessions.json`)

```json
{
  "sessions": [
    { "id": "<Claude uuid>", "name": "api-gateway", "cwd": "/home/.../infra",
      "createdAt": "...", "lastActiveAt": "...", "order": 0 }
  ]
}
```

A session only leaves the list when you close it explicitly from the UI.

### How the `sessionId` is obtained

- **New session:** the app generates a UUID and launches `claude --session-id <uuid>` in the chosen cwd. The id is known from the start, with no guessing.
- **Import an existing one:** `~/.claude/projects/*/*.jsonl` is listed (cwd + first prompt + date) and one is picked; it is launched with `claude --resume <id>`.
- Check in phase 0 that `--session-id` and `--resume` behave as expected in the installed version (2.1.326).

### Artifacts

1. Tail the session's `.jsonl` (chokidar / `fs.watch` + offset).
2. Take the `tool_use` entries with `name` ∈ {Write, Edit, MultiEdit, NotebookEdit} and their `input.file_path`. Relative paths are resolved with the record's `cwd`.
3. Deduplicate by path and keep the last change; mark the ones that no longer exist on disk.
4. Optional (phase 4): also files created with Bash (`> file`, pandoc scripts, etc.), with a cwd watcher limited to "document" extensions.

Opening (configurable in `~/.config/clawhip/openers.json`):

| Extension | Default command |
|---|---|
| `.html` | `firefox <path>` |
| `.pdf`, `.png`, `.docx`, etc. | `xdg-open <path>` (the default viewer) |
| `.md`, code | `xdg-open` or the editor you configure (`code`) |

Extra actions: "show in folder" and "copy path".

### Autostart

`~/.config/autostart/clawhip.desktop` (an option in settings). On startup all sessions are relaunched, but **lazily**: the pty starts only when you select the session, so N `claude` processes are not opened at once. A toggle allows "start all on launch".

## Phases

### Phase 0 — Spike (½ day)
- Validate `claude --session-id`, `claude --resume` and the location and format of the `.jsonl` (how it encodes the cwd and the shape of `tool_use`).
- Electron + node-pty + xterm.js running `claude` in a window.
- Risk to confirm: `node-pty` must be built against the Electron version (`@electron/rebuild`).

**Result (2026-11-17) ✅**
- `claude --session-id <uuid>` creates the session with that id; `claude --resume <uuid>` resumes it, even from another cwd. There is also `-n/--name`, useful for the visible name.
- Transcript: `~/.claude/projects/<cwd with every non-alphanumeric character → "-">/<sessionId>.jsonl`.
- Artifacts: lines with `type: "assistant"` → `message.content[]` with `type: "tool_use"`, `name: "Write" | "Edit"` and an absolute `input.file_path`. Each line carries `cwd`, `sessionId` and `timestamp`.
- Pinned stack: electron 45.3.4, electron-vite 6, vite 8, node-pty 1.1.0 (rebuilt with `@electron/rebuild`), @xterm/xterm 6.
- **Chromium sandbox:** on this Ubuntu, Electron aborts with `chrome-sandbox is not configured correctly`. For development: `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox` (lost when `electron` is reinstalled). For the final package: an AppArmor profile or electron-builder's `.deb`. Do not use `--no-sandbox` permanently.
- `npm audit`: there is a *high* vulnerability in `picomatch` (ReDoS), transitive and development-only. To be reviewed.

**Scroll jitter (fixed in phase 1):** Claude Code's classic renderer rewrites the dynamic block inside the scrollback, and xterm.js jumps on every frame. Each pty is launched with `CLAUDE_CODE_NO_FLICKER=1` (full-screen renderer on the alternate screen, with its own scrolling) and `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1` (atomic DEC 2026 frames).

**Inherited environment:** if the app is launched from a Claude session, it inherits `CLAUDE_CODE_CHILD_SESSION` and other variables, and the sessions do not save their transcript. `pty-manager.ts` removes them before launching each pty.

### Phase 1 — Sessions MVP ✅
- Three-column layout with resizable panels.
- Sidebar: new session (folder picker + name), select, close (with confirmation) and rename.
- One xterm per session; switching sessions does not destroy the terminal, it only hides it.
- `sessions.json` persisted; reopening the app restores them with `--resume`.

### Phase 2 — Artifacts ✅
- Incremental parser (`transcript-parser.ts`, without Electron) + 1 s polling watcher (`fs.watchFile`, tolerates the `.jsonl` not existing yet).
- Sources: `Write`, `Edit`, `MultiEdit`, `NotebookEdit` and, heuristically, paths with a document extension in `Bash` commands whose mtime is later than the command (covers PDFs/DOCX generated by scripts). Operations whose `tool_result` came with `is_error` are dropped, and so is anything under `~/.claude/projects/` (memory).
- Limitation of the Bash heuristic: it compares against the *current* mtime, so a file that was only read but modified later may show up.
- Opening according to `~/.config/clawhip/openers.json` (`.html` → firefox, the rest → xdg-open; if the command fails, the default app is used). No shell: the path goes as an argument.
- Panel with a "Documents"/"All" filter, deleted files struck through, "show in folder" and "copy path".
- TranscriptWatcher + right panel (icon by type, name, relative path, time).
- Open with the rules in the table; context menu.

### Phase 3 — Quality of life ✅
- Per-session state with Claude Code hooks passed via `--settings` **only to clawhip sessions** (`~/.claude/settings.json` is not touched). Each hook appends a word to `~/.config/clawhip/status/<id>.status`: SessionStart→idle, UserPromptSubmit/PostToolUse→working, Notification(permission_prompt|elicitation_dialog)→waiting, Notification(idle_prompt)→fixes a stuck working, Stop→done.
- To verify with real use: the `Notification` payload (`permission_prompt` is searched in the stdin JSON).
- System notifications for waiting/done if you are not looking at that session; click → opens the session.
- Import sessions from `~/.claude/projects` (title: custom-title > ai-title > first prompt).
- Tray: the X hides the window (configurable); "Quit" from the tray ends the sessions.
- Autostart: `~/.config/autostart/clawhip.desktop` with `--hidden`. In development it runs the last `npm run build`.
- Ctrl+Tab / Ctrl+Shift+Tab, settings under ⚙.
- Per-session state indicator: working, waiting for input or idle. It can be derived from the last jsonl event or with a Claude Code `Stop`/`Notification` hook that notifies the app.
- System notification when a session finishes or asks for permission.
- Import existing sessions.
- Autostart and system tray.
- Shortcuts: `Ctrl+1..9` and `Ctrl+Tab` to switch sessions.

### Phase 4 — Packaging ✅ (rendered transcript view: pending, optional)
- `npm run dist` → `dist/clawhip_<version>_amd64.deb` (electron-builder 26). Installs to `/opt/clawhip`, with `/usr/bin/clawhip` and an entry in the applications menu.
- The `postinst` installs an AppArmor profile (`/etc/apparmor.d/clawhip`): it solves the Chromium sandbox on Ubuntu 24+ without SUID or `--no-sandbox`.
- `node-pty` goes outside the asar (`asarUnpack`); the icon goes in `extraResources` so notifications can read it.
- The installed version uses the same profile as the development one (`~/.config/clawhip`); both cannot run at the same time.
- On startup, if autostart is on, the entry is rewritten to point to the current executable.
- **Accepted risk:** `npm audit` flags `picomatch` (GHSA-fc5q-39xc-vjpf, ReDoS, all versions). It comes through `vite`, runs only at build time and is not packaged. npm's only "fix" is downgrading `vite` several majors; not applied.
- Verified: the `Notification` payload carries `notification_type` (`permission_prompt`, etc.), which is what the hooks look for.

### Phase 4 — Optional (original)
- Detect artifacts created via Bash.
- Rendered read-only view of the transcript (markdown).
- Packaging with electron-builder (AppImage / .deb).

## Risks and open points

- **`.jsonl` format:** it is internal to Claude Code and not documented as a stable API. It can change between versions, so the parser must be isolated in a module and tolerate unknown fields.
- **Resuming a session that was mid-task:** `--resume` restores the conversation, but not the running task. Whatever was running at shutdown is lost.
- **Resources:** each `claude` is a Node process (~150–300 MB, to be measured in phase 0). That is why startup is lazy.
- **Sessions outside the app:** if you open the same session from another terminal, two processes write the same jsonl. It must be flagged in the UI or, at best, documented.

## Proposed repo structure

```
clawhip/
├── package.json
├── electron/        main.ts, preload.ts, pty-manager.ts, session-store.ts,
│                    transcript-watcher.ts, artifact-opener.ts
├── src/             React: App.tsx, Sidebar/, TerminalPane/, ArtifactsPanel/
└── PLAN.md
```

## Folders, tickets and style (2026-11-17) ✅
- **Folders = clients** (`folders` in `sessions.json`): name, color and path. A session belongs to the folder whose path contains its cwd (the most specific wins); those that fall in none go to "No folder". A folder's "+" creates the session in its path. Suggestions come from `~/workdir/*/clients/*` (excluding `archived`).
- **Ticket + summary:** read from `~/.claude/tab-titles/<session_id>` (written by a hook following the rule in the clients' CLAUDE.md) with the format `<TICKET> <summary>`. If there is none, `/rename` or the transcript's `ai-title` is used. Editing from clawhip (double-click) writes that same file, so the hook and clawhip agree.
- **Style:** cards with a thin border on an almost-black background, no rounded corners, headers with a grip and a ⋮ menu, rows with dividers, bordered buttons with a light primary one.
- The white strip to the right of the terminal was Chromium's native scrollbar in light theme: `color-scheme: dark`, and xterm's viewport scrollbar is hidden.
- Old sessions with a cwd in `~/workdir/clients/<client>` (previous structure) do not fall into the `~/workdir/infra/clients/<client>` folders.
- **Collapsible side panels:** « / » on each card; collapsed, they become a 44 px rail. The sessions rail has one entry per session (folder color + state). Remembered in localStorage.
- **Expand folder (⤢):** the panel shows only that folder, with its own header and "← All". Ctrl+1..9 / Ctrl+Tab go through what is visible only.
- **Folders with several paths** (`extraPaths`): suggested from the cwds of your sessions that contain `/clients/<name>`. ⋮ menu per folder: new session, expand, edit, move up/down, delete.

## Environment variables, terminal and commands (2026-11-18) ✅
- **Variables per folder and per session** (the session overrides the folder). Three kinds:
  - *Visible*: plain text in `sessions.json`, shown (AWS_PROFILE, AWS_REGION…).
  - *Encrypted local*: `safeStorage` (GNOME Keyring) in `~/.config/clawhip/secrets.json` (0600). Only for your own values; it refuses to save if the backend is `basic_text`.
  - *AWS Secrets Manager / SSM*: only the reference (profile, region, id); the value is read with the CLI at launch and never touches the disk. A "Test" button reports only success and length. This is the right choice for client credentials (they must not be stored on the machine).
- No IPC returns secret values to the renderer. Values do not go in process arguments (which are public in `/proc/<pid>/cmdline`), only in its environment.
- If there are secrets: `--append-system-prompt` tells Claude to use them by name only, and `permissions.deny` blocks commands that dump the environment. **Not a guarantee**: a one-off `echo $VAR` cannot be blocked without preventing the variable from being used.
- Changing variables requires restarting the session (⋮ → Restart session; it resumes with `--resume`).
- **Per-session terminal**: a "Terminal" tab (Ctrl+`) with the user's shell (`$SHELL -l`) in the session folder and with its variables. Pty key `shell:<id>`.
- **Saved commands per folder** (⋮ → Commands…), run with "▶ Commands" in the session terminal. `aws sso login` with a visible `AWS_PROFILE` in the folder: the token lands in `~/.aws/sso/cache` and every session with that profile uses it.
- **Line break:** in the Claude tab, Ctrl+Enter and Shift+Enter send `\n` (Ctrl+J), which Claude Code takes as a new line; the terminal cannot tell those combinations apart from Enter (`\r` = send). The Terminal tab is not changed.
- **Orphan processes:** on SIGTERM/SIGINT/SIGHUP Electron exited without `will-quit` and the child `claude` processes stayed alive. They are now ended in the signal handler.

## Web version for Raspberry Pi (2026-11-18) ✅
- `web/`: Node server (HTTP + WebSocket, `ws`) and React client. Only sessions, Claude, terminal and variables (visible and encrypted). No folders, tickets or artifacts. **No authentication**, by the user's decision (isolated network).
- Reuses from the desktop app: `pty-manager`, `shell-manager`, `status-tracker`, `discover`, `claude-paths` and `env-core` (the variables logic without Electron was split out of `secrets.ts`). The client installs a `window.clawhip` over WebSocket with the same API as the preload, and reuses `TerminalView`, `EnvDialog`/`EnvEditor`, `ImportDialog` and `Kebab`.
- Encrypted variables: AES-256-GCM with a key derived (scrypt) from `master.key` (Docker secret).
- Docker: `web/Dockerfile` builds for arm64 with buildx **without QEMU** (node-pty with a cross compiler in the build stage; the final stage only does COPY). Native Claude Code downloaded from `downloads.claude.ai` and verified with the manifest's SHA-256. The entrypoint registers the user with the Pi's UID/GID/home and drops privileges with `setpriv`; `TMPDIR=/data/tmp`.
- Tested: local server with Node (session, variables, Claude, terminal); equivalent amd64 image in Docker (user, permissions on the mounted home, Claude starting, clean `docker stop`); arm64 image built and binaries verified as aarch64. **Not tested on a real Raspberry Pi.**

## Rename to betools (2026-11-18)
- The desktop app is now called **betools** (package `betools`, `/opt/betools`, `/usr/bin/betools`, data in `~/.config/betools`). The web version stays as clawhip.
- `migrate.ts`: on first launch it copies `sessions.json`, `settings.json`, `openers.json` and `secrets.json` from `~/.config/clawhip` (it does not delete the old folder). The `clawhip.desktop` autostart is replaced by `betools.desktop`.
- The previous `betools` CLI was removed (binary in `~/.local/bin`, `.zshrc` function, `~/.cache/betools`); its configuration was kept in `~/.config/betools-cli-backup/`.

## Implementation notes by version

User-facing changes are in [CHANGELOG.md](CHANGELOG.md); these are the technical notes behind them.

### v0.3.0 — English + usage bar

- The whole desktop interface (and the main process messages) in English.
- Header: model and context % of the selected session, plan limits (5-hour and weekly window, with reset time)
  and today's tokens.
  - Model, context and limits: a custom status line passed with `--settings` that saves Claude Code's JSON to
    `<status>.line` and then calls the user's status line with `BETOOLS=1` (`src/main/usage.ts`).
    Limits are stored in `userData/plan-limits.json`.
  - Today's tokens: sum of `message.usage` (input + output + cache write + cache read) across all transcripts in
    `~/.claude/projects` with today's timestamp, one per `message.id`. Recomputed every 30 s.
- `~/.claude/statusline-command.sh` omits the model and context bar when `BETOOLS=1`.
- The web version did not change in functionality; it shares components, so some texts are in English.

### v0.4.0 — Rendered tab + automatic restart on variable changes

- Tabs: **Rendered** (default) → Terminal → CLI. Ctrl+` cycles through them (Ctrl+Shift+` backwards).
  - Rendered: read-only conversation from the transcript (`TranscriptParser.items`), Markdown with `marked`
    sanitized with DOMPurify; ```html blocks in an isolated iframe (sandbox without scripts) with a forced dark
    theme. Consecutive tools grouped in one expandable line. Links → system browser.
  - The Claude process starts when the session is selected even if the CLI tab is not visible (terminal hidden
    with `visibility` so its size can be measured).
- Adding, changing or deleting a variable restarts the affected running sessions (the session, or all of the
  folder's). If they are `working` or `waiting` (permission, question, selection), the restart waits until Claude
  finishes the turn. 1.5 s debounce for consecutive changes. Desktop only.

### v0.5.0 (in progress, not packaged) — UI v2 + full work from Rendered

- Theme v2 (`src/renderer/src/theme.css`, removable by deleting it and its import): bundled Inter
  (`@fontsource-variable/inter@5.2.8`), 44 px title bar, full-height panels separated by 1 px, session rows with a
  state dot on the left, tickets tinted with the folder color, no ornaments.
- Rendered can answer: a text box that writes to the same Claude process (Enter sends, Shift/Ctrl+Enter new line,
  Esc or Stop interrupts; multiple lines go as a bracketed paste).
- Menus (permissions, AskUserQuestion, pickers): read from the xterm screen (`term-registry.ts`,
  `menu-parser.ts`) and shown as buttons; numbers, arrows, Enter and Esc work from the box.
  Depends on the Claude Code TUI format: if it changes, the parser may stop recognizing them (the CLI tab remains).

### v0.6.0 — Zoom

- Whole-window zoom (`webFrame.setZoomFactor`): Ctrl + / − / 0 and Ctrl+wheel outside the chat.
- Chat-only zoom (center column): Ctrl+Shift + / − / 0 and Ctrl+wheel over the chat. In Rendered it uses CSS
  `zoom`; in the terminals it changes the xterm font size and refits the pty grid.
- Control in the title bar (shows the % when not 100) with − / % (back to 100) / + for each.
- Remembered per machine in localStorage (`zoomApp`, `zoomChat`). Steps: 50%–250%.

### v0.7.0 — Markdown viewer + new logo

- `.md` files in the artifacts panel open as closable tabs in the center column (after Rendered / Terminal /
  CLI). Remembered per session (localStorage `docTabs`), they update by themselves when the file changes
  (`doc:watch`, 1 s polling, up to 5 MB) and follow the chat zoom.
  Close: ×, middle click or Ctrl+W (only with a document active). Links to another `.md` open another tab.
- `Markdown.tsx`: renderer shared by Rendered and the viewer.
- Logo: white geometric "B" on an almost-black background with an amber accent (`resources/icon.svg`); also in
  the title bar. CSP: `img-src 'self' data:` for the embedded SVG.

### v0.8.0 — Drafts, pastes and several tickets per session

- Per-session Rendered draft (`drafts.ts`, localStorage): not lost when switching tabs or sessions, or on
  restart. When going to the CLI it moves to Claude's prompt (without Enter) and comes back when returning
  (the prompt box is read from the screen and cleared with Ctrl+U). If the prompt has a collapsed paste
  ("[Pasted text #1]") it stays in the CLI and Rendered shows it in a notice with "Send it" / "Open CLI".
- `<pasted_content>` in your messages is shown as an expandable "Pasted text" block.
- Titles with several tickets: `<main-KEY> <KEY> [<KEY>] <summary>`; one chip per ticket.

### v0.9.0 — Autocomplete, queued messages and what was missing in Rendered

- `/` autocomplete in Rendered (Claude Code commands, skills and custom commands, from the project and plugins).
  Full list from the `init` message of `claude -p --output-format stream-json`, with the API pointed at
  `127.0.0.1:9` so no model call happens (no saved session or hooks); descriptions from the `SKILL.md`/commands
  on disk. 10-minute cache per folder. If the probe fails, the list from disk is used.
- Menus: choosing an option moves the cursor with arrows and confirms (before, it sent the number, which some
  menus typed as text and accumulated, e.g. "33311"). Synchronous lock after choosing.
- Queued messages (the ones you send while Claude works): shown at the end of Rendered while they wait; those
  Claude takes mid-turn (`attachment` `queued_command`) stay as your messages.
- Answers to AskUserQuestion (`toolUseResult.answers`) as a "You answered Claude's questions" block.
- Local commands (`system`/`local_command`, e.g. /context) with their expandable output.
- Running status bar ("Harmonizing… (11m 26s · ↓ 57.5k tokens)") read from the screen.

### v0.10.0 — Streaming text in Rendered

- Claude's new replies appear word by word, like in the CLI (`useReveal` in `Markdown.tsx`): fixed pace for
  short messages, speeding up to finish in ~2 s for long ones. The transcript only receives complete blocks, so
  it is an animation of the block, not real model streaming.
- Only what arrives while you look at Rendered is animated (not the history or what arrived in another tab).
  No animation with "reduce motion". Scrolling follows the end if you were at the bottom.

### v0.11.0 — Remote Control in every session

- Every session betools launches (new or with `--resume`) starts with `--remote-control "<betools title>"`
  (no title, no name: Claude names it from the conversation). That way it shows up with its ticket on
  claude.ai/code and in the phone app. Tested with `--resume`: the TUI shows "/remote-control is active".
- "Remote Control" setting (on by default). Applies when each session (re)starts.
- Doc: https://code.claude.com/docs/en/remote-control (requires a claude.ai login; on Team/Enterprise an Owner
  enables it in the admin settings; it does not work with an API key or a custom ANTHROPIC_BASE_URL).
- The web version does not enable it.

### v0.12.0 — Esc to stop in Rendered and a stable usage bar

- Esc stops Claude (or closes the menu) from anywhere in Rendered, not only with focus on the empty box. It does
  nothing while autocomplete is open (it closes it), or with focus on another field or dialog.
  Ctrl+C is still copy. Ctrl+X was discarded because it is "cut".
- Interrupting does not fire the Stop hook (https://code.claude.com/docs/en/hooks#stop): it is detected through
  the transcript's "[Request interrupted by user" line and the session goes back to "idle" at once (before, it
  stayed "working" until the idle notice). Rendered shows it as an "Interrupted by user" separator.
- 5-hour / weekly limits: every 30 s each session re-read its last reply, so an idle session overwrote the value
  with an old one (it went up and down). Now readings are merged per window (resets_at): within the same window
  it only goes up; readings from an expired window are ignored; a new window replaces it.
- Today's tokens: scan every 10 s (before 30 s).

### v0.34.0 — Folder of a session, monitors in a list, copied files

- A session stores its folder (`Session.folderId`). `folderFor` (`src/shared/folders.ts`) uses it in the sidebar and for the
  variables; without it, or if that folder was deleted, the longest path that contains the cwd decides, as before.
  `sessions:setFolder` restarts the process only when one of the two folders has variables.
- The end of a background task is read from the `queue-operation` / `enqueue` rows of the transcript
  (`TranscriptParser.taskEnds`): when Claude is working, it never becomes a user message.
- `written()` writes out the variables a command sets itself and works out the destination of `cp`, `mv` and `install`. Only
  for those exact files the ctime counts too, since `cp -p` and `mv` keep the old mtime. `$(…)` stays unresolved.

### v0.33.1 — Git tab without file watchers

- `GitWatcher` called `fs.watch` directly and dropped EMFILE/ENOSPC. It now goes through `watchFolder`, which gained a
  `recursive` option for `refs/` and polls every 2 s when a watch is refused.
- On Linux the usual limit is `fs.inotify.max_user_instances` (per user); raising it with sysctl avoids the fallback.

### v0.33.0 — Files Claude sends, reading position, memory isolation

- `SendUserFile` sets `tool.sent` (absolute paths and caption). Once it succeeds, `toBlocks` takes it out of the tool
  group and `SentFiles` draws it. Images go through `image:read` (data URL, 10 MB limit); an `<img>` plays GIFs by itself.
- Videos play in a `<video>` fed by the `betools-media:` protocol (`src/main/media.ts`): streamed by Range, so any size
  works and seeking is immediate. It only serves video extensions, and the page policy only allows it as media. What
  Chromium cannot decode (H.265, some .mov) shows a note and opens with the system player.

- Reading position in Rendered: the block at the top (`data-k`) and how far into it, not pixels. The view is mounted again
  on every return and its images have no height yet, so pixels got clamped and read as "at the end". It is held on that
  block while things load, until you scroll. While you read above, new messages do not drop the first ones shown.
- Memory (`src/main/memory-scope.ts`): desktops start an app in one systemd scope with `OOMPolicy=stop`, so one process
  killed for memory stopped betools and all its sessions. Each session, shell and monitor is started with
  `systemd-run --user --scope -p OOMPolicy=continue` (it becomes the command: same pid, terminal and environment), with
  `MemoryMax` and little swap. It is probed once; where it fails, commands start as before. Kills are seen in the scope's
  `memory.events`, every 2 s, and the kernel log gives the process and its size when the user can read it.
- Not done: a scope per command (Claude Code starts them, not betools). The kernel picks the biggest process of the scope,
  so it can be Claude itself; systemd-oomd, under pressure, can stop a whole session.

### v0.32.0 — Cancelled messages, screen sync, subagent chat, files from commands

- Claude Code tells nobody when a message is cancelled before any reply: no hook, no transcript line; it only puts the
  text back in its prompt box. `screen-sync.ts` reads the screen every 100 ms and `judge` (pure, unit tested) decides:
  `cancelled`, `restored` (Rewind), `idle` or `working`. Each has to hold for a while before acting. The footer hint
  ("esc to interrupt") is cut in narrow windows, so its absence only counts if it was seen during that turn.
- Dropped messages are marked `withdrawn` and hidden, not removed: other panels refer to items by position. The parser
  marks them when a new prompt has the same `parentUuid` as an earlier one. A looser rule (any fork of the chain) hid
  answered messages: resuming a session can fork it with entries written at the same time.
- When the first message of a session is cancelled, the next one descends from it, so the transcript does not show it was
  dropped. The ids seen as cancelled are kept in `userData/cancelled/<session>.json`; if Claude answers one after all,
  it shows again.
- Slow hooks: during the Stop hooks the session is already "done" and the screen still works, so work after "done" only
  counts once the screen was quiet. During UserPromptSubmit hooks the message is not in the transcript yet.
- `send-prompt.ts` types in pieces of 200 characters: longer bursts and bracketed pastes reach the model wrapped in
  `<pasted_content>`. A tab, a lone `?` and more than 4000 characters still go as a paste.
- The hook `StopFailure` (API error) ends the turn; `Stop` does not fire there.
- A subagent's output file is a side-chain transcript: `watchAgent` parses it and Monitors draws it with the blocks of
  Rendered.
- Artifacts from Bash are looked for when the command's result arrives (`written()` in `transcript-parser.ts`), among the
  files last written between its start and its end: named in the command, named in its output, or of a generated type
  (not `.md`) in the cwd, the `cd` targets and the folders of its scripts, not recursive. Known limits: a background
  command returns before it writes, and two sessions in one folder can both list the same file.
- `SendUserFile` is an artifact source (`input.files`).

### v0.31.2 — Follow the Claude session after /clear

- `/clear` makes Claude Code start a new session id with its own transcript, with no reference to the previous one.
  The SessionStart hook now also writes `session <id>` (taken from `session_id` in its stdin, letters, digits and
  dashes only) to the status file. When it differs, `Session.claudeId` is stored and `claudeIdOf(s)` is used for the
  transcript watcher (`rewatch` replaces what Rendered shows), `--resume`, the resume title and discover's exclude set.
  Status files, monitors, variables and `~/.claude/tab-titles` stay keyed by the betools id.

### v0.31.1 — Fixes: Find Esc, folder variables, notifications, server tools

- Find: `FindBar` catches Esc in the document capture phase from anywhere while it is open; the global Esc handler
  that interrupts Claude skips while a `.find-bar` exists. Dialogs and menus still close first.
- Folder variables: the Move to… select has a fixed width (8.5em) and the value column is `minmax(10em, 1fr)`, so long
  session names no longer squeeze the value.
- Notifications: `main/notices.ts` (`NoticeBoard`) keeps one Electron `Notification` per session and closes it on
  `markSeen` (tab select, window focus with the session selected, notification click), on any status change and when
  the session is closed.
- Server tools (`advisor`, `web_search`…): a `*_tool_result` block in the assistant message completes the tool; a
  `server_tool_use` still without a result is ended when a line of another response arrives. Responses with a server
  tool are written to the transcript by Claude Code only when the response ends, so Rendered shows their text then.

### v0.31.0 — Document comments, Paste export block, Artifacts search

- Paste export block (`shared/env-paste.ts`, shared by the desktop and web editors): a small shell tokenizer, not a
  shell. Handles `export`/`declare -x`/`setenv`, single, double and `$'…'` quotes, backslash escapes, line
  continuations, `;`/`&&` separators and multi-line quoted values. No expansion: `$VAR`, `` ` `` and a leading `~` set
  `expands` and the value stays literal. A line that does not start with an assignment or `export` is a command and is
  skipped whole. Skipped entries carry names and line numbers only, never values. An unclosed quote stops the parse
  and keeps what came before. `NAME_RE` and `RESERVED` moved there so the preview and `validateName` agree.
- Import goes through the existing `setEnv` one variable at a time (the session restart is already debounced). Default
  storage is encrypted local; with `basic_text` (no keyring) the import is disabled, never downgraded. Empty values are
  skipped when encrypting (an encrypted value cannot be empty). The text area uses `-webkit-text-security: disc` until
  "Show values".

- Document comments (`doc-comments.ts`, `DocComments.tsx`): in reading mode `Markdown` gets `lines`, which lexes
  with marked and renders each top-level token alone with `data-line="from-to"` on its first tag (lenientLists keeps
  line count). A selection maps to the blocks it touches, then `narrowLines` finds the quote in those source lines
  comparing letters and digits only (Markdown marks, punctuation and spacing ignored), falling back to the longest
  start and end of the quote, then to the block. Highlights use the CSS highlight API (`doc-comment`, `-sent`,
  `-active`); `locateQuote` re-finds each quote after every render, choosing the match nearest its lines. Stored in
  localStorage per absolute path (max 200), never in the file. Sending reuses `sendPrompt` (moved to
  `send-prompt.ts`); blocked while the session is stopped or `waiting` (typing then would answer Claude's dialog).

### v0.30.0 — Monitors tab, subagents, status bar, Artifacts rows

- `main/monitors.ts`: one `<session>.tsv` per session in userData/monitors, "name<TAB>command" lines (a repeated name
  replaces the earlier one), watched with `watchFile`. Claude gets its path as `BETOOLS_MONITORS` and a paragraph in
  `--append-system-prompt` (joined with the secrets one). Monitors are `mon:<session>:<name>` keys of `ShellManager`,
  which runs `$SHELL -lc <command>` for them; the command is read again each time one starts.
- Automatic monitors: `backgroundTasks(items)` finds tool results that name an output file and a task id ("Output is
  being written to: …", `output_file`, `agentId`, `task_id`), and the `<task-notification>` notices (the parser now
  keeps `task: { id, status, output }`) end them. Each is `tail -n +1 -F -- '<file>'`; shown while running (output
  changed in the last 6 h) or for 30 min after its end. Removed ones go to `<session>.removed.json`. Recomputed on every
  conversation change and each minute; a monitor that leaves the list has its shell killed.
- `status-tracker.ts`: `SubagentStart`/`SubagentStop` hooks append `agent+`/`agent-`; `Stop` also appends
  `agents <n>`, the subagent entries in its `background_tasks`, which corrects the count. The count goes out as
  `session:agents`; the sidebar shows a session with subagents as working, and `notify` skips "done" while any run.
- `StatusBar` (renamed from `UsageBar`) sits under the layout, full width; a container query drops reset times and
  zoom, then bars and today's tokens, when it is narrow.
- CSP `img-src` allows `blob:`: the message box previews attachments with object URLs.
- The keyboard focus ring skips `[contenteditable]`: Tiptap gives the Visual editor a `tabindex`.

### v0.29.0 — Pull requests of every host in the Git tab

- `main/pull-requests.ts`: `hostFor(web)` gives a reader per host (`byBranch`, `byNumber`); `undefined` means it could not
  be read and `null` that the branch has none. Answers are kept 60 s (3 s on Refresh).
- Access: `gh`; `glab api`; a token of `az account get-access-token`, in memory until it expires; or the variables in
  `PR_VARS`, the only ones read from the session. A token only goes to its own host: `glab` runs without `GITLAB_TOKEN`
  (it would send it to any `--hostname`), `GITLAB_TOKEN` is used only for `GITLAB_HOST`, and redirects are not followed.
- `webUrl` also understands visualstudio.com, SSH through port 443 and SSH aliases with a dot.

### v0.28.0 — UX pass, no Classic theme, Git tab up to date

- `Modal` + `useDialogFocus`: focus in on open, Tab kept inside, focus back to the last element focused outside any
  dialog (`focusin` listener). `Kebab` gives the focus back to its button before running an item, so a dialog opened from
  a menu returns there.
- `tree-keys.ts`: sessions, files and the import list are ARIA trees with one Tab stop. Enter is a click on the row, so
  mouse and keyboard share the code.
- Container queries: `.composer` and `.usage-footer` are inline-size containers, because their width depends on the side
  panels and the chat zoom. The shortcut hints wrap inside a one-line box, so the ones that do not fit are hidden whole.
- Text in a folder color is `oklch(from var(--fc) max|min(l, …) c h)`: the lightness is limited per theme and any color
  reads.
- `theme.css` stays as the base of both themes; Classic's option, Monaco palette and the Inter font are gone.
  `SettingsStore` turns an unknown theme into `industrial`.
- Git tab: `GitWatcher` watches the git dir, the common dir (worktrees) and `refs/` of the visible session's
  repositories. On Refresh, if something looks unpushed, `git ls-remote` (batch mode, 6 s) and then `gh`; the confirmed
  commit is kept in memory for the next readings. Readings carry a turn number and only the last one is shown.

### v0.27.0 — Git tab, drag to reorder

- `main/git-panel.ts`: repositories come from the session folder, the `cwd`s of its transcript and the files Claude
  touched (8 at most; the others only if they have something to show). On a branch, commits are `base..HEAD`; on the base
  itself, your own since the session was created. Only pushed commits get a link. `webUrl` drops credentials from the
  remote and resolves `~/.ssh/config` aliases with `ssh -G`.
- PRs come from the `pr-link` entries Claude Code writes in the transcript (any host), plus the PR of each pushed branch
  through `gh`. If the active `gh` account has no access, the other ones are tried with `GH_TOKEN` for that call only.
- The panel reads the local part first and the state of the PRs after; it reads again when the conversation changes
  (grouped in 2 s) and on window focus.
- Order: `SessionStore.reorder` places the given ids in the slots they already had, so each folder is sorted on its own.

### v0.26.0 — Sign-in screen, update strip, keyring by what exists, CLI 2.1.348

- `main/auth.ts`: state from `claude auth status` (only `loggedIn: false` blocks; any failure lets the app through) and
  sign-in with `claude auth login` in a pty. Checked at start, on window focus and when `.credentials.json` changes
  (watched, never read). `AuthGate` mounts `App` only once signed in, so no session is attached before; the main process
  also refuses to spawn. Folder or session variables such as `ANTHROPIC_API_KEY` count as signed in.
- `main/keyring.ts` sets `--password-store` before `ready`: user flag, then the keyring recorded in
  `secrets-keyring.json` (written after a successful decrypt or save), then what the session bus offers. `LocalStoreError`
  groups a failure of the whole store into one line. `secrets.json` is not written while its values cannot be read.
- `promptRow` (menu-parser) is the only detector of the prompt box: "❯" between two dividers with indented rows inside.
  In 2.1.336 the last option of a question is also right under a divider, but nothing closes it.
- The row above the prompt box is right-aligned status; `readLive` takes the update notice from it and leaves the rest
  out of the live rows (`CliStatus.tsx`).
- `Kebab` divides its fixed position by `currentCSSZoom`: inside the chat, rects are in screen pixels but styles are
  multiplied by the zoom.

### v0.25.0 — Settings panel, Industrial light, usage bar, accessibility

- Settings live in the main process; `renderer/src/settings.ts` (`useSettings`, `updateSettings`) applies a change
  optimistically and announces it with a `betools-settings` event, so the usage bar and the dialog update at once.
  New flags `usageSession`, `usageLimits`, `usageToday`; with all off the usage footer is not rendered.
- Industrial light = `html.theme-industrial.theme-light`: `theme-industrial-light.css` only overrides palette
  variables and the few fixed dark colors. Monaco gets a `betools-industrial-light` theme (`vs` base, One Light
  syntax). Terminal and CLI keep `--term-bg` dark.
- `useEscapeClose` (capture phase, stops propagation) closes menus and dialogs before Esc reaches Rendered's
  interrupt handler or xterm; Rendered also treats an open `.kebab .menu` as blocking. `Kebab` takes `up` to prefer
  opening upwards.
- Accessibility: `--muted`, `--faint` and the light semantic colors were raised to WCAG AA (4.5:1) on every surface
  they are used on (e2e computes the ratios from the live CSS variables); `:focus-visible` draws a 2px `--link`
  outline; `prefers-reduced-motion` stops the live pulses.

### v0.24.1 — Streaming activity, editor menu, reply fade-in

- Claude Code 2.1.335 removes its activity line ("✻ Leavening… (12s · …)") while the reply text streams, until the
  turn ends. `useActivity` keeps the last label with "writing the reply" while the session is still working.
  fake-claude has a `stream` mode that reproduces it.
- Monaco editors use `useShadowDOM: false`: in a shadow root the context menu did not get the theme's
  `--vscode-menu-*` variables (they are set on `.monaco-editor`, not an ancestor of the shadow host).
- New assistant blocks get `.fresh` (180 ms fade/slide) only if their index is past the length seen when the
  conversation loaded and their timestamp is under 3 s old, so history and remounts do not replay it.

### v0.24.0 — Industrial dark theme

- Themes are scoped by a class on `<html>`: `theme-industrial` (default) or `theme-classic`. `theme-industrial.css`
  (imported after `theme.css`) overrides the CSS variables and a set of selectors under `html.theme-industrial`;
  Classic is `theme.css` as it was. The hardcoded grays of `theme.css` became variables (`--faint`, `--inset`,
  `--edge-*`, …) with the same values, so Classic does not change and Industrial can retheme them.
- The choice is `settings.theme` (`'industrial' | 'classic'`, default `industrial`), stored in `settings.json` by the
  main process like the other settings. To avoid a flash of the wrong theme the renderer also keeps a copy in
  `localStorage` (`betools.theme`), applies it synchronously in `main.tsx` before the first render, and then
  reconciles with the real setting; `index.html` ships with `class="theme-industrial"`. `theme.ts` applies a theme
  and fires a `betools-theme` window event.
- Monaco defines one theme per app theme (`betools`, `betools-industrial`, palettes in `monaco-setup.ts`) and the
  event switches it, with the font. xterm reads `--term-bg`, `--term-fg`, `--term-sel` and `--mono` and updates its
  options (and refits) on the same event. HTML previews inside Rendered pick their colors when they are created, so
  one that is already open keeps the old colors until it is rendered again.
- Fonts: `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono` (exact versions), weights 400, 500 and 600 only.
- Variables / Commands: `SessionTools` renders both placements from the same handlers built in `App.tsx`
  (`variant="chip"` goes to `ConversationView` as the `tools` prop and into the composer footer; `variant="icon"`
  goes at the end of the tab bar when the tab is not Rendered). The variable count is the number of distinct names
  in `envLayers` (folder plus session) and refreshes when the env dialog opens or closes.
- Animations are unchanged (stepped `pulse`, no new continuous animations). `--waiting` is a separate amber in
  Industrial dark so that "needs your input" is not confused with the orange of "working".
- Tests: Playwright specs for the new placement and for switching and persisting the theme; the README screenshots
  were regenerated in Industrial dark.

### v0.23.0 — File tab menu and image viewer

- Tab menu (`App.tsx`, `.tab-menu`): React `onContextMenu` on `.doc-tab`, rendered `position: fixed` with the shared
  `.menu` / `.menu-item` styles and closed on Esc (captured), mousedown outside and window blur, like the Files
  panel menu. The Electron native `context-menu` handler offers nothing there (no link or selection), so it stays
  out of the way.
- Which tabs a bulk close affects, and which tab stays active, are pure functions in `tab-close.ts`
  (`tabsToClose`, `nextActive`; unit tested). `closeDocs` is the only place that closes tabs: one `ask()` that
  lists every file with unsaved changes, then `closeEditor` (Monaco buffer) and `dropDraft` (Markdown draft) per
  tab. Save all was left out: saving from outside the editor component would need the buffer and the Markdown
  draft to expose a save function, so it is Discard / Cancel.
- Markdown drafts now report through `editor-dirty.ts` (`setDirty` from `DocView`), so the ● on the tab and the
  confirmation cover both kinds of tabs. Before, closing a Markdown tab with a draft dropped it silently.
- "Reveal in Files panel": `FilesPanel` takes a `reveal={{ path, n }}` prop and calls its internal `revealPath`
  once per `n` (the last handled number is module-level, so remounting the panel does not replay it). The menu
  switches the right panel to Files and opens it if collapsed.
- Image viewer (`ImageViewer.tsx`): `shared/file-kinds.ts` holds the MIME table (png, jpg/jpeg, gif, webp, svg, bmp,
  ico, avif) used by the main process, the renderer's open logic and the Artifacts panel. `image:read` (Rendered)
  and the new `image:open` share `readImageFile` (`images.ts`, 10 MB cap); the viewer also gets size and mtime.
  Everything is shown with `<img src="data:...">`, so an SVG never runs scripts, and the CSP did not change
  (`img-src 'self' data:`). An e2e test checks that a `<script>` inside an SVG does not run.
- Disk changes: `watchDoc` polls with `watchFile`; for images it sends `{ text: '', mtime }` instead of `readAny`
  (which fails on binary files) and the viewer re-reads on any `doc:changed`.
- Zoom: Fit never scales above 100 %; steps of 1.25x, range 5 % to 1600 %. The global Ctrl+wheel handler in
  `App.tsx` skips `.img-stage`, which handles it itself. Panning is a drag that scrolls the stage; `margin: auto`
  on the image centres it without cutting off the top-left when it is larger than the area.
- Copy image: `image:copy` builds a PNG with `nativeImage` and writes it through the Electron 45 clipboard
  (`clipboard.write([new ClipboardItem(...)])`; `writeImage` no longer exists there). It is not covered by e2e so
  the tests never touch the real clipboard. SVG cannot be copied this way (`nativeImage` cannot decode it) and
  shows a message.

### v0.22.0 — Code editor

- Files that are not Markdown open in `CodeEditor.tsx` (Monaco 0.57.0, replaces the read-only `CodeView`). Monaco is
  a **devDependency**: the renderer is bundled by Vite, and electron-builder packs `dependencies` into the asar.
- Lean bundle (`monaco-setup.ts`): `editor.api` plus the editor contributions that are used (find, folding,
  multicursor, lines operations, comment, bracket matching, word highlighter, suggest, hover, context menu, sticky
  scroll, go to line and F1 quick access, diff editor, codicons) and the basic language registrations, which load
  their tokenizer lazily. JSON has its language feature (validation, folding) and worker. No TypeScript language
  service (heavy): TS/JS only get syntax colors. The editor chunk itself is loaded with `React.lazy` the first
  time a code file is opened.
- The package `exports` of monaco-editor do not allow `monaco-editor/esm/vs/...` or its `.css`, so `@monaco` is a
  Vite alias (and a `paths` entry in tsconfig) to `node_modules/monaco-editor/esm/vs`.
- Workers: `?worker` imports (`editor.worker`, `json.worker`) become files in `out/renderer/assets` loaded with
  relative URLs, so they work from `file://` in the packaged app. The CSP did not need changes: workers fall back
  to `default-src 'self'` and the codicon font to `font-src` → `default-src`. An e2e test checks that JSON
  validation runs there and that no CSP violation is logged.
- Theme (`defineTheme`): built at runtime from the CSS variables of `theme.css` (`--card`, `--text`, `--link`, …)
  and the colors of the `.tok-*` classes. Font is `--mono`; the size follows the chat zoom (`useZoom('chat')`).
- Language (`editor-lang.ts`): from the file name or extension (`.tf/.tfvars/.hcl` → hcl, `Dockerfile*`, `.env*` →
  ini, Makefile → shell…); the bar has a picker, like VS Code's status bar.
- Saving: `writeText` in `docs.ts` shares `atomicWrite` with `writeDoc` (same temp file + rename, permissions,
  symlink and `CONFLICT:` rules); 2 MB limit, any extension. With `expected = null` it also recreates a deleted
  file (only `writeText`; `writeDoc` still fails). IPC `file:write`, preload `writeFile`.
- Buffers live in memory until the tab is closed (`buffers` map in `CodeEditor.tsx`, `editor-dirty.ts`), not only
  while the component is mounted: switching session keeps unsaved text and undo history. Dirty = the model's
  `getAlternativeVersionId()` differs from the saved one (so undoing back to the saved text is clean). The tab
  shows ●; closing it (middle click, ×, Ctrl+W) with unsaved changes asks first and then frees the model.
- Disk changes (`syncDisk`): same text as the buffer → only the base mtime moves; no unsaved edits → the model is
  updated with a minimal edit (common prefix/suffix trimmed, one undo step), so cursor and scroll stay; unsaved
  edits → banner **Changed on disk** with Compare (diff disk vs yours), Reload and Keep mine. Keep mine saves
  with the new disk mtime as expected (not `null`), so if the file changes again the banner comes back. A save
  that gets `CONFLICT:` reads the disk and shows the same banner. A deleted file keeps its buffer; saving recreates
  it. Ctrl+S is handled on the wrapper in capture phase (and on `window` when focus is outside the editor).
- Diff: Monaco diff editor (side by side or inline) with the buffer's model as the editable modified side.
  Sources: **HEAD** (`file:head` → `headContent` in `files.ts`: `rev-parse --show-toplevel`, then
  `git --no-optional-locks show HEAD:<rel>`; `not-git` or `new-file` otherwise), **On open** (text when the tab was
  opened) and **Disk** (only while there is a conflict). F7 / Shift+F7 and the ↑ ↓ buttons go through
  `goToDiff`; "+N −M" comes from `getLineChanges()` (`countChanges`).
- Keys: the editor does not use `useFindKey`, so Ctrl+F opens Monaco's own find widget. The app's global capture
  handlers (zoom, Ctrl+W, Ctrl+`, Ctrl+Tab, Ctrl+1…9, Ctrl+Shift+N) do not clash with Monaco's keys.
- Files panel: right-click → **Open diff** on files with changes (not Markdown, not deleted) opens the tab in
  the HEAD diff (`requestDiff` in `editor-dirty.ts`, also when the tab is already open).
- Tests: unit tests for `writeText`, `headContent` and `editor-lang.ts`; 7 e2e tests under "Code editor".

### v0.21.0 — Files panel

- `src/main/files.ts`: `listDir` (one folder at a time, folders first, without `.git`, at most 3000 entries),
  `gitInfo` (`git status --porcelain=v1 -z --ignored=matching` and `git diff HEAD --numstat -z`, paths made
  relative to the session folder, which can be a subfolder of the repo; new files count their lines, up to 500
  files of 1 MB) and `findFiles` (`git ls-files -co --exclude-standard`, or a bounded walk outside git, cached
  10 s). Renderer paths are relative and `inside()` refuses any that leave the session folder.
- git runs with `--no-optional-locks`: `status` does not rewrite the index, so watching `.git` does not loop.
- `FileWatcher`: non-recursive `fs.watch` on the root and each open folder (recursive watching is expensive in
  big repos) plus the git dir (ignoring `*.lock`), debounced 400 ms into `files:changed`.
- `FilesPanel` keeps open folders per session folder in `localStorage` (`filesOpen:<cwd>`) and sums changes per
  folder in the renderer. The right panel tab is `localStorage.rightTab`.
- Session changes: `ChangeTracker` (main, one per session) takes a snapshot of the folder (mtime and size of each
  file from `git ls-files -co --exclude-standard` or the bounded walk, up to 20000) the first time the panel asks,
  and diffs against it: not in the snapshot = created, different mtime/size = modified, seen before and missing
  now = deleted (so created-then-deleted shows as deleted). The renderer polls every 3 s while focused (closed
  folders are not watched), adds deleted paths as ghost rows, sums kinds per folder and flashes rows changed in the
  last 4 s (`key` = kind + time, so the CSS animation restarts).
- Dialogs: `headerParts` joins the lines between the two `╌` rules of a permission (stripping `│ `) into one
  `block`, takes the first line as the dialog kind and `Tip:` lines apart. `CommandBlock` colors it as Bash when
  the kind says so.
- Non-Markdown files open in `CodeView` (read-only), read with `file:read` (`readText`: 2 MB max, no binaries)
  and followed with the same `doc:watch` polling as Markdown (`readAny`), colored with the same `highlight.ts`
  as the code blocks (by file extension), skipped over 8000 lines.
- Agent activity: `tool-files.ts` (main) turns each tool use into `ToolCall.files` (absolute path + read / edit /
  write / search) when the transcript is parsed: Read/Edit/Write/Grep/Glob from their inputs, Bash with a small
  shell splitter that follows `cd`, skips heredoc bodies and the pattern argument of sed/awk/grep, and keeps only
  paths that exist (except write targets). The renderer (`file-activity.ts`) folds the conversation into one
  entry per path; a tool not done (under 10 min old) or done in the last 2.5 s is "live". Follow opens the folders
  of the newest touch after the panel opened; paths outside the session folder go to a tree built only from the
  touched paths (single-folder chains joined, `~` for home, from `app:home`).
- Local images in replies (`![](path)`) are read with `image:read` (png/jpg/gif/webp, 10 MB max) as data URLs.

### v0.20.10 — Edit keeps your place

- `doc-anchor.ts`: the reading anchor is the normalized text of the top block (view: binary search over the
  `.md`/`.rich-md` children; Source: binary search over lines measured with an invisible copy of the textarea,
  so wrapped lines count). `DocView` captures it on Edit, Done and Visual/Source (and after scrolling) and, when
  the layout changes, scrolls the new view or editor to the same block; the scroll proportion is the fallback.
  Coming back to the tab still restores the exact positions.

### v0.20.9 — Code block colors, document outline, scroll positions kept

- `highlight.ts`: a small generic highlighter (comments, strings, numbers, common keywords, YAML keys) chosen by
  extension; `highlightLang` maps the fence language (with aliases: `terraform`→HCL, `sh`→bash…) to it, and
  `CODE_LANGS` is the list offered in the editor. Unknown languages stay plain.
- `Markdown` renders every non-`html` fence as `<pre class="code-block" data-lang="…">` with `tok-*` spans; the
  label is a CSS `::before`.
- Visual editor: `RichCodeBlock` (extends `@tiptap/extension-code-block`, StarterKit's `codeBlock` off) adds a
  node view with a `<select>` that sets the `language` attribute (the Markdown fence) and a plugin with inline
  decorations recomputed on each doc change. md-merge is unaffected: the Markdown spec is the same.
- Multi-select AskUserQuestion (checked against the real CLI 2.1.334 with a fake API that answers with the tool
  call): the `Submit` row has no number (`     Submit`, `❯    Submit` with the cursor). The parser adds it as an
  option with `n = SUBMIT_N` (0) when the menu has checkboxes, and `ABOVE` only takes `❯ ` plus text as your
  prompt, so the cursor on Submit no longer cuts the dialog.
- `DocToc`: reads `h1`–`h3` from the view's DOM (not inside `pre` or HTML previews), rescans with a debounced
  `MutationObserver` (so Visual editing updates it), marks the last title above the top of the view (the last one
  at the end) and scrolls with `scrollTo` smooth. Hidden with fewer than two titles and with the Source editor.
- `DocView` keeps the scroll of the view and the Source editor per path in a module map and restores it when the
  tab shows again, re-applying while the content grows until you scroll (or 3 s). `ConversationView` keeps
  `stick` and the last position per session in a module map, restored when the transcript loads.

### v0.20.8 — Images in Rendered, faster replies, menus inside the window

- Images: the composer saves each pasted, dropped or chosen image through `attachments:save` to
  `userData/attachments/<uuid>.<ext>` (png, jpeg, gif, webp; max 20 MB). `sendPrompt` pastes each path on its
  own (bracketed paste), waits `IMAGE_PASTE_MS` (400 ms) for Claude to read it, types a space and then the text.
  Checked against the real CLI (with a dead `ANTHROPIC_BASE_URL`, no model call): the prompt becomes
  `[Image #1] …` and the transcript stores a user entry with a `text` block and an `image` block (base64), plus
  an `isMeta` entry `[Image: source: <path>]` that the parser already skips.
- The parser puts base64 `image` blocks of a user entry on its user item as `images` (data URLs), or on an
  item of their own if the entry has no text. `Thumbs` shows them; a click opens a `.lightbox` (`role="dialog"`,
  so the global Esc does not reach Claude).
- `Markdown` no longer has `useReveal` (the word-by-word reveal of new replies, up to ~2 s) nor the `stream` prop.
- `TranscriptWatcher` adds `fs.watch` on the transcript folder, filtered by file name, besides the 1 s
  `fs.watchFile` polling (which stays for files or folders that do not exist yet and replaced files).
- `Kebab` places its menu with `position: fixed`, measured in a layout effect: right-aligned to the button,
  clamped to the window with an 8 px margin, opened upwards when there is more room above, and with
  `max-height` and scroll otherwise. It follows resize and scroll. Before, `right: 0` pushed menus opened from
  the sidebar past the left edge, and `.groups` (`overflow-y: auto`) clipped the folder menus.

### v0.20.7 — Right-click menu

- `src/main/context-menu.ts` builds the template from the `context-menu` event params (link, selection,
  editable field and its `editFlags`); `index.ts` shows it with `Menu.popup` only when it is not empty. Only
  `http(s):` and `mailto:` links get Open/Copy link. Unit tests in `test/unit/context-menu.test.ts`; the e2e test
  replaces `Menu.prototype.popup` to read the items and clicks "Copy link".
- The terminal (xterm) cancels its own `contextmenu` event: right-click with a selection copies it, without one
  it does nothing, as before.
- Slash completion sets the caret in a `useLayoutEffect` on the new text instead of `requestAnimationFrame`,
  which ran one frame late and moved the caret back over letters typed meanwhile.
- Shift+Tab joins Esc in the composer's window-level `keydown` handler (capture): it sends `ESC[Z` when the
  target is in the conversation or the body, and the composer itself keeps its own handler. Both shortcuts now
  check that Rendered is the visible tab, since the view stays mounted behind Terminal, CLI and docs.
- `readLive` stops looking for the activity line when it meets the turn-done line (`✻ Cogitated for 18s · …`):
  above it is the reply, already in the transcript, not live output.

### v0.20.6 — rpm, pacman and AppImage packages

- `build.linux.target` in `package.json` lists `deb`, `rpm`, `pacman` and `AppImage`; `npm run dist` runs
  `electron-builder --linux` and builds them all. `rpm` needs `rpmbuild` and `pacman` needs `bsdtar` on the
  build machine.
- The AppImage needs FUSE 2 at run time; `--appimage-extract-and-run` works without it.

### v0.20.5 — Variables and Commands as one group

- `.tb-actions` wraps the Variables button and the Commands `Kebab` (styles in `theme.css`). Icons are inline
  SVG drawn with a stroke in `--muted`; on hover, or while the menu is open, they take the folder color (`--fc`).
- `Kebab` takes `label` as a `ReactNode` and a `btnClass` for the labelled button, which gets `open` while the
  menu is shown.
- The session ⋮ menu no longer has "Environment variables…"; e2e opens the session dialog from the button.

### v0.20.4 — Package only the current build

- The .deb included all of `out/`, also an old build left there (`out/tauri`, from before client references were
  removed). It now packages only `out/main`, `out/preload` and `out/renderer`.

### v0.20.3 — Handoff title summary written by Claude

- Handoff: besides the handoff, Claude writes a 2 to 4 word summary of the task (a `Title:` line at the start,
  which is removed from the handoff). If the title was left empty or only has tickets, the new session is named
  with the tickets and that summary; the trimmed focus is used only if Claude does not write it.

### v0.20.2 — The new session's title is kept

- Claude stores a new session's --name in its history like a /rename, and betools took it as a rename: the title
  was replaced by the internal name (in a handoff, the source session's). Now --name carries the betools title
  and that name does not count as a rename.
- Handoff: the new session is named after its title; if it was left empty or only has tickets, it is completed
  with the focus.
- The tests' fake Claude stores --name like Claude Code does (the test catches it).
- Tests: Vitest 509 and Playwright 48.

### v0.20.1 — Queued handoff with visible state

- "Continue in new session" does not block: the dialog closes and the handoff goes on in the background. If
  Claude is busy it waits in a queue until it finishes (if it is not running, it is started). State on the
  session ("Handoff queued" / "Writing handoff" / error) and in the sidebar, with Cancel. When it finishes, if you
  are still on the source session, the new one opens. The end of the handoff is detected even if Claude answers
  between two state reads.
- Redesigned dialog: which session it comes from, the three steps, fields in the app's style, queue notice.
- Panels: a single highlighted row (the terminal cursor rules).
- e2e tests run on a virtual display (xvfb-run, 1920×1080) so they do not take focus.
- Tests: Vitest 506 and Playwright 48.

### v0.20.0 — Claude Code panels as an interface and default zoom

- Panels (/usage, /status, /config, /mcp, /hooks, /memory, /permissions, /stats…) are shown as an interface:
  tabs, search box, settings with On/Off, usage bars with their reset, key/value data and lists with state icons.
  Click moves the cursor and double-click picks, as before. "Terminal view" shows the panel exactly as Claude Code
  draws it (remembered). Classification in panel-blocks.ts, tested with real screens.
- Key hints the parser did not recognize ("Esc to close") also get buttons.
- Default zoom: window 110%, chat 90% (Ctrl+0 goes back to those values). README screenshots are taken at 100%.
- Tests: Vitest 506 and Playwright 46.

### v0.19.1 — / autocomplete anywhere in the message

- Command and skill autocomplete appears for the "/something" word at the cursor, also in the middle of the
  message (after a space or a line break); it completes only that word (slash-token.ts). Paths ("/home/x") and
  slashes inside a word do not open it.

### v0.19.0 — Continue in a new session

- "Continue in new session…" in the session menu: you say what the new session will work on; the current one
  answers with a handoff focused on that point (no tools or secrets), betools saves it in
  ~/.claude/handoffs/<id>.md and creates the session in the same directory, starting with the handoff as its
  initial prompt (handoff.ts, HandoffDialog.tsx). Folder variables are inherited; the session's own are not.
- Tests: Vitest 494 and Playwright 45.

### v0.18.2 — No CLI and Stop buttons in Rendered

- The CLI and Stop buttons are removed from the chat footer: Esc stops Claude and the CLI tab opens the terminal.

### v0.18.1 — Title in claude --resume and native confirmations

- The sidebar title is written to Claude's history with the same lines as /rename (custom-title and agent-name),
  so claude --resume shows the same name. It is repeated when Claude exits. A /rename done in Claude updates the
  sidebar (resume-title.ts).
- Confirmations use the betools interface instead of window.confirm (ConfirmDialog.tsx): on top of other dialogs,
  Enter accepts, Esc cancels, red button for destructive ones.
- "Move to…" and "Close session" name the session like the sidebar (ticket and summary).
- Tests: Vitest 490 and Playwright 44.

### v0.18.0 — Global commands, Variables button and visible precedence

- Variables button next to ▶ Commands in the session. ▶ Commands shows up in every session.
- Global commands (every session) besides folder ones. The menu groups them under headings and in
  "Edit commands…" each command can be moved to Global or another folder; everything is saved together
  (commands:save).
- A session's variables split into "Folder" and "This session": the session's take precedence and the folder
  ones they override are marked. A folder also shows each child session's own variables.
- The sidebar no longer shows ^N next to each session: the Ctrl+N shortcut is in the tooltip.
- README with new screenshots (commands, search). Tests: Vitest 483 and Playwright 43.

### v0.17.1 — Search ignores tools

- Ctrl+F in Rendered does not search the tools Claude used (commands, edits and results).

### v0.17.0 — Search, Markdown shortcuts and paste

- Ctrl+F in Rendered and in .md files (viewing and editing, in Visual and Source): bar with a counter, Enter /
  Shift+Enter, Esc closes (it does not reach Claude). Highlighting with the CSS API (without touching the DOM); in
  Source, a copy behind the textarea paints the matches and Esc leaves the current one selected. In
  Terminal/CLI, Ctrl+F still goes to the process. Rendered searches what is loaded (find.ts, FindBar.tsx).
- Markdown shortcuts in Visual and Source: Ctrl+B, Ctrl+I, Ctrl+E, Ctrl+Shift+X and Ctrl+K (link with the
  selected or copied URL); the same shortcut removes the formatting (md-shortcuts.ts).
- Narrow document bar: buttons no longer wrap onto two lines; the path is trimmed.
- Ctrl+Shift+V in the terminal pasted twice (Chromium's "paste as plain text" also ran).
- Copy/paste tests use an in-memory clipboard: they no longer touch the system one.
- Tests: Vitest 483 and Playwright 39.

### v0.16.2 — No client references

- Interface examples, comments, tests and fixtures use fictional names and tickets (Acme, Globex, OPS-123…)
  instead of real clients. README with full-window screenshots, with fictional data.

### v0.16.1 — Variables with long values

- Variables dialog: a long value (e.g. an RDS host) wraps onto several lines; before, it squeezed the "visible"
  label to one letter per line. e2e regression test.

### v0.16.0 — Visual Markdown editing

- Markdown viewer: Visual mode (default) to edit on the rendered document, like in Notion (TipTap). Source mode
  with preview is still an option (Visual | Source); the last one is remembered.
- Saving does not reformat: unchanged blocks and list items stay byte-for-byte as they were; only what was
  edited is rewritten (md-merge.ts). Edited items use the list's bullet. Placeholders like <Client> that the
  file already uses are not escaped. Front matter is hidden and kept.
- Files with HTML blocks, link definitions, MDX or CRLF open in Source with the reason.
- Tests: Vitest 477 and Playwright 34.

### v0.15.0 — Command panels in Rendered, written answers and Markdown editing

- Command panels with an interface (/usage, /status, /config, /model, /mcp, /hooks, /memory, /permissions,
  /plugin, /skills, /help, /theme, /resume, /export, /tasks and rewind): Rendered draws them with their colors.
  Click on a row moves the cursor, double-click picks it, click on a tab switches to it; the keyboard goes to the
  panel (search boxes too) and every shortcut in the hint line has its button (panel-nav.ts, TuiPanel.tsx).
- AskUserQuestion: all options are visible (before, only "Chat about this", because of the divider line). Clicking
  "Type something." no longer rejects the question: it moves the cursor there and what you write in the box is
  the answer.
- Permissions: what you write in the box answers "No" with that instruction (the CLI's Tab); it never approves
  by mistake. Dialogs without a written answer do not send the text and say so.
- Shift+Tab and clicking the mode in the footer change the permission mode; Esc Esc with an empty box opens
  rewind.
- Markdown viewer: Edit button with the source on the left and a live preview on the right; Ctrl+S saves.
  Atomic write that keeps permissions and symlinks. If the file changed on disk while being edited (e.g. Claude
  edited it), it is not overwritten: a notice with "Load the disk version" or "Keep mine". Unsaved changes survive
  switching sessions (src/main/docs.ts, doc:write channel).
- Tests: Vitest 467 (real Claude Code 2.1.332 screens as fixtures) and Playwright 29.

### v0.14.0 — Everything from the CLI in Rendered, movable variables, copying and tests

- Rendered shows what the CLI shows while Claude works: tools with their state (running, ok, error) and result,
  edit diffs, reasoning, notices (turn duration, recaps, background tasks, hook errors), the live area
  (activity, todos, subagents) and the prompt box footer.
- Menus: the "New MCP server found" one (options without numbers) can now be used; checkboxes after the number;
  your own message starting with "1." no longer shows up as an option.
- Scroll: coming back to Rendered from Terminal/CLI stays at the bottom (ResizeObserver instead of
  MutationObserver).
- Copying: in Electron 45 `clipboard` reaches the preload as undefined, so copy/paste failed silently; it now goes
  through IPC to the main process. Terminal/CLI: Ctrl+Shift+C copies, Ctrl+Shift+V pastes, Ctrl+C always goes to
  the process; OSC 52 (Claude Code's /copy) reaches the clipboard; right-click with a selection copies.
- Environment variables: can be moved between a session and its folder both ways ("Move to…" and "Move here");
  the encrypted value is re-encrypted without going through the interface and is never lost if something fails.
- Fixes: importing sessions without ~/.claude/projects, HOME prefix by path (not text), emptied transcript,
  titles renamed before being watched.
- Tests: Vitest (424, temporary HOME per file) and Playwright with Electron and a fake claude (21, no model).
  `npm test`, `npm run test:e2e`, `npm run test:all`.

### v0.13.0 — MCP forms in Rendered, visible version and faster autocomplete

- MCP server forms (elicitation, "MCP server … requests your input"): Rendered shows them with one field per row
  and its value. Click expands a field's options, picks an option or toggles a yes/no; text fields are typed in
  the box. Accept/Decline navigate to the TUI buttons and confirm. The screen format was taken from Claude Code
  2.1.332 (menu-parser.ts, parseForm).
- The header shows the installed version (v0.13.0), taken from package.json at build time.
- Code blocks: the `code` border was drawn per line inside `pre`; now the block does not have it.
- "/" autocomplete: list of Claude Code's own commands updated from the 2.1.332 binary (includes the interactive
  ones that do not come in the init: resume, copy, diff, theme, login…; without cost, vim, review). Preloaded
  when the session opens: first the instant list (disk + fixed) and then the init one, without waiting for it.
  Without a filter it is sorted alphabetically.

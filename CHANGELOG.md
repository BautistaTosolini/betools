# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Versions without a link were built locally and have
no tag or release.

## [Unreleased]

## [0.34.0] - 2026-12-29

### Added

- Sidebar: the menu of a session (⋮) moves it to another folder.

### Changed

- Monitors: with more than one, they show in a list on the left that scrolls, each with its name and state, instead of tabs
  that ran off the window.

### Fixed

- Monitors: a background task that ended while Claude was working kept showing as running, for up to 6 hours. It now shows
  how it ended and leaves after 30 minutes, like the others.
- Long names of folders, sessions and paths no longer run out of the sidebar or stretch the session header: they are cut, with
  the whole text in the tooltip.
- A new session stays in the folder it was created from. When its directory was also inside the path of another folder, it
  went to that other folder and took its variables.
- Artifacts: files that a command copies or moves to a folder (`cp a.png images/`, `mv`, `install`), or writes to a path kept in
  a shell variable (`$OUT/a.png`), were missing.

## [0.33.1] - 2026-12-28

### Fixed

- Git tab: when the system had no file watchers left (a limit shared by every program), commits, pushes and checkouts made
  elsewhere did not show until Refresh or coming back to the window. betools now checks every 2 seconds in that case.

## [0.33.0] - 2026-12-28

### Added

- Rendered: the files Claude sends you show in the conversation, with its caption, instead of a folded tool line. Images
  show at a readable size and animated GIFs move; click one to open it in a tab with zoom. Videos (MP4, WebM, MOV) play
  right there, with full screen. Other files open with a click.
- Memory limit per session, in Settings: half of the computer's memory by default, 0 for none. When a process is stopped
  for using too much memory, a notice in its session says which one and how much it used.

### Fixed

- A command that used up the memory closed betools with every session. Each session, terminal and monitor now runs in its
  own systemd scope: only that command is stopped. Without systemd they start as before.
- Rendered: coming back from another tab or session could take you to the end of the conversation. It now stays on the
  message you were reading, also with images or diagrams above it, new messages, or earlier messages loaded.

## [0.32.0] - 2026-12-25

### Added

- Monitors: a background subagent shows its chat (the task, its replies and its tools, as they come), like in the CLI,
  instead of the raw JSON of its transcript.

### Fixed

- Cancelling a message before Claude replies: it stayed in the conversation as sent, the session stayed "Working" and
  its text was left in the CLI prompt, where it joined the next message. Now it goes back to the message box, whole,
  with its images and before what you were writing. Several cancelled together come back together.
- Esc right after sending was ignored. It now cancels the message.
- Esc with messages in the queue: Claude goes on with them, but the session showed as idle and Esc no longer stopped it.
- A turn that ends with an API error no longer stays "Working", and `/compact` shows as working while it runs.
- Rewind: the undone messages leave Rendered, and the one you go back to returns to the message box.
- A message that is only `?`, or that ends in `\`, was not sent, and tabs were lost.
- What you write in several lines reaches Claude as your words and not as pasted text. Blocks you do paste still go as
  pasted, and short ones show open.
- "Press up to edit queued messages", a hint of Claude Code, was taken as text left in the CLI prompt.
- When the system had no file watchers left (a limit shared by every program), the Files panel stopped updating and the
  end of the Claude session was not noticed. betools now checks those folders every 2 seconds in that case.
- In a narrow window, a cut piece of Claude's status row ("◐ medium ·…") showed as live progress.
- Artifacts: files made by a command (a PDF from a script, for example) did not show until the session was opened again,
  because betools looked for them when the command started. It now looks when the command ends, also for files named in
  its output, next to its script or in the folder it ran in. Files Claude sends you are listed too, as **Sent**.
- The "writing the reply" line no longer shows while Claude waits for your answer in a menu.

## [0.31.2] - 2026-12-23

### Fixed

- `/clear`: Claude Code moves to a new session with its own transcript, and betools kept following the old one, so
  Rendered stopped showing the conversation and a restart resumed the cleared one. betools now follows the session
  the process is on (reported by the SessionStart hook): Rendered and Files switch to it and a restart resumes it.

## [0.31.1] - 2026-12-22

### Fixed

- Find (Ctrl+F) in Rendered: Esc with the focus outside the find bar (on the conversation or the message box) went to
  Claude and interrupted it, with the bar still open. Now the first Esc closes Find and the next one reaches Claude.
- Variables of a folder: with long session names in Move to…, the selector took the row's width and the value showed
  as a narrow column of a few letters per line. The selector keeps the width of its label and the value gets the room.
- Notifications: "Needs your input" and "Done" stayed on the desktop (and in its notification history) after you
  opened that session in betools. betools now closes a session's notification when you look at the session, when its
  status changes (the input was answered, a new turn started) or when the session is closed.
- Rendered: server tools such as `advisor` stayed marked as running after they ended. They now end with their result
  in the same response, or when the next response starts if they had none.

## [0.31.0] - 2026-12-22

### Added

- Documents: comment on a selection of a `.md` (Comment, or Ctrl+Alt+M) and send the comments to the session in one
  message, with each quote and its lines, for corrections or questions. Comments are highlighted, kept per file in
  betools (the file is not touched) and marked when their text changes.
- Variables: Paste export block imports `export NAME=value` lines at once, encrypted by default. Values are masked and
  never listed; nothing is expanded or run; reserved names and lines that are not assignments are skipped, and
  replacing an existing variable asks first.
- Artifacts: a search box finds documents (or, in All, any file) by name or folder, word by word. Enter opens the first
  one that matches and Esc clears it.

### Fixed

- Permissions with a command too long for Claude's screen: the end of the command showed as loose lines with "│" bars
  and the question and options were pushed out of view. It is a command block again, with a note that the CLI tab has
  all of it.
- Monitors: commands Claude Code runs in the background did not show up by themselves (their empty output hid where
  their output goes), and background subagents never showed as finished.

## [0.30.0] - 2026-12-18

### Added

- Monitors tab: Claude registers live progress commands (a build or progress script, a watch, a `tail -f`) in
  `$BETOOLS_MONITORS` and betools runs each one in its own terminal in the session folder, instead of asking you to
  open a terminal. Each tab shows with a dot whether its command still runs, finished or failed.
- Claude Code's own background tasks (a command run in the background, a background subagent) show up in the Monitors
  tab by themselves, following their output, and say when they finished or failed. Finished ones leave after 30
  minutes; one you remove stays hidden.
- Subagents: a session whose turn ended but that still waits for background subagents shows "N subagents running" and
  counts as working, and "done" is not announced until they finish.

### Changed

- A status bar along the bottom of the window: how many sessions are working, the zoom, the context of the selected
  session, the plan limits with their reset times, and today's tokens. It replaces the usage bar under the message box.
- Artifacts: one clean row per file, with its type, its folder, when it changed and what Claude did as a colored dot.
  Documents and All are now underlined tabs.

### Fixed

- Images attached to the message box showed as broken thumbnails: the page did not allow their preview.
- Editing a document in Visual no longer draws a blue focus frame around the whole document.

## [0.29.0] - 2026-12-16

### Added

- Git tab: the pull request of each branch is also found on Azure DevOps, GitLab (gitlab.com and your own) and
  Bitbucket, with its title, state, review and checks, like on GitHub. Until now they only showed if Claude Code had
  noted them in the conversation, without title or state. It uses the session of `az` or `glab`, or a token in the
  variables; when it has no access, it says what is needed.

## [0.28.0] - 2026-12-16

### Added

- Keyboard: the sessions, the files and the list of sessions to import are walked with the arrows (Home, End, Enter, →
  and ← to expand and collapse; F2 edits a session's title), and menus with ↑ and ↓. Buttons that only showed under the
  mouse also show with the keyboard.

### Changed

- The message box and the usage bar adapt to the width of their column: shortcuts that do not fit are left out, Variables
  and Commands become icons, and reset times and bars go before the numbers. Send no longer ends up out of view.
- One set of line icons in the whole app, and buttons of at least 24×24.
- Empty panels say what will be there and, when there is something to do, have the button for it.

### Removed

- The Classic theme. Industrial dark and Industrial light stay; who used Classic gets Industrial dark.

### Fixed

- Dialogs take the focus when they open, Tab stays inside and, when they close, the focus goes back to where it was. New
  folder closes with Esc right away.
- Git tab: commits pushed to a URL instead of to the remote no longer stay as "not pushed". Refresh asks the server when
  there are commits that look unpushed, and when it was not asked, the panel says it goes by the last fetch.
- Git tab: it updates with commits, pushes and fetches made elsewhere, such as the Terminal tab, and a slow reading no
  longer replaces a newer one.
- Ticket and folder tags read with any folder color in both themes, and the orange text in Industrial light.

## [0.27.0] - 2026-12-16

### Added

- Git tab in the right panel, next to Artifacts and Files: the pull requests the session made or used (GitHub, Azure
  DevOps, GitLab…), and for each repository it worked on, the branch, its commits and the uncommitted changes. PRs,
  commits and the comparison with the base branch open in the browser; a changed file opens its diff. With the `gh` CLI
  signed in, GitHub pull requests show their title, state, review and checks.
- Sessions can be dragged to reorder them inside their folder, and folders by their header. Alt+Shift+↑/↓ moves the
  selected session.

### Fixed

- A status change right after a session starts is no longer missed until the next one.

## [0.26.0] - 2026-12-16

### Added

- Sign-in screen: without a Claude session betools asks to sign in before anything else, and no session starts until
  then. If the Claude session is lost while betools is open, the same screen covers the app and the sessions stay open
  behind it. Accounts set with variables (API key, Bedrock, Vertex…) are not asked to sign in.

### Changed

- Claude Code's update notice is a strip above the message box with a button to restart the session (or to restart it
  when Claude finishes), instead of raw terminal text in a gray box. The live task list and subagents are drawn as
  rows.

### Fixed

- Variables saved in the system keyring load again after switching desktop: on KDE with KWallet turned off, betools uses
  GNOME Keyring when it is there, and it remembers which keyring encrypted the saved values. Without a usable keyring
  there is one message that names it and says what to do, instead of one per variable.
- Moving to the last option of a question ("Chat about this") no longer closes the question and shows its text as a
  draft in the CLI prompt.
- The Commands menu opens next to its button at any chat zoom; above 100% it covered the button and was cut off by the
  bottom of the window.
- The Zoom menu is no longer crossed by the line of the right panel.
- Claude's activity line can no longer be taken for a draft or a queued message, and with several messages queued all
  of them are shown, not only the last one.
- Questions of Claude Code 2.1.348: "Type something else", the "Next" row and the tabs of several questions are
  recognized.

## [0.25.0] - 2026-12-05

### Added

- Settings panel, opened from the Settings button in the header or the gear in the sessions panel: theme, which
  parts of the usage bar to show (model and context, plan limits, tokens today; all off hides the bar) and the
  general options that were in the sessions panel menu.
- Industrial light theme: Industrial dark's look on warm paper, with a matching code editor. The Terminal and CLI
  tabs stay dark, since Claude Code draws its screen for a dark terminal by default.

### Changed

- The usage bar (model, context, 5-hour and weekly limits, tokens today) moved from the window header to the
  bottom of the session column, under the message box.

### Fixed

- Accessibility pass: secondary text (labels, paths, counters, times) and, in Industrial light, the orange, amber,
  green and red text colors now meet WCAG AA contrast (4.5:1); keyboard focus shows a consistent blue ring; with
  the system's reduced-motion setting the live pulses stop.
- The Commands menu in the message box opens upwards, so the system taskbar no longer covers it.
- Esc with the Commands menu or the Variables or Commands dialog open closes it instead of interrupting Claude,
  in Rendered and in the Terminal tab.

## [0.24.1] - 2026-12-03

### Changed

- Claude's replies in Rendered fade in with a short slide (180 ms) when they arrive. Only new replies: opening a
  session or coming back to it later does not replay it, and it is off when the system asks for reduced motion.

### Fixed

- While Claude streamed its reply, Rendered dropped the activity block and the session looked stuck until the
  reply was written down. Claude Code hides its activity line while the text comes in; betools now keeps the block
  (last activity name, "writing the reply") until the turn ends.
- The code editor's right-click menu had no background and its text was almost invisible, in both themes. It was
  drawn inside a shadow root, where the theme colors did not reach it.

## [0.24.0] - 2026-12-03

### Added

- **Industrial dark theme**, now the default: warm charcoal instead of near-black, IBM Plex Sans for the interface
  and IBM Plex Mono for paths, code, tags and numbers (both bundled, no network), small caps-style labels, hairline
  rules, small radii, light primary buttons, and signal orange only for what is live (working status, the Reading /
  Editing badges, the running tool, the Now box). Folder colors stay: the square in the group header, the left edge
  of each session row and the ticket tags. The code editor and the terminals use matching colors.
- **Theme setting**: Settings (the menu next to New session) has a **Theme** switch between **Industrial dark** and
  **Classic**, which is the previous look. It applies at once and is remembered.

### Changed

- **Variables and Commands moved.** In the Rendered tab they are quiet chip buttons in the footer of the message
  box, to the left of Image and Send (Variables shows how many variables the session has). In every other tab
  (Terminal, CLI and file tabs) they are two icon-only buttons at the end of the tab bar, so they no longer take
  space from open file tabs. Same behavior as before; in both themes.

### Fixed

- A long question from Claude (AskUserQuestion) showed split in two: the first lines as grey text with a stray
  "│" and only the last line as the question. Claude Code wraps long questions and puts a "│" bar on every line;
  those lines are now joined into one question.

## [0.23.0] - 2026-12-03

### Added

- **Right-click menu on file tabs**, like VS Code's: **Close**, **Close Others**, **Close to the Right**,
  **Close Saved** (the tabs without unsaved changes) and **Close All**, then **Copy Path**, **Copy Relative Path**
  (relative to the session folder), **Reveal in Files panel** (switches the right panel to Files and opens the
  folders down to the file), **Show in folder** and **Open externally**.
- **Image viewer**: PNG, JPG, GIF, WebP, SVG, BMP, ICO and AVIF files open in a tab instead of failing as binary
  files, from the Files panel and from Artifacts. The image is centered on a checkerboard (to see transparency) and
  fits the window; zoom with Ctrl+wheel, **+** / **−** or the buttons, **100%** and **Fit**, and drag to move it
  when it is larger than the window. The bar shows the path, pixel size and file size, with **Copy image**,
  **Copy path**, **Show in folder** and **Open externally**. It reloads when the file changes on disk. Images
  over 10 MB show a message with **Open externally**.

### Changed

- Closing several tabs at once asks one time, listing every file with unsaved changes (Discard and close / Cancel).
  Markdown tabs with an unsaved draft now show the ● and ask before closing too; before, closing them dropped the
  draft without asking.

### Security

- SVG files are shown as images, so scripts inside them never run.

### Fixed

- Switching to a session with a long conversation is faster: the last 4 conversations you opened stay in memory
  (kept up to date), messages are sanitized with a fixed configuration and their times are formatted once, and
  the Files panel asks for a light version of the conversation (only which files each tool touched) instead of
  the whole thing with its images.
- Task lists (`- [x]` / `- [ ]`) showed as plain bullets in the document view and in Rendered, and only showed
  their checkboxes while editing. They now show checked and empty boxes everywhere.
- An image pasted in the message box was lost after switching to another tab or session and back (the text was
  kept). Images now stay too, until you send or remove them.
- Typing stuttered every few seconds with the **Files** panel open on a large folder: betools scanned the whole
  folder (tens of thousands of files) every 3 s and blocked while doing it, so keystrokes on their way to Claude
  waited. The scan no longer blocks, runs every 3 s only while Claude works (15 s otherwise, at most every 3 s
  on disk events), and the tree no longer redraws when nothing changed.
- Pulsing dots (working, needs input, live file activity) made the window redraw 60 times per second while
  visible; they now pulse in a few steps, which costs a fraction of the CPU and GPU.

## [0.22.0] - 2026-12-02

### Added

- **Code editor**: files that are not Markdown now open in an editor like VS Code's, with syntax colors (HCL/Terraform,
  YAML, JSON, Dockerfile, shell, Python, Go, TypeScript/JavaScript, SQL and more), line numbers, multiple cursors
  (Ctrl+D), move and copy lines (Alt+↑/↓, Shift+Alt+↓), comment (Ctrl+/), find and replace (Ctrl+F / Ctrl+H), go
  to line (Ctrl+G), command palette (F1), folding and sticky scroll. JSON files are validated as you type.
- Edit and save with **Ctrl+S** or the **Save** button. A ● on the tab and in the bar shows unsaved changes, and
  closing a tab with unsaved changes asks first. Saving never overwrites a file that changed on disk without
  asking.
- When Claude changes the file on disk: with no edits of yours the editor updates in place (your cursor and scroll
  stay); with unsaved edits a **Changed on disk** banner offers **Compare**, **Reload** and **Keep mine**. If the
  file is deleted, your text stays so you can save it back.
- **Diff** button in the editor bar: compare the file with **HEAD** (git), with how it was when you **opened** the
  tab (to see what Claude changed meanwhile) or, during a conflict, with the **disk**. Side by side or inline, with
  `+N −M`, previous/next change buttons (F7 / Shift+F7); the right side stays editable and Ctrl+S saves from there.
- Language picker and cursor position in the bar, as in VS Code's status bar.
- Right-click on a file with git changes in the Files panel: **Open diff**.

### Changed

- The editor follows the chat zoom (Ctrl+wheel over it, or Ctrl+Shift +/−) and the app theme. **Open in editor**
  and **Copy path** stay in the bar. Files over 2 MB and binary files still show a message instead of opening.

### Fixed

- Arrow keys in Claude's dialogs (permissions, questions, panels) stopped working after clicking anywhere in the
  dialog (the question, an option, the command). They now keep moving the cursor, and the focus goes back to the
  message box.

## [0.21.1] - 2026-12-02

### Fixed

- A Markdown file stuck in Source: when the visual editor could not keep a file intact once (for example, while
  Claude was still writing it), the tab stayed in Source even after the file was fine. Now it checks again when
  the file changes on disk, when you start editing and when you click **Visual**, which is no longer disabled (it
  says why when it still can't).
- Sublists indented 2 spaces under a numbered item (`2. Item` then `  - detail`) showed as a separate bullet list
  in the document view, in the Source preview and in Rendered, while the Visual editor nested them. They now
  show nested everywhere; the file is not changed.

## [0.21.0] - 2026-12-02

### Added

- **Files** panel next to **Artifacts** (switch with the tabs at the top of the right panel; it remembers which
  one you left open). It shows the session folder as a tree, with the git branch and, on each file and folder,
  the changes against HEAD (`+12 -3`, `M`, `U` for new files, `D`), dims what git ignores and hides `.git`.
  Folders open one at a time and stay open; the tree follows changes on disk. Hovering a row shows its date.
- Search files by name in the Files panel; Enter opens the first match.
- The Files panel shows what Claude is doing with files, live: the file it is reading, editing, writing or
  searching gets a pulsing **Reading** / **Editing** / **Writing** / **Searching** badge, and its folders open down
  to it (**◉ Follow**, on by default; click to stop). Afterwards the row keeps a **Read ×3** / **Edited** tag with
  how long ago. A line at the top says what Claude is on now (or the last thing it touched); click it to jump there.
  It reads Claude's tools (Read, Edit, Write, Grep, Glob) and the files a Bash command reads or writes (`cat`,
  `sed`, `grep`, redirections…).
- Files Claude reads or changes **outside the session folder** show under **Outside <folder>**, as a tree of only
  what it touched (`~` for the home folder).
- **Activity** (was **Changes**) also lists what Claude read, under **Read by Claude**; **Clear** resets both.
- Files that are not Markdown open in a read-only tab with syntax colors and line numbers, which follows
  changes on disk. Markdown files still open in the document viewer.
- Right-click on a file or folder: **Open**, **Open in editor**, **Copy path**, **Copy relative path** and
  **Show in folder**.
- The Files panel shows what changed in the session, also outside git: new files in green (**New**), edited in
  amber (**Edited**) and deleted ones stay in the tree in red and struck through (**Deleted**), with how long ago.
  A row flashes in its color when it changes, folders sum what changed inside (`+2 ~1 −1`, even when closed), the
  top line sums it up, **Changes** lists only what changed by kind and **Clear** marks everything as seen.
- Local images in Claude's replies show in Rendered: a Markdown image with a path on disk (`![caption](/path/shot.png)`;
  png, jpg, gif or webp up to 10 MB) appears in the conversation, and a click opens it large.

### Changed

- The line that says what Claude is doing in Rendered ("Pondering… 9s · ↓ 751 tokens") has more room, in a soft box.
- Document tabs show the file type (`MD`, `TF`, `YAML`…) instead of always `MD`.
- Claude's dialogs in Rendered (permissions, questions, menus) look better: options as cards, the dialog kind
  (`Bash command`) as a label, the tip apart, and checked boxes with a ✓.
- The command of a permission shows as one code block with Bash colors and a **Copy** button, instead of loose
  lines with the CLI's `│` and `╌` borders.
- The Artifacts list looks better: one line per file with a tinted type icon, a label for what Claude did (**New**,
  **Edited**, **Cmd** when seen in a command, **Deleted**) and the files grouped by day (Today, Yesterday,
  Earlier).

### Fixed

- Hovering an artifact could make its row taller: the Show in folder and Copy path buttons took room and the path
  wrapped. They now float over the row.

## [0.20.10] - 2026-12-02

### Fixed

- **Edit** (and **Done**, and switching between Visual and Source) took you to the top of the document, above all
  in Source. Now the editor opens on the same paragraph you were reading, and Done takes you back to it.

## [0.20.9] - 2026-12-02

### Added

- Code blocks with colors by language, as in Notion: ```` ```hcl ````, ```` ```yaml ````, ```` ```bash ````,
  ```` ```python ````, JSON, JavaScript/TypeScript, Go, SQL, Dockerfile, CSS and more show comments, strings,
  numbers and keywords in color, with the language name in the corner. In documents and in Rendered.
- In Visual editing, each code block has a language picker: choosing one colors the block and writes it after the
  ```` ``` ```` in the file. A block without a language stays plain text.
- Outline in the document viewer, as in Notion: thin lines on the right that, on hover, list the `#`, `##` and
  `###` titles. A click jumps to the title, and the one you are reading is marked. It also works while editing in
  Visual mode and follows the titles you add.

### Fixed

- Multi-select questions (AskUserQuestion) had no **Submit** in Rendered: it showed as the description of
  "Type something". Now it is an option of its own (↵) that sends what you checked. Moving the cursor to Submit
  also made the options disappear, because its row was taken for your prompt.
- Coming back to a document (from another session or tab) opened it at the top: it now opens where you left
  it, in the view and in the Source editor.
- Coming back to a session's Rendered tab after reading further up took you to the end: it now returns to the same
  place (and keeps following the end if you were there).

## [0.20.8] - 2026-12-02

### Added

- Images in Rendered: paste one (a screenshot or a copied image), drop it on the message box or choose it with
  **Image**. It shows as a thumbnail you can remove and goes to Claude as `[Image #N]`, as when you drop an image
  on the terminal.
- The images in your messages show as thumbnails in the conversation; a click opens them large.
- Send now: while Claude works, **Ctrl+Enter** (or **Send now**) stops the current step and sends your message
  right away instead of queuing it, like Claude Code's own send-now. Queued messages get a **Send now** button too.

### Changed

- Claude's replies show whole as soon as they arrive, without the word-by-word animation, which replayed the
  CLI's cascade after the reply had already finished.
- Messages and replies reach Rendered as soon as Claude writes them, instead of up to a second later.
- **Ctrl+Enter** no longer adds a new line in Rendered or the CLI tab: it sends now. **Shift+Enter** still adds
  a new line.

### Fixed

- Coming back to Rendered from another tab sometimes left the conversation scrolled far up: if something grew
  right after the jump to the end (a preview, an image), it stopped following the end. Now only scrolling up
  yourself lets go of the end, and if you were reading further up, it comes back to the same place instead of the
  top.
- A "Needs your input" box with no options sometimes showed up in Rendered with the CLI footer as its text: a
  notice under the prompt box (such as "Continuing shortly · Esc to cancel") was taken for a dialog.
- The ⋮ menus of the sidebar (settings and folders) opened cut off by the window edge or the session list. Menus
  now stay inside the window, opening upwards or scrolling when they do not fit below.

## [0.20.7] - 2026-11-30

### Added

- Right-click menu: **Open link** and **Copy link** on a link (on an email link, **Copy email address**),
  **Copy** on selected text, and **Cut**, **Copy**, **Paste** and **Select all** in text fields.

### Fixed

- Typing fast right after completing a slash command with Tab could put the cursor back and scramble the
  letters (`/resume then` ended up as `/resume hent`).
- Shift+Tab changes the permission mode from anywhere in Rendered, not only with the cursor in the message box.
- After a turn ended, the live box above the message box could repeat Claude's last reply.

## [0.20.6] - 2026-11-30

### Added

- Packages for other distributions: `.rpm` (Fedora, RHEL, openSUSE), `.pacman` (Arch) and `.AppImage` (any
  distribution, no install), alongside the `.deb`. `npm run dist` builds all four.

## [0.20.5] - 2026-11-30

### Added

- `npm run test:e2e:bg` and `npm run shots` run the e2e tests and the README screenshots in a virtual display
  (Xvfb), without opening windows on the screen.

### Changed

- **Variables** and **Commands**, to the right of the tabs, are now one joined group with icons. Commands shows
  a caret to signal that it opens a menu, and stays highlighted while the menu is open.

### Removed

- "Environment variables…" in the session ⋮ menu: the **Variables** button does the same. The folder ⋮ menu
  keeps it.

## [0.20.4] - 2026-11-30

### Fixed

- The `.deb` included all of `out/`, including an old build left there (`out/tauri`). It now packages only
  `out/main`, `out/preload` and `out/renderer`.

## [0.20.3] - 2026-11-30

### Added

- Handoff: Claude also writes a 2 to 4 word summary of the task. If the title was left empty or only has
  tickets, the new session is named with the tickets and that summary.

## [0.20.2] - 2026-11-30

### Fixed

- The new session's title was replaced by its internal name: Claude stores `--name` in its history like a
  `/rename`, and betools took it as one. `--name` now carries the betools title and does not count as a rename.
- Handoff: the new session no longer inherits the source session's name. If the title is empty or only has
  tickets, it is completed with the focus.

## [0.20.1] - 2026-11-27

### Changed

- "Continue in new session" no longer blocks: the dialog closes and the handoff goes on in the background. If
  Claude is busy, it waits in a queue until the turn ends.
- Redesigned handoff dialog: source session, the three steps and a queue notice.
- e2e tests run on a virtual display (`xvfb-run`, 1920×1080) so they do not take focus.

### Added

- Handoff state on the session ("Handoff queued", "Writing handoff", error) and in the sidebar, with Cancel.
  When it finishes, if you are still on the source session, the new one opens.

### Fixed

- Command panels highlighted two rows at once.

## [0.20.0] - 2026-11-27

### Changed

- Claude Code panels (`/usage`, `/status`, `/config`, `/mcp`, `/hooks`, `/memory`, `/permissions`, `/stats`…)
  are shown as an interface: tabs, search box, On/Off settings, usage bars, key/value data and lists with state
  icons. "Terminal view" shows the panel exactly as Claude Code draws it.
- Default zoom: 110% for the window and 90% for the chat. Ctrl+0 and Ctrl+Shift+0 go back to those values.

### Added

- Buttons for key hints the parser did not recognize, such as "Esc to close".

## [0.19.1] - 2026-11-27

### Changed

- The `/` autocomplete appears for the word at the cursor anywhere in the message, not only when the message
  starts with it. Paths like `/home/x` do not open it.

## [0.19.0] - 2026-11-27

### Added

- "Continue in new session…" in the session menu: the current session writes a handoff focused on what the new
  one will work on, betools saves it in `~/.claude/handoffs/<id>.md` and opens a new session in the same
  directory that starts from it. Folder variables are inherited; the session's own are not.

## [0.18.2] - 2026-11-27

### Removed

- The CLI and Stop buttons in the chat footer: Esc stops Claude and the CLI tab opens the terminal.

## [0.18.1] - 2026-11-27

### Added

- The sidebar title is written to Claude's history like `/rename`, so `claude --resume` shows the same name. A
  `/rename` done in Claude updates the sidebar.

### Changed

- Confirmations use the betools interface instead of the system dialog: Enter accepts, Esc cancels, red button
  for destructive actions.
- "Move to…" and "Close session" name the session like the sidebar.

## [0.18.0] - 2026-11-27

### Added

- Variables button next to ▶ Commands, which now shows up in every session.
- Global commands, offered in every session. Commands can be moved between global and any folder.
- A session's variables are split into "Folder" and "This session", marking the folder ones they override. A
  folder also shows its sessions' own variables.

### Changed

- The sidebar no longer shows ^N next to each session; the shortcut is in the tooltip.

## [0.17.1] - 2026-11-27

### Changed

- Ctrl+F in Rendered no longer searches the tools Claude used (commands, edits and results).

## [0.17.0] - 2026-11-27

### Added

- Ctrl+F search in Rendered and in `.md` files, when viewing and editing (Visual and Source), with a counter,
  Enter / Shift+Enter and Esc.
- Markdown shortcuts in Visual and Source: Ctrl+B, Ctrl+I, Ctrl+E, Ctrl+Shift+X and Ctrl+K. The same shortcut
  removes the formatting.

### Fixed

- Ctrl+Shift+V in the terminal pasted twice.
- Document bar buttons wrapped onto two lines in narrow windows.
- Copy/paste tests touched the system clipboard; they now use an in-memory one.

## [0.16.2] - 2026-11-27

### Changed

- Interface examples, comments, tests and fixtures use fictional names and tickets (Acme, Globex, OPS-123…).
  README with new full-window screenshots, with fictional data.

## [0.16.1] - 2026-11-27

### Fixed

- Variables dialog: a long value squeezed the "visible" label to one letter per line; it now wraps.

## [0.16.0] - 2026-11-27

### Added

- Visual Markdown editing on the rendered document, like in Notion (default mode). Source mode with preview is
  still available, and the last mode used is remembered.
- Saving keeps unchanged blocks byte-for-byte; only what was edited is rewritten. Front matter is kept.
- Files with HTML blocks, link definitions, MDX or CRLF open in Source, with the reason.

## [0.15.0] - 2026-11-26

### Added

- Command panels in Rendered (`/usage`, `/status`, `/config`, `/model`, `/mcp`, `/hooks`, `/memory`,
  `/permissions`, `/plugin`, `/skills`, `/help`, `/theme`, `/resume`, `/export`, `/tasks` and rewind), usable
  with the mouse and the keyboard.
- Written answers to permissions ("No" with an instruction) and to AskUserQuestion.
- Shift+Tab and clicking the mode in the footer change the permission mode; Esc Esc with an empty box opens
  rewind.
- Markdown editing with the source on the left and a live preview on the right; Ctrl+S saves. If the file changes
  on disk while editing, it is not overwritten: you choose which version to keep.

### Fixed

- AskUserQuestion showed only "Chat about this" instead of all options.
- Clicking "Type something." rejected the question.

## [0.14.0] - 2026-11-26

### Added

- Rendered shows what the CLI shows while Claude works: tools with their state and result, edit diffs,
  reasoning, notices, the live area (activity, todos, subagents) and the prompt box footer.
- Environment variables can be moved between a session and its folder, both ways.
- Vitest and Playwright test suites, with a fake `claude` and no model calls.

### Fixed

- Copy and paste failed silently (Electron 45 `clipboard` is undefined in the preload); they now go through the
  main process. Terminal/CLI: Ctrl+Shift+C copies, Ctrl+Shift+V pastes and OSC 52 reaches the clipboard.
- The "New MCP server found" menu could not be used.
- Coming back to Rendered from Terminal/CLI did not stay at the bottom.
- Importing sessions without `~/.claude/projects`, emptied transcripts and titles renamed before being watched.

## [0.13.0] - 2026-11-25

### Added

- MCP server forms (elicitation) in Rendered, with one field per row, options, yes/no toggles and
  Accept/Decline.
- The header shows the installed version.

### Changed

- Faster `/` autocomplete: the instant list is shown first and the full one replaces it. Claude Code's own
  commands updated, including interactive ones.

### Fixed

- Code blocks drew a border on every line.

## [0.12.0] - 2026-11-24

### Changed

- Esc stops Claude (or closes the menu) from anywhere in Rendered.
- Today's tokens are scanned every 10 s instead of 30 s.

### Fixed

- Interrupting Claude left the session as "working"; it now goes back to idle at once and Rendered shows
  "Interrupted by user".
- The 5-hour and weekly limits went up and down: an idle session overwrote them with an old reading.

## 0.11.0 - 2026-11-24

### Added

- Every session starts with Remote Control and its betools title, so it shows up with its ticket on
  claude.ai/code and in the phone app. It can be turned off in the settings.

## 0.10.0 - 2026-11-24

### Added

- Claude's new replies appear word by word in Rendered, like in the CLI. No animation with "reduce motion".

## 0.9.0 - 2026-11-24

### Added

- `/` autocomplete in Rendered: Claude Code commands, skills and custom commands.
- Queued messages, answers to AskUserQuestion, local commands and the running status bar in Rendered.

### Fixed

- Choosing a menu option sometimes typed its number as text.

## 0.8.0 - 2026-11-24

### Added

- Per-session draft in Rendered that survives switching tabs, sessions and restarts, and moves to the CLI prompt
  and back.
- Pasted content shown as an expandable "Pasted text" block.
- Several tickets per session, one chip each.

## 0.7.0 - 2026-11-24

### Added

- Markdown viewer: `.md` artifacts open as tabs in the center column and update when the file changes.
- New logo.

## [0.6.0] - 2026-11-24

### Added

- Whole-window zoom (Ctrl + / − / 0) and chat-only zoom (Ctrl+Shift + / − / 0), with a control in the title bar.

## 0.5.0 - 2026-11-24

### Added

- Answer Claude from Rendered: a text box that writes to the same Claude process.
- Permission, AskUserQuestion and picker menus as buttons in Rendered.

### Changed

- New interface theme.

## 0.4.0 - 2026-11-24

### Added

- Rendered tab (default): the conversation read from the transcript, with Markdown.
- Changing a variable restarts the affected sessions, waiting for Claude to finish its turn.

## 0.3.0 - 2026-11-20

### Added

- Header with the model, context %, the plan's 5-hour and weekly limits and today's tokens.

### Changed

- The whole interface in English.

## 0.2.0 - 2026-11-18

### Changed

- Renamed to betools. Data is copied from `~/.config/clawhip` on first launch.

## [0.1.5] - 2026-11-18

### Added

- First version in git, as clawhip: several Claude Code sessions in one window, restored with `claude --resume`.
- Artifacts panel with the files Claude wrote.
- Session state, system notifications, tray and autostart.
- Folders per client, tickets and summaries in the title.
- Environment variables per folder and per session (visible, encrypted local, AWS Secrets Manager or SSM),
  terminal per session and saved commands.
- `.deb` package.
- Web version for Raspberry Pi.

[Unreleased]: https://github.com/BautistaTosolini/betools/compare/v0.34.0...HEAD
[0.34.0]: https://github.com/BautistaTosolini/betools/compare/v0.33.1...v0.34.0
[0.33.1]: https://github.com/BautistaTosolini/betools/compare/v0.33.0...v0.33.1
[0.33.0]: https://github.com/BautistaTosolini/betools/compare/v0.32.0...v0.33.0
[0.32.0]: https://github.com/BautistaTosolini/betools/compare/v0.31.2...v0.32.0
[0.31.2]: https://github.com/BautistaTosolini/betools/compare/v0.31.1...v0.31.2
[0.31.1]: https://github.com/BautistaTosolini/betools/compare/v0.31.0...v0.31.1
[0.31.0]: https://github.com/BautistaTosolini/betools/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/BautistaTosolini/betools/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/BautistaTosolini/betools/compare/v0.28.0...v0.29.0
[0.28.0]: https://github.com/BautistaTosolini/betools/compare/v0.27.0...v0.28.0
[0.27.0]: https://github.com/BautistaTosolini/betools/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/BautistaTosolini/betools/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/BautistaTosolini/betools/compare/v0.24.1...v0.25.0
[0.24.1]: https://github.com/BautistaTosolini/betools/compare/v0.24.0...v0.24.1
[0.24.0]: https://github.com/BautistaTosolini/betools/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/BautistaTosolini/betools/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/BautistaTosolini/betools/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/BautistaTosolini/betools/compare/v0.20.10...v0.21.0
[0.20.10]: https://github.com/BautistaTosolini/betools/compare/v0.20.9...v0.20.10
[0.20.9]: https://github.com/BautistaTosolini/betools/compare/v0.20.8...v0.20.9
[0.20.8]: https://github.com/BautistaTosolini/betools/compare/v0.20.7...v0.20.8
[0.20.7]: https://github.com/BautistaTosolini/betools/compare/v0.20.6...v0.20.7
[0.20.6]: https://github.com/BautistaTosolini/betools/compare/v0.20.5...v0.20.6
[0.20.5]: https://github.com/BautistaTosolini/betools/compare/v0.20.4...v0.20.5
[0.20.4]: https://github.com/BautistaTosolini/betools/compare/v0.20.3...v0.20.4
[0.20.3]: https://github.com/BautistaTosolini/betools/compare/v0.20.2...v0.20.3
[0.20.2]: https://github.com/BautistaTosolini/betools/compare/v0.20.1...v0.20.2
[0.20.1]: https://github.com/BautistaTosolini/betools/compare/v0.20.0...v0.20.1
[0.20.0]: https://github.com/BautistaTosolini/betools/compare/v0.19.1...v0.20.0
[0.19.1]: https://github.com/BautistaTosolini/betools/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/BautistaTosolini/betools/compare/v0.18.2...v0.19.0
[0.18.2]: https://github.com/BautistaTosolini/betools/compare/v0.18.1...v0.18.2
[0.18.1]: https://github.com/BautistaTosolini/betools/compare/v0.18.0...v0.18.1
[0.18.0]: https://github.com/BautistaTosolini/betools/compare/v0.17.1...v0.18.0
[0.17.1]: https://github.com/BautistaTosolini/betools/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/BautistaTosolini/betools/compare/v0.16.2...v0.17.0
[0.16.2]: https://github.com/BautistaTosolini/betools/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/BautistaTosolini/betools/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/BautistaTosolini/betools/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/BautistaTosolini/betools/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/BautistaTosolini/betools/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/BautistaTosolini/betools/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/BautistaTosolini/betools/compare/v0.6.0...v0.12.0
[0.6.0]: https://github.com/BautistaTosolini/betools/compare/v0.1.5...v0.6.0
[0.1.5]: https://github.com/BautistaTosolini/betools/releases/tag/v0.1.5

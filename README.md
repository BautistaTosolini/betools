# betools

A Linux desktop app that brings several [Claude Code](https://code.claude.com/docs) sessions together in one window, running in parallel and grouped by client or project.

Each session runs the real `claude` CLI. Slash commands, skills, permissions, MCP servers and plugins all keep working, and betools adds on top:

- a readable view of the conversation;
- the files Claude wrote;
- a Markdown editor and a code editor like VS Code's;
- environment variables per folder and per session.

> The screenshots use fictional data: the clients (Acme, Initech), sessions, variables and conversation are made up.

![Rendered view of a session](docs/screenshots/rendered.png)

## What it does

### Sessions grouped by folder, with their tickets

- The sidebar groups sessions by folder (a client or a project, each with its color) and shows the state of each one: working, needs your answer, or done.
- Each session shows its Jira ticket as a tag, tinted with the folder color. The title follows the format `<TICKET> [<TICKET>…] <summary>`; for example, `ACME-118 ACME-121 nightly ETL retries` shows two tags with the summary below. The first ticket is the main one and also appears in the session header.
- Double-click a session to edit its title, or have a hook write it to `~/.claude/tab-titles/<session id>`. Without a title, the one from `/rename` or the one Claude generates is used. betools writes the title to Claude's history, like `/rename`, so `claude --resume` shows the same name; a `/rename` done in Claude updates the sidebar.

<img src="docs/screenshots/sidebar.png" alt="Sidebar with folders, sessions and their tickets" width="320">

- Drag a session to reorder it inside its folder (or `Alt+Shift+↑/↓` for the selected one), and a folder by its header.
- With the keyboard, the arrows walk the sessions and the files, Enter opens, → and ← expand and collapse, and `F2` edits a session's title.
- Sessions are restored when the app or the computer restarts (`claude --resume`).
- A session started outside betools can be imported.
- `Ctrl+1…9` and `Ctrl+Tab` switch sessions (each session's number shows on hover).
- Paste an image, drop it on the message box or choose it with **Image** to send it to Claude (it arrives as
  `[Image #N]`). The images in your messages show as thumbnails; click one to see it large.
- While Claude works, a message you send waits in a queue until the current step ends. **Ctrl+Enter** (or
  **Send now**) sends it right away instead, like Claude Code's send-now. It works in the CLI tab too.
- Right-click a link to open or copy it, selected text to copy it, or a text field to cut, copy or paste. In the
  Terminal tab, right-click copies the selection.

### Rendered, Terminal and CLI

Each session has three tabs:

- **Rendered**: the formatted conversation, with text, reasoning, tools and their results, code blocks and the local images Claude puts in its replies (`![](path)`; click to see them large). You write, attach and answer from here.
- **Terminal**: a shell in the session folder, with the session variables.
- **CLI**: the Claude Code TUI as is, for anything else.
- **Monitors** (only while there are some): live progress commands Claude registered for the session (a build or progress script, a watch, a `tail -f`). Each runs in its own terminal in the session folder, and its tab shows with a dot whether it still runs, finished or failed. Claude is told to register them in `$BETOOLS_MONITORS` instead of asking you to open a terminal. Claude Code's own background tasks (a command run in the background, a background subagent) show up there by themselves too, following their output until they end; finished ones leave after 30 minutes, and one you remove does not come back.

**Variables** (the session variables) and **Commands** (saved commands) sit in the footer of the message box in Rendered, left of Image and Send, and as two icon-only buttons at the end of the tab bar in every other tab. The look can be switched in **Settings** (header button or the gear in the sessions panel) between **Industrial dark** (default) and **Industrial light**.

A session whose turn ended but that still waits for background subagents shows "N subagents running" in the list and counts as working, and it is not announced as done until they finish.

A status bar along the bottom of the window shows how many sessions are working, the zoom, the selected session's context usage, the plan's 5-hour and weekly limits, and today's tokens; each usage part can be turned off in Settings.

If you are not signed in to Claude, betools asks you to sign in before opening, and no session starts until then.

### Voice input

Dictate instead of typing: **Voice** in the footer of the message box, or `Ctrl+Shift+Space`, starts recording, and the
same again (or Enter) stops it. The words show up above the box while you speak (faded while they may still change),
and each phrase goes into the box at the cursor when you pause, for you to review and send. Esc drops the recording.
It is transcribed on your computer with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), so the audio is not
sent anywhere. To set it up, build whisper.cpp and put `whisper-server` (live text) and `whisper-cli` on your PATH or
in `~/.local/share/betools/whisper/`, and download a model (for example `ggml-base.bin` from
[ggerganov/whisper.cpp on Hugging Face](https://huggingface.co/ggerganov/whisper.cpp)) into that folder:

```bash
git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build build -j --config Release --target whisper-cli whisper-server
mkdir -p ~/.local/share/betools/whisper && cp build/bin/whisper-cli build/bin/whisper-server ~/.local/share/betools/whisper/
bash models/download-ggml-model.sh base && cp models/ggml-base.bin ~/.local/share/betools/whisper/
```

**Settings → Voice input** shows whether it is ready, the spoken language (detected by default), which model to use
when there are several, and words you use (names, acronyms, English terms) so that they are spelled your way. On a
laptop CPU, `base` keeps up with speech (the words show up a second or two behind) and `small` is more accurate but too
slow to follow you live. Choosing the language instead of detecting it makes the first phrase faster. A recording
stops by itself after 5 minutes.

With a GPU, build whisper.cpp with Vulkan (`-DGGML_VULKAN=ON`; on Debian/Ubuntu it needs
`sudo apt install libvulkan-dev glslc spirv-headers`): on an integrated Radeon 740M a pass of `small` went from 3.5 s
to 1.4 s, so it follows you live, and `base` from 1.3 s to 0.45 s.

### Search with Ctrl+F

`Ctrl+F` searches the Rendered conversation and `.md` files, both when reading and when editing them (in Visual and Source). Enter goes to the next match, Shift+Enter to the previous one, and Esc closes. It does not search Claude's tool commands or results, and in Rendered it searches the loaded messages (for older ones, use "Show earlier messages"). In the Terminal and CLI tabs, `Ctrl+F` still goes to the process.

![Search in the conversation](docs/screenshots/find.png)

### Permissions and questions without the terminal

Permission requests, Claude's questions (AskUserQuestion) and MCP forms appear in Rendered with their options. Answer with a click, with the option number, or by writing what to do instead. A Bash command to approve shows as a colored code block with **Copy**; multi-select questions show checkboxes and a **Submit** option.

![Permission requested by Claude in Rendered](docs/screenshots/permission.png)

### Claude Code panels

`/config`, `/usage`, `/model`, `/mcp`, `/permissions`, `/resume` and the rest of the CLI panels are shown in Rendered as an interface: tabs, search box, settings with their On/Off state, usage bars, key/value data and lists with each item's state. Navigate them with the mouse (double-click picks) or the keyboard, and every shortcut has its own button. **Terminal view** shows the panel exactly as Claude Code draws it.

Zoom starts at 110% for the window and 90% for the chat; Ctrl+0 and Ctrl+Shift+0 go back to those values.

![/config panel in Rendered](docs/screenshots/panel.png)

### Git: pull requests, commits and changes

The **Git** tab of the right panel gathers what the session did in its repositories: the pull requests it made or used (GitHub, Azure DevOps, GitLab…), the branch and its commits, and what is not committed yet. Click a pull request or a commit to open it in the browser, **Compare** to see the branch against its base, or a changed file to see its diff. It updates by itself when something changes in the repository, also from the Terminal tab; **Refresh** also asks the server whether the commits that look unpushed are there. It only shows and opens: committing, pushing and merging stay with Claude. Pull requests show their title, state, review and checks.

To read them, betools uses what is already signed in, and it never asks for a password or stores a token. A token is only sent to its own host. Variables can be set for a folder or a session, encrypted.

| Host | Signed in with | Or with variables |
|---|---|---|
| GitHub | `gh auth login` | |
| GitLab (gitlab.com or your own) | `glab auth login` | `GITLAB_TOKEN`, and `GITLAB_HOST` if it is not gitlab.com |
| Azure DevOps | `az login` | `AZURE_DEVOPS_EXT_PAT` |
| Bitbucket | | `BITBUCKET_TOKEN`, and `BITBUCKET_EMAIL` if it is an API token of your user |

Public repositories of GitLab and Bitbucket need nothing.

### See what Claude is doing with your files

The **Files** tab of the right panel shows the session folder as a tree, live:

- The file Claude is reading, editing, writing or searching gets a pulsing **Reading** / **Editing** / **Writing**
  / **Searching** badge, and its folders open down to it (**◉ Follow**, on by default). A line at the top says what
  Claude is on; click it to jump there. Afterwards the row keeps a **Read ×3** / **Edited** tag with how long ago.
- Files Claude reads or changes outside the session folder show under **Outside <folder>**, with only what it
  touched.
- New, edited and deleted files since you opened the panel are colored (deleted ones stay, struck through), and
  folders sum what changed inside. **Activity** lists it all by kind, including what Claude read.
- Each file and folder also shows its git changes against HEAD and the branch.

![Files panel following what Claude reads, inside and outside the session folder](docs/screenshots/files.png)

### Code editor, like VS Code

Files that are not Markdown (`.tf`, `.json`, `.yaml`, `Dockerfile`, scripts…) open in an editor tab built on
Monaco, the editor behind VS Code:

- Syntax colors by language (with a picker), multiple cursors (`Ctrl+D`), move and copy lines (`Alt+↑/↓`,
  `Shift+Alt+↓`), comment (`Ctrl+/`), find and replace, go to line (`Ctrl+G`), command palette (`F1`), folding.
  JSON is validated as you type.
- `Ctrl+S` saves. A ● marks unsaved changes, and closing the tab asks first. If Claude changes the file on disk,
  the editor follows it when you have no edits, and asks (**Compare**, **Reload**, **Keep mine**) when you do: it
  never overwrites silently.
- **Diff** compares with git **HEAD**, with the file as it was when you **opened** it (what Claude changed
  meanwhile) or, in a conflict, with the **disk**; side by side or inline, and the right side stays editable.
  Right-click a changed file in the Files panel for **Open diff**.

- Right-click a file tab, like in VS Code: **Close Others**, **Close to the Right**, **Close Saved**, **Close All**,
  **Copy Path**, **Copy Relative Path**, **Reveal in Files panel**, **Show in folder** and **Open externally**.
  Closing several tabs asks once and lists the files with unsaved changes.
- Images (PNG, JPG, GIF, WebP, SVG, BMP, ICO, AVIF) open in a viewer tab: fit to window, zoom (Ctrl+wheel, `+` / `−`,
  **100%** / **Fit**), drag to move, with the pixel size and file size, and it follows changes on disk.

![Terraform file in the code editor](docs/screenshots/code-editor.png)

![Diff against git HEAD](docs/screenshots/code-diff.png)

### Artifacts and Markdown editor

- The right panel has two tabs:
  - **Artifacts** lists the files Claude created or edited in the session, with a search box that finds them by name or folder.
  - **Files** shows the session folder as a tree, with the git branch and the changes of each file and folder,
    and a search by name. Files that are not Markdown open in an editor tab (Monaco, the editor behind VS Code)
    with syntax colors: edit and save with Ctrl+S, follow changes Claude makes on disk, and compare with git
    HEAD, with the file as you opened it, or with the disk (**Diff**).
- Documents have an outline on the right, as in Notion: hover it to see the `#`, `##` and `###` titles and click
  one to jump to it.
- Code blocks show colors by language (` ```hcl `, ` ```yaml `, ` ```bash `…), in documents and in Rendered. In
  Visual editing, each block has a language picker, as in Notion.
- `.md` files open in their own tab and can be edited in two ways:
  - **Visual**: on the rendered document, like in Notion. When saving, everything you did not touch stays byte-for-byte the same and only the edited paragraph or item is rewritten.
  - **Source**: the source on the left and a live preview on the right.
- Both modes support `Ctrl+B` (bold), `Ctrl+I` (italic), `Ctrl+E` (code), `Ctrl+Shift+X` (strikethrough), `Ctrl+K` (link, with the selected or copied URL) and `Ctrl+S` (save). The same shortcut removes the formatting.
- If Claude changes the file while you edit it, betools does not overwrite it: it warns you and lets you choose which version to keep.
- **Comments**: select text in a document and click **Comment** (or press `Ctrl+Alt+M`) to leave a correction or a question on it. Comments are highlighted and listed in a panel on the right, and **Send N comments to the session** sends them all in one message, each with its quote and its lines in the file, for Claude to fix the file or answer. A single one can be sent right away. They are kept per file in betools (the `.md` is not touched), stay after a restart, and are marked if their text is no longer in the file. Sending waits while Claude is asking you something.

![Visual editing of a Markdown file](docs/screenshots/markdown-visual.png)

![Source editing with preview](docs/screenshots/markdown-source.png)

### Environment variables

Each folder and each session can have variables that reach the Claude process. A session's dialog shows them split: first the folder's and then the session's, which take precedence (use them to override one from the folder; the folder's is shown struck through). A folder's dialog also shows each of its sessions' own variables, marking which ones override it. Variables can be moved between a session and its folder. There are three kinds:

- **Visible**: not secret (e.g. `AWS_PROFILE`). Stored in plain text and shown.
- **Encrypted local**: encrypted with the system keyring and never shown; it can only be replaced or deleted.
- **Secrets Manager or SSM**: only the reference is stored and the value is read when the session starts. Use it for client credentials, which must not be stored on the machine.

**Paste export block** imports several at once: paste lines like `export NAME=value` or `NAME=value` (any shell quoting, values over several lines inside quotes, comments). They are saved encrypted by default, and Visible only if you choose it. The text area is masked and the preview lists names and lengths, never values. Nothing is run or expanded: a value with `$VAR`, `` `cmd` `` or `~` is kept as written and marked. Reserved names (`PATH`, `HOME`…) and lines that are not assignments are listed and skipped, and replacing an existing variable asks first. Without a system keyring nothing is saved as encrypted, instead of falling back to plain text. Pasting such a block into the name field of Add variable opens it too.

![Environment variables of a session](docs/screenshots/env-vars.png)

### Saved commands

Commands you run with one click from **Commands**, in the session's Terminal tab and with its variables (e.g. `aws sso login --profile $AWS_PROFILE`). They can be **global**, offered in every session, or **folder** commands, offered in that folder's sessions. Each one can be moved between global and any folder from "Edit commands…". No secrets go in the command: use variables (`$NAME`).

![Folder and global commands menu](docs/screenshots/commands-menu.png)

![Folder and global commands](docs/screenshots/commands.png)

### Continue in a new session

From the session's ⋮ menu, **Continue in new session…** asks what the new session will work on (for example, one specific point of the task). The current session writes a handoff with only the context needed for that, not a summary of everything, and a new session opens in the same directory and folder, starting with that handoff as its first message. The handoff is saved in `~/.claude/handoffs/<new session id>.md`, outside the repository. If the title is left empty or only has tickets, Claude writes the title summary along with the handoff (2 to 4 words, like the other sessions).

## Installation

Download the package for your distribution from the [latest release](https://github.com/BautistaTosolini/betools/releases/latest):

| Distribution | Package | Install |
|---|---|---|
| Debian, Ubuntu and derivatives | `betools_<version>_amd64.deb` | `sudo apt install ./betools_<version>_amd64.deb` |
| Fedora, RHEL, openSUSE | `betools-<version>.x86_64.rpm` | `sudo dnf install ./betools-<version>.x86_64.rpm` |
| Arch and derivatives | `betools-<version>.pacman` | `sudo pacman -U ./betools-<version>.pacman` |
| Any (no install) | `betools-<version>.AppImage` | `chmod +x betools-<version>.AppImage && ./betools-<version>.AppImage` |

The AppImage needs FUSE 2 (`libfuse2`, not installed by default on recent Ubuntu); without it, run it with
`--appimage-extract-and-run`. Environment variables are stored encrypted in the system keyring, so a keyring
(GNOME Keyring or KWallet) must be available. betools uses the one that works on your desktop and keeps using the one that
encrypted your values; to choose it yourself, start it with `--password-store=gnome-libsecret` or `kwallet5`.

Or build it yourself. Requirements:

- Linux, x64;
- Node.js;
- the [Claude Code](https://code.claude.com/docs) CLI installed and logged in;
- `rpm` and `bsdtar` (Debian/Ubuntu: `sudo apt install rpm libarchive-tools`) to build the `.rpm` and `.pacman`.

```bash
npm install
npm run dist          # all four packages in dist/
sudo apt install "$PWD/dist/betools_<version>_amd64.deb"
```

Before installing a new version, quit betools from the tray icon (Quit).

## Development

```bash
npm run dev          # the app with hot reload
npm run typecheck
npm test             # Vitest
npm run test:e2e     # Playwright on the built app, with a fake "claude"
npm run test:e2e:bg  # the same, in a virtual display (Xvfb): no windows open on your screen
```

The e2e tests use a fake HOME, data folder and `claude` (`test/e2e/fake-claude.mjs`): they do not touch `~/.claude` or call any model.

To regenerate this README's screenshots with the same fictional data, in a virtual display (needs `xvfb-run`):

```bash
npm run shots
```

Changes per version are in [CHANGELOG.md](CHANGELOG.md); the design and decisions, in [PLAN.md](PLAN.md).

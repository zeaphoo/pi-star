# Terminals: workspaces, splits and the PTY

The built-in terminal: the workspaces per project, their tabs and split panes, the
xterm surface, its appearance and the PTY behind it.

## One workspace per project

- A terminal workspace is stored per project (`lib/terminal-workspace.ts`): tabs,
  the split tree, and the active pane. The server persists it with the other
  workspace sections under `<data_dir>/state/workspaces/<sha256(projectKey)[:16]>.json`
  (`GET/PUT /api/workspace-state`, section `terminal`, with per-section revision);
  `localStorage` (`pi-star:terminal-workspaces:v1`) is only the first-paint
  cache. Switching projects switches the whole workbench; there is no global
  terminal that follows the window.
- The workspace is mounted while it is the active main view and kept in the
  background otherwise, so a split's shells keep streaming when the view changes.
  A pane's content (a view) is part of the dock's leaf state too; the dock and the
  main view never share a shell.

## Tabs and splits

- The `+` in a terminal's header opens another shell in the same cwd, labelled
  `name (2)`, `name (3)`… Each tab remembers the cwd it was created in.
- A pane splits right or down into a tree of leaves (`TerminalWorkspace`), each
  with its own shell; a split's sizes are ratios, so a resize keeps the layout.
- Closing a tab or a pane asks before it kills more than one shell; a pane with a
  single shell closes without a question, a tab always asks.
- A pane's xterm and stream live in a stable host moved between layout slots
  (React portals), keyed by pane id, not inside the recursive split tree. Splitting
  wraps the target in a new split node and changes its parent keys; when the panel
  lived in that tree it was unmounted and reattached on every split, replaying its
  backlog as `reset: true` and looking like a refresh. The dock keeps its leaves the
  same way, so a dock split never tears down a terminal leaf either.
- A terminal tab survives a page reload by ID; a restored pane is re-bound to the
  shell the server still has rather than silently starting a second one. After a
  server restart the layout and each pane's saved `cwd` stay; the stale
  `terminalId` is replaced by a fresh shell in that directory while the other
  panes keep their layout.

## The PTY behind it

- Output arrives on the `terminal:<id>` channel with an absolute byte offset;
  the client resumes from its cursor after a reconnect, and a `reset` baseline is
  sent when the gap is larger than the server's ring. Input and resize are
  commands on the same channel; a lost stream never strands input in a race.
- The shells live in the server process: a reload re-binds to the same shell, a
  tab or pane close kills every process left in that shell's PTY session (on
  Linux including background, disowned or session-escaping descendants), and
  quitting the app kills them all. A shell whose process has exited is reported,
  not silently restarted.
- A hidden page releases its terminal and file channels after 30 seconds of grace
  and takes them back when it is shown again; the agent channel stays, since a
  run must not stop because the tab is in the background.
- Input encoding is `lib/terminal-input.ts`: special keys, modifiers and paste
  are one mapping, so the terminal and the touch keyboard send the same bytes.
- On a touch screen the extra-keys row (`TerminalExtraKeys`,
  `lib/terminal-extra-keys.ts`) sends Ctrl/Alt combinations a soft keyboard cannot.

## Project tasks

- The Run button's list is scanned, not stored: `package.json` scripts (through
  the project's own manager — `packageManager`, else the lockfile),
  `Makefile` targets, `justfile` recipes, `.vscode/tasks.json` shell tasks, the
  conventional `cargo` verbs, Deno tasks and Taskfile tasks. There is no task
  file of Pi Star's own: a project already says somewhere what it runs, and a
  second copy would drift from it — and a workspace root or a package folder is
  not a place either.
- Scan roots: the project root, the checkout it belongs to (a session started
  in a subdirectory still sees the repository's own manifests), and three
  folders below it. `node_modules`, `target`, `dist`, `build`, `vendor`,
  virtualenvs and dot-directories are never entered; a scan stops at 48
  manifests, 300 tasks or 1500 directories and says that it did.
- Every task carries the directory of the manifest that declares it. That
  directory is the run's cwd — the child process is started there, never by
  joining `cd … &&` into a string — and the task's id is `source:dir#key`, so
  the same label in `apps/web` and `apps/api` is two different tasks.
- The menu groups by directory when the tasks come from more than one, and by
  manifest kind when they all sit in one. Its picker lists every checkout the
  scan walked: a project that is itself a checkout opens on that one, a folder
  that holds several repositories opens on "All projects" until one is picked.
  The pick is a scan filter, not a client-side one, so one repository's tasks
  cannot fill the cap before another's are read. Recently run tasks (per
  project, server-backed `recentTasks` section with a localStorage cache) come
  first and follow the pick.
- A justfile recipe runs as `just <recipe>` in the manifest's directory, and the
  installers ship `just` in `pi-runtime/bin`, so a machine without one runs the
  project's recipes and the menu's reading of the file and the runner's `just`
  never disagree about which version is in charge.
- The same scan feeds a `task` tool (`list`, `run`, `output`, `stop`), which the
  built-in harness registers (`crates/pi-star-core/src/agent/task_tool.rs`). It
  takes the picker as `project` (a folder name or path), which filters the scan
  server-side exactly as the menu does, so an agent in a workspace of several
  repositories can name one instead of paging through all of them. A run is a
  server-owned child: it keeps running after the turn, its output is a ring the
  tool can tail, and starting it again restarts it. Both the menu and the tool
  therefore name the same task and the same run.
- The pi-side client (`agent-extension/tasks.js`) is kept and tested but **not
  registered** on pi, so the standard backend's agent does not see the tool for
  now; add one `registerTaskTools(pi)` call in `agent-extension/index.js` to put
  it back.
- Not yet: a task is arbitrary code from the repository, and neither the Run
  button nor the tool asks before running it. The project-trust gate still has
  to be wired in.

## Appearance

- Theme, font (bundled faces, Nerd Font builds, or custom names), weight, size,
  line height, letter spacing, cursor style and blink, minimum contrast and
  scrollback are per browser (`terminal-appearance.ts`, `TerminalAppearanceSettings`,
  `TerminalThemePicker`).
- The terminal palette is separate from the app theme: Pi Dark and Pi Light may
  follow it, or a named palette may not. ANSI colours are the terminal's own
  categorical palette, not the shell's `--danger`/`--success` tokens.
- The size may follow the chat's size (1px smaller) or stand alone; the setting
  texts say which is in effect.

- On a portrait touch screen the extra keys include a two-row PASTE key that reads the
  clipboard when the page is secure, and a one-finger press moves xterm's hidden
  textarea under the finger (`lib/terminal-touch-paste.ts`) so the system Paste menu
  finds it; a `paste` event's text no longer stays in that textarea. The terminal itself
  is server-owned, so a page closing or reloading only detaches — the shell keeps
  running until it exits or is killed.

Files: `ui/src/components/TerminalWorkspace.tsx`, `ui/src/components/TerminalPanel.tsx`, `ui/src/components/TerminalExtraKeys.tsx`, `ui/src/components/TerminalSettings.tsx`, `ui/src/components/TerminalAppearanceSettings.tsx`, `ui/src/components/TerminalThemePicker.tsx`, `ui/src/components/TaskMenu.tsx`, `ui/src/components/terminal-tab-state.ts`, `ui/src/lib/terminal-workspace.ts`, `ui/src/lib/project-tasks.ts`, `crates/pi-star-core/src/tasks.rs`, `crates/pi-star/src/routes/tasks.rs`, `ui/src/lib/terminal-client.ts`, `ui/src/lib/terminal-manager.ts`, `ui/src/lib/terminal-input.ts`, `ui/src/lib/terminal-extra-keys.ts`, `ui/src/lib/terminal-appearance.ts`, `ui/src/lib/terminal-theme.ts`, `ui/src/lib/terminal-touch-paste.ts`

# Terminals: workspaces, splits and the PTY

The built-in terminal: the workspaces per project, their tabs and split panes, the
xterm surface, its appearance and the PTY behind it.

## One workspace per project

- A terminal workspace is stored per project (`lib/terminal-workspace.ts`): tabs,
  the split tree, and the active pane. Switching projects switches the whole
  workbench; there is no global terminal that follows the window.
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
- A terminal tab survives a page reload by ID; a restored pane is re-bound to the
  shell the server still has rather than silently starting a second one.

## The PTY behind it

- Output arrives on the `terminal:<id>` channel with an absolute byte offset;
  the client resumes from its cursor after a reconnect, and a `reset` baseline is
  sent when the gap is larger than the server's ring. Input and resize are
  commands on the same channel; a lost stream never strands input in a race.
- The shells live in the server process: a reload re-binds to the same shell, a
  tab or pane close kills its shells, and quitting the app kills them all. A shell
  whose process has exited is reported, not silently restarted.
- A hidden page releases its terminal and file channels after 30 seconds of grace
  and takes them back when it is shown again; the agent channel stays, since a
  run must not stop because the tab is in the background.
- Input encoding is `lib/terminal-input.ts`: special keys, modifiers and paste
  are one mapping, so the terminal and the touch keyboard send the same bytes.
- On a touch screen the extra-keys row (`TerminalExtraKeys`,
  `lib/terminal-extra-keys.ts`) sends Ctrl/Alt combinations a soft keyboard cannot.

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

Files: `ui/src/components/TerminalWorkspace.tsx`, `ui/src/components/TerminalPanel.tsx`, `ui/src/components/TerminalExtraKeys.tsx`, `ui/src/components/TerminalSettings.tsx`, `ui/src/components/TerminalAppearanceSettings.tsx`, `ui/src/components/TerminalThemePicker.tsx`, `ui/src/components/terminal-tab-state.ts`, `ui/src/lib/terminal-workspace.ts`, `ui/src/lib/terminal-client.ts`, `ui/src/lib/terminal-manager.ts`, `ui/src/lib/terminal-input.ts`, `ui/src/lib/terminal-extra-keys.ts`, `ui/src/lib/terminal-appearance.ts`, `ui/src/lib/terminal-theme.ts`

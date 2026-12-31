# Keyboard shortcuts

Pi Star's shortcuts come from one command registry shared by the menus, command palette,
shortcut help, Settings › Shortcuts and this document. `Mod` is `⌘` on macOS and `Ctrl` on
Windows/Linux. `Ctrl` is always the literal Control key (for example `Ctrl+Tab` stays
`Control+Tab` on macOS). In browser mode only web-safe shortcuts are enabled
(`Ctrl+Alt+N` for a new session, `Esc`, and the existing composer/editor keys).

## Global and project

| Action | macOS | Windows/Linux | Notes |
| --- | --- | --- | --- |
| New session | `⌘N` | `Ctrl+N` | Browser mode keeps `Ctrl+Alt+N` |
| Open project | `⌘O` | `Ctrl+O` | Opens the folder picker and starts a session there |
| Quick open | `⌘P` | `Ctrl+P` | Search sessions and project files |
| Command palette | `⇧⌘P` | `Ctrl+Shift+P` | Search and run every command |
| Open settings | `⌘,` | `Ctrl+,` | |
| Keyboard shortcuts help | `⌘/` | `Ctrl+/` | Not captured in inputs or editors |
| Quit application | `⌘Q` | `Alt+F4` | Uses the existing quit confirmation |

## Views and panels

| Action | macOS | Windows/Linux | Notes |
| --- | --- | --- | --- |
| Switch to Chat | `⌘1` | `Ctrl+1` | |
| Switch to Trace | `⌘2` | `Ctrl+2` | |
| Switch to Code | `⌘3` | `Ctrl+3` | |
| Switch to Diff | `⌘4` | `Ctrl+4` | |
| Switch to Terminal | `⌘5` | `Ctrl+5` | |
| Switch to Preview | `⌘6` | `Ctrl+6` | |
| Capture preview | `⌘⇧S` (`Mod+Shift+S`) | `Ctrl+Shift+S` | Desktop only; captures the currently visible Web preview (drag to select an area). If focus is inside the preview iframe, use the toolbar capture button. No binding in browser mode |
| Toggle sidebar | `⌘B` | `Ctrl+B` | Blocked in terminal and inputs |
| Toggle right dock | `⇧⌘B` | `Ctrl+Shift+B` | Blocked in terminal and inputs |
| Focus next region | `F6` | `F6` | Sidebar → content → right dock; works in terminal |
| Focus previous region | `⇧F6` | `Shift+F6` | Reverse cycle; works in terminal |
| Find in view | `⌘F` | `Ctrl+F` | Editor / file / Diff / Preview; Chat is a no-op; terminal passes through |
| Close window | `⇧⌘W` | `Ctrl+Shift+W` | Uses the existing close confirmation |

## Tabs

| Action | macOS | Windows/Linux | Notes |
| --- | --- | --- | --- |
| Next tab | `⌃Tab` | `Ctrl+Tab` | Current workspace tab strip |
| Previous tab | `⌃⇧Tab` | `Ctrl+Shift+Tab` | |
| New tab | `⌘T` | `Ctrl+T` | Contextual: terminal / preview / Diff workspaces; not bound in Chat |
| Close tab | `⌘W` | `Ctrl+W` / `Ctrl+F4` | No-op when there is no closable tab; never closes the window |
| Reopen closed tab | `⇧⌘T` | `Ctrl+Shift+T` | |

## Chat and agent

| Action | Shortcut | Notes |
| --- | --- | --- |
| Stop running agent | `Esc` | Menus / modals / inputs take it first |
| Send | `Enter` (default) or `Mod+Enter` | See Settings › General send mode |
| Newline | `Shift+Enter` | |
| Streaming follow-up | `Alt/Option+Enter` (`Mod+Alt+Enter` in Ctrl/Cmd+Enter mode) | Plain send steers while streaming |
| Open input history | `ArrowUp` on an empty draft | Non-streaming |
| Menu confirm / completion | `ArrowUp/Down/Left/Right`, `Tab`, `Enter`, `Esc` | Slash / `@` / `#` / history menus |
| Quote selection | `Q` | Only with the selection popover open and focus outside inputs |

## Editor and files

| Action | macOS | Windows/Linux | Notes |
| --- | --- | --- | --- |
| Save file | `⌘S` | `Ctrl+S` | File editor |
| Add selected lines to chat | `⌘I` | `Ctrl+I` | File viewer source mode with a line selection |
| Indent / outdent | `Tab` / `Shift+Tab` | Same | File text editor |
| Release editor | `Esc` | `Esc` | File text editor |
| Context menu from keyboard | `Shift+F10` / ContextMenu key | Same | Supported elements |
| Menu letter shortcuts | Item letters (e.g. `R` rename, `D` delete, `N` new folder) | Same | `SidebarMenu` and `PopupMenu`; ignored in IME composition |

## Terminal

Terminal focus passes keys through to the PTY by default. Commands declare a terminal policy:

- **Always available in terminal** (`allow`): command palette `⇧⌘P` / `Ctrl+Shift+P`,
  `F6` / `Shift+F6`, `⌘1…6` / `Ctrl+1…6`, `Ctrl+Tab` / `Ctrl+Shift+Tab`, `⇧⌘T` / `Ctrl+Shift+T`.
- **macOS `⌘` only** (`mod-only`): `⌘/`, `⌘W`, `⌘T`, `⌘F`. On Windows/Linux the `Ctrl` versions go
  to the PTY; close a tab with `Ctrl+F4`, and use the tab strip `+`, menu or command palette to create
  a terminal tab.
- **Pass through** (`block`): `Mod+N`, `Mod+O`, `Mod+P`, `Mod+B`, `Mod+Shift+B`, `Mod+,`, `Esc` and
  the other global chords above.

Windows/Linux shell/readline keys are never taken by global shortcuts: `Ctrl+A/E/N/P/O/T/U/W/K/L/F/B/J/R/D`.
Terminal copy/paste keeps its existing exceptions: `Mod+C` copies when there is a selection, and
`Mod+V` pastes into xterm.

## Context keys

| Context | Keys |
| --- | --- |
| Tab bars / preview tabs | `←/→`, `Home/End` switch; `Enter`/`Space` activate (roving tab index) |
| Trace list | `↑/↓`, `PageUp/PageDown`, `Home/End` select; `Esc` closes details |
| Resizable splitters | `←/→` or `↑/↓` resize; `Home/End` jump to edge; double-click resets |
| Stacked dialogs | `Esc` closes only the topmost; IME composition is never interrupted |
| Model list | `Alt+↑/↓` move entries |

## Find shortcuts quickly

| Place | What it is for |
| --- | --- |
| Command palette `⇧⌘P` / `Ctrl+Shift+P` | Search commands by name, alias, keyword or key and run them |
| Keyboard shortcuts `⌘/` / `Ctrl+/` | Browse by category, search, or press a chord to highlight its command |
| Settings › Shortcuts | Search, rebind, see conflicts and reset; macOS native-menu commands are marked locked |
| Menus, tooltips and `aria-keyshortcuts` | Show the current platform keycap |
| This document | Full reference with terminal policy and reverse lookup |

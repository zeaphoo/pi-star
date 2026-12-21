# Agent instructions

## UI rules

The window's chrome is one thing, not a pile of components that each pick a
height. Two rules hold it together, and both are checked rather than only
written down (`ui/src/app/chrome-rules.test.mjs`):

1. **One bar height.** Every bar — the chat's top bar, the sidebar's header,
   file tabs, the Git tabs and their diff tabs, the terminal's toolbar, the
   right panel's header — is `--top-bar-height` (36px; 44px on a phone or touch
   screen), and that height **includes** the bar's 1px separator. A bar never
   adds its line to the height: bars are border-box, and one that wraps a
   `TabBar` draws its line with an inset shadow and owns its height, so the
   `TabBar` fills it. A bar that wraps a `TabBar` and also adds a border below
   it is 1px taller than the bar beside it — do not reintroduce the pattern.
2. **A line divides blocks, not neighbours.** A vertical line marks a panel's
   edge (the sidebar's `border-right`, the dock's `border-left`). Buttons side
   by side in one bar are separated by spacing, hover and the selected state;
   never by `border-left` / `border-right` on the button. A list's count row
   (`N changed files`) draws no rule either: the group heading below it does
   that job.
3. **Status is a token, not a colour.** An error, a warning and a success are
   `--danger`, `--warning` and `--success` — never a literal red, amber or green
   in a `color`, `stroke` or border. The tokens are defined once per palette
   (light set, dark set, zenburn's own) and each reads at WCAG AA on every
   theme's background and panel, checked by `ui/src/app/status-color-contrast.test.mjs`.
   A filled background behind white text keeps its own colour, and the
   categorical palettes (terminal ANSI colours, the favicon badge, the
   reasoning-level scale) are not status.

## Topic notes

Design decisions and traps live in `docs/agents/`, one note per area. Read every
note whose files a change touches before making it; add a decision to the note of
its area, not here.

- [chrome.md](docs/agents/chrome.md): the shell's bars, dividers, status colours and
  theme palettes — the rules this file's UI section states, with the files under
  them.
- [files.md](docs/agents/files.md): the file tree and viewer, one tab id per file,
  the three kept tabs, viewer state, in-place editing, drafts and file watching.
- [chat.md](docs/agents/chat.md): the transcript, streaming over the stream bus,
  lazy history, notices, compaction, quoting and the composer.
- [sessions.md](docs/agents/sessions.md): the sidebar tree, families, archive,
  forks, branches and worktrees, subagents and the Agents panel.
- [git.md](docs/agents/git.md): repositories, Changes and History, the diff
  pipeline and its folds, diff options and the diff's own tabs.
- [checkpoints.md](docs/agents/checkpoints.md): per-turn fodelta commits, the
  answer's changed-file chips, artifacts turn diffs and the directory-level
  sharing rule.
- [terminal.md](docs/agents/terminal.md): per-project workspaces, tabs and splits,
  the PTY behind them, input encoding and appearance.
- [preview.md](docs/agents/preview.md): the preview workspace — mixed tabs, direct
  and proxied web pages, the console bridge, target discovery, and read-only
  SQLite browsing.
- [settings.md](docs/agents/settings.md): the Settings sections, models and
  providers, MCP reads and writes, skills, plugins, agents and project trust.
- [i18n.md](docs/agents/i18n.md): typed message keys, the five locales,
  placeholders and run-time key maps.
- [shortcuts.md](docs/agents/shortcuts.md): the command registry, single keydown dispatcher,
  platform presets, terminal/editor/IME boundaries, overrides and the macOS native menu bridge.

The notes' `Files:` lines are checked: `ui/src/app/agent-docs.test.mjs` fails when a
note names a file that no longer exists, or a note exists that this list does not
link.

## Messages

Every user-facing string is a key in `ui/src/lib/i18n/messages/en.ts`, and that
file's keys are `MessageKey`. `t()` accepts only those keys, and the other
locales are typed as `Record<MessageKey, string>`, so a key that only exists in
English fails `tsc`. Add a message to all five locales at once. Where a
component picks a key from data, type the map `Record<X, MessageKey>` rather
than passing a `string`.

## Changelog and releases

Every user-visible change must be recorded in the `Unreleased` section of `CHANGELOG.md`.

- **English first, Chinese second.** Write the whole release section in English under the
  `Added` / `Changed` / `Fixed` headings, then repeat the same items in Chinese in one block at
  the end of the section (`### 中文`, grouped as `**新增**` / `**变更**` / `**修复**`). Do not
  interleave the two languages item by item.
- **Describe the goal and the effect.** Keep each item to one or two sentences about what the
  user gets or what no longer breaks. Do not name files, functions, flags or internal mechanics
  unless they are part of the user-facing contract.
- **Be concise.** Group related commits into one item; do not enumerate commits or
  implementation steps.
- **Release.** When cutting a version, move `Unreleased` to `## [x.y.z] - YYYY-MM-DD`, keep the
  English-then-Chinese order, update every version manifest (`Cargo.toml`, `Cargo.lock`,
  `app/Cargo.toml`, `app/Cargo.lock`, `app/tauri.conf.json`, `ui/package.json`,
  `ui/package-lock.json`), commit as `chore(release): x.y.z`, tag `vx.y.z`, and push both the
  commit and the tag.

Example:

```markdown
### Added

- **Bundled model catalog** — a fresh install can list and use a provider's models as soon as
  it has a key.

### 中文

**新增**

- **内置模型目录**：新安装只要填好 key 就能直接看到并使用该提供商的模型。
```

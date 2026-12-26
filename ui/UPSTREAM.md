# UI upstream

Copied from the read-only pi-web checkout at `/home/ubuntu/workspace/pi-star/pi-web`.

- Source project: https://github.com/agegr/pi-web (MIT)
- Upstream version: 0.15.0 (client modules re-synced from v0.15.0; see
  [`docs/upstream-pi-web.md`](../docs/upstream-pi-web.md))
- Copied client modules: 232 of v0.15.0's 235 (231 at the original v0.13.0 baseline);
  `SessionChatPanel.tsx`, `side-tab-state.ts` and `side-chat-client.ts` are the side-chat
  modules left out on purpose
- Re-copy: `node scripts/sync-ui-from-pi-web.mjs`
- Do not copy `app/api/**` or server-only `lib/**` modules; those are implemented in Rust.
- Tests for those server modules are not copied; Rust unit/integration tests cover them.

## Local divergences from upstream

These are intentional and must be re-applied after a re-sync:

- **Draft persistence is forward-ported from pi-web 0.18.** `lib/draft-store.ts` writes through to
  `pi-star:draft:<session id>` instead of upstream's `pi-web:` prefix; `useAgentSession`'s
  history-edit hold and `SettingsPanel`'s clear-on-sign-out are local integration. Re-apply these
  when the sync script would bring the 0.15 in-memory version back.
- **`useSkipOffscreenRows` and `QuoteSelectionPopover` are forward-ported from pi-web 0.18.**
  `ChatWindow` installs the row-skipping callback ref and renders the popover instead of keeping
  quote state inside the transcript component; the popover keeps pi-star's "Ask here" and
  "Ask in new chat" actions.
- **`lib/session-search.ts` is gone.** Search now runs in Rust (`crates/pi-star-core/src/session_search.rs`);
  the UI keeps only the response types in `components/SessionSearch.tsx`. The sync script already
  excludes the old server-only module, so a re-sync will not bring it back.
- **0.16–0.18 fixes live in otherwise-upstream modules.** `MessageView`, `message-display`, `ansi`,
  `markdown-blocks`, `markdown`, `file-types`, `delimited-table` and `file-links` carry the
  streaming-reference/fence, ANSI-strip, MIME allow-list, quoted-empty-CSV and line-range fixes.
  They must survive a re-sync, not be replaced by the 0.15 files.
- **KaTeX and locale packs are forward-ported from pi-web 0.25.** `lib/markdown.ts`
  (`loadKatex` / `rehypeMath`), `hooks/useMathPlugins.ts`, `lib/i18n/locales.ts` and the
  dynamic-pack `hooks/useI18n.tsx` are newer than the 0.15 baseline; `registry.ts` stays a
  synchronous test-only registry. The math callers (`MarkdownBody`, `FileViewer`, `ChatMinimap`)
  call `useMathPlugins`.
- **Android Back hook is forward-ported from pi-web 0.25.** `hooks/useBackToClose.ts` is wired to
  pi-star's own overlays (`BarMenu`, `SidebarMenu`, `QuickOpen`, `CommandPalette`, `ShortcutHelp`,
  `FindBar`, mobile drawer/artifacts, dialogs, Settings phone levels, Models steps).
- **Toast close and timing fixes are forward-ported from pi-web 0.25.** The notice queue lives in
  `lib/notice-queue.ts` / `hooks/useNoticeQueue.ts`, with `hooks/usePageHidden.ts` for the hidden-page
  hold; `useAgentSession` re-exports `NoticeItem`/`NoticeType` for existing callers.
- **The Rust/backend half of pi-web 0.25 is forward-ported.** Entry labels
  (`lib/entry-labels.ts`, `components/EntryLabel.tsx`), tool-output deltas
  (`lib/tool-output-delta.ts`), blank-message display helpers (`message-display.ts`),
  natural name order (`search-tree.ts`) and the moved-label/blank/label/notification
  UI hooks are newer than the 0.15 baseline; the matching server paths live in Rust
  (`session::entry_labels`, `branch_holds`/`build_context_*_with_through`,
  `tool_result_display.rs`, `stream/tool_output_delta.rs`, `session_ended` sources
  and delete tracking, RPC/QuickPI queued image recall and failed-run flags).
  Re-apply these over any re-sync; `ui/src/lib/agent-event-connection.ts` and
  `stream-bus.ts`/`stream-relay.ts` carry the local stream-bus delta negotiation
  instead of upstream's SSE `?outputDeltas=1`.
- **Side chats (`/side`) are not ported.** Upstream v0.15's `SessionChatPanel`, `side-tab-state`,
  `side-chat-client`, `session-family` side helpers, and the side-chat branches in `AppShell`,
  `ChatWindow`, `ChatInput`, `useAgentSession`, `AgentSessionPanel`, `SessionSidebar`, `TabBar`
  and the locale files stay out. Sub-agent transcripts still use `SubagentViewer` (inside `SubagentDialog`), and the
  selected-text popover keeps "Ask in new chat".
- `next/*`, `process.env.NEXT_PUBLIC_*` and the React/Vite adaptations are applied by
  `scripts/sync-ui-from-pi-web.mjs` (`postProcess`); `src/main.tsx`, `src/shims/`, `src/types/`,
  `src/lib/desktop.ts` and `src/components/AgentBackendSelector.tsx` are pi-star additions.
- Branding and the version line ("Pi Star", `VITE_APP_VERSION`, `VITE_PI_VERSION`) replace
  upstream's "Pi Web" and `NEXT_PUBLIC_*` reads.
- The sidebar brand is pi-star's own (`PiWebTitle` without the version popover,
  `sidebar-brand-logo` in `app/sidebar.css`), not upstream's click-for-versions brand.
- pi-star does not create or recognize side chats: upstream's `pi-web:side` relation is ignored, so
  sessions pi-web created as side chats show up as ordinary forks. The Agents panel and badge list
  only subagents.
- `ChatWindow` places `ChatMinimap` over the whole chat column (absolute, top to bottom)
  with a 36px spacer in the message row, and passes `rightInset` to `ExtensionStatusBar`,
  so the rail reaches the page bottom; upstream ends it where the composer starts.
- The sidebar header's New is a split control: the button starts a session in the current
  project (or opens the folder picker when there is none, instead of sitting disabled), and
  the caret opens a menu with the folder picker, the projects used last and the default
  directory. `sidebar.newMenuTitle`, `sidebar.newSession`, `sidebar.openProject`,
  `sidebar.openProjectTitle`, `sidebar.openOrCreateProject` and `sidebar.recentProjects`
  are pi-star additions in all three locales.
- Chinese locales call the diff view **变更/變更**, not upstream's **差异/差異**.
  `FileViewer`'s Source/Preview/Diff switch uses the locale keys (`i18n.source`,
  `i18n.preview`, `i18n.diff`) instead of hardcoded English labels.
- The session tree's footer keeps only the archive link; "Open another project…" moved to
  the header's New menu (a split button: new session in the current project, or the folder
  picker and the projects used last). The Code view's tree header carries the files' upload,
  ignored-files and search keys that the retired sidebar files panel had.
- Settings › General is a split view with two rows, **Appearance** (theme, fonts
  & layout, language, version) and **Chat** (thinking expansion, quote selection,
  send key, cache/cost notices, the Windows shell tool), instead of one long
  page. On a phone it follows the same list → detail levels as the other
  sections.
- Upstream's toolbar "System" and "Tools" panels are gone: both read the same
  session information and sat next to each other, so they became one read-only
  Settings section, **Session context** (`components/SessionContextSettings.tsx`,
  `settings.context`), with a refresh button. The chat still owns the request
  (`onSystemInfoLoaderChange`); Settings only asks it to run.
- A session-scoped artifacts pane (`components/SessionArtifactsPane.tsx`,
  `lib/session-artifacts.ts`) sits to the right of `ChatWindow`, toggled beside Debug, with
  per-session file tabs and a remembered open state. Chat links and written-file chips open
  there. Sub-agent transcripts do **not**: they open in their own modal
  (`components/SubagentDialog.tsx`), so the pane stays about artifacts. The whole-session
  artifact list is paged
  from the context endpoint, outside the chat's own message window. The pane floats over the
  chat (`is-overlay`, decided by the room left after the sidebar and the dock) instead of
  squeezing it.
- Upstream's shared right panel (`#file-panel`, `rightPanelOpen`, per-workspace parked file
  tabs, panel terminals and sub-agent tabs) is replaced by a **right dock**
  (`components/RightDock.tsx`, `DockNodeView.tsx`, `lib/dock-state.ts`): a project-scoped
  split tree of independent Code/Diff/Terminal leaves. Every leaf keeps its own tabs,
  selection and shells — nothing is shared with the main view, and a dock terminal is a
  different PTY from the main view's. The layout and each leaf's state are parked per
  project (`pi-star:dock:v1`); the dock's width and open state are the user's own
  preferences (`pi-star:dock-width`, `pi-star:dock-open`). It is offered at ≥1024px only,
  capped at four leaves (two of them terminals). The split-tree helpers it shares with the
  terminal workspace live in `lib/split-tree.ts`.
- **Background subagent reports render as a card, not as a generic custom message.**
  `MessageView` routes `pi-star:subagent-notification` / `subagent-notification` messages
  with `pi-star-subagent` details to `components/SubagentReport.tsx`, which reads the run's
  name, status, timing and error from `details` and strips the model-facing prefix and run
  header from the report body (`lib/subagent-report.ts`). Long reports start collapsed;
  short ones open. `ChatMinimap`'s turn preview uses the run's description instead of the
  message's UUID-heavy text. `SubagentDialog` opens the child transcript over the chat
  (Escape, backdrop, or its close button), and the Agent list's toggle opens the same
  dialog; `file-tab-state.ts` keeps only the legacy `agent:` id reader to prune old parked
  panes. These are pi-star additions and must be re-applied after a re-sync.
  `SafeMarkdownBody` moved to its own module so the card shares the oversized markdown
  guard with `MessageView`.

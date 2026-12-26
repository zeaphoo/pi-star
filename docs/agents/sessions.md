# Sessions: the sidebar, families, forks, subagents

The session catalog and the shapes built on it: the tree, pins and the archive,
forking and branches, worktrees, subagents and the Agents panel, and the links
that open one session from another.

## The tree is derived, never stored

- `SessionTree` renders rows computed from the catalog (`lib/session-tree.ts`);
  grouping, date bands, pins, the archive index and the search all derive from the
  same input. A row's menu, drag and rename write through handlers, not by
  mutating the model.
- A family (a session and its subagents or branches) folds as one row; its badge
  counts what is running and what awaits input. `relation`'s fields are
  camelCase on the wire (`parentSessionId`): `SessionRelation` needs
  `#[serde(rename_all_fields = "camelCase")]`, since `rename_all` alone renames
  only the variants and a snake_case `parent_session_id` makes the UI resolve no
  family at all. Pinned and archived state belongs
  to the family, and a project's pin/archive is UI state, not a session file
  change.
- Archive is UI state with an Undo toast: `set archived` through
  `lib/session-ui-state`, in chunks (`chunkForSessionUiRequests`), with the
  unread markers removed and restored with it. A running family is never archived
  (it would come straight back).
- "Archive all sessions" and "Archive sessions older than 7 days" are per project;
  both respect running sessions and carry the same undo.
- Unread markers and the favicon badge derive from the same counts
  (`lib/favicon-badge.ts`); a session that finished while the tab was hidden stays
  badged until the tab is opened. The unread dot breathes three times and rests so
  an idle page stops drawing frames; the awaiting-input dot keeps breathing until
  answered.
- Listing sessions must stay incremental: the route reads live child state from
  the in-memory subagent controller (`live_run`), never `get`, whose persisted
  fallback resolves and parses each child transcript on every poll (hundreds of
  subagent rows made `/api/sessions` take seconds). `SessionInfo.firstMessage` is
  capped to a short preview, and the index version is bumped when that row shape
  changes so cached rows reload. The sidebar shares its first summary load across
  StrictMode's effect re-run and schedules one details hydration; the model-list
  effect likewise reuses its in-flight request instead of aborting it on the
  simulated unmount.

## Forks, branches, worktrees

- "Fork from here" creates an independent session file from an earlier message
  (`lib/session-fork-name.ts`, the server's fork route); "edit and resend" is the
  same fork followed by a new user turn.
- `BranchNavigator` switches between a session's leaves in place; the branch is a
  property of the session file, not a separate session. Its top-bar button exists
  only while the session actually forks (`hasSessionBranches`: more than one root,
  or a node with more than one child) — a linear session has nothing to switch to.
  The button collapses to its icon with the other toolbar action labels.
- Worktrees group under their clone: `ProjectWorktreePicker` lists them,
  `WorktreeCreateForm` creates one, and a session remembers the one it was started
  in. A removed worktree's folder makes its session say so and start new chats in
  the project root.
- A session opened from a link is resolved through `lib/session-links.ts` and the
  initial navigation (`getInitialNavigation`), so a deep link, a browser back and
  a reload all land on the same selection.

## Subagents and the Agents panel

- A subagent is a child session the model dispatches; its run state
  (`starting`, `queued`, `running`, `completed`, `failed`, `aborted`,
  `interrupted`) comes from the agent extension and the session file, and the
  status words live in `ui/src/lib/status-labels.ts`.
- A session file pi-web wrote keeps its `pi-web:subagent`,
  `-subagent-status`, `-subagent-result` and `-subagent-notification` entry
  types; pi-star writes `pi-star:` but every reader matches both
  (`crates/pi-star-core/src/session.rs`, `is_subagent_*_type`). Without that,
  a child pi-web created lists as a root row instead of folding into its
  parent's family, the Agents panel stays empty, and the `Agent` tool result
  loses its link to the child. `pi-web:tool-selection` and the result's
  `pi-web-subagent` details kind are read the same way.
- A child's settled status also comes from a terminal `subagent-result` status:
  pi-web wrote only the in-flight statuses, so the last status entry alone says
  `running` forever. The session index (`<data_dir>/cache/session-index.json`,
  never pi's directory) caches the row of an unchanged file, so a change to what
  `SessionInfo` derives — the relation, the status — must bump its `version`
  (now 5), or old sessions keep the old row.
- A standard PI child runs in its own pi process, outside both server run
  registries; the subagent extension writes `<agent_dir>/pi-star-subagent-locks/<id>.json`
  while it lives. The server's running snapshot and session list read those
  markers so a live RPC child is in `runningSessionIds` and its status is not
  downgraded to `interrupted`, and the Agents badge also counts active persisted
  statuses (`starting`, `queued`, `running`), so a running child shows the
  running count inside the spinner-ringed badge instead of the family total.
- Opening a long session keeps the tail read cheap: `read_session` parses large
  transcripts (2 MB+) on up to four workers in order, the branch tree stores
  navigation-only entries and bounded previews instead of copying message
  bodies, `session_settings` follows parent links backwards, and
  `build_context`/`slice_active_branch` avoid cloning the raw branch before
  projecting the latest window. A `GET /api/sessions/{id}?tree=summary`
  no longer pays for megabyte message bodies the branch panel never reads.
  `SessionContext` carries `leadingTurnAnchorEntryId`: the anchor entry that
  starts the turn containing the first loaded message, even when the anchor
  itself is older than the window, so a page starting mid-turn keeps a stable
  turn identity across prepends.
- Sub-agent metadata, status and result custom entries stay on the child's
  message branch (`parentId` chains from the current leaf). When an older file
  has them as detached roots, `/context` falls back to the newest message-bearing
  entry so the transcript is not empty while the trace still has entries; resuming
  repairs the chain before pi opens the session. A transient empty tail poll
  never wipes an already loaded transcript in `SubagentViewer`. While a child
  runs, the viewer's transcript poll and trace follow either the running poll's
  id or an active persisted status (`starting` / `queued` / `running`), and it
  refreshes the session info while that persisted status is the only live
  signal, so a standard PI child the server's poll missed still updates without
  a manual refresh.
- The Agents panel lists the families' children, opens a transcript, trace or
  report, and switches to one without leaving the chat. The transcript opens in
  `SubagentDialog`, a modal over the chat — the panel's button wears a window,
  not a side-panel, glyph. A child's state word is the same in the panel and the
  report (`ui/src/lib/status-labels.ts`).
- A settled child's row has Delete (`canDeleteSubagent()`, `lib/session-family.ts`):
  never for `starting`, `queued`, `running`, or one the running poll lists, since
  those belong to the parent's turn. Deleting goes through the sidebar's own
  `DELETE /api/sessions/{id}`, which takes the child's subagents too; a chat
  showing it goes back to the parent and its tab closes.
- `stop_subagent` lets the model stop a child it started, queued or running,
  through the child's own `abort()`. A child of another session is refused; no
  completion report follows the tool result (the run's result is marked
  collected). The session is kept, so `Agent` `resume` continues it.
- `Agent` `resume` continues a settled child: same session file, profile, model
  and context, a new task. Its claim on the child is one synchronous step in the
  live-run map, so two parallel resumes cannot prompt the same child twice; a
  live, missing-file or gone-cwd child is answered instead.
- A read-only session (a tool pin, or a configured loadout, with no write-capable
  tool) refuses a child whose profile gives it `bash`, `powershell`, `edit` or
  `write`; read-only profiles such as `explore`/`plan` still run. The same rule
  covers a child, since a profile's `tools` pin the child's own session.
- A child with no model named by the call or profile runs on the parent's current
  model and thinking level, and a `provider/model:level` reference carries its
  level. `provider/model` is also what the Agents panel shows per row.
- Side chats (`/side`) are **not implemented** and are not planned here: the
  hidden-kind machinery exists in the tree only as far as subagents need it.

## Entry labels, deleted sessions and titles

- pi's entry labels (`label` entries) are read by `session::entry_labels()` in
  `crates/pi-star-core/src/session.rs`: file order applies, the newest one wins
  and an empty label clears its target. `GET /api/sessions/{id}` returns them as
  `labels` only when the session has any; the tree never carries them. A session
  deleted in this server process (`AppState::remember_session_deleted`, last
  1000 ids) with no remaining file answers its agent event channel with
  `session_ended`; the shell clears the selection, keeps the draft and falls
  back to a fresh composer in the same folder.
- Session list rows and titles skip blank user prompts (`is_blank_user_message()`
  in `session.rs`): a prompt whose text is empty or only whitespace (or only
  empty text blocks) is not the `firstMessage` or the title transcript's user
  text, and a blank prompt followed by an empty `stop` reply is left out of
  context pages and turn counts.
- Completion notifications title themselves from the session's sidebar title
  (`sessionNotificationTitle()` in `lib/session-fork-name.ts`), and say "Task
  stopped with an error." when the engine reports `failed` for the run.
- Queued steers/follow-ups sent with images return those images on Recall and
  Stop alongside the texts (`queued_prompts` on the RPC
  engine, `QueuedMessages.images` on QuickPI); parked compaction prompts keep
  theirs.

## Conversation context and the sidebar's actions

- Session context (`SessionContextPanel`) shows the system prompt and the tool
  list the agent is sent; it is read from the session, never composed in the UI.
- A `#` reference quotes another session's bounded transcript into the message;
  the picker and the quote budget are `lib/session-reference.ts`. A reference's
  title drops backticks and brackets so an odd one cannot open a code span.
- Session stats (tokens, cost, context use, cache) come from `session-stats.ts`;
  the same numbers feed the composer's gauges and the trace summary.

## The session's title and context

- The bar shows the session where the reader is: `project › title ▾`. The slot is
  a constant width (a rename never reflows the toolbar), the name is shortened for
  display only — `sessionRowTitle()` falls back to the first message, then the id
  — and the whole of it is in the tooltip and the panel.
- One panel answers "which session is this, and what is it sending": the name at
  the top (sticky while the rest scrolls), then `SessionContextPanel` — the system
  prompt and the tool definitions the agent is actually sent, read from the
  session, never composed in the UI. There is no separate context button, and the
  panel is a bar menu (see chrome.md): one at a time, closed by Esc, a press
  outside or the title again.
- The panel renames (the same `PATCH /api/sessions/{id}` the sidebar's Rename
  uses) and asks the model for a title. The model's title arrives as a
  **suggestion**: `POST /api/sessions/{id}/auto-name?dry=1` writes nothing, and
  only Apply stores it. pi refuses an empty name, so Undo restores the stored
  name, or the derived title when the session had none.
- A failure is the panel's own line (`shortError()` clips a provider's HTML error
  page to a sentence); nothing flashes red in the bar.

- A dropped event stream reconnects through `AgentEventConnection.onResumed` and the
  page re-reads history and state (`readAfterStreamDropRef`), settling a run the server
  no longer reports; a session read started before `agent_end` re-reads instead of
  landing a stale snapshot (`readsBeforeRunEndRef`).

Files: `ui/src/components/SessionSidebar.tsx`, `ui/src/components/SessionTree.tsx`, `ui/src/components/SessionSearch.tsx`, `ui/src/components/SessionContextPanel.tsx`, `ui/src/components/SessionVitals.tsx`, `ui/src/components/AgentSessionPanel.tsx`, `ui/src/components/SubagentDialog.tsx`, `ui/src/components/SubagentViewer.tsx`, `ui/src/components/SubagentReport.tsx`, `ui/src/components/SubagentTrace.tsx`, `ui/src/components/BranchNavigator.tsx`, `ui/src/components/SessionMenu.tsx`, `ui/src/lib/short-error.ts`, `ui/src/components/ProjectWorktreePicker.tsx`, `ui/src/components/WorktreeCreateForm.tsx`, `ui/src/components/NewSessionContextBar.tsx`, `ui/src/components/AgentsConfig.tsx`, `ui/src/lib/session-tree.ts`, `ui/src/lib/session-family.ts`, `ui/src/lib/session-ui-state-shared.ts`, `ui/src/lib/session-links.ts`, `ui/src/lib/session-reference.ts`, `ui/src/lib/session-stats.ts`, `ui/src/lib/session-metrics.ts`, `ui/src/lib/session-artifacts.ts`, `ui/src/lib/session-fork-name.ts`, `ui/src/lib/favicon-badge.ts`, `ui/src/lib/new-session-context.ts`, `ui/src/lib/worktree.ts`, `ui/src/lib/subagents.ts`, `ui/src/lib/subagent-extension.ts`, `ui/src/lib/status-labels.ts`, `ui/src/lib/session-row-context-menu.ts`, `ui/src/lib/entry-labels.ts`, `ui/src/components/EntryLabel.tsx`, `ui/src/components/BranchNavigator.tsx`, `ui/src/components/ChatMinimap.tsx`

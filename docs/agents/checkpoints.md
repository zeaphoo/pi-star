# Checkpoints: per-turn changes from fodelta

The files a conversation turn changed, shown under its final answer and opened
in the artifacts pane. The store is fodelta's own `.fodelta/` in the session
cwd; pi-star only commits and reads it.

## A directory, not a session

- Isolation is directory-level. Two sessions in one cwd share the same
  `.fodelta/` and linear history; a turn's commit can include another session's
  concurrent change. The UI says "files changed", not "only this session".
- `init` uses fodelta's default: it creates `.fodelta/` and, in a Git worktree,
  appends it to the local `.git/info/exclude`. It does not edit `.gitignore`
  or any worktree file. `.fodelta` is hidden by the tree and index filters even
  when that exclude write fails.
- With fodelta 0.4.0+, the adapter passes `--filter-ignored` to every command.
  That strict view applies `.gitignore` to already-tracked paths and skips
  common build/cache output (`target/`, `node_modules/`, `dist/`, `build/`,
  `__pycache__/`, `.cache/`, and similar) unless `.gitignore` negates it or Git
  tracks it. It never writes worktree files. Older fodelta binaries keep
  working without the flag.
- A `.fodelta/` without `pi-star.json` is someone else's; pi-star reports
  `foreign-repository` and never writes it. An ancestor `.fodelta/` is
  `ancestor-repository` for the same reason.
- Never call `restore` or `rollback`. The adapter's command list is
  `init/commit/diff/log/show/status`; reset, if ever added, deletes only our
  `.fodelta/`.

## Baseline and turns

- Before a session's first prompt, pi-star commits `pi-star: session start`.
  Existing uncommitted files are part of that baseline, so the first turn's
  diff starts at the session start.
- On `agent_settled`/`prompt_done` (aborted runs included) the callback commits
  `pi-star: <session-short> turn <N>` when the worktree changed. The session
  file gets a `pi-star:checkpoints` entry with the oid, parent, turn and the
  final assistant entry id (`afterEntryId`). The chat maps an answer to its
  turn by that id; it does not maintain a global turn timeline.
- The filtered commit view drops ignored paths from the new tree even when an
  earlier snapshot tracked them, so a later real turn heals a polluted
  checkpoint without touching the worktree; status/diff reads filter the same
  paths out of old and new revisions.
- Empty turns make no commit. History is append-only and not trimmed; session
  deletion leaves the shared `.fodelta/` alone.

## The UI

- The chat maps an answer to its turn with `GET /api/sessions/{id}/checkpoints`,
  and re-reads that list at 0, 500, 1500, 3000 and 6000 ms after a run settles
  (`lib/checkpoint-refresh.ts`). Those reads deliberately outlive the next run:
  a queued follow-up starts the instant this turn ends and the commit that names
  it lands inside that run, so a single read gated on "the session is idle" left
  the finished turn with its written-file fallback until the follow-up ended.
- Reading a checkpoint is kept cheap because it happens on every diff request:
  `session::custom_entries` scans the transcript for the records instead of
  parsing every line into a `Value` (a session of a few megabytes cost hundreds
  of milliseconds), and a file's change kind comes from the patch's own header
  rather than a second `--name-status` walk of the store.
- `TurnChanges` is rendered where `TurnWrittenFiles` used to be. It fetches
  `GET /api/sessions/{id}/checkpoints/status?rev=<oid>`; while that request is
  unresolved or failed it shows the written-file fallback (write/edit/apply_patch
  only). A successful empty list is authoritative and renders nothing, so a
  turn that only produced ignored artifacts does not leak through the fallback.
- Both render through `TurnFilesBlock`: a line closes the answer, then a
  `Files changed` heading with the total and, where the transcript can reach it,
  an `Artifacts` shortcut that opens the session pane without toggling it shut.
  A long change list starts folded at `MAX_CHIPS` (12) and the "+N more" control
  toggles: expanded it reads Collapse, so the list can be folded again.
- A chip opens a tab with `diffSource = { sessionId, oid }`. `FileViewer` then
  requests `/api/sessions/{id}/checkpoints/diff`, not `/api/git/diff`; the tab
  id includes the oid so two turns of the same file do not share a patch.
- Deleted files keep their deletion patch; a turn's image opens the checkpoint
  blob route's before/after view, including added/deleted sides.

Files: `crates/pi-star-core/src/checkpoints/fodelta.rs`, `crates/pi-star-core/src/checkpoints/store.rs`, `crates/pi-star-core/src/checkpoints/manager.rs`, `crates/pi-star-core/src/checkpoints/turns.rs`, `crates/pi-star/src/routes/checkpoints.rs`, `ui/src/components/TurnChanges.tsx`, `ui/src/components/TurnFiles.tsx`, `ui/src/components/TurnWrittenFiles.tsx`, `ui/src/components/FileViewer.tsx`, `ui/src/components/ChatWindow.tsx`

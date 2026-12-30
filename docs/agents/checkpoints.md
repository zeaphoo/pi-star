# Checkpoints: per-turn changes from fodelta

The files a conversation turn changed, shown under its final answer (or under
its process group when the turn has no final answer) and opened in the
artifacts pane. The store is fodelta's own `.fodelta/` in the session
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
  That strict view applies ignore rules to already-tracked paths and skips
  common build/cache output (`target/`, `node_modules/`, `dist/`, `build/`,
  `__pycache__/`, `.cache/`, and similar) unless `.gitignore` negates it or Git
  tracks it. fodelta 0.6.0 also honors `.git/info/exclude`, global Git ignore,
  parent `.gitignore` files and common VCS ignore files. It never writes
  worktree files. Older fodelta binaries keep working without the flag.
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

- The server owns the turn result. After a settled turn's `commit_turn` appends
  its `pi-star:checkpoints` record, the runtime publishes a `turn_checkpoint`
  event on `agent:<sid>` carrying the record (`afterEntryId`, `oid`, `files`).
  The same durable metadata rides in every `GET /api/sessions/{id}` response as
  `turnCheckpoints`, so a reload or a missed event reads the record from the
  session file instead of polling or waiting on the sidebar's running flag.
- `GET /api/sessions/{id}/checkpoints` also carries each record's embedded
  `files`. `TurnChanges` renders those files directly; only older records with no
  embedded `files` fetch
  `GET /api/sessions/{id}/checkpoints/status?rev=<oid>`. While the list is
  unknown it shows the written-file fallback (write/edit/apply_patch only), and
  a settled empty list is authoritative and renders nothing so a turn that only
  produced ignored artifacts does not leak through the fallback.
- Reading a checkpoint is kept cheap because it happens on every diff request:
  `session::custom_entries` scans the transcript for the records instead of
  parsing every line into a `Value` (a session of a few megabytes cost hundreds
  of milliseconds), and a file's change kind comes from the patch's own header
  rather than a second `--name-status` walk of the store. The session read
  parses the already-loaded entries (`turns::from_entries`) for
  `turnCheckpoints` instead of reading the file again.
- Both render through `TurnFilesBlock`: a line closes the answer, then a
  `Files changed` heading with the total and, where the transcript can reach it,
  an `Artifacts` shortcut that opens the session pane without toggling it shut.
  A turn with no final answer still renders its artifacts under the process
  group through `TurnArtifacts`, so a changed-file list never depends on the
  turn producing an answer.
  A long change list starts folded at `MAX_CHIPS` (12) and the "+N more" control
  toggles: expanded it reads Collapse, so the list can be folded again.
- A chip opens a tab with `diffSource = { sessionId, oid }`. `FileViewer` then
  requests `/api/sessions/{id}/checkpoints/diff`, not `/api/git/diff`; the tab
  id includes the oid so two turns of the same file do not share a patch.
- Deleted files keep their deletion patch; a turn's image opens the checkpoint
  blob route's before/after view, including added/deleted sides.

## Artifacts: tool writes plus checkpoint turns

- The session's artifact list is computed server-side at
  `GET /api/sessions/{id}/artifacts?leafId=...` by merging two sources per
  normalized absolute path: successful `write` / `edit` / `apply_patch` tool
  calls, and every turn checkpoint's changed files (which also covers bash and
  script edits). The active leaf filters out turns from other branches.
- Deletes never create a row. A file recorded earlier that is gone from disk
  stays listed and is marked `missing`; renames update the target path and keep
  the old path as `originalPath`.
- New checkpoint records embed the turn's changed-file list (`files`) so
  listing artifacts does not spawn one fodelta diff per turn. Older records
  derive each turn's files from the checkpoint store together in parallel.
  The server caches the response per session leaf against the session file
  revision.
- The pane requests this list when open, including newly promoted sessions,
  and merges the chat's currently loaded explicit tool writes on top. On-disk
  presence comes from the server response instead of one metadata request per
  artifact row.


## Packaging and runtime

- The bundled fodelta version is pinned in `packaging/pi-runtime.json` (currently
  0.6.0) with a SHA256 per target. `scripts/prepare-pi-runtime.mjs` verifies the
  archive before staging `pi-runtime/bin/fodelta`, writes `FODELTA-LICENSE`
  and `tool-licenses/fodelta`, and records the version/source/license in
  `TOOLS-NOTICE.txt`; `scripts/probe-fodelta.mjs` downloads and probes
  `--version` and `init --help` for CI on Linux, Windows and macOS.
- The Linux/macOS/Windows package scripts require fodelta in the staged runtime
  and assert it is present in the produced installers. On macOS,
  `scripts/package-mac.sh` includes `Contents/Resources/pi-runtime/bin/fodelta`
  in the nested Mach-O signing list before signing and verifying the outer app.
- Initialization uses fodelta's default `init` (creating `.fodelta/` and, in a
  Git worktree, adding `.fodelta/` once to `.git/info/exclude`); repeated init
  never duplicates the exclude line, and an exclude write failure still leaves a
  working `.fodelta/` store that pi-star's own filters hide from the UI.

## Performance

Measured on this checkout's Linux x86_64 release binary (fodelta 0.4.0,
`--jobs 2`, 3 runs; P50/observed max):

| Tree | init | baseline commit | turn diff + commit | peak RSS (baseline commit) |
| --- | --- | --- | --- | --- |
| 4k files | ~2 ms | ~1.24 s / 1.26 s | ~160 ms / 170 ms | ~6.5–6.8 MB |
| 20k files | ~2 ms | ~6.16 s / 6.24 s | ~728 ms / 730 ms | ~21 MB |

The work runs in the blocking pool (not the async runtime), so a large baseline
commit does not block the HTTP event loop; a status/diff read is a fraction of
the baseline cost.

Files: `crates/pi-star-core/src/checkpoints/fodelta.rs`, `crates/pi-star-core/src/checkpoints/store.rs`, `crates/pi-star-core/src/checkpoints/manager.rs`, `crates/pi-star-core/src/checkpoints/status.rs`, `crates/pi-star-core/src/checkpoints/turns.rs`, `crates/pi-star-core/src/artifacts.rs`, `crates/pi-star/src/routes/checkpoints.rs`, `crates/pi-star/src/routes/sessions.rs`, `ui/src/components/TurnChanges.tsx`, `ui/src/components/TurnFiles.tsx`, `ui/src/components/TurnWrittenFiles.tsx`, `ui/src/components/FileViewer.tsx`, `ui/src/components/ChatWindow.tsx`, `ui/src/components/SessionArtifactsPane.tsx`, `ui/src/lib/session-artifacts.ts`

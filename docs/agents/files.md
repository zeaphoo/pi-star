# Files: the tree, the viewer, tabs and watchers

The project's files: the tree in the code view, the file panel beside the chat, the
viewer (source, diff, previews, in-place editing) and the tabs that hold them.

## One file has one tab id

- A tab's id is `file:<path>` in the artifacts pane and `code:<path>` in the code
  view. The path is normalized with `normalizeFilePathSlashes()` first: a Windows
  drive or UNC path becomes `/`-separated, POSIX paths are left alone (there a
  backslash is a file name).
- The artifacts pane's tab strip uses `TabBar`'s scroll controls once the tabs
  overflow, so a crowded session still reaches every open file. “Open in Code” is
  a file viewer toolbar action (also on artifact list rows), not a pane-header
  control: its code-window icon sits with the file's other actions instead of
  beside the tabs and Close button.
- Why it matters: the changed-files list opens the server's `C:\p\a.ts` while the
  tree, chat links and the API encode `C:/p/a.ts`. Two spellings meant two tabs of
  one file, a move in the tree (which writes the tree's spelling) missed the tab,
  and the `file:<path>` watch subscription never matched the event.
- `rewriteFileTabPaths()` compares and writes normalized paths; `moveFileDraft()`
  follows the same event, so an edited draft moves with its tab.

## Listing order

- Names in a folder listing (`crates/pi-star-core/src/files.rs`), the file
  search and changes trees (`compareFileNames()` in `lib/search-tree.ts`) and
  the folder picker sort naturally and case-blindly: `step2` comes before
  `step10`, folders stay first, and names the collator holds equal (`README` /
  `readme`, `01` / `1`) fall back to code units so the order is stable.

## Large directories page in

- `GET /api/files/{path}?type=list` takes `offset` and `limit` and answers
  `total` (the sorted, hidden-filtered count). The explorer reads
  `FILE_LIST_PAGE_SIZE` (200) entries and appends the next page on “Show more”,
  for both the project root and expanded folders; a directory with tens of
  thousands of files no longer builds a `TreeNode` and two `<dialog>` forms per
  entry when it opens. Without `limit` the route still returns every entry,
  so older callers keep their listing.
- A tree refresh re-reads the rows that were already unfolded (capped by that
  count), not the rest of the directory; switching the ignored-files switch
  starts again from the first page. The rename/delete dialogs mount only while
  open.

## The recent file tabs stay mounted

- The eight most recently shown file tabs keep their viewer mounted and hidden
  (`display: none`) in the artifacts pane and in the code view, in the tab bar's
  order (so toggling never reorders the DOM). Going back is instant: no read, no
  highlight, no iframe reload.
- Switching to the artifacts list keeps the open file viewers mounted too, so
  moving between the list and a tab does not reload it.
- Audio and video are never kept — a hidden player would keep playing with no
  control in sight. An evicted tab remounts from the saved viewer state and the
  in-memory content/diff caches.
- A hidden viewer passes `watchEnabled={false}`, so its file subscription stops;
  showing it again re-subscribes and only reloads when the file version changed.
- Which tabs are kept lives in `updateKeptFileTabIds()`; it returns the same array
  identity when nothing moved, so the caller's effect does not loop.

## Viewer state

- `viewerRevision` guards against a stale unmount cleanup writing the closed tab
  back: `saveFileViewerState()` only accepts the revision the viewer rendered in.
- A viewer saves on scroll (`onStateChange`) and on unmount. Its scroll, wrap
  choice and display mode come back with the tab; a line link clears them and
  starts at the link's lines.

## The diff tab

- A file's Changes tab is the Git panel's diff, not a second implementation: the
  viewer parses the patch and hands each file to `DiffFileBody` (`GitDiffView.tsx`),
  which owns the rows, the unified/split choice and the fold. `Diff Options` and
  the runs a reader opens therefore behave the same in both panes.
- Diff responses are cached in memory (checkpoint diffs by immutable revision;
  worktree diffs briefly and invalidated on save/watch changes), and the server
  caches immutable checkpoint status/diff answers. Reopening a tab or switching
  back to it renders from cache instead of showing a loading placeholder again.
- Source/content reads are cached per file and session in an LRU so a remounted
  viewer paints its last text immediately and refreshes in the background.
- `DIFF_CONTEXT_START` (3) cuts the patch on screen; opening a run asks the same
  file for `DIFF_CONTEXT_MAX` (500) and fills the run from that wider patch, so the
  rows on screen do not move — only the ones the arrow opened appear. A refresh
  drops the wide patch and asks for it again if a run is still open.
- Wrapping is the file viewer's own: a unified row soft-wraps when the viewer
  wraps (the Git panel scrolls sideways), which is why `DiffFileBody` takes `wrap`.
  Split always wraps, so the wrap button is offered for the one-column view only.
- The pressed arrow is anchored: the first render that moves it is the one that
  opened its run, and the scroll container moves with it, so the arrow stays under
  the pointer.

## In-place editing

- One existing text file, one save. The editor is CodeMirror, lazily loaded; a
  binary file, a symlink, a `.git` path or a file outside the project is refused
  (outside the project needs a confirmation).
- The rename and new-folder dialogs leave Enter and Escape to an IME composition
  (`isImeKey()`), so confirming a composed name neither submits nor closes the
  dialog; a plain Escape still closes it.
- A save that finds the file changed on disk is a 409 with Reload / Copy text —
  never a merge, never a silent overwrite. The agent's writes are independent: a
  running agent is only flagged in the editor.
- Drafts live in `file-edit-drafts.ts`, keyed by path, so they survive a tab close
  and follow a rename.

## Markdown preview contents

- A Markdown preview's toolbar has a table-of-contents button once it has at
  least three rendered headings (`components/MarkdownContentsButton.tsx`). It
  opens a `SidebarMenu` of the headings, a bottom sheet on a phone, and choosing
  one scrolls to it (opening a closed `<details>` around it first). Headings are
  read from the rendered page's `[data-heading-anchor]` attributes, never parsed
  from the source again, and the preview pipeline installs
  `markdownHeadingAnchors` so `#fragment` links reach those headings.

## Watching and links

- A viewer subscribes to the `file:<path>` channel of the stream bus; the channel
  carries size/mtime changes and the viewer re-reads only when the version moved.
- Local links in Markdown (`path`, `path:42`, `path#L10-L20`) open in the viewer;
  `#L10-20`, `#L10-L20` and `path:42` all resolve to the same line target. A link
  outside the project is offered, never followed silently.
- Uploads report per-file conflicts rather than overwriting; the dialog offers
  overwrite or skip, never a silent replace.
- WebKitGTK file drops that arrive as `file://` URIs are resolved through
  loopback-only local-file routes into the same `File`/folder objects, so the
  tree's conflict flow sees them like a regular browser drop.

## HTML previews

- A preview is a `srcdoc` iframe sandboxed with `allow-scripts` only, so it has an
  opaque origin and cannot reach the app's API. Its relative and root-absolute
  asset URLs would otherwise resolve against the app's own URL — the reported
  failure was `http://127.0.0.1:<port>/src/main.jsx` being fetched, and refused
  for CORS.
- The server's `type=read` answer for an HTML file carries `previewBase`:
  `/api/preview/<base64url directory>.<mac>/`. `htmlPreviewDocument()` turns every
  `src`/`href`/`poster`/`data`/`srcset` value into an absolute URL under it, and
  adds a `<base>` for URLs built at run time. The attributes cannot rely on the
  `<base>` alone: Chromium's preload scanner resolves a `srcdoc` script against
  the parent's URL before `<base>` applies, which is the CORS error this
  workaround removes. Script and style bodies are left alone; a document that
  declares its own `<base>` keeps it.
- The MAC key is the process auth token, so a restart invalidates every token and
  a page that reads its own base cannot recover the key. `preview_asset` accepts
  only GET/HEAD, only `Origin: null`, only an allowed root, and only a path that
  stays inside the token's directory after resolving symlinks and `..`. The
  token does grant a page GET access to every file under that directory — the
  page's own scripts decide what they fetch — so preview trusted content, as you
  would with a local static server.
- Served types come from `preview_asset_mime_for`, not `mime_guess`: a `.js`/
  `.mjs`/`.ts` file is JavaScript (a module with a `video/…` type is refused), a
  `.css` file is a stylesheet. HTML, XML and SVG responses carry `CSP: sandbox
  allow-scripts`, so a link that opens one outside the iframe is still sandboxed.
- Known limits: a root-absolute URL written inside a stylesheet (`url(/…)`) or a
  script (`import "/assets/x.js"`) is not rewritten, and a page opened by a link
  inside the preview is served raw (the first document was prepared in the app).
  A project that needs JSX/TypeScript transformed (a Vite dev `index.html`) still
  needs its own dev server or a build.

- Worktree mutations (create, remove, list) belong to a repository or linked
  worktree root; a subdirectory workspace is refused and the worktree list is
  not exposed or added to the file allow-list from inside a subdirectory. The
  worktree folder suffix is `PI_STAR_WORKTREE_BASE_SUFFIX` (default
  `-worktrees`).
- `plugin` removal answers 404 when the scope does not configure that source;
  a local package path stored relative to its settings folder is already
  resolved by `pi_star_core::resources::install_path`.
- The directory picker treats `~\` (Windows) as a home path like `~/`.

## Data files in the viewer (CSV/TSV/JSON family)

- `FileViewer` treats `.csv`, `.tsv`, `.json`, `.jsonl`, `.ndjson`, `.jsonc` and
  `.json5` as dataset previews: the existing `preview` mode opens the shared
  `DatasetViewer`, and a first open defaults to preview unless a restored
  display mode says otherwise. `source` stays one click away and remains the
  only editing path; the data view has no cell edit/save controls.
- The view reads through `/api/datasets/*` rather than the 256 KiB source
  prefix, so large files sort/filter/search server-side with bounded responses.
  Tables use `react-data-grid` continuous virtual scrolling instead of explicit
  page buttons: the browser requests 200-row windows around the viewport, keeps
  a window cache and cancels stale requests, and never persists rows. The server
  materializes table files up to 16 MiB once per handle (delimited, JSONL and
  JSON document nodes) into a cache keyed by pointer/header, with a 64 MiB
  total budget, per-handle entry cap and single-flight cache misses, then
  answers filters/sorts/windows from memory (unfiltered scrolling slices the
  cached rows directly); larger files fall back to the streaming scan. Handles
  and their caches are replaced on reopen/refresh.
- File watching still comes from the existing `file:<path>` stream channel; a
  changed file refreshes the data view (or the viewer's reload action) without
  writing the file. Markdown/HTML/images/PDF/DOCX and the diff tab are unchanged.
- A JSON table view accepts any node: an array becomes one row per element, an
  object becomes one row with each key as a column, and a scalar becomes a
  one-column `value` row. The root switch and each container node's table action
  therefore always work. A same-file refresh or reload keeps the reader's
  tree/column/table choice, including a nested node's table path; only a
  different file resets the view, so a live file change no longer flips a table
  back to structure.
- JSON structures borrow JSON Hero's reading model: the tree shows real key
  names (array indices as `[n]`), type-colored badges and child counts, full-row
  selection with an inspector panel showing the selected node's formatted,
  syntax-highlighted JSON plus copy-path/copy-value actions. The toolbar offers
  expand all (budgeted lazy loading), collapse all, filtering of loaded
  keys/values, and paginated load-more for children beyond the server's 500-node
  page. Column view is the same data in Miller columns: selecting a container
  opens its children in the next column, while the inspector stays beside it.
  Tree rows are keyboard reachable (Enter/Space and Left/Right toggle
  containers), and actions appear on hover/selection rather than crowding every
  row. Collapsing a container also drops descendant expansion/loading state and
  aborts its in-flight node requests.
- The Source view reads `/api/files/{resolved path}?type=read` and shows the raw
  text with a sticky line-number gutter; a file over the 256 KiB read chunk
  offers Load more. It is available beside Structure/Columns/Table for JSON and
  beside Table for delimited/JSONL data files.


Files: `ui/src/components/DatasetViewer.tsx`, `ui/src/lib/dataset-types.ts`, `ui/src/components/FileExplorer.tsx`, `ui/src/components/FileViewer.tsx`, `ui/src/components/MarkdownContentsButton.tsx`, `ui/src/components/GitDiffView.tsx`, `ui/src/components/FileEditor.tsx`, `ui/src/components/FileCodeEditor.tsx`, `ui/src/components/SessionArtifactsPane.tsx`, `ui/src/components/CodeWorkspace.tsx`, `ui/src/components/file-tab-state.ts`, `ui/src/components/DirectoryPicker.tsx`, `ui/src/lib/file-paths.ts`, `ui/src/lib/file-types.ts`, `ui/src/lib/file-links.ts`, `ui/src/lib/file-viewer-state.ts`, `ui/src/lib/file-edit-drafts.ts`, `ui/src/lib/file-version.ts`, `ui/src/lib/file-tree-expansion.ts`, `ui/src/lib/file-tree-visibility.ts`, `ui/src/lib/file-upload-client.ts`, `ui/src/lib/local-file-drop.ts`, `crates/pi-star/src/routes/local_files.rs`, `ui/src/lib/html-preview-document.ts`, `ui/src/lib/session-artifacts.ts`, `crates/pi-star/src/routes/git.rs`

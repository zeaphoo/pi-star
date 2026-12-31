# Preview: a project's tabs, its pages, its proxy, its SQLite

The preview workspace is where a running app is looked at: a web page framed in
the window, its console, and the SQLite rows it just wrote. It is one main view
(`preview`) holding a strip of tabs, each tab a different kind of result.

## Also a right-dock leaf

- The same `PreviewWorkspace` renders as a fourth dock view (`preview`, beside
  `code`, `diff` and `terminal`). Each dock preview leaf owns its own
  `PreviewWorkspaceState` in `DockState.preview[leafId]`, with `projectKey` and
  `root` from the dock context; it is deliberately **not** shared with the main
  view's project workspace, like the other dock leaves. Closing the leaf clears
  its state; a stored dock restores it through `sanitizePreviewWorkspace()`.

## One workspace, mixed tabs

- A preview workspace is stored per project (and checkout), never per session:
  switching conversations keeps the strip, switching projects restores that
  project's own (`lib/preview-workspace.ts`, `PREVIEW_TABS_KEY`).
- A tab is `{ id, kind, title }` plus its kind's state. `kind` is `web`,
  `sqlite`, `http` or `report`; only web and SQLite have a body today, and the
  other two are in the union so their bodies are an addition, not a second panel.
- Tabs are **kept mounted**; selecting another only hides the previous one (the
  wrapper is `inert`). A dev server's page keeps its form state and scroll when
  the tab comes back — tabs are browser tabs, not routes.
- Closing a tab picks its right-hand neighbour, else its left. Closing never
  stops a proxy listener: targets are process-scoped, and a second window (or
  another tab) may still be showing the same page. The registry caps targets at
  32 and dies with the process.
- Opening a URL that is already open in a tab focuses that tab; only the `+`
  menu ("Web preview" / "SQLite database") makes a second one. With no tabs, the
  empty state is two parallel cards named after those kinds, and each card is
  the button: "Web preview" makes an empty web tab, "SQLite database" makes a
  SQLite tab that lists the project's files. Neither asks for typing first.
- A blank web tab shows what discovery found (plus the project's recent
  addresses) in its body, under its own address bar — clicking an address opens
  it, and typing one at the top works too.
- The `+` follows the last tab (the tab list is shrink-to-fit, not `flex: 1`),
  so it stays next to what it adds; once the tabs outgrow the strip the list
  scrolls and the `+` rests at the right edge. Its menu is `position: fixed`,
  placed under the button and pulled back inside the window on whichever side
  would overflow.
- The strip's label is `host[:port][/path]`, not the page's `<title>`: several
  paths of one app would all carry the same title, while the address is exactly
  what tells two tabs apart.

## Web preview: the target's own origin first

- The iframe points at the target's URL whenever the page can be framed. The
  target keeps its own origin, cookies, storage and HMR socket, and nothing in
  the frame shares an origin with pi-star.
- Framing is decided by a **server-side** probe (`POST /api/previews`): only the
  server can reach the dev server and start the proxy. `auto` switches to the
  proxy when the response carries `X-Frame-Options` or a `frame-ancestors`
  policy; the toolbar can also pin `direct` or `proxy` per tab.
- An unreachable target is still registered (a dev server may be compiling); the
  toolbar's reload re-probes.
- One iframe for every device size: switching presets resizes the box, it does
  not remount the frame. Presets are Fit, phone, tablet and laptop, desktop only.

## The proxy: one listener per target, at an origin root

- The proxy is **not** a `/p/<id>/` path on pi-star's port. A dev server writes
  root-relative URLs (`/src/main.tsx`, `/@vite/client`), so the frame must sit at
  an origin root; each target gets its own loopback listener on an ephemeral
  port, and `POST /api/previews` returns that origin. The listener binds the same
  host the window was served on, and the returned origin uses the request's
  `Host`, so a LAN session frames the LAN address.
- Targets must be loopback or private addresses; pi-star's own port is refused,
  so the registry cannot be used to reach the app or the LAN through it.
- The proxy changes exactly what stops a different origin from showing the page:
  it drops `X-Frame-Options`, removes only `frame-ancestors` from the CSP, strips
  `Domain`/`Secure` from `Set-Cookie` and rewrites `SameSite=None` to `Lax`,
  rewrites a `Location` into the target to its own origin, and **removes
  pi-star's own session cookie** from anything forwarded. The target's `Origin`
  and `Referer` are rewritten to the target. `Accept-Encoding` is left to the
  client library, so the proxy never sees a body it cannot read.
- WebSocket upgrades are tunneled with `tokio-tungstenite` (HMR); `Origin` is
  rewritten and `Sec-WebSocket-Extensions` is not forwarded, because a negotiated
  permessage-deflate would hand the tunnel frames it does not decode.
- HTML responses are buffered (up to 16 MiB) to inject the console bridge; every
  other response streams. Request bodies are buffered (up to 32 MiB) so
  `Content-Length` stays meaningful. A request may take 10 minutes, a hanging one
  is dropped.
- When `PI_WEB_PASSWORD` is set the listener also requires the login cookie. It
  arrives automatically: cookies are scoped to a host, not a port.

## The console bridge

- The proxy injects `/__pi_star_preview.js` into HTML; it forwards `console.*`,
  `window.onerror` and `unhandledrejection` with `postMessage`.
- The pane accepts a message only when `event.source` is its own iframe's
  `contentWindow` and the payload says `pi-star-preview`, so one tab's page can
  never write into another's console. Entries cap at 200; the drawer is only
  offered in proxy mode, where the script exists.

## Where targets come from

- The app's own output is the cheapest source: `lib/preview-urls.ts` extracts
  loopback/private `http(s)://` URLs from text. The terminal's PTY frames are
  tapped with a 2 KiB tail per shell, and a match that runs into the end of the
  buffer is not trusted until a frame shows where the URL ends (a shell echoes a
  typed command one character at a time, so `localhost:51` is not yet `:5173`).
- Agent `task` runs are polled while the workspace is visible; their output ring
  is server-owned, so a URL printed by a task the agent started shows up too.
- Process-port discovery (`GET /api/previews/ports?cwd=`) covers servers that never
  print a URL. It collects TCP listeners owned by project-associated processes —
  running task runs, terminal PTYs whose cwd is in the project, and (where the
  platform can safely read cwd) same-user processes cwd'd in the project — plus
  their descendants. Wildcard binds become loopback, pi-star's own server/proxy
  ports and unrelated processes are excluded, and a short no-proxy HTTP `GET /`
  keeps only listeners that answer HTTP (any status; non-HTML JSON/404 roots count,
  raw TCP and TLS-only sockets do not). Results carry only URL/host/port plus an
  optional process name, status and title, are cached per project for 2 seconds
  with single-flight, and never register a target or start a proxy. Linux reads
  `/proc`; macOS uses bounded `ps`/`lsof`; Windows uses `GetExtendedTcpTable` and
  Toolhelp process trees (task/terminal trees only, since arbitrary process cwd is
  not reliably readable), degrading silently when a tool or permission is missing.
- The preview workspace polls that endpoint only while visible, merges process
  candidates with printed URLs (loopback aliases of one port are one service;
  printed URLs keep their path, history only records after opening, vanished
  ports disappear) and shows them in the blank Web tab / empty state picker for
  one-click opening. The picker is always visible (scanning/none/failed status
  plus a Rescan button), and the Web preview toolbar has a radar icon (“Local
  services”) that opens the same list for an already-open tab. The text rule,
  manual address bar and per-project history stay as they were.
- History is per project and feeds the empty state after the servers are gone.

## SQLite tab (read-only by default, writes need an explicit unlock)

- `data` used to name this kind; it is `sqlite` now, and a stored `kind: "data"`
  is read back as `sqlite` (tab ids are opaque and stay as written). The UI text
  says SQLite everywhere; there is no generic "database" surface to live up to.
- Discovery walks the project four levels deep, skips dependencies and build
  output, and lists `*.db`/`*.sqlite`/`*.sqlite3`/`*.db3`. A path may also be
  typed. Files must resolve inside an allowed project root.
- **Read-only at three levels**: `SQLITE_OPEN_READ_ONLY`, `PRAGMA query_only=ON`,
  and a statement gate that refuses a write before it is prepared (`WITH` may not
  wrap a write, `PRAGMA` must be on a read-only allowlist, one statement at a
  time). `Statement::readonly()` is the final word.
- **Writing is an explicit, per-request mode**: the Query page starts locked;
  unlocking asks for confirmation (never persisted) and sends `write: true`,
  which opens the file read-write for that statement and returns `changes`. The
  route default remains read-only, and switching files or locking again closes
  the window. Locking is the default after every reload.
- A query runs on the blocking pool; after 10 seconds an `InterruptHandle` stops
  SQLite between rows. Results cap at 500 rows, 64 KiB per cell (cut on a
  character boundary, `truncated: true`) and 1 MiB total. A table page asks for
  one row more than it shows, which is how "there is another page" is known.
- Table pages carry `rowIds` when the table has rowids; `POST /cell` reads one
  cell in full by table, column and rowid (up to 2 MiB), returning text, hex and
  image base64 data so the inspector can expand long values and preview BLOBs.
  Views and `WITHOUT ROWID` tables simply omit the lookup and keep the grid value.
- Values keep their type: `NULL` is JSON null, an empty string is `""`, `0` is a
  number; integers past 2^53 arrive as strings so no digit is rounded away, and
  blobs show as `<blob N bytes>`. The grid draws `NULL` and blobs as dim italic
  words so they are never mistaken for empty cells.
- The tab is a picker until a file is chosen, then an object tree beside Data
  (sortable, searchable, per-column filtered, paged 50–500 rows with resizable
  and hideable columns), Schema (columns incl. generated, definition, index SQL,
  triggers, outbound and reverse foreign keys, table/file summary) and Query
  (Schema-aware SQL editor with autocomplete, history, formatting, `EXPLAIN
  QUERY PLAN` and the write unlock). `source`, `table`, `view` and the last run
  statement are persisted; typing a statement is not, and query history is per
  database file in browser storage. Per-table sort/filter/page/column state is
  stored per file and table.
- The Data search matches the text of every column through `q`; per-column
  filters arrive as a validated JSON array and combine with the search using
  `AND`. Both the page and its `total` count use the same rendered clause. The
  cell inspector and result exports work from the page the server returned;
  only the inspector's full-value lookup is an extra read.
- A visible tab polls `/stat` and shows a reload banner when the file changed on
  disk (another process or the previewed app wrote to it).

## Dataset tab: bounded read-only data files

- A `dataset` tab is another preview kind beside web/SQLite; the file viewer's
  preview mode uses the same shared `DatasetViewer`. Supported files are CSV,
  TSV, JSON, JSONL/NDJSON, JSONC and JSON5. Discovery/pruning uses the same
  allowed-root rules and skips dependencies/build output.
- The server returns bounded windows (500 rows max per response, 1 MiB,
  64 KiB per cell) and one JSON tree page at a time; files up to 16 MiB are
  materialized into a per-handle table cache (keyed by JSON pointer/header,
  64 MiB total budget, single-flight misses) so virtual-scroll windows, sorts,
  filters and searches reuse one parse; larger files fall back to scanning
  within the independent 64 MiB/200k-row/10s scan budget. The React grid requests windows around the viewport, keeps only
  loaded rows in memory, cancels stale requests and never stores rows in
  localStorage.
- CSV/TSV use the lenient RFC 4180 rules (quoted delimiters/newlines, BOM,
  CRLF, delimiter sniffing, header toggle); JSONL marks malformed lines per
  line while keeping the rest readable; JSON documents offer a lazy tree, a
  JSON Hero-style column view with a selected-node inspector, a table view
  (arrays as rows, objects as a one-row table and scalars as a one-cell
  `value` row), and a raw source view with line numbers and chunked load-more.
  Tree children carry their total count and load more on demand with `offset`;
  expand-all is bounded by a node/request budget. Missing keys, null and empty
  strings are drawn distinctly. Export/copy covers the currently loaded table rows; no route
  edits, executes or writes the file.
- Handles are capped and evicted by idle TTL; table rows are cached only for
  materialized files up to the 16 MiB limit, and closing/reopening a handle
  drops its cache. A visible JSONL/CSV tab can reload on demand; file changes
  in the file viewer refresh the shared viewer.


## Log tab: read-only task output and project logs

- A `log` tab is another preview kind beside web/SQLite/dataset. Its persisted
  state is only `source` (`""`, `"file"` or `"task"`), a project-relative
  `path` or task `runId`, and the strip title; log lines, cursors, search,
  filters and follow state live only in the mounted component and never reach
  workspace state or localStorage. Duplicate file/task sources focus the
  existing tab; blank tabs use `log:new` and sources use `log:file:` /
  `log:task:` ids.
- The blank tab lists this project's task runs (from the existing
  `TaskRunner` output rings, never a second log store) and discovered `*.log`
  files, plus a manual relative path input. Discovery walks at most four
  levels and 200 files, returning only relative paths/size/mtime and skipping
  dependency/build/cache directories. Manual paths are canonicalized and must
  stay inside the allowed project root; `..`, absolute escapes, symlinks out,
  and non-regular files are rejected.
- `GET /api/logs/sources?cwd=` returns `{ files, runs }`;
  `GET /api/logs/file?cwd=&path=&cursor=&tail=&maxLines=` and
  `GET /api/logs/task/{runId}?cwd=&cursor=&maxLines=` return bounded lines,
  an optional unterminated `partial`, opaque `cursor`, `truncated`, `eof` and
  `hasMore`. All routes are GET-only, require the normal authentication,
  validate allowed roots, run file I/O on the blocking pool and send
  `Cache-Control: no-store`. No route writes, deletes, rotates, stops tasks or
  sends task input.
- File reads seek by cursor; the first/reset window is the last up to 256 KiB
  or 1000 lines. A single line is capped at 64 KiB on a UTF-8 boundary, NUL or
  invalid UTF-8 is rejected as non-text, and cursors carry offset plus
  size/mtime/inode identity: shrink, identity change or a rewound mtime returns
  `reset: true` with `truncated: true` instead of concatenating. An
  unterminated trailing line returns `partial` and keeps the cursor at its
  start, so the next append cannot duplicate or split characters.
- Task output reads reuse the existing 256 KiB ring. A monotonic logical byte
  cursor advances inside the output lock; a cursor behind the ring start
  returns `truncated: true` from the oldest retained byte, a cursor ahead of
  the stream is a 400, and missing/pruned runs return 404 with `expired: true`.
  Existing `/api/tasks/*` responses stay unchanged.
- The log view polls only while the tab is visible, following, unpaused and not
  finished; requests are sequential (next timer scheduled after the previous
  response), stale response ids are ignored and timers/AbortControllers are
  cleaned up on hide/source switch/unmount. Finished tasks stop after their
  last output; network errors back off up to five retries and offer Retry.
  Scrolling away from the bottom pauses polling and auto-scroll with a Resume
  action; switching tabs keeps the loaded lines. Each tab retains at most 2000
  lines / ~2 MiB and drops oldest lines with a notice.
- Search is a case-insensitive substring filter over loaded lines with
  highlights; level detection strips ANSI and recognizes common level tokens
  after line-start/timestamp/brackets (ERROR/WARN/INFO/DEBUG, otherwise
  Other). Filtering only covers the loaded window and the scope line says so.
  Clear view empties only the frontend buffer and keeps the cursor. URLs open
  through the existing Web preview target flow; `path:line[:col]` opens the
  relative project file in Code at that line when callbacks are available.
- The old `preview-expansion` log section is superseded by this change and
  should be removed in a later docs cleanup.

## Desktop native preview capture (desktop shell only)

- The capture entry is a `preview-bar` button in `WebPreviewTabView` (shared by
  the main Preview view and dock preview leaves) plus the `preview.capture`
  command, bound to `Mod+Shift+S` (`Cmd+Shift+S` / `Ctrl+Shift+S`) only when the
  Tauri shell reports `capture: true` in `window.__PI_STAR__`. Ordinary browsers
  and old shells without that marker render no capture button, register no
  shortcut binding, and never call the shell command or temporary-file route.
- The shell snapshots its own visible main WebView natively (WebView2
  `CapturePreview`, macOS `WKWebView` snapshot, Linux WebKitGTK
  `webkit_web_view_get_snapshot`), never the desktop or other windows, and
  without a screen-recording permission prompt. The page sends a CSS-pixel
  rectangle against `window.innerWidth/innerHeight`; the shell maps it using
  `scale = snapshot pixels / viewport CSS pixels`, crops, and re-encodes PNG.
  Direct and proxy previews behave the same because both are pixels of the same
  WebView; no proxy injection or DOM-to-canvas rendering is involved.
- The selectable area is the intersection of the iframe box with every
  overflow-clipping ancestor (including `.preview-surface`) and the window
  viewport, so scrolled, panel-clipped or fixed-device content outside the
  visible area cannot be captured. Clicking (or Enter) captures the whole
  visible iframe; dragging captures the clamped sub-rectangle; Esc cancels and
  restores focus to the capture button. Before calling the shell, the overlay
  and transient UI are hidden and two animation frames are awaited so the
  selection UI never appears in the image. Stale results from cancelled
  requests or hidden tabs are dropped.
- The command returns the cropped PNG plus dimensions and whether the native
  clipboard write succeeded; failures fall back to the page Clipboard API, and
  if both fail the result bar warns but still keeps the image and actions. The
  result bar shows a thumbnail/size and offers Insert in chat (adds the PNG to
  the current chat draft through `AppShell` and switches/focuses Chat without
  sending) and Save to temp folder. Saving is an explicit same-origin
  `POST /api/previews/captures` of raw PNG bytes, written under
  `<data_dir>/tmp/preview-captures/` with server-generated names and private
  permissions; startup and saves clean files older than 24 hours and keep at
  most 50 files / 50 MiB (oldest removed first). The directory is disposable
  and never part of session state or indexes.
- Permission boundary: the main window keeps no general Tauri IPC. In addition
  to the existing read-only helpers, a separate runtime capability
  (`main-preview-capture`) grants only `preview_capture` to the exact pi-star
  console origin and the `main` window. Cross-origin preview iframes, same-origin
  `window.open` popup windows and splash do not have this capability; only the
  main window receives `capture: true` in its injected marker. The command
  accepts no file path, URL or shell argument and only reads the main WebView's
  pixels.
- Focus limit: when keyboard focus is inside a cross-origin preview iframe,
  key events do not bubble to the parent page, so `Mod+Shift+S` is not
  guaranteed to reach the capture shortcut; use the toolbar capture button
  instead. The overlay handles Esc/Enter locally so Esc cancels capture without
  triggering `chat.abort`.
- Known platform limits: native snapshots may miss or render blank for video,
  WebGL or other GPU-composited layers depending on the platform/driver, and
  Wayland/HiDPI scaling needs platform verification. Linux (X11/WebKitGTK) is
  the only environment implemented and automatically verified so far; Windows
  and macOS runtime/manual acceptance remains pending on those platforms (see
  `openspec/changes/preview-capture/design.md`).


Files: `ui/src/components/DatasetViewer.tsx`, `ui/src/components/DatasetPreviewTabView.tsx`, `ui/src/lib/dataset-types.ts`, `crates/pi-star/src/dataset/mod.rs`, `crates/pi-star/src/dataset/csv.rs`, `crates/pi-star/src/dataset/table.rs`, `crates/pi-star/src/dataset/json.rs`, `crates/pi-star/src/dataset/registry.rs`, `crates/pi-star/src/routes/datasets.rs`, `ui/src/lib/dock-state.ts`, `ui/src/components/DockNodeView.tsx`, `ui/src/components/RightDock.tsx`, `ui/src/components/dock-icons.tsx`, `ui/src/components/PreviewWorkspace.tsx`, `ui/src/components/PreviewTabStrip.tsx`, `ui/src/components/WebPreviewTabView.tsx`, `ui/src/components/SqlitePreviewTabView.tsx`, `ui/src/components/SqliteResultGrid.tsx`, `ui/src/components/SqlQueryEditor.tsx`, `ui/src/components/SqlQueryEditorLoader.tsx`, `ui/src/lib/preview-urls.ts`, `ui/src/lib/preview-workspace.ts`, `ui/src/lib/sqlite-types.ts`, `ui/src/lib/sqlite-export.ts`, `ui/src/lib/sqlite-history.ts`, `ui/src/lib/sqlite-table-state.ts`, `ui/src/lib/sql-format.ts`, `crates/pi-star/src/preview/mod.rs`, `crates/pi-star/src/preview/proxy.rs`, `crates/pi-star/src/preview/ports/mod.rs`, `crates/pi-star/src/preview/ports/linux.rs`, `crates/pi-star/src/preview/ports/macos.rs`, `crates/pi-star/src/preview/ports/windows.rs`, `crates/pi-star/src/preview/ports/fallback.rs`, `ui/src/lib/preview-port-candidates.ts`, `ui/src/components/PreviewSuggestions.tsx`, `ui/e2e/preview-ports.mjs`, `crates/pi-star/src/routes/preview.rs`, `crates/pi-star/src/sqlite/mod.rs`, `crates/pi-star/src/routes/sqlite.rs`, `ui/src/components/MainViewTabs.tsx`, `ui/src/components/TerminalPanel.tsx`, `ui/src/app/globals.css`, `ui/src/lib/i18n/messages/en.ts`, `crates/pi-star/src/logs/mod.rs`, `crates/pi-star/src/routes/logs.rs`, `ui/src/components/LogPreviewTabView.tsx`, `ui/src/lib/log-client.ts`, `ui/src/lib/log-level.ts`, `ui/src/lib/log-view.ts`, `ui/src/lib/log-stream.ts`, `ui/e2e/log.mjs`, `ui/src/lib/log-level.test.mjs`, `ui/src/lib/log-view.test.mjs`, `ui/src/lib/log-stream.test.mjs`, `ui/src/lib/log-client.test.mjs`, `ui/src/lib/preview-workspace.log.test.mjs`, `ui/src/components/LogPreviewTabView.test.mjs`, `ui/src/lib/preview-capture.ts`, `ui/src/lib/preview-capture-targets.ts`, `ui/src/lib/preview-capture.test.mjs`, `ui/src/lib/preview-capture-targets.test.mjs`, `ui/src/lib/desktop.ts`, `ui/src/lib/desktop.test.mjs`, `ui/src/components/WebPreviewTabView.capture.test.mjs`, `ui/src/components/AppShell.preview-capture.test.mjs`, `ui/e2e/preview-capture.mjs`, `crates/pi-star-core/src/preview_captures.rs`, `app/src/capture/mod.rs`, `app/src/capture/linux.rs`, `app/src/capture/windows.rs`, `app/src/capture/macos.rs`, `app/src/capture/unsupported.rs`

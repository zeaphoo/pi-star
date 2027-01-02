# The chat: transcript, streaming, composer

How a session is rendered and driven: the message list, the streaming reply, the
history pages above it, the notices under a turn, and the composer that sends.

## The transport is the stream bus, not SSE

- One WebSocket per browser profile (a SharedWorker; a leader tab with Web Locks
  plus BroadcastChannel where a worker is unavailable). Components subscribe to a channel:
  `agent:<sid>`, `terminal:<id>`, `file:<path>`, `auth:<provider>`,
  `sessions:status` — and never see a socket (`lib/stream-bus.ts`). The
  `sessions:status` channel pushes the sidebar's cross-session snapshot when it
  changes. The server polls the session index in the background (sessions can
  be created by other pi tools) and checks its in-memory run state, publishing
  only changes; changed session rows ride as a delta (`updatedSessions` /
  `removedSessionIds`) so a running transcript does not make every tab refetch
  `/api/sessions?details=1`. Browsers use push as the normal path, fall back
  to `GET /api/agent/running` only while the stream bus is unavailable or
  reconnecting, and reload the catalog only for a version jump without a
  matching delta.
- A running tool's output rides the agent channel as a change when the page
  asks (`subscribeBus(…, { outputDeltas: true })`; the server's `SubEntry`
  keeps a per-subscriber `ToolOutputEncoder` and the page's
  `ToolOutputDecoder` restores the whole `partialResult.content` before
  `useAgentSession` reads it). The first update for a tool is whole for each
  subscriber and ring replay stores full events; a second tab on the same
  relay stream resubscribes so its decoder also starts from a whole update. The
  server strips `details.truncation.content` (when the text carries the kept
  kind) and an edit's repeated `diff` from browser copies, while sessions files,
  the model and exports keep them (`tool_result_display.rs`).
- A session stream for an id deleted in this server process answers one
  `session_ended` event instead of reopening or 404-looping (`EndedAgentSource`
  in `stream/sources.rs`); the page closes its connection for that session and
  the shell leaves it for a fresh composer, carrying the draft.
- The agent channel carries a `seq`; the bus remembers the last one so a
  re-subscription resumes rather than repeats. Commands go back over the same
  connection (`sendCommand`), which is why an agent command and its answer cannot
  be split by a lost stream. A command whose wire frame exceeds the server's
  20 MiB frame limit is sent as an HTTP POST instead, without closing the bus, so
  the session's event subscription and later commands stay on the WebSocket. A
  settled turn's checkpoint metadata also arrives
  on this channel as a `turn_checkpoint` event, and the same `turnCheckpoints`
  list is part of every session read (see [checkpoints.md](checkpoints.md)).
- Agent commands generally have a 15 s client deadline, but a `prompt` has none:
  the server may create the session, start its backend or initialize turn
  checkpoints before it acknowledges the prompt, and timing out that wait left an
  optimistic bubble with no reply and restored its text in the composer on reload.
  A dropped bus connection rejects any requests still waiting without a deadline.
  Agent commands run off the WebSocket read loop, so a long manual compaction
  does not block event delivery, a prompt to park, or Stop compaction.
- A hidden page releases its terminal and file channels after a 30-second grace
  through the stream bus (the agent and `sessions:status` channels stay, so a run
  is never cut by a backgrounded tab and the sidebar keeps its cross-session
  state). A tab joining an
  existing `sessions:status` relay entry re-subscribes for a fresh snapshot
  instead of waiting for the next change, and the server installs a fresh
  snapshot on every sessions-channel attach so a cursor can never skip a status
  transition.

## Transcript and history

- The session transcript state is one reducer in `lib/session-state.ts`: the
  message window and its entry ids, the early copy of a running tool result, the
  held `!` command card, the run phase and the compaction banner all live in the
  same state. A canonical tool result replaces its early copy and supersedes a
  replayed result for the same call; a context read replaces or prepends messages
  and entry ids in one action; settling a run clears its phase and early tool
  copies together. Streaming chunks remain in `streaming-message.ts` so a token
  update does not re-render the whole chat.
- Process details have three fold states: `collapsed` (one summary line),
  `expanded` (every step) and `peek` (the newest steps under a height budget).
  The header chevron is a two-state disclosure (collapsed against the open
  family) and reopening returns to the last open form, so collapsing from peek
  and reopening stays in peek. Its summary line carries the step currently
  running while the turn is live, first and in the accent colour with a spinner,
  so a collapsed run still says what is happening. There is no separate phase
  row above the composer: it duplicated that header and toggled with streaming
  content, shifting the composer every time a step started or stopped. The whole group sits in a faint bordered
  container so its header, steps and footer read as one block. The peek control
  sits as a quiet pill (it strengthens on hover/focus) in the header and a
  centred pill footer under the steps and toggles `peek`
  (`PROCESS_PEEK_MAX_HEIGHT`, `min(35vh, 280px)`) against `expanded`; turns with
  three or fewer message steps omit both pills (and a stored peek renders as
  expanded), since the whole run already fits. Peek is an
  inner scroll that follows new steps while the reader is at
  its tail (scrolling up pauses the pin), so clipped steps stay reachable and
  focusable rather than hidden from the keyboard. The live turn's process steps
  (thinking, tool calls and any text before them) render in the same fold group
  the settled turn uses, expanded by default, while its still-streaming answer
  renders outside the border below the group — the answer is not a process
  detail and streams in its final place from the first token. The live tail also
  splits a persisted final assistant entry into its process copy and answer, and
  gives the answer one transcript-row key (`answer-<turn key>`) and one
  `AnswerView` from the first token through `message_end` and `agent_settled`, so
  the answer never moves into the process box or remounts when the run ends. The bordered group
  exists from the waiting state onward: before its first step its header shows
  the live phase (waiting for the model, responding, compaction, queued
  messages) with a spinner and a ticking elapsed time, and its body appears once
  there are process steps or a streaming process block. A direct answer with no
  process steps needs no empty box above it. Waiting feedback is never a
  separate row that a newly appearing border wraps later, and the composer never
  shifts. The group stays mounted when the answer lands instead of collapsing
  the steps the reader just watched. Completed
  turns loaded later still start collapsed, and only an explicit choice is
  remembered (`lib/process-fold.ts`). The canonical key is the session-scoped user
  entry id, or the server context's `leadingTurnAnchorEntryId` when a page starts
  mid-turn and its anchor is not loaded yet, so prepending older pages of the same
  turn keeps both the fold state and the process group's React key stable
  (`turnGroupEntryId()`): a live turn starts on a temporary key and migrates its
  choice as soon as the entry id arrives, and legacy unscoped keys are adopted on
  first mount.
  Choices are persisted in `localStorage` (`pi-star:process-fold:v1`) as the most
  recent 2000 turns, so a page reload restores the folds this browser has seen;
  storage read or write failures fall back to the in-memory store. Toggling
  a fold adjusts `scrollTop` so the header stays put (collapsing never anchors
  the final answer below, which would push the clicked header down on short
  turns whose answer is in view); collapsing from expanded to peek anchors the
  pill the reader clicked, so a footer click at the bottom of a long turn keeps
  the shrunken box in place, while expanding keeps the header fixed
  (`resolveFoldAnchorScroll()` in `lib/chat-lazy-load.ts`). Only a live turn
  the reader is actively following keeps the bottom anchored (`live` plus
  `isScrollAtTail`); once it settles—or when the reader has scrolled away—it
  uses the same header/clicked anchor as every completed turn. A turn's
  changed-file chips render only under its final answer, never inside the
  process blocks split out of the same assistant entry; a turn with no final
  answer renders them under its process group instead, so artifacts never
  depend on an answer existing. A finalized message's process copy drops
  `stopReason` and `errorMessage` whenever an answer copy exists, so an error
  or truncation notice is said once, under the answer, not again in the steps.
- The chat renders the last `visibleCount` rows and pages older ones in with a
  sentinel above them (`lib/chat-lazy-load.ts`, `ChatWindow.tsx`). The cursor is
  held until another one renders, so a page is never requested twice; a failed or
  cursor-changed page can be asked for again.
- Older pages keep the reader's position: growth and scroll restoration run in
  layout effects, before paint. A prepend inside an existing process group (the
  leading partial turn) changes the loaded head entry even though the first
  top-level row stays the same, so the restore waits only when the new head is
  not rendered yet (`waitForHistoryPrepend()` in `lib/chat-lazy-load.ts`).
  Transcript history paging is turn-based everywhere — initial session load,
  branch switch, saved-position restore, scroll-up sentinel, outline control,
  search fallback and the subagent viewer all request `turns=5` complete turns,
  ending on turn anchors rather than a message-count slice. A search hit far
  above the loaded window asks `/context` with `through=<entry>`: the server
  walks from the cursor through the hit without the normal window cap, then
  continues the requested turns above it; a hit on another branch returns
  `context: null` (`branch_holds()` in `session.rs`).
- A detached reader's place survives the live-to-settled rewrite as well: while
  the reader is away from the tail `ChatWindow` records the visible transcript
  row (by `data-answer-turn` or `data-entry-id`) and its visible markdown block
  plus viewport offset on scroll, and restores that block in a layout effect
  after a settle, history or session-read layout change (never while following
  the tail, and never while a history prepend/restore owns the anchor).
- Asynchronous growth of the transcript — an image finishing its decode, a
  lazily loaded preview, a diagram or a highlighted fence — re-pins a reader
  who is following the tail (`ResizeObserver` on the transcript rows in
  `ChatWindow.tsx`, `shouldFollowContentResize` in
  `lib/chat-lazy-load.ts`). Growth that follows a click or key press inside the
  transcript, a history prepend, restore or search is suppressed, so fold and
  header anchors keep winning; a reader who scrolled away is never pulled
  down. The same observer watches the scroll container: when its viewport
  shrinks — the composer grows taller as a draft wraps or banners join it, or
  the window gets shorter — a reader following the tail is pinned to the new
  bottom instead of leaving the last lines clipped
  (`shouldFollowViewportShrink()`); viewport growth needs no adjustment, and
  suppressed layouts or a reader who scrolled away stay put.
- A transcript shorter than its scroll viewport packs against the composer
  (the inner column is a flex column with `min-height: 100%` and
  `justify-content: flex-end`), so a new session, a short conversation, or a
  turn whose process group was folded/peeked no longer leaves a large blank gap
  above the composer. Once rows exceed the viewport the column grows normally
  and scrolls from the top.
- The minimap numbers turns from the branch's first, not the loaded page's; a
  loaded turn keeps its number as older pages land. A compaction anchor shows
  the localized "Conversation compacted" label, not the summary's Markdown. Its
  earlier-turns control requests the next older page directly and keeps the
  transcript's current scroll anchor rather than scrolling the chat to the top.
  Both that control and the top scroll sentinel page history by complete turns
  (`turns=5`, ending on turn anchors rather than a message-count slice).
  The outline's heading buttons carry each heading's index among all rendered
  `h1`–`h3` elements, including headings in quotes, lists and raw HTML, while
  footnote definitions stay at the end (`renderedHeadingIndexes()`), so a jump
  lands on the heading clicked.
- The history rail navigates by click and drag and never floats a panel on
  hover. Its turn outline opens from the rail's top toggle, replaces the rail
  inline as a real flex column (so opening it shrinks the chat instead of
  covering it), is remembered per browser (`lib/minimap-outline.ts`), and stays
  open until its close button or Esc; it keeps the active turn in view.
- The scroll position is saved per session and restored when it is opened again
  (`lib/chat-scroll-position.ts`). Loading history does not move the reader.
- pi's entry labels (`lib/entry-labels.ts`, `EntryLabel.tsx`) come from the
  session read as `labels` (newest label entry wins; empty clears; labels on any
  branch count). `labelsByMessage()` puts a tool result's label on the assistant
  call card; `ChatWindow` draws labels above each message (and above a process
  group for its steps), `ChatMinimap` marks labelled turns on the rail and lists
  labels under the prompt in the outline, and `BranchNavigator` shows the labels
  of every entry a compressed row stands for. The view cache stores `labels`.
- Blank `/context` probe prompts (`isBlankUserMessage()`) paired with an empty
  `stop` reply are left out of transcript pages, turn counts and minimap rows
  (`blank_exchanges()` in Rust and `getBlankExchanges()` in the UI); a blank
  prompt with a real answer stays as its turn's hidden opener. Live blank user
  `message_end` events are ignored, and hidden messages do not consume a
  transcript/minimap ref.
- A run that ends on an error (`failed: true` on `agent_settled`/`prompt_done`,
  set by the engines from the final assistant `stopReason === "error"`) notifies
  "Task stopped with an error." through the same switches; the notification
  title uses the sidebar's session title (`sessionNotificationTitle()`), with
  the generic title only when neither a name nor a first message exists.
- Recall (`clear_queue`) and Stop (`abort`) return queued steers/follow-ups'
  images with their texts; QuickPI clears its lane queue before abort, and RPC
  mirrors pi's native queued prompt images until `queue_update` or a clear.
- A tool call still executing while the message streams is drawn as running: a
  spinner, a neutral card (not the finished green) and, for `Agent` and
  `get_subagent_result`, a "Waiting for sub-agent…" label. A card whose result
  names a child also carries that child's state (Running, Completed, Failed) as
  a filled pill, with the same colour down the card's left edge, read from the
  family's live catalog (`subagentStatuses`, AppShell →
  ChatWindow → MessageView) with the result's recorded status as the fallback —
  a background `Agent` card moves from Running to Completed when the child does.
  Its label is the run's description, and it has a named "View session" button
  (the completion report's own button is named the same); both open the
  transcript in `SubagentDialog`. A foreground `Agent` call and a waiting
  `get_subagent_result` share one card title ("Waiting for sub-agent to
  complete", raw tool name in the title tooltip), so a timed-out wait cannot
  read as a failed launch. The default wait budget is two hours. A foreground `Agent` call has no result (and
  so no `details.sessionId`) until the child finishes: while it runs,
  `subagentChildren` from the family catalog lets the card link to the active
  child by its description/profile (or a `resume` / `get_subagent_result` id),
  show that child's own status pill instead of "Waiting for sub-agent…", and
  open its transcript before the result arrives. The Agent tool also emits a live
  tool update as soon as the child starts, carrying its session details: the
  card then reads that child's running state and opens its transcript without
  waiting for the catalog poll, and "Waiting for sub-agent…" stays only for the
  moment before any child is known (where there is no transcript to open yet).
  The session's running-tool phase (`runningToolCallIds`, ChatWindow →
  MessageView) says whether the call itself is still executing, because a live
  update can give a running call an early result before the call ends.
- A returned call is settled even while the child it names keeps running: its
  card leaves the pending style, and the pill attributes the live state to the
  child ("Sub-agent: Running") instead of repeating the call's own "Running".
  A `wait: true` call or foreground `Agent` whose recorded result is still an
  active status ran out its wait budget: the card keeps a warning "Wait timed
  out" pill and timeout tone even after the child later completes, so three
  repeated waits on one child no longer look like three running sub-agents. A
  foreground `Agent` result with an active status but `runInBackground: true`
  is a background launch, not a timeout.
- A settled tool call with no result — or with a result marked
  `piStarInterrupted` by recovery — is an interrupted call, not a finished one:
  the card renders as an error with an "Interrupted" pill and the assistant
  message shows a role="alert" notice. On shutdown the server asks running
  `pi --mode rpc` children to abort and waits briefly for their error tool
  results and `agent_settled` before killing them; if a process died anyway,
  the first session/context read repairs the trailing batch on the active
  branch by appending one synthetic error `toolResult` per unanswered call
  (`piStarInterrupted: true`, parent chained to the leaf, see
  `session::repair_interrupted_tool_calls`). An older dangling batch followed
  by a later turn is left on disk — appending its results at the leaf would
  place them after later turns — and the chat still flags it as interrupted.
- A thinking block folds and unfolds from a click anywhere on the card, not only
  from its bulb (`ThinkingBlock` in `MessageView.tsx`). A collapsed card always
  opens, even when a selection elsewhere on the page remains or the click is a
  double-click; only collapsing guards against a drag selecting text inside the
  block (a selection outside it does not block) and waits 300ms so a
  double-click selects a word without the text disappearing first
  (`thinking-block-click.ts`).
- A user message can carry the image notes pi appends after its text for the
  model (a resized image's coordinate mapping, or a conversion). The transcript
  strips those trailing notes, and the editor and copy actions strip them too,
  so the reader sees the image and their own words; an omitted image keeps its
  note, since nothing else says why the picture is missing (`lib/image-notes.ts`).
- History reads with `deferMedia=1` defer user and tool-result images to the
  private `/api/sessions/{id}/entries/{entry}/user-image|tool-result-image`
  routes (`build_context` in `crates/pi-star-core/src/session.rs`); the
  transcript loads them lazily, and `userMessageKey()` matches the inline and
  deferred forms by type + decoded size (`uploadBytes`, `lib/prompt-recovery.ts`).
  Editing from history fetches the deferred originals back first
  (`lib/history-images.ts`), so the composer still resends real attachments
  instead of URL placeholders.
- A thinking block's duration and a tool card's time carry, as their title, when
  that step started (`lib/step-start.ts`): a thinking block uses the response's
  request timestamp; a tool call uses its result's timestamp minus `durationMs`,
  with parallel batches sharing their earliest start (`toolCallStartTimes()`).
  QuickPI records `durationMs` on each persisted tool result and on its
  `tool_execution_end` wire event; the RPC engine gets it from pi.

## Streaming

- A reply streams through `lib/streaming-message.ts`, and one socket per browser profile
is checked by `lib/stream-outlets.test.mjs`; the
  view keeps a stable token rate rather than recomputing on every chunk. The
  live token count and speed badge render once: on the answer copy when its
  blocks exist, otherwise on the process copy.
- Live user entries and tool results come from `message-keys.ts` /
  `message-display.ts`, so a message's React identity never changes mid-run.
- The streaming state lives in the mount, so switching sessions ends it
  (`<ChatWindow key={sessionKey}>`). `lib/streaming-cache.ts` keeps the answer a
  session was still writing, and the next mount starts from that text: the deltas
  that follow append to it. Without it the mount began empty, every delta it
  could not attach to a message was dropped, and the answer landed whole when the
  run finished.
- A QuickPI prompt command answers only after its user message is persisted, and
  the harness announces the persisted prompt on the stream like any other user
  message. A start-up failure therefore returns `prompt_rejected` so the composer
  restores the text, and a new-session remount cannot lose a prompt while the run
  is still starting.
- A turn's process fold is remembered the same way (`lib/process-fold.ts`),
  keyed by the session-scoped user entry id (temporary live keys migrate when the
  entry id arrives): a choice the reader made stays (`collapsed`, `peek` or
  `expanded`) after the switch, a live-to-persisted rename, and a page reload
  (`localStorage`, up to 2000 recent turns), and a turn that gains its answer
  keeps its mounted fold instead of returning to the default.
- `ChatWindow` keeps a phase label (`chat-phase-label.ts`) and a retry banner
  (`retry-banner`, `send-recovery`) for a run that failed or was cut.

## Notices and compaction

- The transcript's notices are computed from the session entries
  (`lib/transcript-notices.ts`, `TranscriptNotices.tsx`): cache misses, cache
  warming, compaction costs, dropped reasoning. The warning colour is the theme's
  `--warning`, not a literal amber.
- Manual compaction is a blocking POST; `isCompacting` follows its own completion,
  not a stream timeout. Its history refresh omits the loading screen so the
  composer stays mounted, with its draft and focus intact, rather than remounting
  and restoring what was just sent. A reply cut at the output limit carries its
  own Compact context button.
- A prompt sent while compaction runs is parked server-side instead of being
  shown as a sent message and then bounced back when pi refuses it. While
  compaction is known, a prompt skips the optimistic transcript bubble and its
  queue row appears before the acknowledgement (steer/follow-up during
  auto-compaction do the same); optimistic rows reconcile with the server's
  queue snapshots, including duplicate text, and give way to the normal
  optimistic send if compaction ends before the request arrives. The prompt is
  flushed FIFO at `compaction_end` (a plain prompt as a steer so it starts or
  joins a run); a refusal from another compaction puts it back in the queue.
  Recall and Stop take parked prompts back with their images, and compaction
  status/result come from both backends' events rather than only the requesting
  page.
- Auto-compaction is a setting; when on, the composer shows the threshold and the
  context gauge warns past 90%. Manual and automatic compaction both re-read
  context usage when they finish, so the gauge reflects the compacted context
  (or the unknown state until a post-compaction reply reports tokens) instead of
  keeping the pre-compaction percentage.

## The composer

- The field grows to 30% of the viewport at most (`ChatInput`), and its draft is
  per session; a fresh composer carries the model and reasoning picks from the
  bar above it once. When no model is available, the onboarding prompt's single
  **Configure model** button opens Settings › Models directly in the add-service
  view (recommended when available, otherwise local); the prompt itself makes no
  auth-provider request.
- The composer card's neutral border is reserved for focus and never changes for
  a run: `data-state` (`streaming` / `compacting`) draws a faint warning surface
  wash, while `bash` uses a subtle tool-surface wash. Focusing the textarea adds
  the accent border and inner focus ring on top without replacing the busy cue,
  and a compact composer hides the busy cue.
- `/` commands, `@` file index (with server search when the index is truncated),
  `#` session references, paste/drop images and files, and Enter-to-send are
  decided in the input's own handlers; a menu's highlighted item is kept while the
  list changes under it.
- File drags are recognized from `dataTransfer.types` (`Files`, or WebKitGTK's
  URI-list/document types) as well as item entries, because WebKit can hide items
  while an OS file is still hovering. WebKitGTK drags that arrive only as
  `file://` URIs are resolved through loopback-only local-file routes into the
  same `File`/folder objects before the shared upload path; the desktop shell
  disables Tauri's native drag-drop handler so HTML5 drops reach the page, and a
  window-level guard keeps a stray file drop from navigating the webview away.
- `ChatInputHandle.addImages(files)` returns `AddImagesResult`
  (`{ accepted, reason }`, where `reason` is `limit`, `invalid`, `unavailable` or
  `null`). The desktop preview-capture result bar's Insert in chat action goes
  through `AppShell.attachImagesToChat`, which appends the captured PNG to the
  current session draft; if the main view is not Chat it switches back to Chat
  and focuses the composer, but never sends the message. Insertion obeys the
  existing 10-image / 10 MiB attachment limits and reports `limit`, `invalid`
  or `unavailable` feedback instead of silently dropping the image.
- Tool presets (read-only / chat only / default / full / custom) and the reasoning
  level are session settings; changing them applies at the next request. The
  engine (native PI over Node, or QuickPI in Rust) belongs to the session and
  is fixed for its live run: steer/follow-up messages, queued prompts, a bash
  command and compaction all keep the current engine, and the selector is
  locked until the session is completely idle. An idle pick switches at once
  (dropping the idle wrapper) and applies to the next message; a fresh composer
  picks locally and creates its session with that engine. Old state reads do
  not overwrite a newer switch.
- The reasoning menu's "auto" means "no pin: use pi's default when the session
  starts", so it is offered only in a fresh composer (`offeredThinkingLevels`).
  A started session's file records a concrete level and its menu lists exactly
  that, every shown pick applying; a session already created behind the composer
  still gets the default when auto is picked (#1986).
- Quoting a selection inserts only the quoted text as a blockquote; the branch
  origin is a separate action ("Fork from here"), and the quote caret is placed
  after the quote, not inside it.

## Rendering Markdown and tool output

- `MarkdownBody` renders `mermaid` fences as diagrams (preview by default) and
  `svg` fences as images; every other fence is `CodeBlock` with the same
  highlighter, and a finished chat answer keeps the same top-level block split
  as its streamed form (only whole-document text — heading slugs, line-preserving
  user/custom messages — goes back to one parse). Renderer identities stay
  stable across the streaming flag, which travels through context, and a
  single-fence block keeps its direct fence path after settling, so the end of a
  stream does not unmount the answer's markdown or re-create its code/diff views.
- A complete `diff` or `patch` fence that `parseUnifiedPatch()` accepts renders as
  the same two-column/one-column `SplitPatchView` an edit card uses, inside the
  code block's `PreviewFrame` so its language label and Copy button stay; a patch
  parser rejection or an unfinished streaming fence stays a code block. A reply's
  one-file patch names its `---` / `+++` paths above the columns (`noToolHeader`),
  with git's side-specific `a/` / `b/` prefix dropped and `/dev/null` shown as
  New file / Deleted file. Patch parsing also accepts blank context lines written
  without a leading space, keeps an empty patch ending line out of the last hunk,
  and gives a patch without `@@` headers no made-up line numbers.
- Markdown images at Windows drive paths (`D:/…`) are rewritten to `file:///D:/…`
  before sanitizing, allowed as `file:` image sources, and served through the file
  API like relative paths. `normalizeDisplayMath()` treats a triple-backtick code
  span and a fence opening on a list marker's line as fences, and stays linear on
  a line of spaced list markers.
- ANSI text (extension widgets, tool output) goes through `AnsiText`: `ansi_up`
  with class-based 16-colour output, HTML escaped, OSC 8 links opened in a new tab,
  and the TUI's cursor marker (`ESC_pi:c BEL`) stripped before rendering.
- Bash output that was truncated offers a full-output view rather than re-running
  the command; a huge message renders as click-to-reveal plain text
  (`SafeMarkdownBody`, 100k chars).
- Clicking a chat image opens the viewer: the mouse wheel or a trackpad pinch zooms
  around the pointer, double-click toggles fit and 2x, `+`/`-`/`0` and the toolbar
  step or reset the zoom, and dragging, arrow keys or a two-finger pinch pan a
  zoomed image. The fitted size is the 100% baseline, and panning stops at the
  viewport's edges (`components/ImagePreview.tsx`, `lib/image-zoom.ts`).

- The composer's key decision is pure (`sendShortcut`, menus, IME): on a phone
  with no Send key chosen, Enter breaks a line and Ctrl/Cmd+Enter sends; once
  Enter is chosen on that browser it sends there too (`effectiveEnterSendMode`,
  stored `unset` kept apart from an explicit `enter`). A `/` or `#` menu without
  rows still takes Esc but leaves the arrow keys to the caret.
- `@` only opens the file menu and never stays in the inserted text, as in pi
  1.11's TUI: menu picks, file-tree/line mentions, drops and uploads insert plain
  paths through `pathText()` (quoted when they contain whitespace, `./!date` for
  a leading `!`, quoted `/export` at the root to avoid slash-command syntax).
  With no `@` left, the menu keeps following a picked folder and reopens on a
  backspace into a picked file (`nextAtQuery()`, `pickedFileRef`), and the slash
  menu stays closed while `/Users/` continues a folder pick. QuickPI's
  `normalize_tool_path` no longer strips a leading `@`.
- `@` tokens naming a directory (`./`, `../`, `~/`, absolute, Windows) list that
  directory through `/api/file-index/browse` (debounced with `useDebouncedQuery`)
  instead of filtering the project index; names match by the TUI's ladder,
  folders first, capped at 200 with `chat.manyMatches`. `narrowPathListing()`
  keeps the previous listing narrowed while the next is in flight.
- Selected text is quoted with `Q` while the popover offers it (never inside a
  field, never with a modifier) as well as the button; `isQuoteKey()` owns the
  test.
- The transcript keeps the reader's row in place when an older page lands
  (window catch-up and anchored-row scroll restore are layout effects). The
  pending anchor is the visible row and its viewport offset, refreshed as the
  reader scrolls while a page is in flight, so output appended below does not
  move the view. Any upward scroll input detaches live follow immediately, before
  the scroll event or the next streamed frame can pull the reader back down; the
  scroll-to-latest button reattaches before its smooth scroll. A sent prompt
  joins the transcript in normal flow and scrolls the tail into view instead of
  being pinned to the top with a blank spacer below it. The composer and the
  scroll-to-bottom button add `--chat-scrollbar`, measured from the transcript's
  stable scrollbar gutter, so their columns stay aligned.
- Markdown in chat has no front matter: a reply opening with `---` is a rule and
  the text below renders as written (`splitMarkdownMetadata` applies only to
  file previews). Bracket display math also normalizes inside blockquotes.
- KaTeX is not in the first load: it is a dynamic chunk fetched when a rendered
  message first holds a formula (`loadKatex` / `rehypeMath`), with the formula's
  LaTeX shown as plain text until then; Markdown without math never asks for it
  (`useMathPlugins` rerenders the block once the chunk lands). Inline LaTeX
  normalization protects real link destinations, URLs and raw HTML tags in one
  pass, so `\(…\)` on a line with a Markdown link still becomes inline math.
- Display text cut by a budget never splits a surrogate pair: `lib/text-cut.ts`
  (`sliceText`, `shortenText`) is used for titles, previews, toasts, branch
  labels and shortened errors.
- The floating notice shelf (toasts) at the top-right of the transcript: at most
  `MAX_NOTICES` show at once, the oldest leaves first, and each has a `×` that
  dismisses it through `noticeReducer`'s `dismiss` action. A leaving toast's
  removal has its own timer so a pointer moving onto the next card does not
  restart it; a hidden page pauses the countdown (`usePageHidden`), and a click's
  non-keyboard focus does not hold a toast (keyboard focus and a phone tap do).
  The shelf is separate from the composer's inline banners and from transcript
  notices.
- A tool card is neutral (`data-tool-state="pending"`) until its result is
  final; an extension's custom panel Close sends Esc (the key extensions close
  on), not Ctrl+C.

Files: `ui/src/components/ChatWindow.tsx`, `ui/src/components/MessageView.tsx`, `crates/pi-star-core/src/session.rs`, `ui/src/lib/subagent-link.ts`, `ui/src/lib/subagent-extension.ts`, `ui/src/components/ChatInput.tsx`, `ui/src/components/ChatMinimap.tsx`, `ui/src/components/MarkdownBody.tsx`, `ui/src/components/ImagePreview.tsx`, `ui/src/components/MermaidBlock.tsx`, `ui/src/components/SvgBlock.tsx`, `ui/src/components/AnsiText.tsx`, `ui/src/components/TranscriptNotices.tsx`, `ui/src/components/QuoteSelectionPopover.tsx`, `ui/src/components/SafeMarkdownBody.tsx`, `ui/src/components/AppShell.tsx`, `ui/src/hooks/useDragDrop.ts`, `ui/src/lib/local-file-drop.ts`, `app/src/window.rs`, `crates/pi-star/src/routes/local_files.rs`, `ui/src/hooks/useAgentSession.ts`, `ui/src/hooks/useStreamingSelector.ts`, `ui/src/lib/session-state.ts`, `ui/src/lib/stream-bus.ts`, `ui/src/lib/stream-relay.ts`, `ui/src/lib/stream-outlets.test.mjs`, `ui/src/lib/streaming-message.ts`, `ui/src/lib/streaming-cache.ts`, `ui/src/lib/process-fold.ts`, `ui/src/lib/chat-lazy-load.ts`, `ui/src/lib/chat-scroll-position.ts`, `ui/src/lib/transcript-notices.ts`, `ui/src/lib/markdown.ts`, `ui/src/lib/markdown-blocks.ts`, `ui/src/lib/ansi.ts`, `ui/src/lib/quoted-selection.ts`, `ui/src/lib/message-keys.ts`, `ui/src/lib/message-display.ts`, `ui/src/lib/image-notes.ts`, `ui/src/lib/history-images.ts`, `ui/src/lib/image-zoom.ts`, `ui/src/lib/tool-presets.ts`, `ui/src/lib/thinking-levels.ts`, `ui/src/lib/thinking-block-click.ts`, `ui/src/lib/at-path.ts`, `ui/src/lib/text-cut.ts`, `ui/src/lib/frontmatter.ts`, `ui/src/lib/step-start.ts`, `ui/src/lib/file-fuzzy.ts`, `ui/src/lib/patch.ts`, `ui/src/components/PatchDiffView.tsx`, `ui/src/hooks/useMathPlugins.ts`, `ui/src/lib/markdown-math.test.mjs`, `ui/src/lib/notice-queue.ts`, `ui/src/hooks/useNoticeQueue.ts`, `ui/src/hooks/usePageHidden.ts`, `ui/src/lib/entry-labels.ts`, `ui/src/lib/entry-labels.test.mjs`, `ui/src/components/EntryLabel.tsx`, `ui/src/lib/tool-output-delta.ts`, `ui/src/lib/tool-output-delta.test.mjs`, `ui/src/lib/message-display.ts`, `ui/src/hooks/useAgentSession.ts`, `ui/src/lib/session-view-cache.ts`, `crates/pi-star-core/src/tool_result_display.rs`, `crates/pi-star/src/stream/tool_output_delta.rs`, `ui/src/lib/image-attachments.ts`, `ui/src/lib/image-attachments.test.mjs`, `ui/src/components/ChatInput.test.mjs`, `ui/src/components/WebPreviewTabView.tsx`, `ui/src/components/WebPreviewTabView.capture.test.mjs`, `ui/src/components/PreviewWorkspace.tsx`, `ui/src/components/RightDock.tsx`, `ui/src/components/DockNodeView.tsx`, `ui/src/components/AppShell.preview-capture.test.mjs`, `ui/src/lib/preview-capture.ts`, `ui/src/lib/preview-capture-targets.ts`

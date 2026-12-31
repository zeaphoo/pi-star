# CI and browser regression tests

Adapted from @Nuctori's CI/E2E proposal in #617 and #599. The performance
scanner, reverse reader, sidebar changes, and timing benchmarks are not included.

```sh
cd ui && npm ci && npm run build
cd .. && cargo build
cd ui && npm run test:e2e
npm run test:editor
npm run test:terminal
npm run test:dock
npm run test:bus
```

The runner starts and stops its own `target/{debug,release}/pi-star` on an
available loopback port, serving the built `ui/dist`. Set `PI_STAR_BIN` to use
another binary. All fixtures are created before startup in a temporary agent
directory and removed on completion. No model credentials or existing Pi
sessions are needed. Git is required for the linked-worktree fixture.
Set `PI_STAR_CHROMIUM` when Chromium is not in Playwright's default location.

Coverage:

- A 5,000-message session opens with exactly the last 50 entries, bounded
  detail/context responses, and no browser errors.
- Desktop and mobile scrolling load two consecutive older pages. Each response
  has the expected IDs, no gaps or duplicates, and the messages appear once in
  the chat. A small session checks pagination through the root.
- Branch context follows the selected leaf and excludes the other branch.
- Markdown, code blocks, and real tool-call/tool-result blocks render.
- The in-place editor (`file-editor.mjs`, also runnable alone with
  `npm run test:editor`): CodeMirror typing and Mod-s, theme and language
  switching, plain text above 1 MiB, a textarea fallback when the editor chunk
  fails, and on a touch phone tap focus, wrap, save, and line numbers at 390px
  and 320px.
- Chat width and font size persist, existing drafts resize, and short settings
  panels keep every language option reachable on desktop and mobile.
- Interface/chat and monospace font lists and weights apply live, survive
  refresh, sync between tabs and reset independently without changing width or
  font size. Headings and Markdown emphasis retain their weights.
- The stream bus (`stream-bus.mjs`): one `/api/stream` WebSocket for two tabs and a terminal
  view, every channel multiplexed on it, no per-feature SSE request, and the server reports a
  single connection with per-kind channel and per-page subscriber counts in `/api/agent/debug`.
- A project terminal keeps its shell across sessions and reloads, restarts on
  demand, and swaps its own theme (`terminal.mjs`).
- The right dock (`dock.mjs`): independent Code/Terminal leaves beside the
  chat, a split leaf, a dock terminal on its own PTY (never the main view's),
  the terminal-leaf budget, a reload that reattaches instead of creating, and
  per-project layouts. Below 1024px the toggle is not offered at all.
- Settings › Session context shows the selected session's system prompt and
  tool definitions (the two toolbar panels it replaced are gone).
- Unknown sessions and paths outside the fixture project are rejected.
- Sidebar sessions open in browser tabs (`session-navigation.mjs`, desktop
  Chromium, one context so tabs share storage): a plain click and Enter
  select in place without a page load; Ctrl+click and middle-click open the
  clicked row's session in a new tab while the original keeps its own; the
  row menus do not offer Open in new tab; both tabs keep their session through
  reloads; pinned and archived rows link the same way; nothing creates, copies
  or prompts a session; a missing session's link selects none in a fresh
  profile; a keyboard Fork puts focus on the copy row's link.
- Preview capture in a normal browser (`preview-capture.mjs`): Web preview tabs render no capture button or capture UI and make no temporary capture save requests after tab switches and reload.
- The model picker, with a synthetic catalog: on a phone, a simulated keyboard
  (visual viewport shrink, pan, a late height with no event) keeps the same
  filter focused and the list in the visible viewport. Native phone keyboards
  still need real-device verification.
- With `PI_STAR_EXTENSIONS=1`, a local extension checks dialog keyboard
  navigation, Esc cancellation, collapse/expand draft preservation, countdown
  display, and server-side expiry. It is skipped by default because pi-star
  does not execute pi's Node/TypeScript extensions yet.

Model prompts, live model streaming, and agent execution are outside this suite.
Failures save a screenshot, Playwright trace, and server log under
`test-results/e2e/`; CI uploads that directory. Open a trace with
`npx playwright show-trace test-results/e2e/trace.zip`.

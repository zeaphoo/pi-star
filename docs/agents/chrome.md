# The window's chrome: bars, dividers, colours, themes

How the shell is drawn: the top bar, the sidebar's header, file and tab strips, the
right panel's header, the status colours and the theme palettes. The rule is that
these are one system with a few tokens, not a pile of components each picking a
height and a colour.

## One bar height

- Every bar is `--top-bar-height`: 36px on a desktop, 44px on a phone or touch
  screen (the `(max-width: 640px), (pointer: coarse)` query). A bar never keeps a
  numeric height of its own — not `BAR_HEIGHT = 34`, not `34px`, not `height - 4`.
- **That height includes the bar's 1px separator.** Everything is `box-sizing:
  border-box`; a bar that wraps a `TabBar` owns the height and draws its line with
  `boxShadow: "inset 0 -1px 0 var(--border)"` so the `TabBar` (which is also
  `--top-bar-height` tall) fills it exactly. A wrapper that adds a `border-bottom`
  below a `TabBar` is one pixel taller than the bar beside it; that was the bug in
  `GitWorkspace`'s diff header and `CodeWorkspace`'s toolbar.
- Bars that are styled in CSS (`.git-repo-bar`, `.sidebar-header`, `.dock-header`,
  `.artifacts-header`) take the token too, so the 44px touch height reaches them.

## Lines divide blocks, not neighbours

- A vertical line marks where one block ends and the next begins: the sidebar's
  `border-right`, the dock's `border-left`. Buttons side by side in one bar are
  separated by spacing, hover and the selected state — never by `border-left` /
  `border-right` on the button. That includes the top bar's groups, the sidebar
  header's cells, the right panel's header, and the mobile toolbar.
- A list's count row (`N changed files`) draws no rule: the group heading below it
  does that job.
- The exceptions that stay literal are the panel edges and the terminal's own
  status dots, which are colours of the terminal surface, not of the shell.

## Status is a token

- An error, a warning and a success are `--danger`, `--warning` and `--success`.
  Never a literal red, amber or green in a `color`, `stroke`, `fill` or border.
- The tokens are defined once per palette family: a darker set for the light
  palettes, a lighter one under `html.dark`, and zenburn's own (its grey is
  neither). Each reads at WCAG AA on every theme's background, panel, tool and
  assistant surfaces.
- A filled background behind white text keeps its own colour; the categorical
  palettes (terminal ANSI colours, the favicon badge and the sidebar dots it must
  match, the reasoning-level scale) are not status.
- Diff lines and the `+N`/`−N` counts take the tokens as text and borders; the
  diff's tinted washes are their own colours.

## Themes

- Thirteen appearance palettes: `light`, `mist`, `lilac`, `sand`, `rose`,
  `contrast-light`, `dark`, `pine`, `dusk`, `ember`, `slate`, `contrast-dark`,
  `zenburn`. `html.dark` is set for every dark one, so a dark-set token or rule can
  be written once.
- A code palette (`data-code-theme`) is separate from the appearance palette and
  may replace the code background too; `--code-*` keeps them apart.
- Anything that must look the same on every theme belongs in a token; a literal
  colour in a component is a bug waiting for the next theme.

## Bar menus: one stack, one shell

- Every panel that opens from the chat's top bar is a *bar menu* — the session
  (`SessionMenu`), its stats, Agents, the branch tree and Debug. `components/BarMenu.tsx`
  owns them: `useBarMenuStore()` holds the one that is open, `BarMenu` draws the
  frame, the header and the dismissal, and `lib/bar-menu.ts` turns a spec into a box.
- **At most one is open.** A press on another bar button replaces the panel
  instead of stacking a second one over it; that is also why the session panel can
  no longer end up under another.
- **One way out, everywhere.** Esc closes it, a press outside it closes it (a press
  on a bar trigger is left to that trigger's own toggle), and closing gives the
  focus back to the button that opened it. A scroll under a menu does not close it.
- **Two widths, chosen by the content, never by the button.** `anchored` keeps
  the panel's own width and its button's left (session 720, Agents and branches
  420, clamped to the window); `sheet` covers the bar's width (the session's stats
  and Debug, which are tables). Both hang from the bar's own lower edge — no gap,
  and the bar's lower border is the only line between them.
- **One header, everywhere**: the panel's name on the left, a close button on the
  right, in the same 12px/650 type at the same 14px left edge. A panel draws its
  own toolbar *below* that header (Debug's verdict and Copy JSON) rather than
  replacing it, so no panel is left without a way to close it. The lower edge is
  square: a rounded one under a full-width bar reads as a card stuck to it.
- **No carets.** Every bar button opens a panel, and `aria-expanded` shows it with
  the accent line and the selected wash; a chevron on two of them said the same
  thing twice and made those two look like a different kind of control. The
  title is the only trigger without an icon — it is a value, and its text is its
  label.
- **No panel draws a frame of its own.** The shell's border is the only one: a
  content component that still carries borders, a shadow or rounded corners from
  the days it filled the bar's old layer would show a second, rounded edge beside
  the shell's square one. The one thing the shell adds for every panel is a 120ms
  rise (off under `prefers-reduced-motion`).
- **No panel draws a frame of its own.** The shell's border is the only one: a
  content component that still carries borders, a shadow or rounded corners from
  the days it filled the bar's old layer would show a second, rounded edge beside
  the shell's square one. The only thing every panel does of its own is the 120ms
  rise the shell animates (off under `prefers-reduced-motion`).
- **A layer takes a token, not a number**: `--z-bar-menu`, `--z-context-menu`,
  `--z-modal`. List and context menus (`SidebarMenu`: the project picker, a session
  row's menu, the Git repo picker) sit above the bar's menus; they are command
  lists rather than panels, and they close on the same Esc/outside rules.
- **Panes are not menus.** The sidebar, the right dock and the artifacts pane change
  the layout, are resizable and remembered, and are not dismissed by a press in the
  chat; in a narrow window they become overlays with a backdrop and Esc. Opening one
  closes any open bar menu; a menu closes on a press outside it, which includes a
  pane.
- **Touch Back closes the topmost layer first.** On a coarse pointer, a touch
  browser's system Back is taken by `hooks/useBackToClose.ts` (a CloseWatcher, so
  the history is left alone): the newest open layer — a mobile drawer or artifacts
  overlay, a bar menu or sheet, a dialog, the directory picker, a Models step,
  Quick Open, the command palette, help or Find — closes before the page leaves.
  Settings keeps its history levels: Back goes up one level while it has entries of
  its own, then up to the sections or closes the panel. Desktop Escape keeps its own
  handlers, and a browser without CloseWatcher keeps its own Back.
- **A portrait phone opens the sidebar with a right swipe in the transcript.**
  `hooks/useSessionSwipe.ts` watches a one-finger right swipe that starts inside
  the chat transcript (marked `data-chat-scroll` on `ChatWindow`), keeping clear
  of the 32px screen edges, code and tables, sideways-scrolling boxes, controls,
  a text selection, zoom, an open keyboard/dialog/menu and anything that is not
  the chat view; it never calls `preventDefault()` and opens the drawer on
  release.
- The triggers share one pressed look: `aria-expanded` (not `aria-pressed`, which
  would read as a toggle) drives the selected wash and the accent line across the
  bar, so a trigger never repeats its open state in a style of its own.

## One icon size

- Every action and tab in the chat's top bar draws at `TOOLBAR_ICON_SIZE`
  (14px on a desktop, 16px on touch) in a 24-unit viewBox with a 2-unit stroke.
  The sidebar and dock toggles are the bar's own handles and stay at 16px, so
  they still read as the edges of the window.
- The cache and context figures use the same 24-unit marks (`SessionVitalIcons`),
  not the old 10-unit hand-drawn ones that sat visually smaller and thinner than
  the tabs beside them. A stats icon is an action icon, not an ornament.
- Each figure's mark says what it measures: a gauge for the context window in
  use, and a database for the share the provider served from its cache. The cache
  figure used to wear a rotate arrow, which reads as "refresh" next to a number
  that is reuse — a mark beside a figure is read before the figure is.

## A narrow bar gives up text in order

- The chat top bar keeps the centre view switch's labels as long as it can. When
  room runs out, the left group's action labels — title, context, Agents and the
  branch switcher — collapse to their icons first; only then does the switch
  itself go compact. A label carries `data-main-toolbar-label`; that marker is
  what the measurement and the collapsing CSS select, so the Agents count badge
  (also a span in that button) stays visible. The earlier behaviour let the
  switch compact while the action labels stayed, which is the wrong way round.
- The decision is `toolbarLayout()` on the bar's own measured widths, not a
  viewport media query: an open dock or artifacts pane leaves the chat column
  narrow inside a wide window. The width of the collapsed labels is remembered,
  so the same numbers decide the layout before and after the collapse and the
  labels cannot flicker back and forth.
- A collapsed action is a `--top-bar-height` square, the same as the toolbar's
  other icon buttons; side by side they are flush, with no extra gap.
- The left group holds one *action* fewer than it looks: the session's identity is
  a dropdown (`SessionMenu`), not a button that does something. Everything that
  changes the name — typing one, generating one, undoing one — and the context the
  agent is sent live inside its panel, so a press on the bar never spends a
  request or rewrites the session.
- The title's slot is a constant width (`TITLE_SLOT_WIDTH`), never the text's:
  a rename must not reflow the bar, or the label-collapse thresholds above move
  under the reader. A long name ends in an ellipsis, with the whole of it in the
  tooltip and in the panel's field. The label span carries no inline `display`,
  so the tight rule above can still hide it.
- It has no icon of its own: the title is a value with a caret, the last segment
  of `project › title`. Collapsed, a tag stands in for it (`.session-menu-tag`),
  since a lone caret says nothing about what it opens.

Files: `ui/src/app/globals.css`, `ui/src/app/sidebar.css`, `ui/src/app/sidebar-menu.css`, `ui/src/app/settings.css`, `ui/src/app/trace.css`, `ui/src/components/AppShell.tsx`, `ui/src/hooks/useSessionSwipe.ts`, `ui/src/components/MainViewTabs.tsx`, `ui/src/components/ProjectContextBar.tsx`, `ui/src/components/SessionVitalIcons.tsx`, `ui/src/components/SessionMenu.tsx`, `ui/src/components/CodeWorkspace.tsx`, `ui/src/components/GitWorkspace.tsx`, `ui/src/components/TerminalWorkspace.tsx`, `ui/src/components/RightDock.tsx`, `ui/src/components/SessionSidebar.tsx`, `ui/src/components/TabBar.tsx`, `ui/src/lib/toolbar-layout.ts`, `ui/src/components/BarMenu.tsx`, `ui/src/lib/bar-menu.ts`, `ui/src/hooks/useBackToClose.ts`, `ui/src/hooks/useBackToClose.test.mjs`, `ui/src/components/SessionMenu.tsx`, `ui/src/components/BranchNavigator.tsx`, `ui/src/app/chrome-rules.test.mjs`, `ui/src/app/status-color-contrast.test.mjs`

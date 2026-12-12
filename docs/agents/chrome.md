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

Files: `ui/src/app/globals.css`, `ui/src/app/sidebar.css`, `ui/src/app/sidebar-menu.css`, `ui/src/app/settings.css`, `ui/src/app/trace.css`, `ui/src/components/AppShell.tsx`, `ui/src/components/CodeWorkspace.tsx`, `ui/src/components/GitWorkspace.tsx`, `ui/src/components/TerminalWorkspace.tsx`, `ui/src/components/RightDock.tsx`, `ui/src/components/SessionSidebar.tsx`, `ui/src/components/TabBar.tsx`, `ui/src/lib/toolbar-layout.ts`, `ui/src/app/chrome-rules.test.mjs`, `ui/src/app/status-color-contrast.test.mjs`

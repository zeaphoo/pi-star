# Keyboard shortcuts: one registry, one dispatcher

All application shortcuts come from one command registry, one platform preset table and one
pure resolver. Menus, tooltips, the command palette, shortcut help, Settings › Shortcuts and
the user docs derive from that metadata; do not add a second key table in a component.

## Layers

- `ui/src/lib/shortcuts/` is pure (no React/DOM): `types.ts`, `keycap.ts` (chord parsing,
  platform keycaps, aria), `match.ts` (Mod mapping, layout `event.key`, dead-key fallback on
  macOS, AltGr rejection, IME), `registry.ts` (command ids, labels, search keywords, scope,
  terminal policy), `defaults.ts` (desktop/web presets, hidden aliases, native-lock rule),
  `resolver.ts` (priority context and skip reasons), `overrides.ts` (sanitize, conflict,
  persistence) and `search.ts`.
- `ui/src/hooks/shortcuts-context.tsx` and `ShortcutProvider.tsx` own the single window
  keydown listener, handler registration, overrides state, the native command bridge
  (`pi-star:command`) and the palette/help overlays. Components register via
  `useShortcutCommand(id, handler, enabled)`; local editor/chat chords use `api.matches`.
- `ui/src/components/CommandPalette.tsx`, `ShortcutHelp.tsx`, `ShortcutsSettings.tsx`,
  `QuickOpen.tsx` and `FindBar.tsx` are the discoverability surfaces. `MainViewTabs`,
  `PopupMenu`, `TerminalWorkspace`, `PreviewWorkspace`, `CodeWorkspace` and `GitWorkspace`
  implement roving tab index or tab/context commands.

## Boundaries

- Priority is modal/menu > focused component (input/editor/terminal) > workspace > global.
  Nearer handlers mark `defaultPrevented`, and the window bubble listener ignores those.
- Terminal focus passes keys to the PTY unless the command's `terminalPolicy` is `allow`
  (command palette, F6, view switches, tab navigation/reopen) or `mod-only` (macOS Command
  works, Windows/Linux Ctrl passes through). `Ctrl+F4` closes a tab on Windows/Linux.
- Inputs block single-key chords; editors also block `Mod+/`; help is `Mod+/` (not `?`).
- Native macOS menu accelerators are owned by the menu (single owner): `buildDispatchBindings`
  excludes native-owned commands on macOS desktop, and the menu dispatches only an allow-listed
  command id through `window.dispatchEvent(new CustomEvent("pi-star:command", …))`. The main
  window still has no Tauri IPC/ACL. Windows/Linux keep the custom toolbar and the page owns
  all shortcuts.
- `Mod+W` with no closable tab is a no-op and never closes the window. `Mod+T` is unbound in
  Chat. `Mod+F` is a no-op in Chat and passes through in the terminal. Zoom/fullscreen/minimize
  stay with the shell/native menu. Browser mode keeps only web-safe bindings (`Ctrl+Alt+N`,
  `Esc`, existing editor/composer keys).

## Pitfalls

- macOS Edit menu roles and xterm selection copy/paste need real-device verification: an
  NSMenu accelerator can consume `Cmd+C/V` before the webview. Keep this check in mind when
  changing the Edit menu or terminal clipboard handling.
- Keep `docs/keyboard-shortcuts.md`, `docs/keyboard-shortcuts.zh-CN.md` and the change's
  `shortcuts-reference.md` in sync with `defaults.ts`; `ui/src/lib/shortcuts/docs.test.mjs`
  fails when a default desktop keycap is missing from them.
- Shared pi-web fixes (`lib/composer-keys.ts`, menu shortcut activation, IME) should stay in
  a form that can flow back upstream; desktop-only modules stay local.

Files: `ui/src/lib/shortcuts/`, `ui/src/hooks/shortcuts-context.tsx`,
`ui/src/hooks/ShortcutProvider.tsx`, `ui/src/components/CommandPalette.tsx`,
`ui/src/components/ShortcutHelp.tsx`, `ui/src/components/ShortcutsSettings.tsx`,
`ui/src/components/QuickOpen.tsx`, `ui/src/components/FindBar.tsx`, `app/src/menu.rs`,
`docs/keyboard-shortcuts.md`, `docs/keyboard-shortcuts.zh-CN.md`,
`openspec/changes/keyboard-shortcuts/`.

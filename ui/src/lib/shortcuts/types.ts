/**
 * Shared types for the keyboard shortcut system.
 *
 * Everything in this directory is pure: no React, no `@tauri-apps/api`, no
 * DOM access. The dispatcher hook and the UI components consume these types.
 */

import type { MessageKey } from "../i18n/types";

/** The OS whose keycaps and `Mod` mapping apply. */
export type Platform = "macos" | "windows" | "linux";

/** Desktop shell vs browser page. Selects which default bindings are enabled. */
export type ShortcutPreset = "desktop" | "web";

/** Where a command applies. Overlapping scopes share one chord namespace. */
export type ShortcutScope = "global" | "workspace" | "editor";

/** Grouping for the help panel, command palette and settings page. */
export type ShortcutCategory =
  | "global"
  | "project"
  | "view"
  | "tabs"
  | "chat"
  | "editor"
  | "terminal";

export type CommandId =
  | "session.new"
  | "project.open"
  | "quick.open"
  | "command.palette"
  | "settings.open"
  | "view.chat"
  | "view.trace"
  | "view.code"
  | "view.git"
  | "view.terminal"
  | "view.preview"
  | "preview.capture"
  | "sidebar.toggle"
  | "dock.toggle"
  | "tabs.next"
  | "tabs.prev"
  | "tab.new"
  | "tab.close"
  | "tab.reopen"
  | "window.close"
  | "find.inView"
  | "focus.next"
  | "focus.prev"
  | "chat.abort"
  | "help.shortcuts"
  | "editor.save"
  | "editor.mentionLines"
  | "quote.selection"
  | "app.quit";

/** Terminal focus policy for a command. */
export type TerminalPolicy =
  /** May trigger while xterm has focus. */
  | "allow"
  /** Only a macOS Command (`Meta`) chord may trigger; Ctrl on Windows/Linux goes to the PTY. */
  | "mod-only"
  /** Always passes through to the PTY. */
  | "block";

export interface CommandDefinition {
  id: CommandId;
  category: ShortcutCategory;
  /** i18n key for the command's visible label. */
  labelKey: MessageKey;
  /** English/extra aliases used by search (in addition to the localized label). */
  keywords: string[];
  scope: ShortcutScope;
  terminalPolicy: TerminalPolicy;
  /** Whether the command may fire while focus is in a text field. Default true for modifier chords. */
  allowInInput?: boolean;
  /** Whether the command may fire while focus is inside an editor (CodeMirror/FileTextEditor). */
  allowInEditor?: boolean;
  /** Handled by the component itself (save, quote, …) — shown in help/settings, not dispatched globally. */
  local?: boolean;
  /** Owned by the macOS native menu (accelerator / menu item). Locked on macOS desktop only. */
  nativeOwned?: boolean;
  /** Whether holding the key repeats the command (navigation only). */
  repeat?: boolean;
  /** Hidden compatibility alias: matches when pressed, never shown in menus/help/docs. */
  hidden?: boolean;
}

export interface ParsedChord {
  mod: boolean;
  /** Literal Ctrl (not the platform Mod). `Ctrl+Tab` stays Ctrl on macOS. */
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export interface KeyEventLike {
  key: string;
  code?: string | null;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  defaultPrevented?: boolean;
}

/** Focus class derived from the DOM at keydown time. */
export type FocusKind = "other" | "input" | "editor" | "terminal";

export interface ShortcutContext {
  focusKind: FocusKind;
  modalOpen: boolean;
  menuOpen: boolean;
  defaultPrevented: boolean;
}

export interface ResolvedBinding {
  command: CommandDefinition;
  /** Canonical chord as written (may contain `Mod`). */
  chord: string;
  /** Platform-resolved chord (Mod -> Meta or Ctrl) used for conflict detection. */
  effectiveChord: string;
  /** Default binding or user override. */
  source: "default" | "override";
  /** Compatibility alias not shown in UI/docs. */
  hidden: boolean;
}

export type SkipReason =
  | "ime"
  | "default-prevented"
  | "modal-or-menu"
  | "blocked-by-terminal"
  | "blocked-by-terminal-ctrl"
  | "blocked-by-input"
  | "blocked-by-editor"
  | "repeat"
  | "no-handler"
  | "disabled";

export type ResolveResult =
  | { status: "none" }
  | { status: "matched"; command: CommandDefinition; binding: ResolvedBinding }
  | { status: "skipped"; reason: SkipReason; command?: CommandDefinition; binding?: ResolvedBinding };

export interface ShortcutAvailability {
  hasHandler(commandId: CommandId): boolean;
  isEnabled(commandId: CommandId): boolean;
}

export interface KeydownSnapshot extends ShortcutContext {
  event: KeyEventLike;
}

export interface OverridesMap {
  [commandId: string]: string;
}

export interface OverrideConflict {
  commandId: CommandId;
  chord: string;
}

export type SetOverrideResult =
  | { ok: true; overrides: OverridesMap }
  | { ok: false; reason: "invalid-chord" | "unknown-command" | "locked" | "conflict"; conflict?: OverrideConflict };

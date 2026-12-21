"use client";

import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { desktopPlatform, isDesktop } from "@/lib/desktop";
import {
  buildBindings,
  canOverrideCommand,
  formatAriaKeyshortcuts,
  formatKeycap,
  isImeEvent,
  isNativeLocked,
  loadOverrides,
  COMMANDS,
  chordMatchesEvent,
  normalizeChord,
  parseChord,
  serializeChord,
} from "@/lib/shortcuts";
import type {
  CommandDefinition,
  CommandId,
  KeyEventLike,
  OverridesMap,
  Platform,
  ResolvedBinding,
  SetOverrideResult,
  ShortcutPreset,
} from "@/lib/shortcuts";

export type ShortcutHandler = (event: KeyboardEvent | null, commandId: CommandId) => void;

export interface ShortcutCommandView {
  command: CommandDefinition;
  chords: string[];
  keycaps: string[];
  locked: boolean;
}

export interface ShortcutsApi {
  platform: Platform;
  preset: ShortcutPreset;
  bindings: readonly ResolvedBinding[];
  overrides: OverridesMap;
  commands: readonly ShortcutCommandView[];
  /** True while the user holds the platform primary modifier long enough to reveal badges. */
  modHeld: boolean;
  visibleChords(commandId: CommandId): string[];
  keycap(commandId: CommandId): string;
  ariaKeyShortcuts(commandId: CommandId): string;
  isLocked(commandId: CommandId): boolean;
  canOverride(commandId: CommandId): boolean;
  hasHandler(commandId: CommandId): boolean;
  isEnabled(commandId: CommandId): boolean;
  matches(commandId: CommandId, event: KeyEventLike): boolean;
  run(commandId: CommandId): boolean;
  setOverride(commandId: CommandId, chord: string): SetOverrideResult;
  resetOverride(commandId: CommandId): void;
  resetAllOverrides(): void;
  openCommandPalette(): void;
  openShortcutHelp(): void;
  /** Show a one-time "you could press …" tip for a mouse-triggered command. */
  showShortcutTip(commandId: CommandId): void;
  // Internal registration used by useShortcutCommand.
  _register?(commandId: CommandId, entry: { enabled: boolean; handler: ShortcutHandler }): () => void;
}

export function detectPlatform(): Platform {
  const bridge = desktopPlatform();
  if (bridge === "macos" || bridge === "darwin") return "macos";
  if (bridge === "windows" || bridge === "win32") return "windows";
  if (bridge === "linux") return "linux";
  if (typeof navigator !== "undefined") {
    const info = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
    if (info.includes("mac")) return "macos";
    if (info.includes("win")) return "windows";
  }
  return "linux";
}

export function detectPreset(): ShortcutPreset {
  return isDesktop() ? "desktop" : "web";
}

const INTERNAL_COMMANDS = new Set<CommandId>(["command.palette", "help.shortcuts"]);

export function isInternalShortcutCommand(commandId: CommandId): boolean {
  return INTERNAL_COMMANDS.has(commandId);
}

export const ShortcutsContext = createContext<ShortcutsApi | null>(null);

function buildCommandViews(
  bindings: readonly ResolvedBinding[],
  platform: Platform,
  preset: ShortcutPreset,
): ShortcutCommandView[] {
  return COMMANDS.map((command) => {
    const chords = bindings
      .filter((binding) => !binding.hidden && binding.command.id === command.id)
      .map((binding) => binding.chord);
    return {
      command,
      chords,
      keycaps: chords.map((chord) => formatKeycap(chord, platform, { preset })),
      locked: isNativeLocked(command, platform, preset),
    };
  });
}

/** A no-provider fallback so standalone component renders/tests still work. */
export function createFallbackApi(): ShortcutsApi {
  const platform = detectPlatform();
  const preset = detectPreset();
  const overrides: OverridesMap = {};
  const bindings = buildBindings(platform, preset, overrides);
  const commands = buildCommandViews(bindings, platform, preset);
  const byId = new Map(commands.map((view) => [view.command.id, view]));
  return {
    platform,
    preset,
    bindings,
    overrides,
    commands,
    modHeld: false,
    visibleChords: (id) => byId.get(id)?.chords ?? [],
    keycap: (id) => (byId.get(id)?.keycaps ?? []).join(" / "),
    ariaKeyShortcuts: (id) => {
      const chord = (byId.get(id)?.chords ?? [])[0];
      return chord ? formatAriaKeyshortcuts(chord, platform) : "";
    },
    isLocked: (id) => byId.get(id)?.locked ?? false,
    canOverride: (id) => {
      const command = byId.get(id)?.command;
      return command ? canOverrideCommand(command, platform, preset) : false;
    },
    hasHandler: (id) => isInternalShortcutCommand(id),
    isEnabled: (id) => isInternalShortcutCommand(id),
    matches: (id, event) => {
      const chord = byId.get(id)?.chords[0];
      return chord ? chordMatchesEvent(chord, event, platform) : false;
    },
    run: () => false,
    setOverride: () => ({ ok: false, reason: "unknown-command" }),
    resetOverride: () => {},
    resetAllOverrides: () => {},
    openCommandPalette: () => {},
    openShortcutHelp: () => {},
    showShortcutTip: () => {},
  };
}

let fallbackInstance: ShortcutsApi | null = null;

export function useShortcuts(): ShortcutsApi {
  const context = useContext(ShortcutsContext);
  return context ?? (fallbackInstance ??= createFallbackApi());
}

/**
 * Register a handler for a command. The handler is read through a ref so
 * re-renders do not re-register, and a disabled entry stays registered as
 * "disabled" so the palette/help can explain why a command does not run.
 */
export function useShortcutCommand(
  commandId: CommandId,
  handler: ShortcutHandler,
  enabled = true,
): void {
  const api = useShortcuts();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const entryRef = useRef<{ enabled: boolean; handler: ShortcutHandler } | null>(null);
  if (!entryRef.current) {
    entryRef.current = {
      enabled,
      handler: (event, id) => handlerRef.current(event, id),
    };
  }
  entryRef.current.enabled = enabled;

  useEffect(() => {
    const entry = entryRef.current!;
    const unregister = api._register?.(commandId, entry);
    return () => {
      unregister?.();
    };
  }, [api, commandId]);
}

/** Parse a keydown-like event into a normalized chord (used by settings capture). */
export function chordFromKeyEvent(event: KeyEventLike, platform: Platform): string | null {
  if (isImeEvent(event)) return null;
  const rawKey = event.key;
  if (["Control", "Meta", "Alt", "Shift", "Dead"].includes(rawKey)) {
    if (rawKey !== "Dead") return null;
  }
  let key = rawKey;
  if (key === "Dead") {
    const code = event.code ?? "";
    const letter = /^Key([A-Z])$/.exec(code);
    const digit = /^Digit([0-9])$/.exec(code);
    if (letter) key = letter[1];
    else if (digit) key = digit[1];
    else return null;
  }
  if (key === " ") key = "Space";
  if (key === "Esc") key = "Escape";
  const parsed = {
    mod: platform === "macos" ? event.metaKey : event.ctrlKey,
    ctrl: platform === "macos" ? event.ctrlKey : false,
    alt: event.altKey,
    shift: event.shiftKey,
    key,
  };
  return normalizeChord(serializeChord(parsed));
}

export { parseChord };

/** Build a tooltip that names the shortcut when one is bound. */
export function shortcutTitle(label: string, keycap: string): string {
  return keycap ? `${label} (${keycap})` : label;
}

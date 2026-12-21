/**
 * Chord parsing, normalization and platform keycap formatting.
 *
 * A chord is a plus-separated list of modifiers and one key: `"Mod+Shift+P"`,
 * `"Ctrl+Tab"`, `"Ctrl+Alt+N"`, `"F6"`, `"Mod+/"`. `Mod` is the primary
 * platform modifier (Command on macOS, Control elsewhere). `Ctrl` is always
 * the literal Control key, so `Ctrl+Tab` is not turned into `Cmd+Tab` on macOS.
 */

import type { ParsedChord, Platform, ShortcutPreset } from "./types";

const MODIFIER_TOKENS: Record<string, keyof Omit<ParsedChord, "key">> = {
  mod: "mod",
  cmd: "mod",
  command: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
};

const SPECIAL_KEYS: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  contextmenu: "ContextMenu",
  backquote: "`",
  comma: ",",
  slash: "/",
  period: ".",
  minus: "-",
  equal: "=",
};

function normalizeKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  if (/^f([1-9]|1[0-2])$/.test(lower)) return lower.toUpperCase();
  if (trimmed.length === 1) return trimmed.toUpperCase();
  return null;
}

/** Parse a chord string. Returns null when the string is not a valid chord. */
export function parseChord(chord: string): ParsedChord | null {
  if (typeof chord !== "string") return null;
  const raw = chord.trim();
  if (!raw) return null;
  const parts = raw.split("+").map((part) => part.trim()).filter(Boolean);
  // `Mod++` is not supported; a trailing `+` is part of the key for "=" etc.
  if (parts.length === 0) return null;
  const parsed: ParsedChord = { mod: false, ctrl: false, alt: false, shift: false, key: "" };
  let keyToken: string | null = null;
  for (const part of parts) {
    const modifier = MODIFIER_TOKENS[part.toLowerCase()];
    if (modifier) {
      parsed[modifier] = true;
      continue;
    }
    const key = normalizeKey(part);
    if (!key || keyToken !== null) return null;
    keyToken = key;
  }
  if (keyToken === null) return null;
  parsed.key = keyToken;
  return parsed;
}

/** Serialize a parsed chord in canonical token order. */
export function serializeChord(parsed: ParsedChord): string {
  const tokens: string[] = [];
  if (parsed.mod) tokens.push("Mod");
  if (parsed.ctrl) tokens.push("Ctrl");
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  tokens.push(parsed.key);
  return tokens.join("+");
}

/** Canonical form for storage/comparison; null when invalid. */
export function normalizeChord(chord: string): string | null {
  const parsed = parseChord(chord);
  return parsed ? serializeChord(parsed) : null;
}

/**
 * The chord with `Mod` resolved to the physical modifier for a platform.
 * Used for conflict detection: on Windows/Linux `Mod+P` and `Ctrl+P` are the
 * same physical key, while on macOS `Mod+P` (Meta+P) and `Ctrl+P` differ.
 */
export function effectiveChord(chord: string, platform: Platform): string | null {
  const parsed = parseChord(chord);
  if (!parsed) return null;
  const tokens: string[] = [];
  const useMeta = parsed.mod && platform === "macos";
  const useCtrl = parsed.ctrl || (parsed.mod && platform !== "macos");
  if (useMeta) tokens.push("Meta");
  if (useCtrl) tokens.push("Ctrl");
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  tokens.push(parsed.key);
  return tokens.join("+");
}

function keycapKey(key: string, platform: Platform): string {
  switch (key) {
    case "Escape":
      return "Esc";
    case "Enter":
      return platform === "macos" ? "↵" : "Enter";
    case "Backspace":
      return platform === "macos" ? "⌫" : "Backspace";
    case "Delete":
      return platform === "macos" ? "⌦" : "Delete";
    case "ArrowUp":
      return platform === "macos" ? "↑" : "Up";
    case "ArrowDown":
      return platform === "macos" ? "↓" : "Down";
    case "ArrowLeft":
      return platform === "macos" ? "←" : "Left";
    case "ArrowRight":
      return platform === "macos" ? "→" : "Right";
    case "Space":
      return "Space";
    default:
      return key;
  }
}

export interface KeycapOptions {
  preset?: ShortcutPreset;
}

/**
 * User-visible keycap text: `⌘N` on macOS, `Ctrl+N` elsewhere (desktop), and
 * `Ctrl/Cmd+N` in browser mode where the primary modifier depends on the OS.
 */
export function formatKeycap(chord: string, platform: Platform, options: KeycapOptions = {}): string {
  const parsed = parseChord(chord);
  if (!parsed) return chord;
  const web = options.preset === "web";
  const key = keycapKey(parsed.key, platform);
  if (platform === "macos" && !web) {
    const prefix = [
      parsed.ctrl ? "⌃" : "",
      parsed.alt ? "⌥" : "",
      parsed.shift ? "⇧" : "",
      parsed.mod ? "⌘" : "",
    ].join("");
    return `${prefix}${key}`;
  }
  const tokens: string[] = [];
  if (web && parsed.mod) tokens.push("Ctrl/Cmd");
  else if (web && parsed.ctrl) tokens.push("Ctrl");
  else {
    if (parsed.ctrl) tokens.push("Ctrl");
    if (parsed.mod) tokens.push("Ctrl");
  }
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  // `Mod` plus literal `Ctrl` on Windows/Linux collapse to one Ctrl.
  if (tokens.filter((token) => token === "Ctrl").length > 1) tokens.splice(tokens.lastIndexOf("Ctrl"), 1);
  tokens.push(key);
  return tokens.join("+");
}

/** Value for `aria-keyshortcuts`: `Meta+Shift+P`, `Control+Tab`, … */
export function formatAriaKeyshortcuts(chord: string, platform: Platform): string {
  const parsed = parseChord(chord);
  if (!parsed) return chord;
  const tokens: string[] = [];
  if (parsed.mod) tokens.push(platform === "macos" ? "Meta" : "Control");
  if (parsed.ctrl) tokens.push("Control");
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  tokens.push(parsed.key);
  return tokens.join("+");
}

export function formatKeycaps(chords: readonly string[], platform: Platform, options: KeycapOptions = {}): string {
  return chords.map((chord) => formatKeycap(chord, platform, options)).join(" / ");
}

/**
 * Pure keyboard-event matching: platform Mod, layout-aware `event.key`,
 * dead-key fallback on macOS, AltGr rejection on Windows/Linux and IME guards.
 */

import { parseChord } from "./keycap";
import type { KeyEventLike, Platform } from "./types";

/** Whether the event belongs to an IME composition and must be left alone. */
export function isImeEvent(event: Pick<KeyEventLike, "isComposing" | "keyCode">): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

/**
 * Windows reports AltGr as Ctrl+Alt. When the combination types a printable
 * non-ASCII character (Polish AltGr+N → `ń`), it is text, not a shortcut.
 */
export function isAltGrCharacter(
  event: Pick<KeyEventLike, "key" | "ctrlKey" | "altKey">,
  platform: Platform,
): boolean {
  if (platform === "macos") return false;
  if (!event.ctrlKey || !event.altKey) return false;
  const key = event.key;
  if (typeof key !== "string" || [...key].length !== 1) return false;
  return key.charCodeAt(0) > 0x7e;
}

const CODE_KEYS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  Space: "Space",
  Tab: "Tab",
  Enter: "Enter",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ContextMenu: "ContextMenu",
};

function codeToKey(code: string | null | undefined): string | null {
  if (!code) return null;
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  const fn = /^F([1-9]|1[0-2])$/.exec(code);
  if (fn) return `F${fn[1]}`;
  return null;
}

function normalizeEventKey(eventKey: string, eventCode: string | null | undefined, platform: Platform, expectedKey: string): string | null {
  if (eventKey === "Dead") {
    // macOS treats Option as a character modifier: Option+N reports key="Dead"
    // with the physical code intact (#1335). Only that dead-key fallback uses code.
    if (platform === "macos") return codeToKey(eventCode);
    return null;
  }
  if (eventKey === "Esc") return "Escape";
  if (eventKey === " ") return "Space";
  if (eventKey.length === 1) return eventKey.toUpperCase();
  // Layout keys already match by `event.key`; keep named keys as reported.
  if (eventKey.toLowerCase() === expectedKey.toLowerCase()) return expectedKey;
  return eventKey;
}

/** Whether a chord binding matches the raw keydown event on this platform. */
export function chordMatchesEvent(chord: string, event: KeyEventLike, platform: Platform): boolean {
  if (isImeEvent(event)) return false;
  if (isAltGrCharacter(event, platform)) return false;
  const parsed = parseChord(chord);
  if (!parsed) return false;

  const expectMeta = parsed.mod && platform === "macos";
  const expectCtrl = parsed.ctrl || (parsed.mod && platform !== "macos");
  if (event.metaKey !== expectMeta) return false;
  if (event.ctrlKey !== expectCtrl) return false;
  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;

  const key = normalizeEventKey(event.key, event.code, platform, parsed.key);
  if (key === null) return false;
  if (key.length === 1 || parsed.key.length === 1) {
    return key.toUpperCase() === parsed.key.toUpperCase();
  }
  return key.toLowerCase() === parsed.key.toLowerCase();
}

/** Export for tests and resolver: does this chord use the macOS Command modifier? */
export function chordUsesMeta(chord: string, platform: Platform): boolean {
  if (platform !== "macos") return false;
  const parsed = parseChord(chord);
  return Boolean(parsed?.mod);
}

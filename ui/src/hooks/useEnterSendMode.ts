"use client";

import { createStoredChoice } from "@/lib/stored-choice";
import { useIsMobile } from "@/hooks/useIsMobile";

export type EnterSendMode = "enter" | "ctrlEnter";

/** The Send key chosen in Settings on this browser, or `unset`: then the device decides. */
export type EnterSendChoice = EnterSendMode | "unset";

export const ENTER_SEND_MODE_STORAGE_KEY = "pi-enter-send-mode";

/** Whether Enter sends or inserts a line; the choice follows other tabs. */
const choice = createStoredChoice<EnterSendChoice>({
  key: ENTER_SEND_MODE_STORAGE_KEY,
  fallback: "unset",
  parse: (raw) => (raw === "ctrlEnter" ? "ctrlEnter" : raw === "enter" ? "enter" : undefined),
  removeWhenDefault: false,
});

/**
 * The send shortcut in effect: the choice made on this browser, else Enter on
 * a desktop keyboard and Ctrl/Cmd+Enter on a phone, whose Enter key is its
 * only way to break a line (the Send button sends there).
 */
export function effectiveEnterSendMode(stored: EnterSendChoice, isMobile: boolean): EnterSendMode {
  if (stored !== "unset") return stored;
  return isMobile ? "ctrlEnter" : "enter";
}

export function setEnterSendMode(next: EnterSendMode): void {
  choice.set(next);
}

/** The send shortcut in effect, which the composer uses and Settings shows as selected. */
export function useEnterSendMode(): EnterSendMode {
  const stored = choice.use();
  const isMobile = useIsMobile();
  return effectiveEnterSendMode(stored, isMobile);
}

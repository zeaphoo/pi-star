"use client";

import { createStoredChoice } from "@/lib/stored-choice";

export type EnterSendMode = "enter" | "ctrlEnter";

export const ENTER_SEND_MODE_STORAGE_KEY = "pi-enter-send-mode";
export const ENTER_SEND_MODE_DEFAULT: EnterSendMode = "enter";

/** Whether Enter sends or inserts a line; the choice follows other tabs. */
const enterSendMode = createStoredChoice<EnterSendMode>({
  key: ENTER_SEND_MODE_STORAGE_KEY,
  fallback: ENTER_SEND_MODE_DEFAULT,
  parse: (raw) => (raw === "ctrlEnter" ? "ctrlEnter" : raw === "enter" ? "enter" : undefined),
  removeWhenDefault: false,
});

export function setEnterSendMode(next: EnterSendMode): void {
  enterSendMode.set(next);
}

export function useEnterSendMode(): EnterSendMode {
  return enterSendMode.use();
}

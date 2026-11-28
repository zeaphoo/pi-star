"use client";

import { useMemo } from "react";
import { createStoredChoice } from "@/lib/stored-choice";
import { useTheme } from "@/hooks/useTheme";
import {
  parseTerminalThemePreference,
  resolveTerminalTheme,
  TERMINAL_THEME_DEFAULT,
  TERMINAL_THEME_STORAGE_KEY,
  type TerminalThemePreference,
  type TerminalThemePreset,
} from "@/lib/terminal-theme";

/**
 * The terminal's palette choice. It has no document side effect of its own:
 * `auto` is resolved against the app's light/dark below, so one stored value
 * follows the appearance theme without rewriting it.
 */
const terminalTheme = createStoredChoice<TerminalThemePreference>({
  key: TERMINAL_THEME_STORAGE_KEY,
  fallback: TERMINAL_THEME_DEFAULT,
  parse: (raw) => parseTerminalThemePreference(raw),
});

export function setTerminalThemePreference(next: TerminalThemePreference): void {
  terminalTheme.set(next);
}

/** The stored preference, for the Settings picker. */
export function useTerminalThemePreference() {
  return { preference: terminalTheme.use(), setPreference: setTerminalThemePreference };
}

/** Every open terminal shares one preset; `auto` follows the app's light/dark. */
export function useTerminalTheme(): TerminalThemePreset {
  const { preference: stored } = useTerminalThemePreference();
  const { isDark } = useTheme();
  return useMemo(() => resolveTerminalTheme(stored, isDark), [stored, isDark]);
}

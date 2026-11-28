"use client";

import { createStoredChoice } from "@/lib/stored-choice";
import {
  CODE_THEME_DEFAULT,
  CODE_THEME_STORAGE_KEY,
  parseCodeThemePreference,
  type CodeThemePreference,
} from "@/lib/code-theme";

/**
 * The chosen code palette reaches the page as the `data-code-theme` attribute
 * on <html>: app/globals.css turns it into `--code-*` values that out-specify
 * the appearance theme's. `auto` removes it, so the appearance theme's own
 * roles apply.
 */
function applyCodeTheme(preference: CodeThemePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (preference === CODE_THEME_DEFAULT) delete root.dataset.codeTheme;
  else root.dataset.codeTheme = preference;
}

/** The code palette, applied to `<html>` and followed across tabs. */
const codeTheme = createStoredChoice<CodeThemePreference>({
  key: CODE_THEME_STORAGE_KEY,
  fallback: CODE_THEME_DEFAULT,
  parse: (raw) => parseCodeThemePreference(raw),
  apply: applyCodeTheme,
});

export function setCodeThemePreference(next: CodeThemePreference): void {
  codeTheme.set(next);
}

/** The stored preference, for the Settings selector. */
export function useCodeThemePreference() {
  return { preference: codeTheme.use(), setPreference: setCodeThemePreference };
}

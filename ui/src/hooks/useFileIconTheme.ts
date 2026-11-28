"use client";

import { createStoredChoice } from "@/lib/stored-choice";
import { ICON_THEMES, type IconThemeId } from "@/lib/icon-themes";

export const FILE_ICON_THEME_STORAGE_KEY = "pi-file-icon-theme";
const DEFAULT_THEME: IconThemeId = "catppuccin";

function isIconTheme(value: string): value is IconThemeId {
  return (ICON_THEMES.map((theme) => theme.id) as string[]).includes(value);
}

/** The file-tree icon set; kept per browser and followed across tabs. */
const fileIconTheme = createStoredChoice<IconThemeId>({
  key: FILE_ICON_THEME_STORAGE_KEY,
  fallback: DEFAULT_THEME,
  parse: (raw) => (isIconTheme(raw) ? raw : undefined),
});

export function setFileIconTheme(value: IconThemeId): void {
  fileIconTheme.set(value);
}

export function useFileIconTheme() {
  return { theme: fileIconTheme.use(), setTheme: setFileIconTheme };
}

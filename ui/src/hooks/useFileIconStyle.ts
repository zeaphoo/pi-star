"use client";

import { createStoredChoice } from "@/lib/stored-choice";

/** Whether the tree draws Catppuccin's own colors or the app's restrained text tone. */
export type FileIconStyle = "mono" | "colorful";

export const FILE_ICON_STYLE_STORAGE_KEY = "pi-file-icon-style";
export const FILE_ICON_MONO_CLASS = "file-icons-mono";

// Catppuccin's language colors are the default; the monochrome look is the
// opt-out, so a fresh install shows the icons as their SVGs draw them.
const DEFAULT_STYLE: FileIconStyle = "colorful";

function applyStyle(value: FileIconStyle): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle(FILE_ICON_MONO_CLASS, value === "mono");
}

/** The monochrome/colourful choice, applied to `<html>` and followed across tabs. */
const fileIconStyle = createStoredChoice<FileIconStyle>({
  key: FILE_ICON_STYLE_STORAGE_KEY,
  fallback: DEFAULT_STYLE,
  parse: (raw) => (raw === "mono" || raw === "colorful" ? raw : undefined),
  apply: applyStyle,
});

export function setFileIconStyle(value: FileIconStyle): void {
  fileIconStyle.set(value);
}

export function useFileIconStyle() {
  const snapshot = fileIconStyle.use();
  return {
    style: snapshot,
    colorful: snapshot === "colorful",
    setColorful: (colorful: boolean) => setFileIconStyle(colorful ? "colorful" : "mono"),
  };
}

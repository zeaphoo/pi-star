"use client";

import { createStoredChoice } from "./stored-choice";

/** How a diff is laid out: one column, or the old file beside the new one. */
export type DiffDisplay = "unified" | "split";

export interface DiffOptions {
  display: DiffDisplay;
  /** Hide whitespace-only changes in the diff (`git diff -w`). */
  hideWhitespace: boolean;
}

export const DIFF_OPTIONS_STORAGE_KEY = "pi-star:diff-options:v1";

export const DIFF_OPTIONS_DEFAULT: DiffOptions = { display: "unified", hideWhitespace: false };

export function parseDiffOptions(raw: string): DiffOptions | undefined {
  try {
    const value = JSON.parse(raw) as Partial<DiffOptions> | null;
    if (!value || typeof value !== "object") return undefined;
    const display = value.display === "split" ? "split" : value.display === "unified" ? "unified" : undefined;
    const hideWhitespace = typeof value.hideWhitespace === "boolean" ? value.hideWhitespace : undefined;
    if (display === undefined || hideWhitespace === undefined) return undefined;
    return { display, hideWhitespace };
  } catch {
    return undefined;
  }
}

/**
 * The diff display choice and the whitespace filter, shared by the file viewer
 * and the Git panel and remembered across reloads. A manual choice, as GitHub
 * Desktop's Diff Options: the panel's width never switches it.
 */
const diffOptions = createStoredChoice<DiffOptions>({
  key: DIFF_OPTIONS_STORAGE_KEY,
  fallback: DIFF_OPTIONS_DEFAULT,
  parse: parseDiffOptions,
  serialize: (value) => JSON.stringify(value),
  isDefault: (value) =>
    value.display === DIFF_OPTIONS_DEFAULT.display && value.hideWhitespace === DIFF_OPTIONS_DEFAULT.hideWhitespace,
});

export function getDiffOptions(): DiffOptions {
  return diffOptions.get();
}

export function setDiffOptions(next: DiffOptions): void {
  diffOptions.set(next);
}

export function useDiffOptions(): DiffOptions {
  return diffOptions.use();
}

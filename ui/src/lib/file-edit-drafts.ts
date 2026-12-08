"use client";

import { useSyncExternalStore } from "react";
import type { FileViewerDisplayMode } from "./file-viewer-state";

export interface FileEditDraft {
  /** The editor's text, always LF. */
  text: string;
  /** The text as last read or saved; `text !== savedText` is dirty. */
  savedText: string;
  /** The sha256 the next save must replace. */
  base: string;
  /** Bumped when the draft is replaced from disk, so the editor rebuilds. */
  revision: number;
  /** The view to return to when editing ends. */
  returnMode: FileViewerDisplayMode;
  /** The file's majority line ending; the save writes it back. */
  lineEnding: "lf" | "crlf";
  mixedLineEndings: boolean;
  external: boolean;
  conflict: boolean;
}

export interface StartFileDraft {
  text: string;
  base: string;
  returnMode: FileViewerDisplayMode;
  lineEnding: "lf" | "crlf";
  mixedLineEndings: boolean;
  external: boolean;
}

const drafts = new Map<string, FileEditDraft>();
const listeners = new Set<() => void>();
let nextRevision = 1;
let beforeUnloadInstalled = false;

function ensureBeforeUnload(): void {
  if (typeof window === "undefined" || beforeUnloadInstalled) return;
  beforeUnloadInstalled = true;
  window.addEventListener("beforeunload", (event) => {
    if (!hasDirtyFileDrafts()) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function startFileDraft(filePath: string, input: StartFileDraft): void {
  ensureBeforeUnload();
  drafts.set(filePath, {
    ...input,
    savedText: input.text,
    revision: nextRevision++,
    conflict: false,
  });
  notify();
}

export function setFileDraftText(filePath: string, text: string): void {
  const draft = drafts.get(filePath);
  if (!draft || draft.text === text) return;
  const wasDirty = draft.text !== draft.savedText;
  const wasLarge = draft.text.length > 1024 * 1024;
  draft.text = text;
  // Typing does not re-render the viewer: only the dirty flag (the toolbar) and
  // the large-file threshold (the language parser) matter to the outside.
  const nowDirty = draft.text !== draft.savedText;
  const nowLarge = draft.text.length > 1024 * 1024;
  if (wasDirty !== nowDirty || wasLarge !== nowLarge) notify();
}

export function getFileDraft(filePath: string): FileEditDraft | undefined {
  return drafts.get(filePath);
}

export function useFileDraft(filePath: string): FileEditDraft | undefined {
  return useSyncExternalStore(subscribe, () => drafts.get(filePath), () => undefined);
}

export function isFileDraftDirty(draft: FileEditDraft | undefined): boolean {
  return draft !== undefined && draft.text !== draft.savedText;
}

/** A save landed: the next one starts from the bytes now on disk. */
export function markFileDraftSaved(filePath: string, savedText: string, sha256: string): void {
  const draft = drafts.get(filePath);
  if (!draft) return;
  draft.savedText = savedText;
  draft.base = sha256;
  draft.conflict = false;
  notify();
}

export function markFileDraftConflict(filePath: string): void {
  const draft = drafts.get(filePath);
  if (!draft || draft.conflict) return;
  draft.conflict = true;
  notify();
}

/** Reload from disk: replace the text and start a new revision. */
export function replaceFileDraft(filePath: string, input: StartFileDraft): void {
  const draft = drafts.get(filePath);
  if (!draft) return;
  drafts.set(filePath, {
    ...input,
    savedText: input.text,
    revision: nextRevision++,
    conflict: false,
  });
  notify();
}

export function endFileDraft(filePath: string): void {
  if (!drafts.delete(filePath)) return;
  notify();
}

export function moveFileDraft(from: string, to: string): void {
  const draft = drafts.get(from);
  if (!draft) return;
  drafts.delete(from);
  drafts.set(to, draft);
  notify();
}

export function dropFileDraft(filePath: string): void {
  endFileDraft(filePath);
}

export function hasDirtyFileDrafts(): boolean {
  for (const draft of drafts.values()) {
    if (draft.text !== draft.savedText) return true;
  }
  return false;
}

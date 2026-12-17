"use client";

import { useState, useCallback, useRef } from "react";
import type { DroppedFolderEntry, DroppedItem } from "@/lib/file-upload-client";
import { droppedLocalPaths, localDroppedItems } from "@/lib/local-file-drop";

/**
 * Whether a drag carries files. WebKit can report no `items` during
 * `dragenter`/`dragover` for files dragged from the OS, while `types` still
 * carries `"Files"`; WebKitGTK additionally exposes a Nautilus file drag as a
 * `file://` URI list/document with neither `Files` nor file items.
 */
export function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes("Files")) return true;
  if (Array.from(dataTransfer.items ?? []).some((item) => item.kind === "file")) return true;
  // Plain text (including rich text with a text/plain fallback) belongs to the
  // textarea, not the attachment drop target.
  if (types.includes("text/plain")) return false;
  return types.includes("text/uri-list") || types.includes("text/html");
}

/**
 * Resolve a drop's files synchronously where the browser provides `File`
 * items, or through the local-path endpoints for WebKitGTK's URI-only drags.
 * Call inside the `drop` handler: `getData()` is consumed before the first
 * await.
 */
export async function resolveDroppedItems(dataTransfer: DataTransfer): Promise<DroppedItem[]> {
  const items = droppedItems(dataTransfer);
  if (items.length > 0) return items;
  const paths = droppedLocalPaths(dataTransfer);
  if (paths.length === 0) return [];
  return localDroppedItems(paths);
}

/**
 * Reads a drop's files and folders. `webkitGetAsEntry()` only answers during
 * the drop event, so this has to run inside the handler. A folder is told by
 * its entry first: some browsers return no `File` for it.
 */
export function droppedItems(dataTransfer: DataTransfer): DroppedItem[] {
  const items: DroppedItem[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      items.push({ kind: "folder", name: entry.name, entry: entry as unknown as DroppedFolderEntry });
      continue;
    }
    const file = item.getAsFile();
    if (file) items.push({ kind: "file", file });
  }
  if (items.length > 0) return items;
  return Array.from(dataTransfer.files).map((file) => ({ kind: "file", file }));
}

export function useDragDrop(
  onDrop: (items: DroppedItem[]) => void,
  onDropError?: (error: unknown) => void,
) {
  const [isDragOver, setIsDragOver] = useState(false);
  const counterRef = useRef(0);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    counterRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback(() => {
    counterRef.current -= 1;
    if (counterRef.current <= 0) {
      counterRef.current = 0;
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    const items = droppedItems(e.dataTransfer);
    const paths = items.length > 0 ? [] : droppedLocalPaths(e.dataTransfer);
    if (items.length === 0 && paths.length === 0) return;
    e.preventDefault();
    counterRef.current = 0;
    setIsDragOver(false);
    if (items.length > 0) {
      onDrop(items);
      return;
    }
    void localDroppedItems(paths).then((resolved) => {
      if (resolved.length > 0) onDrop(resolved);
    }, (error) => onDropError?.(error));
  }, [onDrop, onDropError]);

  return { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop };
}

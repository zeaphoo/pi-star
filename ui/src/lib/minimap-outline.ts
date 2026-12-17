/**
 * Per-browser choice for the history rail's outline panel. Unlike the old
 * hover preview, the panel is opened explicitly from the rail's toggle and
 * stays open until closed; the choice survives chat remounts in localStorage.
 * Best-effort: privacy mode or quota errors fall back to closed.
 */

const STORAGE_KEY = "pi-star:minimap-outline-open";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadMinimapOutlineOpen(storage: StorageLike | null = getBrowserStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveMinimapOutlineOpen(
  open: boolean,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, String(open));
  } catch {
    // Persistence is best-effort.
  }
}

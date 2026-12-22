/**
 * How a turn's process details were opened by the reader, remembered across
 * mounts and page reloads.
 *
 * The chat is remounted whenever the session in view changes
 * (`<ChatWindow key={sessionKey}>`), and the fold is component state: a reader
 * who had closed a turn's steps found them open again on coming back. Choices
 * are also written to `localStorage`, so a reload restores them for the turns
 * this browser has seen. Only an explicit choice is remembered; a live turn
 * that settles stays as the reader last saw it, while a completed turn loaded
 * later takes its default (collapsed) unless the reader chose otherwise.
 *
 * The states are `collapsed` (one summary line), `expanded` (every step) and
 * `peek` (the tail of the steps under a bounded height). The header chevron
 * toggles collapsed against the open family, so collapsing from peek and
 * reopening has to return to peek rather than losing the reader's choice: each
 * entry keeps the last open form beside the current state.
 *
 * The store is an LRU of recent turns, not a fixed small window: long sessions
 * have hundreds of turns, and a fold choice is a few dozen bytes in
 * `localStorage`. The cap still bounds growth if the browser quota is tight.
 */
export const PROCESS_FOLD_STORAGE_KEY = "pi-star:process-fold:v1";
export const MAX_PROCESS_FOLDS = 2000;

/**
 * Scope a turn's fold key by its session. Entry ids are unique, but the
 * temporary keys a live turn starts under (`live::0`) are not: two sessions
 * can produce the same one, so an unscoped key could restore another chat's
 * fold. The session prefix also keeps the persisted table easy to reason about.
 */
export function processFoldKey(sessionId: string | null | undefined, turnId: string): string {
  return `${sessionId && sessionId.length > 0 ? sessionId : "pending"}:${turnId}`;
}

/**
 * Stable id of a turn's process group. An anchored turn uses its anchor entry
 * id; a leading segment whose anchor is outside the loaded window uses the
 * server's `leadingTurnAnchorEntryId` so prepending more of the same turn keeps
 * the group's identity (fold state and React key) intact.
 */
export function turnGroupEntryId(
  hasAnchor: boolean,
  userEntryId: string | undefined,
  leadingTurnAnchorEntryId: string | null | undefined,
  firstLoadedEntryId: string | undefined,
): string | undefined {
  if (hasAnchor) return userEntryId;
  return leadingTurnAnchorEntryId ?? firstLoadedEntryId;
}

export type ProcessFoldState = "collapsed" | "expanded" | "peek";
export type ProcessFoldOpenForm = "expanded" | "peek";

interface ProcessFoldEntry {
  fold: ProcessFoldState;
  lastOpen: ProcessFoldOpenForm;
}

const folds = new Map<string, ProcessFoldEntry>();
let loaded = false;

function getStorage(): Storage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    // Storage access can throw (disabled cookies, sandboxed frames).
    return null;
  }
}

function isFoldState(value: unknown): value is ProcessFoldState {
  return value === "collapsed" || value === "expanded" || value === "peek";
}

function isOpenForm(value: unknown): value is ProcessFoldOpenForm {
  return value === "expanded" || value === "peek";
}

function trimToLimit(): void {
  while (folds.size > MAX_PROCESS_FOLDS) {
    const oldest = folds.keys().next().value;
    if (oldest === undefined) break;
    folds.delete(oldest);
  }
}

function loadFolds(): void {
  if (loaded) return;
  loaded = true;
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(PROCESS_FOLD_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [key, entry] = item as [unknown, unknown];
      if (typeof key !== "string" || !key || !entry || typeof entry !== "object") continue;
      const { fold, lastOpen } = entry as { fold?: unknown; lastOpen?: unknown };
      if (!isFoldState(fold)) continue;
      folds.set(key, {
        fold,
        lastOpen: fold === "collapsed" ? (isOpenForm(lastOpen) ? lastOpen : "expanded") : fold,
      });
    }
    trimToLimit();
  } catch {
    // Malformed JSON or blocked storage: start with no remembered folds.
  }
}

function saveFolds(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PROCESS_FOLD_STORAGE_KEY, JSON.stringify([...folds]));
  } catch {
    // Private mode or a full quota should never break folding the chat.
  }
}

function touch(turnKey: string, entry: ProcessFoldEntry): void {
  folds.delete(turnKey);
  folds.set(turnKey, entry);
  trimToLimit();
}

export function recallProcessFold(turnKey: string): ProcessFoldState | undefined {
  loadFolds();
  const entry = folds.get(turnKey);
  if (entry === undefined) return undefined;
  // Touch: the turn in view is the one least likely to be dropped next.
  touch(turnKey, entry);
  return entry.fold;
}

/** The open form the header chevron returns to when a collapsed turn reopens. */
export function recallProcessFoldOpenForm(turnKey: string): ProcessFoldOpenForm {
  loadFolds();
  const entry = folds.get(turnKey);
  if (entry === undefined) return "expanded";
  touch(turnKey, entry);
  return entry.lastOpen;
}

export function rememberProcessFold(turnKey: string, fold: ProcessFoldState): void {
  loadFolds();
  const existing = folds.get(turnKey);
  folds.delete(turnKey);
  if (!turnKey) return;
  const lastOpen: ProcessFoldOpenForm = fold === "collapsed" ? (existing?.lastOpen ?? "expanded") : fold;
  touch(turnKey, { fold, lastOpen });
  saveFolds();
}

/**
 * Move a remembered choice to the turn's canonical key when a live turn gains
 * its entry id (or a legacy unscoped key is upgraded). The current choice wins
 * when both exist, because it is the one the reader just made.
 */
export function migrateProcessFold(fromKey: string, toKey: string): void {
  if (!fromKey || !toKey || fromKey === toKey) return;
  loadFolds();
  const entry = folds.get(fromKey);
  if (!entry) return;
  folds.delete(fromKey);
  touch(toKey, entry);
  saveFolds();
}

/**
 * How a turn's process details were opened by the reader, remembered across
 * mounts.
 *
 * The chat is remounted whenever the session in view changes
 * (`<ChatWindow key={sessionKey}>`), and the fold is component state: a reader
 * who had closed a turn's steps found them open again on coming back. Nothing
 * about a fold is durable, so this is a page-lifetime memo keyed by the turn's
 * message key. Only an explicit choice is remembered; a live turn that settles
 * stays as the reader last saw it, while a completed turn loaded later takes its
 * default (collapsed) unless the reader chose otherwise.
 *
 * The states are `collapsed` (one summary line), `expanded` (every step) and
 * `peek` (the tail of the steps under a bounded height). The header chevron
 * toggles collapsed against the open family, so collapsing from peek and
 * reopening has to return to peek rather than losing the reader's choice: each
 * entry keeps the last open form beside the current state.
 */
const MAX_KEYS = 32;
export type ProcessFoldState = "collapsed" | "expanded" | "peek";
export type ProcessFoldOpenForm = "expanded" | "peek";

interface ProcessFoldEntry {
  fold: ProcessFoldState;
  lastOpen: ProcessFoldOpenForm;
}

const folds = new Map<string, ProcessFoldEntry>();

function touch(turnKey: string, entry: ProcessFoldEntry): void {
  folds.delete(turnKey);
  folds.set(turnKey, entry);
  while (folds.size > MAX_KEYS) {
    const oldest = folds.keys().next().value;
    if (oldest === undefined) break;
    folds.delete(oldest);
  }
}

export function recallProcessFold(turnKey: string): ProcessFoldState | undefined {
  const entry = folds.get(turnKey);
  if (entry === undefined) return undefined;
  // Touch: the turn in view is the one least likely to be dropped next.
  touch(turnKey, entry);
  return entry.fold;
}

/** The open form the header chevron returns to when a collapsed turn reopens. */
export function recallProcessFoldOpenForm(turnKey: string): ProcessFoldOpenForm {
  const entry = folds.get(turnKey);
  if (entry === undefined) return "expanded";
  touch(turnKey, entry);
  return entry.lastOpen;
}

export function rememberProcessFold(turnKey: string, fold: ProcessFoldState): void {
  const existing = folds.get(turnKey);
  folds.delete(turnKey);
  if (!turnKey) return;
  const lastOpen: ProcessFoldOpenForm = fold === "collapsed" ? (existing?.lastOpen ?? "expanded") : fold;
  touch(turnKey, { fold, lastOpen });
}

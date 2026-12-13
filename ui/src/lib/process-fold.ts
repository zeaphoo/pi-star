/**
 * Whether a turn's process details were open, remembered across mounts.
 *
 * The chat is remounted whenever the session in view changes
 * (`<ChatWindow key={sessionKey}>`), and the fold is component state: a reader
 * who had closed a turn's steps found them open again on coming back. Nothing
 * about a fold is durable, so this is a page-lifetime memo, keyed by the turn's
 * message key and its phase — a turn still being answered defaults to open and
 * one with an answer defaults to closed, and that default still wins when the
 * answer lands (the phase is part of the key).
 */
const MAX_KEYS = 32;
const folds = new Map<string, boolean>();

export function recallProcessFold(turnKey: string): boolean | undefined {
  const open = folds.get(turnKey);
  if (open === undefined) return undefined;
  // Touch: the turn in view is the one least likely to be dropped next.
  folds.delete(turnKey);
  folds.set(turnKey, open);
  return open;
}

export function rememberProcessFold(turnKey: string, open: boolean): void {
  folds.delete(turnKey);
  if (!turnKey) return;
  folds.set(turnKey, open);
  while (folds.size > MAX_KEYS) {
    const oldest = folds.keys().next().value;
    if (oldest === undefined) break;
    folds.delete(oldest);
  }
}

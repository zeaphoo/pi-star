export type DirectorySort = "name" | "modified";

export interface DirectoryEntryLike {
  name: string;
  modifiedMs?: number | null;
}

const collatorCache = new Map<string, Intl.Collator>();

function collatorFor(locale: string): Intl.Collator {
  let collator = collatorCache.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
    collatorCache.set(locale, collator);
  }
  return collator;
}

/** A copy of the entries in display order: names ascending, or newest first. */
export function sortDirectoryEntries<T extends DirectoryEntryLike>(
  entries: readonly T[],
  sort: DirectorySort,
  locale: string,
): T[] {
  const collator = collatorFor(locale);
  return [...entries].sort((a, b) => {
    if (sort === "modified") {
      const byModified = (b.modifiedMs ?? 0) - (a.modifiedMs ?? 0);
      if (byModified !== 0) return byModified;
    }
    return collator.compare(a.name, b.name);
  });
}

/** `path` with `/` and `\` as separators and no trailing ones; a root keeps its separator. */
function comparableDirectory(path: string): string {
  const slashes = path.replace(/\\/g, "/");
  if (slashes === "") return "";
  const trimmed = slashes.replace(/\/+$/, "");
  // A filesystem root ("/" or a drive root) compares as the root it is.
  return trimmed === "" ? "/" : trimmed;
}

/** Whether two paths name the same directory despite separator spelling. */
export function sameDirectory(a: string, b: string): boolean {
  return comparableDirectory(a) === comparableDirectory(b);
}

/**
 * The directory whose entries should be listed while `input` is being typed.
 * An absolute path names its parent directory (or itself when it ends in a
 * separator); a relative name names an entry of the folder already shown, so
 * it returns null. Windows and POSIX separators are both recognized.
 */
export function directorySuggestionDirectory(input: string): string | null {
  const typed = input.trim();
  if (!typed) return null;
  const absolute = typed.startsWith("/") || typed.startsWith("\\") || /^[A-Za-z]:([\\/]|$)/.test(typed);
  if (!absolute) return null;
  // A trailing separator means "list this directory itself".
  if (/[\\/]$/.test(typed)) {
    if (/^[\\/]+$/.test(typed)) return typed[0];
    if (/^[A-Za-z]:[\\/]+$/.test(typed)) return typed.slice(0, 2) + typed[2];
    return typed.replace(/[\\/]+$/, "");
  }
  // A bare drive ("C:") names no directory; typing "C:/" lists its root.
  if (/^[A-Za-z]:$/.test(typed)) return null;
  const separator = Math.max(typed.lastIndexOf("/"), typed.lastIndexOf("\\"));
  if (separator < 0) return null;
  if (separator === 0) return typed[0];
  const parent = typed.slice(0, separator);
  // "C:/repo" has parent "C:/", not "C:" (which names the drive itself).
  if (/^[A-Za-z]:$/.test(parent)) return typed.slice(0, separator + 1);
  return parent;
}

/**
 * The name to filter the folder shown by, read from the path input. Typing
 * `/home/me/pro` while showing `/home/me` filters by `pro`, as does typing
 * `pro`; a path outside the shown folder (or ending in a separator) filters
 * nothing. Only the first segment of a deeper path counts: `sub/pr` filters
 * the shown folder by `sub` until it is opened.
 */
export function directoryFilterText(input: string, currentPath: string): string {
  const typed = input.trim();
  if (!typed || /[/\\]$/.test(typed)) return "";
  const shown = comparableDirectory(currentPath);
  const typedPath = comparableDirectory(typed);
  let rest: string | undefined;
  if (shown === "" || shown === "/") {
    rest = typedPath.startsWith("/") ? typedPath.slice(1) : undefined;
  } else if (typedPath === shown) {
    rest = "";
  } else if (typedPath.startsWith(`${shown}/`)) {
    rest = typedPath.slice(shown.length + 1);
  }
  if (rest === undefined) {
    // A relative name is an entry of the shown folder; an absolute path, a
    // drive root or a home path names somewhere else.
    if (typedPath.startsWith("/") || typedPath === "~" || typedPath.startsWith("~/") || typedPath.startsWith("~\\") || /^[A-Za-z]:($|\/)/.test(typedPath)) return "";
    rest = typedPath;
  }
  const first = rest.split("/")[0] ?? "";
  return first === "." || first === ".." ? "" : first;
}

/** The entries whose names contain `query`, case-insensitively; all of them when it is empty. */
export function filterDirectoryEntries<T extends { name: string }>(entries: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) => entry.name.toLowerCase().includes(needle));
}

/** Compact last-modified time: the clock today, else the date. */
export function formatDirectoryModified(
  modifiedMs: number | null | undefined,
  locale: string,
  now = new Date(),
): string {
  if (modifiedMs === null || modifiedMs === undefined || !Number.isFinite(modifiedMs)) return "";
  const date = new Date(modifiedMs);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit" }).format(date);
  }
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

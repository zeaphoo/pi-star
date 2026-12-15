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

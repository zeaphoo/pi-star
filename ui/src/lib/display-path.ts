/**
 * Display-only path shortening for the settings panels. Nothing reads these
 * strings back: authorization and API calls always use the full path.
 */

/**
 * Windows spells an absolute path `\\?\C:\…` (and a share
 * `\\?\UNC\server\share`) once it has been canonicalized. The prefix is a
 * filesystem detail, never something to show: strip it before display.
 */
function withoutVerbatimPrefix(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}

/** A path with a macOS, Linux or Windows home folder shown as `~`. */
export function shortenPath(path: string | null | undefined): string {
  return withoutVerbatimPrefix(path ?? "")
    .replace(/^\/(?:Users|home)\/[^/]+/, "~")
    .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/, "~");
}

/**
 * A path inside `root` as `./relative`, anything else as `shortenPath()`.
 * Only a whole leading folder counts, so `/repo-other/x` is not inside `/repo`.
 */
export function displayPathWithin(path: string | null | undefined, root: string | null | undefined): string {
  const shown = path ?? "";
  const base = (root ?? "").replace(/[/\\]+$/, "");
  if (base && (shown === base || shown.startsWith(`${base}/`) || shown.startsWith(`${base}\\`))) {
    return `./${shown.slice(base.length).replace(/^[/\\]/, "")}`;
  }
  return shortenPath(shown);
}

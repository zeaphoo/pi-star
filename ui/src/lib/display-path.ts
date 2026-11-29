/**
 * Display-only path shortening for the settings panels. Nothing reads these
 * strings back: authorization and API calls always use the full path.
 */

/** A path with a macOS or Linux home folder shown as `~`. */
export function shortenPath(path: string | null | undefined): string {
  return (path ?? "").replace(/^\/(?:Users|home)\/[^/]+/, "~");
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

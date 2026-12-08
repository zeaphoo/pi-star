/**
 * Which file manager the "reveal" action talks to. The desktop shell reports
 * its platform through `__PI_STAR__`; a plain browser falls back to the UA, and
 * anything unknown gets the neutral "file manager" wording.
 *
 * @param {{ platform?: string | null, userAgent?: string | null }} [info]
 * @returns {"finder" | "explorer" | "file-manager"}
 */
export function fileManagerTarget(info = {}) {
  const platform = info.platform ?? null;
  if (platform === "macos") return "finder";
  if (platform === "windows") return "explorer";
  if (platform === "linux") return "file-manager";
  const userAgent = info.userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "finder";
  if (/Windows/i.test(userAgent)) return "explorer";
  return "file-manager";
}

/** The i18n key naming that platform's file manager. */
export function revealMenuLabelKey(info = {}) {
  switch (fileManagerTarget(info)) {
    case "finder":
      return "menu.revealInFinder";
    case "explorer":
      return "menu.revealInExplorer";
    default:
      return "menu.revealInFileManager";
  }
}

/**
 * Ask the server whether revealing applies to this page.
 *
 * The action runs on the machine that serves the page, so only a browser on
 * that machine (the desktop shell, or `localhost`) gets `supported: true`; a
 * remote browser is refused and must not be offered an action that would open
 * a window on the server. A failed request stays unknown, which keeps the
 * action: a later click then reports the real error.
 *
 * @param {typeof fetch} [fetcher]
 * @returns {Promise<{ supported?: boolean, reason?: string | null } | null>}
 */
export async function loadFileManagerSupport(fetcher = fetch) {
  try {
    const response = await fetcher("/api/open-in-explorer", { cache: "no-store" });
    if (!response.ok) return null;
    const info = await response.json();
    return info && typeof info.supported === "boolean" ? info : null;
  } catch {
    return null;
  }
}

/**
 * Whether the reveal action belongs in this page's file menu.
 *
 * @param {{ supported?: boolean } | null | undefined} info
 * @returns {boolean}
 */
export function revealApplies(info) {
  return info?.supported !== false;
}

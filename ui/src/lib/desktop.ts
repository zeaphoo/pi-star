/**
 * Desktop shell marker injected by `app/` before page scripts run.
 *
 * The object is read-only and the main webview has no shell command permissions
 * except the two read-only helpers the Linux WebView needs: reading a clipboard
 * image and telling WebKit the caret rectangle for IME candidate placement.
 * Keep this module free of `@tauri-apps/api` imports so the browser bundle stays
 * shell-agnostic.
 */

export interface PiStarDesktopBridge {
  version: number;
  desktop: true;
  platform: string;
  shell: "tauri";
  /** Debug shells keep the system context menu on surfaces without an app menu. */
  debug?: boolean;
}

declare global {
  interface Window {
    __PI_STAR__?: PiStarDesktopBridge;
    __TAURI__?: {
      core?: {
        invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
      };
    };
  }
}

export function desktopBridge(): PiStarDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.__PI_STAR__;
  if (!bridge || bridge.desktop !== true) return null;
  return bridge;
}

export function isDesktop(): boolean {
  return desktopBridge() !== null;
}

export function desktopPlatform(): string | null {
  return desktopBridge()?.platform ?? null;
}

/** The desktop shell command bridge, when the page runs inside it. */
export function desktopInvoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> | null {
  if (typeof window === "undefined") return null;
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== "function") return null;
  return invoke<T>(command, args);
}

export interface DesktopClipboardImage {
  data: string;
  mimeType: string;
}

/**
 * Read an image from the Linux desktop clipboard through the shell. WebKitGTK's
 * paste event does not expose clipboard images through `clipboardData.items`,
 * so the composer falls back to this after an empty paste.
 */
export async function readDesktopClipboardImage(): Promise<DesktopClipboardImage | null> {
  if (desktopPlatform() !== "linux") return null;
  const pending = desktopInvoke<DesktopClipboardImage | null>("read_clipboard_image");
  if (!pending) return null;
  try {
    return await pending;
  } catch {
    return null;
  }
}

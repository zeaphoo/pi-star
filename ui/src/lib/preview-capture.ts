/**
 * Pure geometry, filesystem-free transfer helpers and desktop bridge calls for
 * capturing the currently visible Web preview.
 *
 * Keep this module free of React and `@tauri-apps/api`: the browser bundle uses
 * the same code, and the shell bridge is reached through `desktop.ts`.
 */

import { apiFetch } from "./api-fetch";
import { desktopCaptureAvailable, desktopInvoke } from "./desktop";

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureViewport {
  width: number;
  height: number;
}

export interface CapturePoint {
  x: number;
  y: number;
}

export interface PreviewCaptureRequest {
  rect: CaptureRect;
  viewport: CaptureViewport;
}

export interface PreviewCaptureResult {
  pngBase64: string;
  width: number;
  height: number;
  clipboardCopied: boolean;
}

export type PreviewCaptureErrorCode =
  | "invalid-request"
  | "window-unavailable"
  | "platform-unsupported"
  | "capture-failed"
  | "image-too-large"
  | "unknown";

const ERROR_CODES = new Set<PreviewCaptureErrorCode>([
  "invalid-request",
  "window-unavailable",
  "platform-unsupported",
  "capture-failed",
  "image-too-large",
  "unknown",
]);

export class PreviewCaptureError extends Error {
  public readonly code: PreviewCaptureErrorCode;

  constructor(code: PreviewCaptureErrorCode, message?: string) {
    super(message ?? code);
    this.name = "PreviewCaptureError";
    this.code = code;
  }
}

/** Raw PNG response limit, matching the chat attachment limit. */
export const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
/** Maximum single edge of a captured PNG, in pixels. */
export const MAX_CAPTURE_DIMENSION = 8192;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isFiniteRect(rect: CaptureRect): boolean {
  return (
    rect !== null &&
    typeof rect === "object" &&
    isFiniteNumber(rect.x) &&
    isFiniteNumber(rect.y) &&
    isFiniteNumber(rect.width) &&
    isFiniteNumber(rect.height)
  );
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Intersection of two CSS-pixel rectangles; null when there is no positive area. */
export function intersectRects(a: CaptureRect, b: CaptureRect): CaptureRect | null {
  if (!isFiniteRect(a) || !isFiniteRect(b)) return null;
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = right - left;
  const height = bottom - top;
  if (!(width > 0) || !(height > 0)) return null;
  return { x: left, y: top, width, height };
}

/** Visible part of the iframe after all clipping ancestors and the window viewport. */
export function visibleRectFromRects(
  iframeRect: CaptureRect,
  clippingAncestorRects: readonly CaptureRect[],
  viewportRect: CaptureRect,
): CaptureRect | null {
  let visible = intersectRects(iframeRect, viewportRect);
  if (!visible) return null;
  for (const clipping of clippingAncestorRects) {
    visible = intersectRects(visible, clipping);
    if (!visible) return null;
  }
  return visible;
}

/** Normalize a drag from start to end into a positive-width rectangle. */
export function normalizeDragRect(start: CapturePoint, end: CapturePoint): CaptureRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

/** Clamp a rectangle to the bounds rectangle; the result may have zero area. */
export function clampRectToRect(rect: CaptureRect, bounds: CaptureRect): CaptureRect {
  if (!isFiniteRect(rect) || !isFiniteRect(bounds) || bounds.width <= 0 || bounds.height <= 0) {
    const safeX = isFiniteNumber(bounds?.x) ? bounds.x : 0;
    const safeY = isFiniteNumber(bounds?.y) ? bounds.y : 0;
    return { x: safeX, y: safeY, width: 0, height: 0 };
  }
  const minX = bounds.x;
  const minY = bounds.y;
  const maxX = bounds.x + bounds.width;
  const maxY = bounds.y + bounds.height;
  const x = clampNumber(rect.x, minX, maxX);
  const y = clampNumber(rect.y, minY, maxY);
  const right = clampNumber(rect.x + rect.width, minX, maxX);
  const bottom = clampNumber(rect.y + rect.height, minY, maxY);
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  };
}

/**
 * Convert a window-client selection into the request sent to the desktop shell.
 * Returns null for non-finite values, an empty viewport, or a selection that
 * clamps to less than 1×1 CSS pixels.
 */
export function selectionToCaptureRequest(
  selectionRect: CaptureRect,
  viewportWidth: number,
  viewportHeight: number,
): PreviewCaptureRequest | null {
  if (!isFiniteNumber(viewportWidth) || !isFiniteNumber(viewportHeight)) return null;
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;
  if (!isFiniteRect(selectionRect)) return null;
  if (!(selectionRect.width > 0) || !(selectionRect.height > 0)) return null;
  const viewport: CaptureViewport = { width: viewportWidth, height: viewportHeight };
  const rect = clampRectToRect(selectionRect, { x: 0, y: 0, width: viewportWidth, height: viewportHeight });
  if (!(rect.width >= 1) || !(rect.height >= 1)) return null;
  return { rect, viewport };
}

function rectFromDom(rect: { left: number; top: number; width: number; height: number }): CaptureRect {
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/**
 * Current visible rectangle of an iframe in window-client coordinates: the
 * intersection of its own box, every ancestor whose overflow clips on either
 * axis, and the window viewport.
 */
export function iframeVisibleRect(iframe: HTMLIFrameElement): CaptureRect | null {
  if (!iframe || typeof iframe.getBoundingClientRect !== "function") return null;
  const box = iframe.getBoundingClientRect();
  const iframeRect = rectFromDom(box);
  const view = typeof window !== "undefined" ? window : (iframe.ownerDocument?.defaultView ?? null);
  const clipping: CaptureRect[] = [];
  let ancestor = iframe.parentElement;
  while (ancestor) {
    const style =
      view?.getComputedStyle?.(ancestor) ??
      (typeof globalThis.getComputedStyle === "function" ? globalThis.getComputedStyle(ancestor) : null);
    if (style) {
      const overflow = style.overflow;
      const overflowX = style.overflowX ?? overflow ?? "visible";
      const overflowY = style.overflowY ?? overflow ?? "visible";
      if (overflowX !== "visible" || overflowY !== "visible") {
        const ancestorBox = ancestor.getBoundingClientRect();
        clipping.push(rectFromDom(ancestorBox));
      }
    }
    ancestor = ancestor.parentElement;
  }
  const viewportWidth =
    typeof view?.innerWidth === "number"
      ? view.innerWidth
      : typeof globalThis.innerWidth === "number"
        ? globalThis.innerWidth
        : 0;
  const viewportHeight =
    typeof view?.innerHeight === "number"
      ? view.innerHeight
      : typeof globalThis.innerHeight === "number"
        ? globalThis.innerHeight
        : 0;
  return visibleRectFromRects(iframeRect, clipping, {
    x: 0,
    y: 0,
    width: viewportWidth,
    height: viewportHeight,
  });
}

/** Decode a base64 string (optionally a data URL) into bytes. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (typeof base64 !== "string") throw new Error("invalid base64");
  const withoutPrefix = base64.replace(/^data:[^;,]+;base64,/, "");
  const clean = withoutPrefix.replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function blobFromBase64(base64: string, mime = "image/png"): Blob {
  return new Blob([base64ToBytes(base64)], { type: mime });
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Attachment file name for a captured image, e.g. `preview-capture-20261221-123456.png`. */
export function captureFileName(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());
  return `preview-capture-${year}${month}${day}-${hours}${minutes}${seconds}.png`;
}

/** Whether the desktop shell reports the preview-capture capability. */
export function supportsPreviewCapture(): boolean {
  return desktopCaptureAvailable();
}

/** Map shell errors, strings, or wrapped causes to a stable error code. */
export function previewCaptureErrorCode(error: unknown): PreviewCaptureErrorCode {
  if (error instanceof PreviewCaptureError) return error.code;
  let candidate: unknown = error;
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown; error?: unknown };
    if (typeof record.code === "string") candidate = record.code;
    else if (typeof record.error === "string") candidate = record.error;
    else if (typeof record.message === "string") candidate = record.message;
  }
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (ERROR_CODES.has(trimmed as PreviewCaptureErrorCode)) {
      return trimmed as PreviewCaptureErrorCode;
    }
    const match = trimmed.match(
      /(invalid-request|window-unavailable|platform-unsupported|capture-failed|image-too-large)\b/,
    );
    if (match) return match[1] as PreviewCaptureErrorCode;
  }
  return "unknown";
}

function asPreviewCaptureError(error: unknown): PreviewCaptureError {
  if (error instanceof PreviewCaptureError) return error;
  return new PreviewCaptureError(previewCaptureErrorCode(error));
}

function validDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** Ask the desktop shell to capture a clipped area of the main WebView. */
export async function capturePreview(request: PreviewCaptureRequest): Promise<PreviewCaptureResult> {
  if (!supportsPreviewCapture()) {
    throw new PreviewCaptureError("platform-unsupported");
  }
  const pending = desktopInvoke<PreviewCaptureResult>("preview_capture", { request });
  if (!pending) {
    throw new PreviewCaptureError("platform-unsupported");
  }
  let raw: unknown;
  try {
    raw = await pending;
  } catch (error) {
    throw asPreviewCaptureError(error);
  }
  if (!raw || typeof raw !== "object") {
    throw new PreviewCaptureError("unknown");
  }
  const result = raw as Partial<PreviewCaptureResult>;
  if (typeof result.pngBase64 !== "string" || typeof result.clipboardCopied !== "boolean") {
    throw new PreviewCaptureError("unknown");
  }
  if (!validDimension(result.width) || !validDimension(result.height)) {
    if (typeof result.width === "number" && typeof result.height === "number") {
      if (result.width > MAX_CAPTURE_DIMENSION || result.height > MAX_CAPTURE_DIMENSION) {
        throw new PreviewCaptureError("image-too-large");
      }
    }
    throw new PreviewCaptureError("unknown");
  }
  if (result.width > MAX_CAPTURE_DIMENSION || result.height > MAX_CAPTURE_DIMENSION) {
    throw new PreviewCaptureError("image-too-large");
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(result.pngBase64);
  } catch {
    throw new PreviewCaptureError("unknown");
  }
  if (bytes.length === 0) {
    throw new PreviewCaptureError("unknown");
  }
  if (bytes.length > MAX_CAPTURE_BYTES) {
    throw new PreviewCaptureError("image-too-large");
  }
  return {
    pngBase64: result.pngBase64,
    width: result.width,
    height: result.height,
    clipboardCopied: result.clipboardCopied,
  };
}

/** Fallback clipboard write through the page Clipboard API. */
export async function writeClipboardPng(blob: Blob): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.write) return false;
    if (typeof ClipboardItem === "undefined") return false;
    const item = new ClipboardItem({ "image/png": blob });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    return false;
  }
}

export interface SavedPreviewCapture {
  path: string;
  name: string;
  bytes: number;
  width: number;
  height: number;
}

/** Save a captured PNG into pi-star's temporary capture directory. */
export async function savePreviewCapture(blob: Blob): Promise<SavedPreviewCapture> {
  const response = await apiFetch("/api/previews/captures", {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: blob,
    timeoutMs: 30_000,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown } | null;
      if (body && typeof body.error === "string" && body.error.trim()) {
        message = body.error;
      }
    } catch {
      // Keep the HTTP status fallback when the error body is not JSON.
    }
    throw new Error(message);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Invalid response from preview capture save.");
  }
  if (!body || typeof body !== "object") {
    throw new Error("Invalid response from preview capture save.");
  }
  const saved = body as Partial<SavedPreviewCapture>;
  if (
    typeof saved.path !== "string" ||
    typeof saved.name !== "string" ||
    typeof saved.bytes !== "number" ||
    typeof saved.width !== "number" ||
    typeof saved.height !== "number"
  ) {
    throw new Error("Invalid response from preview capture save.");
  }
  return {
    path: saved.path,
    name: saved.name,
    bytes: saved.bytes,
    width: saved.width,
    height: saved.height,
  };
}

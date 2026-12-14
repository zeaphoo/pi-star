// The image viewer's zoom and pan arithmetic. Kept separate from the dialog so
// the rules — the zoom bounds, the wheel's speed and how a zoom stays anchored
// under the pointer — are testable without a browser.

export const IMAGE_ZOOM_MIN = 0.25;
export const IMAGE_ZOOM_MAX = 8;

export interface ImageTransform {
  /** 1 is the image's fitted size, the size it opens at. */
  scale: number;
  /** Pixels from the viewport's centre. */
  x: number;
  y: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampImageZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return clamp(scale, IMAGE_ZOOM_MIN, IMAGE_ZOOM_MAX);
}

/** The next scale a toolbar click or a keypress reaches. Steps grow as the image gets bigger. */
export function imageZoomStep(scale: number, direction: 1 | -1): number {
  const current = clampImageZoom(scale);
  const step = current < 2 ? 0.25 : current < 4 ? 0.5 : 1;
  return clampImageZoom(Math.round((current + direction * step) * 100) / 100);
}

/**
 * Zoom to `nextScale` while keeping the image point under `focus` fixed.
 * `focus` is relative to the viewport's centre, the same origin as x and y.
 * At or below the fitted size there is nothing to pan, so the image re-centres.
 */
export function zoomImageAt(transform: ImageTransform, nextScale: number, focus: Point): ImageTransform {
  const scale = clampImageZoom(nextScale);
  if (scale <= 1) return { scale, x: 0, y: 0 };
  const current = Math.max(transform.scale, IMAGE_ZOOM_MIN);
  const ratio = scale / current;
  return {
    scale,
    x: focus.x - (focus.x - transform.x) * ratio,
    y: focus.y - (focus.y - transform.y) * ratio,
  };
}

/**
 * Keep the image from being dragged off the viewport: when it is larger than
 * the viewport its edges stop at the viewport's edges, and when it is smaller
 * it stays centred.
 */
export function clampImagePan(transform: ImageTransform, image: ImageSize, viewport: ImageSize): ImageTransform {
  const scale = clampImageZoom(transform.scale);
  if (scale <= 1) return { scale, x: 0, y: 0 };
  const maxX = Math.max(0, (image.width * scale - viewport.width) / 2);
  const maxY = Math.max(0, (image.height * scale - viewport.height) / 2);
  return {
    scale,
    x: clamp(transform.x, -maxX, maxX),
    y: clamp(transform.y, -maxY, maxY),
  };
}

/**
 * How much a wheel event changes the zoom: exponential so notches feel even at
 * every scale, and faster for a trackpad pinch (which arrives as a ctrl wheel).
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch = false): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
  const delta = clamp(deltaY * unit, -240, 240);
  return Math.exp(-delta * (pinch ? 0.01 : 0.002));
}

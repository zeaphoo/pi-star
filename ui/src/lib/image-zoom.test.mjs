import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  IMAGE_ZOOM_MAX,
  IMAGE_ZOOM_MIN,
  clampImagePan,
  clampImageZoom,
  imageZoomStep,
  wheelZoomFactor,
  zoomImageAt,
} = await jiti.import("./image-zoom.ts");

test("zoom stays inside the viewer's bounds", () => {
  assert.equal(clampImageZoom(0.01), IMAGE_ZOOM_MIN);
  assert.equal(clampImageZoom(100), IMAGE_ZOOM_MAX);
  assert.equal(clampImageZoom(Number.NaN), 1);
});

test("toolbar steps are clean percentages and grow with the zoom", () => {
  assert.equal(imageZoomStep(1, 1), 1.25);
  assert.equal(imageZoomStep(1.25, 1), 1.5);
  assert.equal(imageZoomStep(1.75, 1), 2);
  assert.equal(imageZoomStep(2, 1), 2.5);
  assert.equal(imageZoomStep(4, 1), 5);
  assert.equal(imageZoomStep(1, -1), 0.75);
  assert.equal(imageZoomStep(IMAGE_ZOOM_MIN, -1), IMAGE_ZOOM_MIN);
  assert.equal(imageZoomStep(IMAGE_ZOOM_MAX, 1), IMAGE_ZOOM_MAX);
});

test("zooming around the pointer keeps the point under it in place", () => {
  const start = { scale: 1, x: 0, y: 0 };
  const focus = { x: 100, y: -50 };
  const next = zoomImageAt(start, 2, focus);
  assert.deepEqual(next, { scale: 2, x: -100, y: 50 });
  // The point under the focus began at (focus - pan) / scale and lands there again.
  for (const axis of ["x", "y"]) {
    const before = (focus[axis] - start[axis]) / start.scale;
    const after = (focus[axis] - next[axis]) / next.scale;
    assert.ok(Math.abs(before - after) < 1e-9);
  }
});

test("zooming back to the fitted size re-centres the image", () => {
  assert.deepEqual(zoomImageAt({ scale: 2, x: -80, y: 40 }, 1, { x: 30, y: 10 }), { scale: 1, x: 0, y: 0 });
  assert.deepEqual(zoomImageAt({ scale: 1, x: 0, y: 0 }, 0.5, { x: 30, y: 10 }), { scale: 0.5, x: 0, y: 0 });
});

test("panning stops at the image's edges and centres a smaller image", () => {
  const image = { width: 400, height: 200 };
  const viewport = { width: 300, height: 300 };
  assert.deepEqual(clampImagePan({ scale: 2, x: 500, y: -500 }, image, viewport), { scale: 2, x: 250, y: -50 });
  // At 1x the image fits, so there is nowhere to drag it.
  assert.deepEqual(clampImagePan({ scale: 1, x: 50, y: 20 }, image, viewport), { scale: 1, x: 0, y: 0 });
  // At 1.5x the height still fits the viewport, so only x can move.
  assert.deepEqual(clampImagePan({ scale: 1.5, x: 999, y: 30 }, image, viewport), { scale: 1.5, x: 150, y: 0 });
});

test("wheel zoom is exponential and faster for a trackpad pinch", () => {
  const up = wheelZoomFactor(-100, 0);
  const down = wheelZoomFactor(100, 0);
  assert.ok(up > 1);
  assert.ok(down < 1);
  assert.ok(Math.abs(up * down - 1) < 1e-9);
  assert.ok(wheelZoomFactor(-10, 0, true) > wheelZoomFactor(-10, 0));
  // A very large delta is capped instead of jumping across the whole range.
  assert.ok(wheelZoomFactor(100000, 0) > 0.5);
  assert.equal(wheelZoomFactor(100, 0), wheelZoomFactor(100, 0));
});

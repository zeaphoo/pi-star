import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const pc = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-capture.ts");
const {
  MAX_CAPTURE_BYTES,
  MAX_CAPTURE_DIMENSION,
  PreviewCaptureError,
  base64ToBytes,
  blobFromBase64,
  captureFileName,
  capturePreview,
  clampRectToRect,
  iframeVisibleRect,
  intersectRects,
  normalizeDragRect,
  savePreviewCapture,
  selectionToCaptureRequest,
  supportsPreviewCapture,
  visibleRectFromRects,
  writeClipboardPng,
} = pc;

function withWindow(value, run) {
  const previous = globalThis.window;
  globalThis.window = value;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    });
}

function withGlobal(name, value, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
}

const request = {
  rect: { x: 10, y: 20, width: 300, height: 200 },
  viewport: { width: 800, height: 600 },
};

test("intersectRects returns the overlap or null for empty/invalid rects", () => {
  assert.deepEqual(
    intersectRects({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 60, width: 100, height: 100 }),
    { x: 50, y: 60, width: 50, height: 40 },
  );
  assert.equal(intersectRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), null);
  assert.equal(intersectRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 30, y: 30, width: 10, height: 10 }), null);
  assert.equal(intersectRects({ x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), null);
  assert.equal(intersectRects({ x: Number.NaN, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), null);
});

test("visibleRectFromRects applies scroll, dock and fixed-device clipping plus viewport", () => {
  const visible = visibleRectFromRects(
    { x: -50, y: 80, width: 1000, height: 2000 },
    [
      { x: 0, y: 100, width: 800, height: 500 }, // preview-surface scroll clip
      { x: 50, y: 50, width: 600, height: 300 }, // dock / fixed device frame clip
    ],
    { x: 0, y: 0, width: 800, height: 600 },
  );
  assert.deepEqual(visible, { x: 50, y: 100, width: 600, height: 250 });
});

test("visibleRectFromRects returns null when scrolled out or any clip has zero area", () => {
  assert.equal(
    visibleRectFromRects(
      { x: 0, y: 700, width: 300, height: 200 },
      [{ x: 0, y: 0, width: 800, height: 600 }],
      { x: 0, y: 0, width: 800, height: 600 },
    ),
    null,
  );
  assert.equal(
    visibleRectFromRects(
      { x: 10, y: 10, width: 100, height: 100 },
      [{ x: 20, y: 20, width: 0, height: 50 }],
      { x: 0, y: 0, width: 800, height: 600 },
    ),
    null,
  );
});

test("normalizeDragRect handles all drag directions and zero-distance drags", () => {
  assert.deepEqual(normalizeDragRect({ x: 100, y: 80 }, { x: 20, y: 200 }), {
    x: 20,
    y: 80,
    width: 80,
    height: 120,
  });
  assert.deepEqual(normalizeDragRect({ x: 20, y: 200 }, { x: 100, y: 80 }), {
    x: 20,
    y: 80,
    width: 80,
    height: 120,
  });
  assert.deepEqual(normalizeDragRect({ x: 5, y: 5 }, { x: 5, y: 5 }), { x: 5, y: 5, width: 0, height: 0 });
});

test("clampRectToRect keeps only the overlapping bounds", () => {
  const bounds = { x: 0, y: 0, width: 100, height: 80 };
  assert.deepEqual(clampRectToRect({ x: -20, y: -10, width: 150, height: 200 }, bounds), {
    x: 0,
    y: 0,
    width: 100,
    height: 80,
  });
  assert.deepEqual(clampRectToRect({ x: 50, y: 40, width: 100, height: 100 }, bounds), {
    x: 50,
    y: 40,
    width: 50,
    height: 40,
  });
  const outside = clampRectToRect({ x: 200, y: 200, width: 10, height: 10 }, bounds);
  assert.equal(outside.width, 0);
  assert.equal(outside.height, 0);
});

test("selectionToCaptureRequest clamps, maps viewport and rejects invalid selections", () => {
  assert.deepEqual(selectionToCaptureRequest({ x: 10, y: 20, width: 300, height: 200 }, 800, 600), {
    rect: { x: 10, y: 20, width: 300, height: 200 },
    viewport: { width: 800, height: 600 },
  });
  assert.deepEqual(selectionToCaptureRequest({ x: -30, y: 500, width: 100, height: 300 }, 800, 600), {
    rect: { x: 0, y: 500, width: 70, height: 100 },
    viewport: { width: 800, height: 600 },
  });
  // Less than 1×1 CSS pixels after clamping is not capturable.
  assert.equal(selectionToCaptureRequest({ x: 0, y: 0, width: 0.5, height: 10 }, 800, 600), null);
  assert.equal(selectionToCaptureRequest({ x: 900, y: 900, width: 20, height: 20 }, 800, 600), null);
  assert.equal(selectionToCaptureRequest({ x: 0, y: 0, width: 10, height: 10 }, 0, 600), null);
  assert.equal(selectionToCaptureRequest({ x: 0, y: 0, width: 10, height: 10 }, 800, Number.POSITIVE_INFINITY), null);
  assert.equal(selectionToCaptureRequest({ x: Number.NaN, y: 0, width: 10, height: 10 }, 800, 600), null);
});

test("base64 helpers, capture file names and limit constants", async () => {
  assert.equal(MAX_CAPTURE_BYTES, 10 * 1024 * 1024);
  assert.equal(MAX_CAPTURE_DIMENSION, 8192);
  assert.equal(new TextDecoder().decode(base64ToBytes("aGVsbG8=")), "hello");
  assert.equal(new TextDecoder().decode(base64ToBytes("data:text/plain;base64,aGVsbG8=")), "hello");
  const blob = blobFromBase64("aGVsbG8=");
  assert.equal(blob.type, "image/png");
  assert.equal(await blob.text(), "hello");
  const typed = blobFromBase64("aGVsbG8=", "image/jpeg");
  assert.equal(typed.type, "image/jpeg");
  assert.equal(captureFileName(new Date(2026, 0, 2, 3, 4, 5)), "preview-capture-20260102-030405.png");
});

test("iframeVisibleRect intersects the iframe, clipping ancestors and window viewport", async () => {
  const styleMap = new Map();
  const viewport = { innerWidth: 800, innerHeight: 600, getComputedStyle: (el) => styleMap.get(el) };
  const outer = {
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 900 }),
  };
  const clipped = {
    parentElement: outer,
    getBoundingClientRect: () => ({ left: 10, top: 100, width: 400, height: 300 }),
  };
  const iframe = {
    parentElement: clipped,
    getBoundingClientRect: () => ({ left: -20, top: 50, width: 900, height: 700 }),
  };
  styleMap.set(outer, { overflowX: "visible", overflowY: "visible" });
  styleMap.set(clipped, { overflowX: "auto", overflowY: "visible" });

  await withWindow(viewport, () => {
    assert.deepEqual(iframeVisibleRect(iframe), { x: 10, y: 100, width: 400, height: 300 });
  });

  styleMap.set(clipped, { overflowX: "visible", overflowY: "visible" });
  await withWindow(viewport, () => {
    assert.deepEqual(iframeVisibleRect(iframe), { x: 0, y: 50, width: 800, height: 550 });
  });

  const hidden = {
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 700, width: 100, height: 100 }),
  };
  await withWindow(viewport, () => {
    assert.equal(iframeVisibleRect(hidden), null);
  });
});

test("browser and old desktop shells report capture unsupported", async () => {
  await withWindow({}, async () => {
    assert.equal(supportsPreviewCapture(), false);
    await assert.rejects(
      capturePreview(request),
      (error) => error instanceof PreviewCaptureError && error.code === "platform-unsupported",
    );
  });
  await withWindow(
    { __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri" } },
    async () => {
      assert.equal(supportsPreviewCapture(), false);
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === "platform-unsupported",
      );
    },
  );
  await withWindow(
    {
      __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: false },
      __TAURI__: { core: { invoke: async () => assert.fail("must not invoke") } },
    },
    async () => {
      assert.equal(supportsPreviewCapture(), false);
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === "platform-unsupported",
      );
    },
  );
});

test("capturePreview invokes preview_capture with the request and validates the result", async () => {
  let seenCommand;
  let seenArgs;
  const pngBase64 = Buffer.from([1, 2, 3, 4]).toString("base64");
  const windowValue = {
    __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true },
    __TAURI__: {
      core: {
        invoke: async (command, args) => {
          seenCommand = command;
          seenArgs = args;
          return { pngBase64, width: 320, height: 200, clipboardCopied: true };
        },
      },
    },
  };
  await withWindow(windowValue, async () => {
    assert.equal(supportsPreviewCapture(), true);
    const result = await capturePreview(request);
    assert.equal(seenCommand, "preview_capture");
    assert.deepEqual(seenArgs, { request });
    assert.deepEqual(result, { pngBase64, width: 320, height: 200, clipboardCopied: true });
  });
});

test("capturePreview maps shell errors to stable PreviewCaptureError codes", async () => {
  const codes = ["invalid-request", "window-unavailable", "platform-unsupported", "capture-failed", "image-too-large"];
  for (const code of codes) {
    const windowValue = {
      __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true },
      __TAURI__: { core: { invoke: async () => Promise.reject(code) } },
    };
    await withWindow(windowValue, async () => {
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === code,
      );
    });
  }
  const unknownWindow = {
    __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true },
    __TAURI__: { core: { invoke: async () => Promise.reject(new Error("something unexpected")) } },
  };
  await withWindow(unknownWindow, async () => {
    await assert.rejects(
      capturePreview(request),
      (error) => error instanceof PreviewCaptureError && error.code === "unknown",
    );
  });
  const wrappedWindow = {
    __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true },
    __TAURI__: { core: { invoke: async () => Promise.reject({ message: "capture-failed" }) } },
  };
  await withWindow(wrappedWindow, async () => {
    await assert.rejects(
      capturePreview(request),
      (error) => error instanceof PreviewCaptureError && error.code === "capture-failed",
    );
  });
});

test("capturePreview rejects malformed, oversized or over-dimension results", async () => {
  const pngBase64 = Buffer.from([1, 2, 3]).toString("base64");
  const invokeReturning = (value) => ({
    __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true },
    __TAURI__: { core: { invoke: async () => value } },
  });
  const invalidValues = [
    null,
    { width: 10, height: 10, clipboardCopied: true },
    { pngBase64, width: 0, height: 10, clipboardCopied: true },
    { pngBase64, width: 10, height: 1.5, clipboardCopied: true },
    { pngBase64, width: 10, height: 10, clipboardCopied: "yes" },
    { pngBase64: "not base64!!!", width: 10, height: 10, clipboardCopied: true },
    { pngBase64: "", width: 10, height: 10, clipboardCopied: true },
  ];
  for (const value of invalidValues) {
    await withWindow(invokeReturning(value), async () => {
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === "unknown",
      );
    });
  }
  await withWindow(
    invokeReturning({ pngBase64, width: MAX_CAPTURE_DIMENSION + 1, height: 10, clipboardCopied: true }),
    async () => {
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === "image-too-large",
      );
    },
  );
  const huge = Buffer.alloc(MAX_CAPTURE_BYTES + 1).toString("base64");
  await withWindow(
    invokeReturning({ pngBase64: huge, width: 10, height: 10, clipboardCopied: false }),
    async () => {
      await assert.rejects(
        capturePreview(request),
        (error) => error instanceof PreviewCaptureError && error.code === "image-too-large",
      );
    },
  );
});

test("writeClipboardPng uses ClipboardItem and reports unavailable or failed writes", async () => {
  const blob = blobFromBase64("aGVsbG8=");
  await withGlobal("navigator", {}, async () => {
    assert.equal(await writeClipboardPng(blob), false);
  });

  let written = null;
  class FakeClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  await withGlobal("ClipboardItem", FakeClipboardItem, async () => {
    await withGlobal(
      "navigator",
      {
        clipboard: {
          write: async (items) => {
            written = items;
          },
        },
      },
      async () => {
        assert.equal(await writeClipboardPng(blob), true);
        assert.equal(written.length, 1);
        assert.equal(written[0].data["image/png"], blob);
      },
    );
    await withGlobal(
      "navigator",
      { clipboard: { write: async () => Promise.reject(new Error("denied")) } },
      async () => {
        assert.equal(await writeClipboardPng(blob), false);
      },
    );
  });
});

test("savePreviewCapture posts raw PNG bytes and parses success or readable errors", async () => {
  const blob = blobFromBase64("aGVsbG8=");
  const originalFetch = globalThis.fetch;
  try {
    let seen;
    globalThis.fetch = async (url, init) => {
      seen = { url, init };
      return {
        ok: true,
        status: 200,
        async json() {
          return { path: "/data/tmp/preview-captures/a.png", name: "a.png", bytes: 5, width: 10, height: 20 };
        },
      };
    };
    const saved = await savePreviewCapture(blob);
    assert.equal(seen.url, "/api/previews/captures");
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers["Content-Type"], "image/png");
    assert.equal(seen.init.body, blob);
    assert.deepEqual(saved, {
      path: "/data/tmp/preview-captures/a.png",
      name: "a.png",
      bytes: 5,
      width: 10,
      height: 20,
    });

    globalThis.fetch = async () => ({
      ok: false,
      status: 413,
      async json() {
        return { error: "PNG too large" };
      },
    });
    await assert.rejects(savePreviewCapture(blob), /PNG too large/);

    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      async json() {
        throw new Error("not json");
      },
    });
    await assert.rejects(savePreviewCapture(blob), /HTTP 500/);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return { path: 1 };
      },
    });
    await assert.rejects(savePreviewCapture(blob), /Invalid response/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

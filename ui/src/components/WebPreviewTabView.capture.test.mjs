import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ShortcutsContext, createFallbackApi } = await jiti.import("@/hooks/shortcuts-context");
const { WebPreviewTabView } = await jiti.import("./WebPreviewTabView.tsx");
const { getLocalePlugin, getSupportedLocales } = await jiti.import("@/lib/i18n/registry");

const h = React.createElement;
const noop = () => {};
const noopAttach = () => ({ accepted: 1, reason: null });
const baseApi = createFallbackApi();
const desktopApi = {
  ...baseApi,
  platform: "linux",
  preset: "desktop",
  keycap: () => "Ctrl+Shift+S",
  ariaKeyShortcuts: () => "Control+Shift+S",
};
const tab = { id: "web:test", kind: "web", title: "", url: "http://localhost:5173/", device: "fit", mode: "auto" };

async function withWindow(value, run) {
  const previous = globalThis.window;
  if (value === undefined) delete globalThis.window;
  else globalThis.window = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

function render(props = {}) {
  return renderToStaticMarkup(
    h(
      I18nProvider,
      null,
      h(
        ShortcutsContext.Provider,
        { value: desktopApi },
        h(WebPreviewTabView, {
          root: "/tmp/proj",
          tab,
          isMobile: false,
          active: true,
          captureHost: "main",
          suggestions: [],
          onChange: noop,
          onAttachImages: noopAttach,
          ...props,
        }),
      ),
    ),
  );
}

test("browsers and old desktop shells render no capture button or capture UI", async () => {
  const browser = await withWindow(undefined, () => render());
  assert.doesNotMatch(browser, /preview-capture/);
  assert.doesNotMatch(browser, /Capture preview/);

  const oldShell = await withWindow(
    { __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: false } },
    () => render(),
  );
  assert.doesNotMatch(oldShell, /preview-capture-button/);
  assert.doesNotMatch(oldShell, /aria-label="Capture preview"/);

  const desktop = await withWindow(
    { __PI_STAR__: { version: 1, desktop: true, platform: "linux", shell: "tauri", capture: true } },
    () => render(),
  );
  assert.match(desktop, /class="preview-icon-button preview-capture-button"/);
  assert.match(desktop, /aria-label="Capture preview"/);
  assert.match(desktop, /title="Capture preview \(Ctrl\+Shift\+S\)"/);
  assert.match(desktop, /aria-keyshortcuts="Control\+Shift\+S"/);
  // Not loaded yet: the entry exists but stays disabled.
  assert.match(desktop, /preview-capture-button"[^>]*disabled=""/);
});

test("capture overlay, result bar and save errors use the desktop-only strings in every locale", async () => {
  const keys = [
    "preview.capture",
    "preview.capture.hint",
    "preview.capture.focusHint",
    "preview.capture.capturing",
    "preview.capture.failed",
    "preview.capture.error.invalidRequest",
    "preview.capture.error.windowUnavailable",
    "preview.capture.error.platformUnsupported",
    "preview.capture.error.captureFailed",
    "preview.capture.error.imageTooLarge",
    "preview.capture.error.unknown",
    "preview.capture.result",
    "preview.capture.thumbnailAlt",
    "preview.capture.clipboardCopied",
    "preview.capture.clipboardFailed",
    "preview.capture.insertChat",
    "preview.capture.inserted",
    "preview.capture.insertLimit",
    "preview.capture.insertUnavailable",
    "preview.capture.insertInvalid",
    "preview.capture.saveTemp",
    "preview.capture.saving",
    "preview.capture.saved",
    "preview.capture.copyPath",
    "preview.capture.pathCopied",
    "preview.capture.saveFailed",
    "preview.capture.close",
    "preview.capture.size",
  ];
  for (const locale of getSupportedLocales()) {
    const messages = getLocalePlugin(locale).messages;
    for (const key of keys) {
      assert.ok(typeof messages[key] === "string" && messages[key].length > 0, `${locale}.${key}`);
    }
  }
  const source = readFileSync(new URL("./WebPreviewTabView.tsx", import.meta.url), "utf8");
  for (const key of keys.filter((key) => key !== "preview.capture.capturing")) {
    assert.ok(source.includes(key), `WebPreviewTabView.tsx does not use ${key}`);
  }
  assert.match(source, /shortcutTitle\(t\("preview\.capture"\), shortcuts\.keycap\("preview\.capture"\)\)/);
});

test("selection keys are intercepted locally and capture hides transient UI before two frames", () => {
  const source = readFileSync(new URL("./WebPreviewTabView.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(phase !== "selecting"\) return;/);
  assert.match(source, /window\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(source, /event\.preventDefault\(\);/);
  assert.match(source, /event\.stopPropagation\(\);/);
  assert.match(source, /event\.stopImmediatePropagation\(\);/);
  assert.match(source, /event\.key === "Escape"/);
  assert.match(source, /event\.key === "Enter"/);
  assert.match(source, /cancelSelection\(true\)/);
  assert.match(source, /beginCapture\(overlayRect\)/);

  assert.match(source, /await nextAnimationFrame\(\);\s*await nextAnimationFrame\(\);/);
  assert.match(source, /capturePreview\(request\)/);
  assert.match(source, /requestSeqRef\.current/);
  assert.match(source, /if \(seq !== requestSeqRef\.current \|\| !activeRef\.current\) return;/);
  assert.match(source, /writeClipboardPng\(blob\)/);
  assert.match(source, /URL\.revokeObjectURL/);
  assert.match(source, /savePreviewCapture\(current\.blob\)/);
  assert.match(source, /copyText\(path\)/);
  assert.match(source, /onAttachImages\s*\?\s*onAttachImages\(\[file\]\)/);
  assert.match(source, /registerPreviewCaptureTarget\(/);
  assert.match(source, /touchPreviewCaptureTarget\(captureTargetId\)/);
  assert.match(source, /refreshPreviewCaptureTargets\(\)/);
  assert.match(source, /CLICK_MOVE_THRESHOLD = 4/);
  assert.match(source, /clampRectToRect\(normalizeDragRect\(drag\.start, end\), overlayRect\)/);
});

test("preview workspace and dock wiring propagate active, host and image insertion", () => {
  const workspace = readFileSync(new URL("./PreviewWorkspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /captureHost\?: "main" \| "dock"/);
  assert.match(workspace, /captureHost = "main"/);
  assert.match(workspace, /active=\{active && selected\}/);
  assert.match(workspace, /captureHost=\{captureHost\}/);
  assert.match(workspace, /onAttachImages=\{onAttachImages\}/);

  const dock = readFileSync(new URL("./DockNodeView.tsx", import.meta.url), "utf8");
  assert.match(dock, /captureHost="dock"/);
  assert.match(dock, /onAttachImages=\{onAttachImages\}/);

  const rightDock = readFileSync(new URL("./RightDock.tsx", import.meta.url), "utf8");
  assert.match(rightDock, /onAttachImages\?: \(files: File\[\]\) => AddImagesResult/);
  assert.match(rightDock, /onAttachImages=\{onAttachImages\}/);
});

test("preview capture styles keep the bar height and use tokens for the overlay and result bar", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const workspace = css.match(/\n\.preview-workspace \{([^}]*)\}/)?.[1] ?? "";
  assert.match(workspace, /position: relative;/);
  const overlay = css.match(/\n\.preview-capture-overlay \{([^}]*)\}/)?.[1] ?? "";
  assert.match(overlay, /position: fixed;/);
  assert.match(overlay, /z-index: \d+;/);
  const result = css.match(/\n\.preview-capture-result \{([^}]*)\}/)?.[1] ?? "";
  assert.match(result, /position: absolute;/);
  assert.match(result, /right: 12px;/);
  assert.match(result, /bottom: 12px;/);
  assert.match(result, /flex-wrap: wrap;/);
  const captureCss = css.slice(css.indexOf(".preview-capture-overlay"), css.indexOf("/* Preview tabs:"));
  assert.doesNotMatch(captureCss, /border-(?:Left|Right)/, "capture controls add no side dividers");
  assert.match(captureCss, /color: var\(--danger\);/);
  assert.match(captureCss, /color: var\(--warning\);/);
  assert.match(captureCss, /color: var\(--success\);/);
});

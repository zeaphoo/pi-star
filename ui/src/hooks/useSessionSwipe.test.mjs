import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { useSessionSwipe } = await jiti.import("./useSessionSwipe.ts");

function setup({ enabled = true } = {}) {
  let api = null;
  let opened = 0;
  function Probe() {
    api = useSessionSwipe(enabled, () => { opened += 1; });
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));
  return { api, opened: () => opened };
}

let scroll;
let root;
let target;

test("a right swipe in a portrait phone's transcript opens the sessions drawer", (t) => {
  const original = {
    window: globalThis.window,
    document: globalThis.document,
    Element: globalThis.Element,
    getComputedStyle: globalThis.getComputedStyle,
  };
  t.after(() => Object.assign(globalThis, original));

  globalThis.Element = class {};
  root = new globalThis.Element();
  scroll = new globalThis.Element();
  target = new globalThis.Element();
  target.closest = (selector) => (selector === "[data-chat-scroll]" ? scroll : null);
  root.contains = (node) => node === root || node === target || node === scroll;
  globalThis.window = {
    innerWidth: 400,
    visualViewport: { scale: 1 },
    matchMedia: (query) => ({ matches: query === "(orientation: portrait)" }),
  };
  globalThis.document = {
    documentElement: { matches: () => false },
    getSelection: () => ({ isCollapsed: true }),
    querySelector: () => null,
  };
  globalThis.getComputedStyle = () => ({ overflowX: "visible" });

  const { api, opened } = setup();
  const start = { pointerType: "touch", isPrimary: true, clientX: 100, clientY: 100, timeStamp: 0, target, currentTarget: root };
  api.onPointerDownCapture(start);
  api.onTouchStartCapture({ type: "touchstart", touches: [{ clientX: 100, clientY: 100 }], changedTouches: [], timeStamp: 0 });
  api.onTouchMoveCapture({ type: "touchmove", touches: [{ clientX: 150, clientY: 103 }], changedTouches: [], timeStamp: 50 });
  api.onTouchEndCapture({ type: "touchend", touches: [], changedTouches: [{ clientX: 190, clientY: 106 }], timeStamp: 200 });
  assert.equal(opened(), 1);
});

test("a swipe that starts near the screen edge or on a control is ignored", (t) => {
  const original = {
    window: globalThis.window,
    document: globalThis.document,
    Element: globalThis.Element,
    getComputedStyle: globalThis.getComputedStyle,
  };
  t.after(() => Object.assign(globalThis, original));

  globalThis.Element = class {};
  root = new globalThis.Element();
  scroll = new globalThis.Element();
  target = new globalThis.Element();
  target.closest = (selector) => (selector === "[data-chat-scroll]" ? scroll : null);
  root.contains = (node) => node === root || node === target || node === scroll;
  globalThis.window = {
    innerWidth: 400,
    visualViewport: { scale: 1 },
    matchMedia: (query) => ({ matches: query === "(orientation: portrait)" }),
  };
  globalThis.document = {
    documentElement: { matches: () => false },
    getSelection: () => ({ isCollapsed: true }),
    querySelector: () => null,
  };
  globalThis.getComputedStyle = () => ({ overflowX: "visible" });

  const { api, opened } = setup();
  const swipe = (x, endX) => {
    api.onPointerDownCapture({ pointerType: "touch", isPrimary: true, clientX: x, clientY: 100, timeStamp: 0, target, currentTarget: root });
    api.onTouchStartCapture({ type: "touchstart", touches: [{ clientX: x, clientY: 100 }], changedTouches: [], timeStamp: 0 });
    api.onTouchEndCapture({ type: "touchend", touches: [], changedTouches: [{ clientX: endX, clientY: 104 }], timeStamp: 200 });
  };
  swipe(10, 120);  // inside the 32px edge gutter
  swipe(380, 160); // starts in the right gutter
  assert.equal(opened(), 0);

  target.closest = (selector) => (selector === "[data-chat-scroll]" ? scroll : (selector.includes("pre") ? {} : null));
  swipe(100, 190); // starts on a code block
  assert.equal(opened(), 0);
});

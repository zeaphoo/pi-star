import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createStoredChoice } = await jiti.import("./stored-choice.ts");

/** A browser for one fixture: storage that can refuse writes, and a storage event. */
function browser({ initial = {}, refuseWrites = false } = {}) {
  const stored = new Map(Object.entries(initial));
  const handlers = new Map();
  const applied = [];
  const window = {
    localStorage: {
      getItem(key) { return stored.get(key) ?? null; },
      setItem(key, value) {
        if (refuseWrites) throw new Error("storage disabled");
        stored.set(key, value);
      },
      removeItem(key) { stored.delete(key); },
    },
    addEventListener(type, handler) { handlers.set(type, handler); },
    removeEventListener(type) { handlers.delete(type); },
  };
  return {
    stored,
    applied,
    install() { globalThis.window = window; },
    dispatch(key) { handlers.get("storage")?.({ key }); },
    listening() { return handlers.has("storage"); },
  };
}

const choice = (browser, extra = {}) => createStoredChoice({
  key: "pi-test-choice",
  fallback: "off",
  parse: (raw) => (raw === "on" || raw === "off" ? raw : undefined),
  apply: (value) => browser.applied.push(value),
  ...extra,
});

test("a missing or unknown value is the default, and the choice is applied on first read", () => {
  const first = browser();
  first.install();
  assert.equal(choice(first).get(), "off");
  assert.deepEqual(first.applied, ["off"]);

  const unknown = browser({ initial: { "pi-test-choice": "banana" } });
  unknown.install();
  assert.equal(choice(unknown).get(), "off");
});

test("setting stores the value, applies it, and the default removes the key", () => {
  const b = browser();
  b.install();
  const store = choice(b);
  store.set("on");
  assert.equal(b.stored.get("pi-test-choice"), "on");
  assert.equal(store.get(), "on");
  store.set("off");
  assert.equal(b.stored.has("pi-test-choice"), false, "the default is the absence of the key");
  assert.deepEqual(b.applied, ["off", "on", "off"]);
});

test("a browser that refuses to save keeps the choice in memory", () => {
  const b = browser({ refuseWrites: true });
  b.install();
  const store = choice(b);
  store.set("on");
  assert.equal(store.get(), "on");
  assert.equal(b.stored.has("pi-test-choice"), false);
});

test("another tab's write reaches this one, once it is subscribed", () => {
  const b = browser();
  b.install();
  const store = choice(b);
  const seen = [];
  assert.equal(b.listening(), false, "nothing is listened for until a consumer subscribes");
  const unsubscribe = store.subscribe(() => seen.push(store.get()));
  assert.equal(b.listening(), true);
  b.stored.set("pi-test-choice", "on");
  b.dispatch("pi-test-choice");
  assert.deepEqual(seen, ["on"]);
  // An unrelated key changes nothing.
  b.dispatch("something-else");
  assert.equal(seen.length, 1);
  unsubscribe();
  assert.equal(b.listening(), false, "the last unsubscribe stops listening");
});

test("`accept` keeps a stale write from another tab out", () => {
  const b = browser({ initial: { "pi-test-choice": "on" } });
  b.install();
  let allowed = true;
  const store = choice(b, { accept: () => allowed });
  const seen = [];
  store.subscribe(() => seen.push(store.get()));
  b.stored.set("pi-test-choice", "off");
  allowed = false;
  b.dispatch("pi-test-choice");
  assert.deepEqual(seen, []);
  allowed = true;
  b.dispatch("pi-test-choice");
  assert.deepEqual(seen, ["off"]);
});

test("server rendering answers the default and touches no browser API", () => {
  const previous = globalThis.window;
  delete globalThis.window;
  try {
    const store = createStoredChoice({
      key: "pi-test-choice",
      fallback: "off",
      parse: () => undefined,
      apply: () => { throw new Error("no document on the server"); },
    });
    assert.equal(store.get(), "off");
  } finally {
    globalThis.window = previous;
  }
});
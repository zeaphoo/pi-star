import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";

const STORAGE_KEY = "pi-enter-send-mode";
const source = readFileSync(new URL("./useEnterSendMode.ts", import.meta.url), "utf8");
const script = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText);

function fixture({ initial, refusesWrites = false } = {}) {
  const stored = new Map(initial === undefined ? [] : [[STORAGE_KEY, initial]]);
  const handlers = new Map();
  const localStorage = {
    getItem(key) { return stored.get(key) ?? null; },
    setItem(key, value) {
      // A browser can refuse storage (private mode, quota); the choice still
      // applies in memory.
      if (refusesWrites) throw new Error("storage disabled");
      stored.set(key, value);
    },
    removeItem(key) { stored.delete(key); },
  };
  const exported = {};
  script.runInNewContext({
    exports: exported,
    require(id) {
      // As React does: subscribe on mount, re-read the snapshot.
      if (id === "react") {
        return { useSyncExternalStore: (subscribe, getSnapshot) => { subscribe(() => {}); return getSnapshot(); } };
      }
      // The store is tested on its own (lib/stored-choice.test.mjs); here it
      // stands in against this fixture's window, so the hook's own mapping —
      // what it parses, what it applies — is what these tests check.
      if (id === "@/lib/stored-choice") {
        return {
          createStoredChoice(options) {
            let current = options.fallback;
            try {
              const raw = localStorage.getItem(options.key);
              if (raw !== null) current = options.parse(raw) ?? options.fallback;
            } catch {}
            options.apply?.(current);
            return {
              get: () => current,
              set(next) {
                current = next;
                options.apply?.(next);
                try {
                  if (next === options.fallback) localStorage.removeItem(options.key);
                  else localStorage.setItem(options.key, String(next));
                } catch {}
              },
              subscribe() { return () => {}; },
              use: () => current,
            };
          },
        };
      }
      throw new Error(`Unexpected import ${id}`);
    },
    window: {
      localStorage,
      addEventListener(type, handler) { handlers.set(type, handler); },
      removeEventListener(type) { handlers.delete(type); },
    },
  });
  return { ...exported, stored, handlers };
}

test("Enter sends by default", () => {
  const store = fixture();
  assert.equal(store.useEnterSendMode(), "enter");
});

test("a stored choice is read on mount", () => {
  const store = fixture({ initial: "ctrlEnter" });
  assert.equal(store.useEnterSendMode(), "ctrlEnter");
});

test("changing the choice persists it", () => {
  const store = fixture();
  store.setEnterSendMode("ctrlEnter");
  assert.equal(store.useEnterSendMode(), "ctrlEnter");
  assert.equal(store.stored.get(STORAGE_KEY), "ctrlEnter");
});

test("a choice the browser refused to save still applies until a reload", () => {
  const store = fixture({ refusesWrites: true });
  store.setEnterSendMode("ctrlEnter");
  assert.equal(store.useEnterSendMode(), "ctrlEnter");
});

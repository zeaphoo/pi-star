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

function fixture({ initial, mobile = false, refusesWrites = false } = {}) {
  const stored = new Map(initial === undefined ? [] : [[STORAGE_KEY, initial]]);
  const localStorage = {
    getItem(key) { return stored.get(key) ?? null; },
    setItem(key, value) {
      if (refusesWrites) throw new Error("storage disabled");
      stored.set(key, value);
    },
    removeItem(key) { stored.delete(key); },
  };
  const viewport = { mobile };
  const exported = {};
  script.runInNewContext({
    exports: exported,
    require(id) {
      if (id === "react") {
        return { useSyncExternalStore: (subscribe, getSnapshot) => { subscribe(() => {}); return getSnapshot(); } };
      }
      if (id === "@/lib/stored-choice") {
        return {
          createStoredChoice(options) {
            let current = options.fallback;
            try {
              const raw = localStorage.getItem(options.key);
              if (raw !== null) current = options.parse(raw) ?? options.fallback;
            } catch {}
            const listeners = new Set();
            return {
              get: () => current,
              set(next) {
                if (next === current) return;
                current = next;
                try {
                  if (options.removeWhenDefault && next === options.fallback) localStorage.removeItem(options.key);
                  else localStorage.setItem(options.key, String(next));
                } catch {}
                for (const listener of listeners) listener();
              },
              subscribe(listener) {
                listeners.add(listener);
                return () => listeners.delete(listener);
              },
              use: () => current,
            };
          },
        };
      }
      if (id === "@/hooks/useIsMobile") {
        return { useIsMobile: () => viewport.mobile };
      }
      throw new Error(`Unexpected import ${id}`);
    },
  });
  return { ...exported, stored, viewport };
}

test("without a choice on this browser, Enter sends on a desktop and Ctrl/Cmd+Enter on a phone", () => {
  assert.equal(fixture().useEnterSendMode(), "enter");
  assert.equal(fixture({ mobile: true }).useEnterSendMode(), "ctrlEnter");
  assert.equal(fixture({ mobile: true, initial: "bogus" }).useEnterSendMode(), "ctrlEnter");
});

test("a Send key chosen on this browser applies on a phone too", () => {
  assert.equal(fixture({ mobile: true, initial: "enter" }).useEnterSendMode(), "enter");
  assert.equal(fixture({ initial: "ctrlEnter" }).useEnterSendMode(), "ctrlEnter");

  const phone = fixture({ mobile: true });
  phone.setEnterSendMode("enter");
  assert.equal(phone.stored.get(STORAGE_KEY), "enter", "picking Enter on a phone is stored");
  assert.equal(phone.useEnterSendMode(), "enter");

  const desktop = fixture();
  desktop.setEnterSendMode("enter");
  assert.equal(desktop.stored.get(STORAGE_KEY), "enter", "picking the option already shown makes it explicit");
  desktop.viewport.mobile = true;
  assert.equal(desktop.useEnterSendMode(), "enter", "an explicit Enter holds at a phone's width");
});

test("the effective mode is the stored choice, else the device's default", () => {
  const { effectiveEnterSendMode } = fixture();
  assert.equal(effectiveEnterSendMode("unset", false), "enter");
  assert.equal(effectiveEnterSendMode("unset", true), "ctrlEnter");
  assert.equal(effectiveEnterSendMode("enter", true), "enter");
  assert.equal(effectiveEnterSendMode("ctrlEnter", false), "ctrlEnter");
});

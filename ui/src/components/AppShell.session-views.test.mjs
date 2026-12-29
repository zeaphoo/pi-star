import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const draftStore = await jiti.import("@/lib/draft-store");
const codeWorkspace = await jiti.import("@/lib/code-workspace");

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  assert.notEqual(end, -1, `missing ${endMarker} after ${startMarker}`);
  return source.slice(start, end);
}

test("switching sessions restores each session's own main view", () => {
  const data = new Map();
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
  const previousWindow = globalThis.window;
  globalThis.window = { localStorage, location: { href: "http://localhost/" } };
  try {
    const helpers = sliceBetween("const mountMainView = useCallback", "const [sessionCatalog");
    const select = sliceBetween("const handleSelectSession = useCallback", "const handleNewSession = useCallback");
    const urls = [];
    const context = vm.createContext({
      ...draftStore,
      crypto: globalThis.crypto,
      URL,
      URLSearchParams,
      loadSessionView: codeWorkspace.loadSessionView,
      saveSessionView: codeWorkspace.saveSessionView,
      forgetSessionView: codeWorkspace.forgetSessionView,
      router: { replace: (url) => urls.push(url) },
      window: { location: { href: "http://localhost/?session=s1", pathname: "/", search: "" } },
      initialViewOverrideRef: { current: null },
      selectedSessionRef: { current: null },
      mainViewRef: { current: "chat" },
      mainView: "chat",
      codeMounted: false,
      gitMounted: false,
      terminalMounted: false,
      previewMounted: false,
      traceMounted: false,
      selectedSession: null,
      sessionCatalogRef: { current: [] },
      activeNewSessionDraftKeyRef: { current: null },
      activeProjectKeyRef: { current: null },
      branchLeafChangeFnRef: { current: null },
      suppressCwdBumpRef: { current: false },
      activeCwd: null,
      newSessionCwd: null,
      sessionKey: 0,
      useCallback: (callback) => callback,
      isMobile: false,
      invalidateWorkspaceRestore() {},
      openSubagentDialog() {},
      isHiddenRelation: (relation) => relation?.kind === "subagent",
      workspaceKeyOf: (value) => value.projectKey ?? value.cwd,
      barMenu: { closeExcept() {} },
    });
    for (const [setter] of (helpers + select).matchAll(/\bset[A-Z]\w*(?=\()/g)) {
      const state = setter[3].toLowerCase() + setter.slice(4);
      context[setter] = (value) => {
        context[state] = typeof value === "function" ? value(context[state]) : value;
      };
    }
    vm.runInContext(stripTypeScriptTypes(`${helpers}
      ${select}
      globalThis.navigate = {
        handleSelectSession,
        handleMainViewChange,
        resetToChatView,
        resetToChatViewForFreshComposer,
      };
    `), context);

    const s1 = { id: "s1", cwd: "/p", projectKey: "/p" };
    const s2 = { id: "s2", cwd: "/p", projectKey: "/p" };

    // Session 2 visits the terminal; session 1 stays on chat.
    context.navigate.handleSelectSession(s2);
    assert.equal(context.mainView, "chat");
    context.selectedSessionRef.current = context.selectedSession;
    context.navigate.handleMainViewChange("terminal");
    assert.equal(context.mainView, "terminal");
    assert.equal(codeWorkspace.loadSessionView("s2"), "terminal");
    context.mainViewRef.current = context.mainView;

    context.navigate.handleSelectSession(s1);
    assert.equal(context.mainView, "chat");
    assert.equal(codeWorkspace.loadSessionView("s1"), "chat");
    assert.equal(urls.at(-1), "?session=s1");

    context.navigate.handleSelectSession(s2);
    assert.equal(context.mainView, "terminal");
    assert.equal(urls.at(-1), "?session=s2");

    context.navigate.handleSelectSession(s1);
    assert.equal(context.mainView, "chat");

    // Re-clicking the open session keeps the current view.
    context.navigate.handleSelectSession(s2);
    context.selectedSessionRef.current = context.selectedSession;
    context.navigate.handleMainViewChange("terminal");
    const beforeReclick = urls.length;
    context.navigate.handleSelectSession(s2);
    assert.equal(context.mainView, "terminal");
    assert.equal(urls.length, beforeReclick);

    // An explicit ?view= link applies once, to the first resolved session.
    context.initialViewOverrideRef.current = "code";
    context.navigate.handleSelectSession(s1);
    assert.equal(context.mainView, "code");
    assert.equal(codeWorkspace.loadSessionView("s1"), "code");
    assert.equal(context.initialViewOverrideRef.current, null);
    assert.equal(urls.at(-1), "?session=s1&view=code");
    context.navigate.handleSelectSession(s2);
    assert.equal(context.mainView, "terminal", "the consumed override must not stick to later sessions");

    // A fresh composer resets to chat, unless a deep-link view is still pending.
    context.initialViewOverrideRef.current = "code";
    context.mainView = "code";
    context.navigate.resetToChatViewForFreshComposer();
    assert.equal(context.mainView, "code");
    context.initialViewOverrideRef.current = null;
    context.navigate.resetToChatViewForFreshComposer();
    assert.equal(context.mainView, "chat");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";
import vm from "node:vm";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionSidebar, mergeSessionDelta, sameIdsOr } = await jiti.import("./SessionSidebar.tsx");
const { buildSessionTree, getRowOffsets, getVisibleRowIndices } = await jiti.import("@/lib/session-tree.ts");
const { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } = await jiti.import("@/lib/panel-layout.ts");

const source = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const BASE = Date.parse("2026-10-01T00:00:00.000Z");

function between(startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(start, -1, `${startAnchor} not found`);
  assert.notEqual(end, -1, `${endAnchor} not found after ${startAnchor}`);
  return source.slice(start, end);
}

/** A sidebar callback's body: from its declaration to the next `const` of the component. */
function callbackBody(name) {
  return between(`const ${name} = `, "\n  const ");
}

function session(id, { project = "/work/alpha", modified = BASE, ...rest } = {}) {
  const time = new Date(modified).toISOString();
  return {
    path: `${project}/${id}.jsonl`,
    id,
    cwd: project,
    projectRoot: project,
    projectKey: project,
    created: time,
    modified: time,
    messageCount: 1,
    firstMessage: id,
    ...rest,
  };
}

function treeInput(overrides = {}) {
  return {
    sessions: [],
    uiState: { version: 1, revision: 0, sessions: {}, projects: {} },
    runningIds: new Set(),
    unreadIds: new Set(),
    selectedSessionId: null,
    currentProject: null,
    groupExpansion: {},
    moreShown: {},
    pinnedCollapsed: false,
    ...overrides,
  };
}

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession: noop,
    ...props,
  })));
}

/** The opening tag of the element with this id. */
function openingTag(html, id) {
  const match = html.match(new RegExp(`<[a-z]+ [^>]*id="${id}"[^>]*>`));
  assert.ok(match, `#${id} not rendered`);
  return match[0];
}

test("the way into the archive is pinned under the list, and there before anything is archived", () => {
  const html = render();
  const footer = html.indexOf('class="sidebar-archive-footer"');
  assert.notEqual(footer, -1, "the archive footer is rendered");
  // Outside the scrolling views, so the list runs under it instead of ending
  // with it: a footer row used to ride at the end of the tree and vanished
  // entirely once nothing was archived, which read as a missing feature.
  const views = html.indexOf('class="sidebar-sessions-views"');
  assert.ok(views !== -1 && footer > views, "the footer follows the views container");
  assert.doesNotMatch(source, /session-tree-footer/, "the tree keeps no archive row");
  // With nothing archived it still renders, with the bare label rather than
  // "Archived · 0".
  assert.match(html, /class="sidebar-archive-footer-label">Archived</);
  assert.doesNotMatch(html, /sidebar-archive-footer-label">Archived · 0/);
  // It counts once there is something to count, and opens the archive.
  assert.match(
    source,
    /archivedCount > 0\s*\?\s*t\("sidebar\.archivedCount", \{ count: archivedCount \}\)\s*:\s*t\("sidebar\.archived"\)/,
  );
  assert.match(source, /className="sidebar-archive-footer-button"\s+onClick=\{\(\) => openArchiveView\(\)\}/);
  // While the archive is open its own header carries the way back.
  assert.match(source, /\{!archiveView && \(\s*<div className="sidebar-archive-footer">/);
});

test("scrolling keeps the focused session and the viewport mounted without expanding the whole tree", () => {
  const sessions = Array.from({ length: 2000 }, (_, index) => session(`s${index}`, { modified: BASE - index * 60_000 }));
  const { rows } = buildSessionTree(treeInput({ sessions, currentProject: { key: "/work/alpha", root: "/work/alpha" }, moreShown: { "/work/alpha": 5000 } }));
  const offsets = getRowOffsets(rows, "desktop");
  const lastSessionIndex = rows.findLastIndex((row) => row.kind === "session");
  for (const [scrollTop, focusedIndex] of [[0, lastSessionIndex], [30000, 1]]) {
    const indices = getVisibleRowIndices(offsets, scrollTop, 335, 240, [focusedIndex]);
    for (let index = 0; index < rows.length; index++) {
      const intersects = offsets[index + 1] > scrollTop && offsets[index] < scrollTop + 335;
      if (intersects) assert.ok(indices.includes(index), `row ${index} in the viewport is mounted`);
    }
    assert.ok(indices.includes(focusedIndex), "an inline rename survives scrolling");
    assert.ok(indices.length < 60, "only a window of the tree is mounted");
    assert.equal(new Set(indices).size, indices.length);
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  }
});

test("subagents fold into their main session row, which carries their running, unread and selected state", () => {
  const child = session("child", { relation: { kind: "subagent", parentSessionId: "main", profile: "explore", description: "", status: "running" } });
  const { rows } = buildSessionTree(treeInput({
    sessions: [session("main"), child],
    runningIds: new Set(["child"]),
    unreadIds: new Set(["child"]),
    selectedSessionId: "child",
    currentProject: { key: "/work/alpha", root: "/work/alpha" },
  }));
  const sessionRows = rows.filter((row) => row.kind === "session");
  assert.deepEqual(sessionRows.map((row) => row.family.root.id), ["main"]);
  assert.deepEqual(sessionRows[0].status, { running: true, awaiting: false, unread: true, selected: true, transient: false });
});

test("only Shift skips the session deletion confirmation", () => {
  assert.match(
    callbackBody("requestDelete"),
    /if \(shiftKey\) \{\s*void performDelete\(family\);\s*\} else \{[\s\S]*?setConfirmDeleteRootId\(family\.root\.id\);/,
  );
});

test("the sidebar follows pushed session status and polls only as a fallback", () => {
  assert.match(source, /const \[sessionsPushLive, setSessionsPushLive\] = useState\(false\)/);
  assert.match(source, /if \(sessionsPushLive\) return;/);
  assert.match(source, /subscribeBus\("sessions:status"/);
  assert.match(source, /onOpen: \(\) => setSessionsPushLive\(true\)/);
  assert.match(source, /onClose: \(\) => setSessionsPushLive\(false\)/);
  assert.match(source, /onError: \(\) => \{[\s\S]*?setSessionsPushLive\(false\);/);
  assert.match(source, /isSessionsStatusSnapshot\(data\)/);
  // Both push and fallback apply one shared snapshot handler.
  assert.match(source, /const applySessionsStatus = useCallback/);
  assert.match(source, /applySessionsStatus\(data as SessionsStatusSnapshot, \{ polled: true \}\)/);
  assert.match(source, /applySessionsStatus\(data\)/);
  // Changed session rows arrive as a delta and merge without a full reload;
  // only a polled response or an explicit full/resync snapshot checks the version.
  assert.match(source, /if \(hasDelta\)/);
  assert.match(source, /mergeSessionDelta\(previous, updatedSessions, removedSessionIds\)/);
  assert.match(source, /options\.polled \|\| snapshot\.sessionListSnapshot/);
  assert.match(source, /sessionListVersionRef\.current = snapshot\.sessionListVersion/);
});

test("pushed session row deltas merge into the loaded catalog without a refetch", () => {
  const a = session("a", { modified: BASE });
  const b = session("b", { modified: BASE - 1_000 });
  const nextA = { ...a, messageCount: 12, modified: new Date(BASE + 1_000).toISOString() };
  const merged = mergeSessionDelta([a, b], [nextA], []);
  assert.deepEqual(merged.map((row) => row.id), ["a", "b"]);
  assert.equal(merged[0].messageCount, 12);

  const added = session("c", { modified: new Date(BASE + 2_000).toISOString() });
  const withNew = mergeSessionDelta(merged, [added], ["b"]);
  assert.deepEqual(withNew.map((row) => row.id), ["c", "a"]);
  assert.equal(mergeSessionDelta(withNew, [], []), withNew);
});

test("the running poll keeps the same Set while the running ids stay the same", () => {
  const previous = new Set(["a", "b"]);
  assert.equal(sameIdsOr(previous, ["b", "a"]), previous);
  assert.equal(sameIdsOr(previous, ["a", "b", "b"]), previous);
  assert.deepEqual([...sameIdsOr(previous, ["a"])], ["a"]);
  assert.deepEqual([...sameIdsOr(previous, ["a", "c"])], ["a", "c"]);
  const empty = new Set();
  assert.equal(sameIdsOr(empty, []), empty);
});

test("a read or a mark in another tab reaches this one: the storage handler adopts that tab's write", () => {
  const parse = between("function parseUnreadSessionIds(", "\nfunction loadUnreadSessionIds");
  const handler = between("const onStorage = (event: StorageEvent) => {", '\n    window.addEventListener("storage", onStorage);');
  const code = ts.transpileModule(`${parse}\n${handler}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const updaters = [];
  const onStorage = vm.runInNewContext(`${code}\nonStorage`, {
    UNREAD_SESSIONS_STORAGE_KEY: "pi-star:unread-session-ids",
    sameIdsOr,
    setUnreadSessionIds: (updater) => updaters.push(updater),
  });

  // Another key's write never touches the unread markers.
  onStorage({ key: "pi-star:terminal-theme", newValue: '["a"]' });
  assert.equal(updaters.length, 0);

  // The other tab read the session: the key (or all of storage) went away.
  onStorage({ key: "pi-star:unread-session-ids", newValue: null });
  assert.deepEqual([...updaters.pop()(new Set(["a", "b"]))], []);

  // The other tab wrote a newer set; it replaces this tab's, stale markers and all.
  onStorage({ key: "pi-star:unread-session-ids", newValue: '["a","b","b","c"]' });
  assert.deepEqual([...updaters.pop()(new Set(["a", "d"]))].sort(), ["a", "b", "c"]);

  // The same set keeps the same Set: no re-render, so no echo of the write back.
  onStorage({ key: "pi-star:unread-session-ids", newValue: '["a"]' });
  const unchanged = new Set(["a"]);
  assert.equal(updaters.pop()(unchanged), unchanged);

  // A malformed write means no markers, not a crash.
  onStorage({ key: "pi-star:unread-session-ids", newValue: "{not json" });
  assert.deepEqual([...updaters.pop()(new Set(["a"]))], []);

  // The listener is registered for the storage event and taken off again.
  assert.match(source, /window\.addEventListener\("storage", onStorage\);/);
  assert.match(source, /window\.removeEventListener\("storage", onStorage\);/);
});

test("the favicon counts sessions that finished while the tab was hidden (#1484)", () => {
  // The rows exclude the selected session ("already looking"), which is false
  // while hidden: the badge takes those ids as a separate prop instead.
  assert.match(source, /hiddenFinishedSessionIds\?: Set<string>;/);
  assert.match(source, /countFaviconUnread\(unreadSessionIds, hiddenFinishedSessionIds\)/);
  assert.match(
    source,
    /\}, \[awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds\]\);/,
  );
});

test("New is a split control: a never-dead session button and the projects' menu beside it", () => {
  const html = render();
  assert.match(html, /class="sidebar-new-split"/);
  const newButton = html.match(/<button[^>]*class="sidebar-new-button"[^>]*>/)?.[0];
  assert.ok(newButton, "the New button is rendered");
  // No project yet: the button opens the project picker instead of waiting disabled.
  assert.doesNotMatch(newButton, /\sdisabled(?:=""|=)/);
  assert.match(newButton, /title="[^"]+"/);
  const caret = html.match(/<button[^>]*class="sidebar-new-caret"[^>]*>/)?.[0];
  assert.ok(caret, "the caret is rendered");
  assert.match(caret, /aria-haspopup="menu"/);
  assert.match(caret, /aria-expanded="false"/);
  // The menu's project items: a session in the current project, the folder
  // picker (which creates folders too), then the projects used last.
  assert.match(source, /id: "open-project"/);
  assert.match(source, /t\("sidebar\.openOrCreateProject"\)/);
  assert.match(source, /id: "recent-projects"/);
  assert.match(source, /t\("sidebar\.recentProjects"\)/);
});

test("the header's buttons are one block: no lines drawn between them", async () => {
  const css = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");
  // A line divides blocks, not neighbours: the sidebar edge already divides
  // this row from the chat's bar, so nothing inside it draws another.
  assert.doesNotMatch(css, /\n\.sidebar-mode-toggle \{/);
  const split = css.match(/\n\.sidebar-new-split \{([^}]*)\}/);
  assert.ok(split, ".sidebar-new-split rule not found");
  assert.doesNotMatch(split[1], /border/);
  // The buttons are still in the header, the switch before search.
  const mode = source.indexOf('className={`sidebar-search-toggle sidebar-mode-toggle');
  const search = source.indexOf('ref={searchButtonRef}');
  assert.ok(mode !== -1 && search !== -1 && mode < search, "the switch sits before search");
});

test("the session list's touch layout follows the same query as the file tree's rows", async () => {
  // The CSS row tokens switch on (max-width: 640px), (pointer: coarse); the
  // list's JS heights must use that query too, or a tablet wider than 640px
  // draws 28px session rows beside the file tree's 36px ones.
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 640px\), \(pointer: coarse\)/);
  assert.match(source, /const touchRows = useTouchRows\(\)/);
  assert.match(source, /const treeLayout = touchRows \? "mobile" : "desktop"/);
});

test("StrictMode's second effect run reuses the first summary load instead of firing details beside it", () => {
  const effect = between("const initialLoadRef = useRef<{", "}, [loadSessions, refreshKey]);");
  assert.ok(effect.includes("promise: loadSessions(true, true)"));
  assert.ok(effect.includes("else if (entry.refreshKey !== refreshKey)"));
  assert.ok(effect.includes("if (!active || current.hydrated) return;"));
  // The initial promise schedules the details hydration once, not once per effect run.
  assert.equal((effect.match(/SESSION_DETAILS_HYDRATION_DELAY_MS/g) ?? []).length, 1);
});

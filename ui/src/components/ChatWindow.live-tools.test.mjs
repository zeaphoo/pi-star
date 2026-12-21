import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");

test("the live turn marks unresolved tool calls as running, not interrupted", () => {
  // The transcript is read from the session file while the turn runs, and its
  // tool calls only get a result when they finish. Only the live turn may
  // pass that state to MessageView; settled history keeps the interrupted
  // marking for dangling calls.
  const liveTail = source.slice(
    source.indexOf("const isLiveTail ="),
    source.indexOf("const finalViews ="),
  );
  assert.match(liveTail, /liveToolCalls: agentRunning/);
  assert.match(source, /liveToolCalls=\{options\.liveToolCalls\}/);
  const settled = source.slice(
    source.indexOf("const finalViews ="),
    source.indexOf("const { startIndex } ="),
  );
  assert.doesNotMatch(settled, /liveToolCalls/);
});

test("the live turn renders its process steps in the collapsible group, expanded by default", () => {
  const liveTail = source.slice(
    source.indexOf("const isLiveTail ="),
    source.indexOf("const finalViews ="),
  );
  assert.match(liveTail, /<ProcessDetailsGroup/);
  assert.match(liveTail, /\bdefaultExpanded\b/);
  assert.match(liveTail, /liveStep=\{liveStep\}/);
  assert.match(liveTail, /keyPrefix: "process"/);
});

test("peek is a bounded tail view under the two-state header chevron", () => {
  assert.match(source, /const PROCESS_PEEK_MAX_HEIGHT = "min\(35vh, 280px\)";/);
  assert.match(source, /const peekLabel = fold === "peek" \? t\("chat\.processShowAll"\) : t\("chat\.processPeek"\);/);
  assert.match(source, /fold === "collapsed" \? lastOpenRef\.current : "collapsed"/);
  assert.match(source, /fold === "peek" \? "expanded" : "peek"/);
  // The peek control is a styled pill in the header and a centred pill footer
  // attached to the steps, sharing one action icon.
  assert.ok((source.match(/\{peekLabel\}/g) ?? []).length >= 2);
  assert.ok((source.match(/\{peekIcon\}/g) ?? []).length >= 2);
  assert.match(source, /const PROCESS_FOLD_CHIP_STYLE = \{/);
  assert.match(source, /const peekIcon = fold === "peek"/);
  assert.match(source, /justifyContent: "center", marginTop: 6/);
  // A faint border groups the header, steps and footer, and the pill control
  // is quiet by default and strengthens on hover.
  assert.match(source, /border: "1px solid color-mix\(in srgb, var\(--border\) 55%, transparent\)"/);
  assert.equal((source.match(/className="process-fold-pill"/g) ?? []).length, 2);
});

test("the live step is prominent in the summary and the spinner marks it as running", () => {
  const group = source.slice(
    source.indexOf("function ProcessDetailsGroup("),
    source.indexOf("/** Whether this page has already put the caret in the main composer once"),
  );
  assert.match(group, /<SpinnerIcon size=\{12\} \/>/);
  assert.match(group, /color: "var\(--accent\)", fontWeight: 600/);
});

test("turn artifacts render under the final answer, not inside the process blocks", () => {
  assert.match(source, /const checkpoint = options\.showTurnChanges === false/);
  assert.equal((source.match(/showTurnChanges: false/g) ?? []).length, 4);
});

test("collapsing to peek anchors the control the reader clicked", () => {
  assert.match(source, /visible && next === "peek" && clicked/);
  assert.equal((source.match(/onClick=\{\(event\) => togglePeek\(event\.currentTarget\)\}/g) ?? []).length, 2);
});

test("peek follows new steps only while the reader is at its tail", () => {
  assert.match(source, /const peekAtTailRef = useRef\(true\);/);
  assert.match(source, /peekAtTailRef\.current = isScrollAtTail\(body\.scrollTop, body\.clientHeight, body\.scrollHeight\)/);
  assert.match(source, /else if \(peekAtTailRef\.current\) \{\s*body\.scrollTop = body\.scrollHeight;/);
});

test("process folds persist under session-scoped entry keys and survive live renames", () => {
  assert.match(source, /const foldKey = processFoldKey\(foldSessionId, foldTurnId\);/);
  assert.match(source, /turnKey=\{foldKey\}/);
  assert.match(source, /legacyTurnKey=\{groupKey\}/);
  assert.match(source, /migrateProcessFold\(previousKey, turnKey\)/);
  assert.match(source, /persistedGroupEntryId \|\| anchorLiveEntryId \|\| groupKey/);
  assert.match(source, /liveTurnKeysRef\.current\.has\(foldKey\)/);
});

test("collapsing anchors the clicked header rather than the final answer", () => {
  assert.doesNotMatch(source, /hasFinalAnswer/);
  assert.match(source, /pendingAnchorRef\.current = \{ element: anchorElement, top: anchorTop \};/);
});

test("a fold made while following the tail keeps the bottom anchored", () => {
  assert.match(source, /pendingAnchorRef = useRef<\{ element: HTMLElement; top: number \} \| \{ bottom: true \} \| null>\(null\)/);
  assert.match(source, /if \(isScrollAtTail\(container\.scrollTop, container\.clientHeight, container\.scrollHeight\)\) \{\s*\/\/ Scheme A/);
  assert.match(source, /pendingAnchorRef\.current = \{ bottom: true \};/);
  assert.match(source, /if \("bottom" in anchor\) \{/);
});

test("turns with three or fewer steps do not offer the peek control", () => {
  assert.match(source, /const PROCESS_PEEK_MIN_STEPS = 4;/);
  assert.match(source, /const showPeek = stepCount >= PROCESS_PEEK_MIN_STEPS;/);
  assert.match(source, /\{visible && showPeek && \(/);
  assert.match(source, /\{showPeek && \(/);
  assert.match(source, /liveStepCount \+= blocks\.length;/);
  assert.match(source, /processStepCount \+= blocks\.length;/);
});

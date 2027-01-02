import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const liveTail = () => source.slice(
  source.indexOf("const isLiveTail ="),
  source.indexOf("if (finalAssistantIdx === -1) {"),
);
const settledBranch = () => source.slice(
  source.indexOf("if (finalAssistantIdx === -1) {"),
  source.indexOf("const { startIndex } ="),
);

test("the live turn marks unresolved tool calls as running, not interrupted", () => {
  // The transcript is read from the session file while the turn runs, and its
  // tool calls only get a result when they finish. Only the live turn may
  // pass that state to MessageView; settled history keeps the interrupted
  // marking for dangling calls.
  assert.match(liveTail(), /liveToolCalls: agentRunning/);
  assert.match(source, /liveToolCalls: options\.liveToolCalls/);
  assert.doesNotMatch(settledBranch(), /liveToolCalls/);
});

test("the live turn renders its process steps in the collapsible group, expanded by default", () => {
  assert.match(liveTail(), /<ProcessDetailsGroup/);
  assert.match(liveTail(), /\bdefaultExpanded\b/);
  assert.match(liveTail(), /liveStep=\{livePhase\}/);
  assert.match(liveTail(), /keyPrefix: "process"/);
});

test("the live streaming process stays inside the group and its answer streams outside", () => {
  // Process blocks (thinking, tool calls, pre-tool text) are the fold group's
  // content; the answer belongs below its border from the first streamed token,
  // just as it renders once the turn settles.
  assert.match(liveTail(), /\{liveProcessViews\}\s*\{streamingProcessReply\}/);
  // The answer is a transcript row with a stable key, never the old sibling
  // streaming bubble that remounted at message_end.
  assert.match(liveTail(), /rendered\.push\(renderLiveAnswerOnly\(answerKey, processGroupKey\)\)/);
  assert.match(liveTail(), /keyOverride: answerKey/);
  assert.match(liveTail(), /answerSlot: true/);
  assert.match(settledBranch(), /keyOverride: answerKey/);
  assert.match(settledBranch(), /answerSlot: true/);
  assert.doesNotMatch(source, /\{streamingAnswerReply\}/);
  assert.doesNotMatch(source, /streamingInsideProcessGroup/);
  assert.match(source, /part="process"/);
  assert.match(source, /splitFinalAssistantBlocks\(message, \{ isStreaming: true \}\)/);
  assert.match(source, /selectHasStreamingProcessContent/);
  assert.doesNotMatch(source, /\{isStreaming && hasStreamingContent && \(\s*<StreamingReply/);
});

test("streaming a reply shows its token count and speed once", () => {
  assert.match(source, /const showStreamingMetrics = part === "answer" \|\| split\.answerBlocks\.length === 0;/);
  assert.match(source, /showStreamingMetrics=\{showStreamingMetrics\}/);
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

test("the live turn keeps its bordered process group from the waiting state onward", () => {
  assert.match(source, /const livePhase = agentRunning \|\| isCompacting \|\| isStreaming/);
  assert.match(source, /phaseLabel\(agentPhase, t, isCompacting, queuedCount\)/);
  assert.match(source, /t\(hasStreamingContent \? "chat\.responding" : "chat\.waitingModel"\)/);
  assert.match(source, /const hasLiveBody = liveProcessViews\.length > 0 \|\| hasStreamingProcessContent;/);
  assert.match(source, /if \(hasLiveBody \|\| \(livePhase && !hasStreamingContent\)\)/);
  assert.match(source, /hasBody=\{hasLiveBody\}/);
  assert.match(source, /liveSince=\{liveSince\}/);
  assert.match(source, /liveStep=\{livePhase\}/);
  // Waiting feedback lives inside the group header, not in a separate row that
  // later gets wrapped by a newly appearing border.
  assert.doesNotMatch(liveTail(), /live-phase-/);
  assert.doesNotMatch(liveTail(), /if \(liveMessageCount === 0\)/);
  assert.doesNotMatch(source, /\{\(agentRunning \|\| isCompacting\) && !hasStreamingContent/);
  assert.doesNotMatch(source, /animate-\[pulse_1\.5s_infinite\]\}>\{phaseLabel/);
});

test("the live process header hides zero counts and ticks elapsed time", () => {
  const group = source.slice(
    source.indexOf("function ProcessDetailsGroup("),
    source.indexOf("/** Whether this page has already put the caret in the main composer once"),
  );
  assert.match(group, /if \(messageCount > 0\) parts\.push/);
  assert.match(group, /\{parts\.length > 0 && \(/);
  assert.match(group, /live && liveSince !== undefined && <LiveElapsed since=\{liveSince\} \/>/);
  assert.match(group, /\{visible && hasBody && \(/);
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

test("turn artifacts render even when the turn has no final answer", () => {
  const writtenFilesAt = source.indexOf("const writtenFiles = finalViews");
  const answerAt = source.indexOf("if (finalAnswerMessage)");
  assert.ok(writtenFilesAt > 0 && answerAt > writtenFilesAt, "written files are computed before the answer branch");
  const noAnswerBranch = source.slice(
    answerAt,
    source.indexOf("for (let renderIdx = finalAssistantIdx + 1;", answerAt),
  );
  // Outside `if (finalAnswerMessage)` and before the trailing-message loop.
  const elseAt = noAnswerBranch.indexOf("} else {");
  assert.ok(elseAt > 0);
  const standalone = noAnswerBranch.slice(elseAt);
  assert.match(standalone, /turnCheckpoints\.get\(finalEntryId\)/);
  assert.match(standalone, /<TurnArtifacts/);
  assert.match(standalone, /checkpoint=\{turnCheckpoint\}/);
  assert.match(standalone, /writtenFiles=\{writtenFiles\}/);
});

test("collapsing to peek anchors the control the reader clicked", () => {
  assert.match(source, /visible && next === "peek" && clicked/);
  assert.equal((source.match(/onClick=\{\(event\) => togglePeek\(event\.currentTarget\)\}/g) ?? []).length, 2);
});

test("peek follows new steps only while the reader is at its tail", () => {
  assert.match(source, /const peekAtTailRef = useRef\(true\);/);
  assert.match(source, /peekAtTailRef\.current = isScrollAtTail\(body\.scrollTop, body\.clientHeight, body\.scrollHeight\)/);
  assert.match(source, /else if \(peekAtTailRef\.current\) \{\s*body\.scrollTop = body\.scrollHeight;/);
  // Streaming chunks do not re-render the group; a mutation observer keeps a
  // peeking box pinned as the live reply grows.
  assert.match(source, /const mutations = new MutationObserver\(pinToTail\);/);
  assert.match(source, /childList: true, subtree: true, characterData: true/);
});

test("process folds persist under session-scoped entry keys and survive live renames", () => {
  assert.match(source, /const foldKey = processFoldKey\(foldSessionId, foldTurnId\);/);
  assert.match(source, /turnKey=\{foldKey\}/);
  assert.match(source, /legacyTurnKey=\{groupKey\}/);
  assert.match(source, /migrateProcessFold\(previousKey, turnKey\)/);
  assert.match(source, /persistedGroupEntryId \|\| anchorLiveEntryId \|\| groupKey/);
  assert.match(source, /liveTurnKeysRef\.current\.has\(foldKey\)/);
});

test("a leading partial turn uses the server's turn anchor so prepending keeps its group key", () => {
  assert.match(source, /leadingTurnAnchorEntryId,/);
  assert.match(source, /turnGroupEntryId\(\s*hasAnchor,\s*entryIds\[userIdx\],\s*leadingTurnAnchorEntryId,\s*entryIds\[groupStartIdx\],\s*\)/);
  assert.match(source, /const processGroupKey = hasAnchor \? groupKey : \(persistedGroupEntryId \|\| groupKey\);/);
  assert.match(source, /key=\{`process-group-\$\{processGroupKey\}`\}/);
});

test("collapsing anchors the clicked header rather than the final answer", () => {
  assert.doesNotMatch(source, /hasFinalAnswer/);
  assert.match(source, /pendingAnchorRef\.current = \{ element: anchorElement, top: anchorTop \};/);
});

test("only a live followed turn anchors the tail; settled turns use the same header/clicked anchor as history", () => {
  assert.match(source, /const pendingAnchorRef = useRef<\{ element: HTMLElement; top: number \} \| \{ bottom: true \} \| null>\(null\)/);
  // The bottom anchor is gated on the live prop and the reader following the tail.
  assert.match(source, /if \(live && isScrollAtTail\(container\.scrollTop, container\.clientHeight, container\.scrollHeight\)\) \{/);
  assert.match(source, /if \("bottom" in anchor\) \{/);
  // The live tail group marks itself live; the settled group does not.
  assert.match(liveTail(), /<ProcessDetailsGroup[\s\S]*?\blive\s*$/m);
  assert.doesNotMatch(settledBranch(), /\blive\n/);
  assert.match(source, /pendingAnchorRef\.current = \{ element: anchorElement, top: anchorTop \};/);
});

test("turns with three or fewer messages do not offer the peek control", () => {
  assert.match(source, /const PROCESS_PEEK_MIN_MESSAGES = 4;/);
  assert.match(source, /const showPeek = messageCount >= PROCESS_PEEK_MIN_MESSAGES;/);
  assert.match(source, /\{visible && showPeek && \(/);
  assert.match(source, /\{showPeek && \(/);
  assert.doesNotMatch(source, /stepCount/);
});

test("a live turn shows its process group while waiting for the first assistant entry", () => {
  const loop = source.slice(
    source.indexOf("const rendered: ReactNode[] = [];"),
    source.indexOf("const { startIndex } ="),
  );
  // The empty-assistant fallback must come after the live-tail branch, or a
  // just-sent prompt with no assistant message yet renders no waiting box.
  const liveAt = loop.indexOf("if (isLiveTail)");
  const fallbackAt = loop.indexOf("if (finalAssistantIdx === -1)");
  assert.ok(liveAt > 0 && fallbackAt > liveAt, "live-turn handling runs before the no-assistant fallback");
});

test("the persisted answer stays in its answer slot between message_end and agent_settled", () => {
  const tail = liveTail();
  // The final assistant entry is split: its process copy goes in the fold group,
  // its answer stays in the transcript row below the group.
  assert.match(tail, /renderIdx === finalAssistantIdx && finalViews \? finalViews\.process : processMessage/);
  assert.match(tail, /messageOverride: renderIdx === finalAssistantIdx && finalViews \? finalViews\.process : undefined/);
  assert.match(tail, /if \(renderIdx === finalAssistantIdx && finalAnswerMessage\) continue;/);
  assert.match(tail, /if \(finalAssistantIdx !== -1 && finalAnswerMessage\) \{/);
  // The streaming-only row and the persisted/settled row share one wrapper key
  // and one answer component, so settling does not replace the markdown DOM.
  assert.match(source, /key=\{`message-\$\{renderKey\}`\} data-answer-turn=\{turnKey\}/);
  assert.match(source, /keyOverride: answerKey/);
  assert.match(source, /answerSlot: true/);
  assert.match(source, /store=\{options\.answerStore \?\? null\}/);
});

test("a detached reader keeps their reading position across the settle layout", () => {
  assert.match(source, /function captureReadingScrollAnchor\(/);
  assert.match(source, /function restoreReadingScrollAnchor\(/);
  assert.match(source, /readingScrollAnchorRef/);
  assert.match(source, /data-answer-turn=\{turnKey\}/);
  assert.match(source, /data-answer-turn=\{options\.answerTurnKey\}/);
});

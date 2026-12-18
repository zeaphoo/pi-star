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
    source.indexOf("if (hasAnchor) rendered.push(renderMessage(userIdx));"),
  );
  assert.match(liveTail, /renderMessage\(renderIdx, \{ liveToolCalls: agentRunning \}\)/);
  assert.match(source, /liveToolCalls=\{options\.liveToolCalls\}/);
  const settled = source.slice(
    source.indexOf("const finalViews ="),
    source.indexOf("const { startIndex } ="),
  );
  assert.doesNotMatch(settled, /liveToolCalls/);
});

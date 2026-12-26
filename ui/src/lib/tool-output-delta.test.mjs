import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { ToolOutputDecoder, toolOutputDelta } = await jiti.import("./tool-output-delta.ts");

test("encodes only the change to a running command's output", () => {
  const before = Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join("");
  const after = `${before}line 100\nline 101\n`;
  const delta = toolOutputDelta(before, after);
  assert.equal(delta.start, 0);
  assert.equal(delta.end, before.length);
  assert.equal(delta.append, "line 100\nline 101\n");

  // The window slides from the front as old lines are cut.
  const shifted = Array.from({ length: 80 }, (_, i) => `line ${i + 20}\n`).join("");
  const slid = toolOutputDelta(before, shifted);
  assert.equal(before.slice(slid.start, slid.end) + slid.append, shifted);
  assert.equal(toolOutputDelta(before, "totally different output"), null);
});

test("decoder restores whole partial results and drops a delta with no baseline", () => {
  const decoder = new ToolOutputDecoder();
  const whole = {
    type: "tool_execution_update",
    toolCallId: "c1",
    partialResult: { content: [{ type: "text", text: "hello\n" }], details: {} },
  };
  assert.deepEqual(decoder.decode(whole), whole);
  const delta = {
    type: "tool_execution_update",
    toolCallId: "c1",
    partialResult: { content: [], details: {} },
    outputDelta: { start: 0, end: 6, append: "world\n" },
  };
  assert.equal(decoder.decode(delta).partialResult.content[0].text, "hello\nworld\n");
  const unknown = { ...delta, toolCallId: "other" };
  assert.equal(decoder.decode(unknown), null);
  decoder.decode({ type: "tool_execution_end", toolCallId: "c1" });
  assert.equal(decoder.decode({ ...delta, outputDelta: { start: 0, end: 12, append: "!" } }), null);
});

test("delta offsets count UTF-16 code units like String.slice", () => {
  const before = "😀".repeat(50) + "a\n".repeat(20);
  const after = `${before}😀 end\n`;
  const delta = toolOutputDelta(before, after);
  assert.equal(before.slice(delta.start, delta.end) + delta.append, after);
  assert.equal(delta.end, before.length);
});

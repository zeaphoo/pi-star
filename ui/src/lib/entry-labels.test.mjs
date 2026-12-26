import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { labelsByMessage, readEntryLabels } = await jiti.import("./entry-labels.ts");

test("reads newest entry labels and forgets cleared ones", () => {
  const labels = readEntryLabels([
    { type: "label", id: "l1", parentId: null, timestamp: "t", targetId: "u1", label: "old" },
    { type: "label", id: "l2", parentId: "l1", timestamp: "t", targetId: "a1", label: "answer" },
    { type: "label", id: "l3", parentId: "l2", timestamp: "t", targetId: "u1", label: "new" },
    { type: "label", id: "l4", parentId: "l3", timestamp: "t", targetId: "a1", label: "" },
  ]);
  assert.deepEqual(labels, { u1: "new" });
});

test("labels on a tool result belong to the assistant message that made the call", () => {
  const messages = [
    { role: "user", content: "go" },
    { role: "assistant", content: [{ type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} }] },
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "ok" }] },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ];
  const labels = labelsByMessage(messages, ["u1", "a1", "t1", "a2"], { u1: "question", t1: "read file", a2: "final" });
  assert.deepEqual(labels, [["question"], ["read file"], undefined, ["final"]]);
  // With no labels at all nothing is allocated.
  assert.equal(labelsByMessage(messages, ["u1"], undefined), undefined);
});

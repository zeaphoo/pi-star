import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getFinalAnswerViews, keepWrittenFiles } = await jiti.import("./turn-views.ts");

function finalAssistant() {
  return {
    role: "assistant",
    provider: "test",
    model: "test-model",
    usage: { input: 1, output: 2 },
    content: [
      { type: "thinking", thinking: "Plan" },
      { type: "toolCall", toolCallId: "t1", toolName: "write", input: { path: "a.txt" } },
      { type: "text", text: "Done." },
    ],
  };
}

test("splits a final assistant message into its process part and its answer", () => {
  const message = finalAssistant();
  const views = getFinalAnswerViews(new WeakMap(), message);

  assert.deepEqual(views.answer.content, [message.content[2]]);
  assert.deepEqual(views.answer.usage, message.usage);
  assert.deepEqual(views.process.content, message.content.slice(0, 2));
  assert.equal(views.process.usage, undefined);
  assert.notEqual(views.answer, message);
});

test("hands every render the same copies of an unchanged message, so MessageView's memo holds (#1005)", () => {
  const cache = new WeakMap();
  const message = finalAssistant();
  const first = getFinalAnswerViews(cache, message);
  const again = getFinalAnswerViews(cache, message);

  assert.equal(again, first);
  assert.equal(again.answer, first.answer);
  assert.equal(again.process, first.process);
  // A replaced message is a new object and gets its own copies.
  assert.notEqual(getFinalAnswerViews(cache, { ...message }).answer, first.answer);
});

test("keeps an error or truncation notice only on the answer copy, never in process details", () => {
  const errored = {
    role: "assistant",
    provider: "test",
    model: "test-model",
    stopReason: "error",
    errorMessage: "Connection closed",
    content: [
      { type: "thinking", thinking: "Plan" },
      { type: "text", text: "Partial answer" },
    ],
  };
  const errorViews = getFinalAnswerViews(new WeakMap(), errored);
  assert.equal(errorViews.answer.content.length, 1);
  assert.equal(errorViews.answer.stopReason, "error");
  assert.equal(errorViews.answer.errorMessage, "Connection closed");
  assert.deepEqual(errorViews.process.content, [errored.content[0]]);
  assert.equal(errorViews.process.stopReason, undefined);
  assert.equal(errorViews.process.errorMessage, undefined);

  const errorOnly = {
    ...errored,
    content: [{ type: "thinking", thinking: "Plan" }],
  };
  const onlyViews = getFinalAnswerViews(new WeakMap(), errorOnly);
  assert.deepEqual(onlyViews.answer.content, []);
  assert.equal(onlyViews.answer.errorMessage, "Connection closed");
  assert.deepEqual(onlyViews.process.content, errorOnly.content);
  assert.equal(onlyViews.process.stopReason, undefined);
  assert.equal(onlyViews.process.errorMessage, undefined);

  const truncated = {
    ...errored,
    stopReason: "length",
    errorMessage: undefined,
    content: [
      { type: "thinking", thinking: "Plan" },
      { type: "text", text: "Partial answer" },
    ],
  };
  const truncationViews = getFinalAnswerViews(new WeakMap(), truncated);
  assert.equal(truncationViews.answer.stopReason, "length");
  assert.equal(truncationViews.process.stopReason, undefined);
});

test("keeps the written-files list while the turn wrote the same files", () => {
  const views = getFinalAnswerViews(new WeakMap(), finalAssistant());
  const first = keepWrittenFiles(views, [{ filePath: "/p/a.txt" }]);

  assert.equal(keepWrittenFiles(views, [{ filePath: "/p/a.txt" }]), first);
  const changed = [{ filePath: "/p/a.txt" }, { filePath: "/p/b.txt" }];
  assert.equal(keepWrittenFiles(views, changed), changed);
  assert.equal(keepWrittenFiles(views, []).length, 0);
});

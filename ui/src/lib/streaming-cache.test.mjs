import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  forgetStreamingState,
  recallStreamingState,
  rememberStreamingState,
  streamingMessageIsPersisted,
} = await jiti.import("./streaming-cache.ts");
const { INITIAL_STREAMING_STATE, streamReducer } = await jiti.import("./streaming-message.ts");

function partial(text) {
  return {
    isStreaming: true,
    streamingMessage: {
      role: "assistant",
      content: [{ type: "text", text }],
      model: "claude-sonnet-4-6",
      provider: "anthropic",
      timestamp: 1,
    },
  };
}

test("a session that was still writing comes back to what it had written", () => {
  rememberStreamingState("s1", partial("The answer so far"));
  assert.equal(recallStreamingState("s1")?.streamingMessage.content[0].text, "The answer so far");
});

test("a settled session is not remembered", () => {
  rememberStreamingState("s2", partial("gone"));
  rememberStreamingState("s2", INITIAL_STREAMING_STATE);
  assert.equal(recallStreamingState("s2"), null, "a finished turn is the transcript's");
});

test("the remembered state continues with the next delta", () => {
  // Why this cache is enough: the reducer appends a delta to the message it is
  // given, so a mount that starts from the remembered text keeps growing it
  // instead of dropping every chunk until the answer completes.
  rememberStreamingState("s3", partial("Hello"));
  const state = streamReducer(recallStreamingState("s3"), {
    type: "delta",
    event: { type: "text_delta", contentIndex: 0, delta: " world" },
  });
  assert.equal(state.streamingMessage.content[0].text, "Hello world");
});

test("forgetting drops a session's state", () => {
  rememberStreamingState("s4", partial("x"));
  forgetStreamingState("s4");
  assert.equal(recallStreamingState("s4"), null);
});

test("only the sessions most recently in view are kept", () => {
  for (let index = 0; index < 12; index += 1) rememberStreamingState(`many-${index}`, partial(String(index)));
  assert.equal(recallStreamingState("many-0"), null, "the oldest was dropped");
  assert.equal(recallStreamingState("many-11")?.streamingMessage.content[0].text, "11");
});

test("a remembered partial is stale once its finished assistant message is persisted", () => {
  const streaming = partial("The answer so far").streamingMessage;
  const persisted = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "The answer so far, completed" }, { type: "text", text: "done" }],
    model: streaming.model,
    provider: streaming.provider,
    timestamp: streaming.timestamp,
  };
  assert.equal(streamingMessageIsPersisted(streaming, [persisted]), true);
  // A different request (other timestamp) is still live, not already saved.
  assert.equal(streamingMessageIsPersisted(streaming, [{ ...persisted, timestamp: 2 }]), false);
  // A user/tool message with the same timestamp is not the assistant itself.
  assert.equal(streamingMessageIsPersisted(streaming, [{ role: "user", content: "hi", timestamp: 1 }]), false);
  // Without timestamps, an exact persisted copy still identifies the message.
  const untimed = { ...streaming, timestamp: undefined };
  const same = { ...persisted, content: streaming.content, timestamp: undefined };
  assert.equal(streamingMessageIsPersisted(untimed, [same]), true);
  assert.equal(streamingMessageIsPersisted(untimed, [{ ...same, content: [{ type: "text", text: "other" }] }]), false);
});

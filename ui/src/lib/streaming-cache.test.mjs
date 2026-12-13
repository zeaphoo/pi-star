import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  forgetStreamingState,
  recallStreamingState,
  rememberStreamingState,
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

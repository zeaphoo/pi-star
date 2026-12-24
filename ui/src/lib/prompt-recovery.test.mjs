import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { userMessageKey } = await createJiti(import.meta.url).import("./prompt-recovery.ts");

function textMessage(content) {
  return { role: "user", content, timestamp: 1 };
}

test("builds stable keys for matching optimistic text messages", () => {
  assert.equal(userMessageKey(textMessage("repeat this")), userMessageKey(textMessage("repeat this")));
  assert.notEqual(userMessageKey(textMessage("first")), userMessageKey(textMessage("second")));
});

test("matches inline and deferred images by type and decoded size", () => {
  const submitted = {
    role: "user",
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
    timestamp: 1,
  };
  const deferred = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      {
        type: "image",
        source: {
          type: "url",
          media_type: "image/png",
          url: "/api/sessions/s/entries/u/user-image?blockIndex=1",
          uploadBytes: 3,
        },
      },
    ],
  };
  const differentSize = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "BAUGBA==" } },
    ],
  };
  assert.equal(userMessageKey(submitted), userMessageKey(deferred));
  assert.notEqual(userMessageKey(submitted), userMessageKey(differentSize));
});

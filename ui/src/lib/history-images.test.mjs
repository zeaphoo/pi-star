import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  hasDeferredHistoryImages,
  isDeferredUserImageUrl,
  restoreHistoryImages,
} = await createJiti(import.meta.url).import("./history-images.ts");

const URL_ONE = "/api/sessions/s1/entries/u1/user-image?blockIndex=1";

function deferredMessage() {
  return {
    role: "user",
    content: [
      { type: "text", text: "look" },
      { type: "image", source: { type: "url", media_type: "image/png", url: URL_ONE, uploadBytes: 3 } },
    ],
  };
}

test("recognises deferred user image references", () => {
  assert.equal(isDeferredUserImageUrl(URL_ONE), true);
  assert.equal(isDeferredUserImageUrl("https://example.com/x.png"), false);
  assert.equal(hasDeferredHistoryImages(deferredMessage()), true);
  assert.equal(hasDeferredHistoryImages({ role: "user", content: "plain" }), false);
});

test("restores deferred user images as inline base64 blocks", async () => {
  const calls = [];
  const restored = await restoreHistoryImages(deferredMessage(), undefined, async (url, init) => {
    calls.push({ url, init });
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Content-Type": "image/png; charset=binary" },
    });
  });
  assert.deepEqual(calls.map((call) => call.url), [URL_ONE]);
  assert.deepEqual(restored.content[0], { type: "text", text: "look" });
  assert.deepEqual(restored.content[1], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AQID" },
  });
});

test("refuses arbitrary URLs, mismatched content types and failed fetches", async () => {
  const arbitrary = {
    role: "user",
    content: [{ type: "image", source: { type: "url", media_type: "image/png", url: "https://example.com/x.png", uploadBytes: 3 } }],
  };
  await assert.rejects(() => restoreHistoryImages(arbitrary), /Invalid image reference/);

  await assert.rejects(
    () => restoreHistoryImages(deferredMessage(), undefined, async () => new Response("x", {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    })),
    /Cannot restore image/,
  );
  await assert.rejects(
    () => restoreHistoryImages(deferredMessage(), undefined, async () => new Response("", { status: 404 })),
    /Cannot restore image/,
  );
});

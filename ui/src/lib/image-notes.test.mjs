import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { stripImageNotes, stripImageNotesFromMessage } = await jiti.import("./image-notes.ts");

const nativeNote = "[Image: original 2034x229, displayed at 2000x225. Multiply coordinates by 1.02 to map to original image.]";

test("the model's trailing image notes are not the reader's words", () => {
  assert.equal(stripImageNotes(`看看这张图\n\n${nativeNote}`), "看看这张图");
  assert.equal(stripImageNotes(`看看这张图\n\n[Image converted from image/bmp to image/png.]\n[Image resized from 2400x1200 to 2000x1000.]`), "看看这张图");
  assert.equal(stripImageNotes(nativeNote), "");
});

test("an omitted image keeps the note that says why it is missing", () => {
  const text = "look\n\n[Image omitted: could not be resized below the inline image size limit.]";
  assert.equal(stripImageNotes(text), text);
});

test("a note-looking line the reader wrote mid-message stays", () => {
  const text = `我先写了 ${nativeNote}\n然后继续`;
  assert.equal(stripImageNotes(text), text);
});

test("text blocks that held only a note are dropped", () => {
  const message = {
    role: "user",
    content: [
      { type: "text", text: "看看这张图" },
      { type: "image", source: { type: "base64", data: "AA==", media_type: "image/png" } },
      { type: "text", text: nativeNote },
    ],
  };
  const stripped = stripImageNotesFromMessage(message);
  assert.deepEqual(stripped.content.map((block) => block.type), ["text", "image"]);
  assert.equal(stripped.content[0].text, "看看这张图");
  assert.equal(stripImageNotesFromMessage(message).content.length, 2);
});

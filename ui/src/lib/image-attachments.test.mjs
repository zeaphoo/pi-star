import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./image-attachments.ts");
}

const image = { type: "image", mimeType: "image/png", data: "YWJj" };

test("calculates padded base64 byte lengths and rejects invalid data", async () => {
  const { getBase64DecodedByteLength } = await loadSubject();

  assert.equal(getBase64DecodedByteLength("YQ=="), 1);
  assert.equal(getBase64DecodedByteLength("YWI="), 2);
  assert.equal(getBase64DecodedByteLength("YWJj"), 3);
  assert.equal(getBase64DecodedByteLength("not base64!"), null);
});

test("rejects invalid, oversized, and too many image attachments", async () => {
  const { MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES, validateAgentImages } = await loadSubject();
  const oversizedData = "AAAA".repeat(Math.ceil((MAX_ATTACHED_IMAGE_BYTES + 1) / 3));

  assert.equal(validateAgentImages([image]), null);
  assert.match(validateAgentImages([{ ...image, mimeType: "text/plain" }]), /valid base64 image/);
  assert.match(validateAgentImages([{ ...image, data: oversizedData }]), /10MB/);
  assert.match(validateAgentImages(Array.from({ length: MAX_ATTACHED_IMAGES + 1 }, () => image)), /at most/);
});

test("plans addImages results for invalid, full, partial and accepted files", async () => {
  const {
    MAX_ATTACHED_IMAGE_BYTES,
    MAX_ATTACHED_IMAGES,
    isAttachableImageFile,
    planAddImages,
  } = await loadSubject();
  const png = { type: "image/png", size: 100 };
  const oversized = { type: "image/png", size: MAX_ATTACHED_IMAGE_BYTES + 1 };
  const pdf = { type: "application/pdf", size: 100 };

  assert.equal(isAttachableImageFile(png), true);
  assert.equal(isAttachableImageFile(oversized), false);
  assert.equal(isAttachableImageFile(pdf), false);

  assert.deepEqual(planAddImages([png], 0, 0, true), { accepted: 0, reason: "unavailable" });
  assert.deepEqual(planAddImages([], 0, 0, false), { accepted: 0, reason: "invalid" });
  assert.deepEqual(planAddImages([pdf], 0, 0, false), { accepted: 0, reason: "invalid" });
  assert.deepEqual(planAddImages([oversized], 0, 0, false), { accepted: 0, reason: "invalid" });
  assert.deepEqual(planAddImages([png, pdf], 0, 0, false), { accepted: 1, reason: null });

  // Ten already attached or pending means no room left.
  assert.deepEqual(planAddImages([png], MAX_ATTACHED_IMAGES, 0, false), { accepted: 0, reason: "limit" });
  assert.deepEqual(planAddImages([png], 9, 1, false), { accepted: 0, reason: "limit" });

  // Partial acceptance reports how many fit and why the rest were dropped.
  assert.deepEqual(
    planAddImages([png, png, png], MAX_ATTACHED_IMAGES - 2, 0, false),
    { accepted: 2, reason: "limit" },
  );
  assert.deepEqual(planAddImages([png, png], 0, 0, false), { accepted: 2, reason: null });
});

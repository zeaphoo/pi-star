"use strict";

// Preview capture geometry and validation, mirroring app/src/capture/mod.rs.
// Errors carry the stable codes the page already understands.

const MAX_DIMENSION = 8192;
const MAX_PNG_BYTES = 10 * 1024 * 1024;

class CaptureError extends Error {
  constructor(code) {
    super(code);
    this.name = "CaptureError";
    this.code = code;
  }
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validateRequest(request) {
  if (!request || typeof request !== "object") {
    throw new CaptureError("invalid-request");
  }
  const { rect, viewport } = request;
  if (!rect || typeof rect !== "object" || !viewport || typeof viewport !== "object") {
    throw new CaptureError("invalid-request");
  }
  const values = [rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height];
  if (!values.every(isFiniteNumber)) throw new CaptureError("invalid-request");
  if (viewport.width <= 0 || viewport.height <= 0) throw new CaptureError("invalid-request");
  if (rect.x < 0 || rect.y < 0) throw new CaptureError("invalid-request");
  if (rect.width < 1 || rect.height < 1) throw new CaptureError("invalid-request");
  if (rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height) {
    throw new CaptureError("invalid-request");
  }
  return request;
}

function roundClamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.round(value), min), max);
}

function cropGeometry(snapshotWidth, snapshotHeight, request) {
  validateRequest(request);
  if (!Number.isInteger(snapshotWidth) || !Number.isInteger(snapshotHeight) || snapshotWidth <= 0 || snapshotHeight <= 0) {
    throw new CaptureError("capture-failed");
  }
  const scaleX = snapshotWidth / request.viewport.width;
  const scaleY = snapshotHeight / request.viewport.height;
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    throw new CaptureError("capture-failed");
  }
  const x = roundClamp(request.rect.x * scaleX, 0, snapshotWidth - 1);
  const y = roundClamp(request.rect.y * scaleY, 0, snapshotHeight - 1);
  let width = roundClamp(request.rect.width * scaleX, 1, snapshotWidth);
  let height = roundClamp(request.rect.height * scaleY, 1, snapshotHeight);
  if (width > snapshotWidth - x) width = snapshotWidth - x;
  if (height > snapshotHeight - y) height = snapshotHeight - y;
  width = Math.max(1, width);
  height = Math.max(1, height);
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new CaptureError("image-too-large");
  }
  return { x, y, width, height };
}

function checkPngSize(bytes) {
  if (bytes > MAX_PNG_BYTES) throw new CaptureError("image-too-large");
}

module.exports = {
  CaptureError,
  MAX_DIMENSION,
  MAX_PNG_BYTES,
  checkPngSize,
  cropGeometry,
  validateRequest,
};

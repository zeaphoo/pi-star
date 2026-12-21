import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { composerKeyAction, COMPOSITION_END_ENTER_GRACE_MS } = await jiti.import("./composer-keys.ts");

function event(key, overrides = {}) {
  return {
    key,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    ...overrides,
  };
}

function state(overrides = {}) {
  const closed = { open: false, index: 0, items: [] };
  return {
    now: 1000,
    lastCompositionEndAt: -Infinity,
    isMobile: false,
    enterSendMode: "enter",
    isStreaming: false,
    extensionUiOpen: false,
    extensionUiWaiting: false,
    canSteer: false,
    canFollowUp: false,
    canAbort: false,
    argumentCompletionOwnsEscape: () => false,
    argumentCompletions: closed,
    history: closed,
    slash: { open: false, selected: undefined },
    at: closed,
    hash: closed,
    value: "",
    ...overrides,
  };
}

const slashItem = { name: "compact", source: "builtin" };

test("plain Enter sends and Shift+Enter is left natively", () => {
  assert.deepEqual(composerKeyAction(event("Enter"), state()), { type: "send" });
  assert.deepEqual(composerKeyAction(event("Enter", { shiftKey: true }), state()), { type: "native" });
});

test("ctrlEnter mode only sends with Ctrl/Cmd+Enter", () => {
  const s = state({ enterSendMode: "ctrlEnter" });
  assert.deepEqual(composerKeyAction(event("Enter"), s), { type: "native" });
  assert.deepEqual(composerKeyAction(event("Enter", { ctrlKey: true }), s), { type: "send" });
  assert.deepEqual(composerKeyAction(event("Enter", { metaKey: true }), s), { type: "send" });
});

test("IME composition and the composition-end grace window keep Enter", () => {
  assert.deepEqual(composerKeyAction(event("Enter", { isComposing: true }), state()), { type: "native" });
  const recent = state({ now: 1000, lastCompositionEndAt: 1000 - COMPOSITION_END_ENTER_GRACE_MS + 1 });
  assert.deepEqual(composerKeyAction(event("Enter"), recent), { type: "prevent" });
  const past = state({ now: 1000, lastCompositionEndAt: 1000 - COMPOSITION_END_ENTER_GRACE_MS });
  assert.deepEqual(composerKeyAction(event("Enter"), past), { type: "send" });
});

test("menus take keys in priority order: argument > history > slash > at > hash", () => {
  const item = { id: "one" };
  // Argument completions first.
  const arg = state({
    argumentCompletions: { open: true, index: 0, items: [item] },
    history: { open: true, index: 0, items: [item] },
  });
  assert.deepEqual(composerKeyAction(event("ArrowDown"), arg), { type: "selectArgumentCompletion", index: 0 });
  assert.deepEqual(composerKeyAction(event("Enter"), arg), { type: "applyArgumentCompletion", index: 0 });

  // History next.
  const hist = state({ history: { open: true, index: 0, items: [item, item] } });
  assert.deepEqual(composerKeyAction(event("ArrowDown"), hist), { type: "selectHistory", index: 1 });
  assert.deepEqual(composerKeyAction(event("Escape"), hist), { type: "closeHistory" });
  assert.deepEqual(composerKeyAction(event("Enter"), hist), { type: "applyHistory", index: 0 });

  // Slash menu with four-way arrows and a selected row.
  const slash = state({ slash: { open: true, selected: slashItem }, value: "/compact" });
  assert.deepEqual(composerKeyAction(event("ArrowRight"), slash), { type: "moveSlash", direction: "right" });
  assert.deepEqual(composerKeyAction(event("Escape"), slash), { type: "closeSlash" });
  assert.deepEqual(composerKeyAction(event("Tab"), slash), { type: "applySlash" });
  // Exact built-in + Enter submits, otherwise completes.
  assert.deepEqual(composerKeyAction(event("Enter"), slash), { type: "sendSlash" });
  assert.deepEqual(composerKeyAction(event("Enter"), state({ slash: { open: true, selected: slashItem }, value: "/com" })), { type: "applySlash" });

  // @ and # menus.
  const at = state({ at: { open: true, index: 0, items: [item] } });
  assert.deepEqual(composerKeyAction(event("Escape"), at), { type: "closeAt" });
  assert.deepEqual(composerKeyAction(event("Enter"), at), { type: "applyAt", index: 0 });
  const hash = state({ hash: { open: true, index: 0, items: [item] } });
  assert.deepEqual(composerKeyAction(event("Escape"), hash), { type: "closeHash" });
  assert.deepEqual(composerKeyAction(event("ArrowDown"), hash), { type: "selectHash", index: 0 });
});

test("history opens on ArrowUp in an empty non-streaming draft; Esc aborts while streaming", () => {
  const s = state({ history: { open: false, index: 0, items: [] }, isStreaming: false, value: "" });
  assert.deepEqual(composerKeyAction(event("ArrowUp"), { ...s, history: { open: false, index: 0, items: ["hi"] } }), { type: "openHistory" });
  const streaming = { ...s, isStreaming: true, canAbort: true };
  assert.deepEqual(composerKeyAction(event("Escape"), streaming), { type: "abort" });
  // An extension waiting on the person keeps Esc for itself.
  assert.deepEqual(composerKeyAction(event("Escape"), { ...streaming, extensionUiWaiting: true }), { type: "native" });
  // An open extension UI hides menus from keys.
  const ext = {
    ...streaming,
    extensionUiOpen: true,
    slash: { open: true, selected: slashItem },
    value: "/compact",
  };
  assert.deepEqual(composerKeyAction(event("Enter"), ext), { type: "send" });
});

test("streaming Enter queues steer or follow-up; Alt selects follow-up", () => {
  const s = state({ isStreaming: true, canSteer: true, canFollowUp: true });
  assert.deepEqual(composerKeyAction(event("Enter"), s), { type: "queue", mode: "steer" });
  assert.deepEqual(composerKeyAction(event("Enter", { altKey: true }), s), { type: "queue", mode: "followup" });
  const followOnly = state({ isStreaming: true, canSteer: false, canFollowUp: true });
  assert.deepEqual(composerKeyAction(event("Enter"), followOnly), { type: "queue", mode: "followup" });
});

test("mobile menus take only the send shortcut, not plain Enter", () => {
  // A phone without a saved choice defaults to Ctrl/Cmd+Enter to send, so a
  // plain Enter breaks the line instead of submitting/completing.
  const s = state({ isMobile: true, enterSendMode: "ctrlEnter", slash: { open: true, selected: slashItem }, value: "/compact" });
  assert.deepEqual(composerKeyAction(event("Enter"), s), { type: "native" });
  assert.deepEqual(composerKeyAction(event("Enter", { ctrlKey: true }), s), { type: "sendSlash" });
  // If the person chose Enter to send on the phone, Enter is the send shortcut again.
  const enterSends = state({ ...s, enterSendMode: "enter" });
  assert.deepEqual(composerKeyAction(event("Enter"), enterSends), { type: "sendSlash" });
});

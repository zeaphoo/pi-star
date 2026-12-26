import assert from "node:assert/strict";
import test from "node:test";
import { createRelay } from "./stream-relay.ts";

function harness() {
  const sent = [];
  const toTab = [];
  const timers = [];
  let handlers = null;
  const relay = createRelay(
    {
      connect(next) {
        handlers = next;
        return {
          send(text) { sent.push(JSON.parse(text)); },
          close() { next.onClose(); },
        };
      },
    },
    {
      toTab(tab, message) { toTab.push([tab, message]); },
      setTimeout(handler) { timers.push(handler); return timers.length; },
      clearTimeout() {},
      retryDelayMs() { return 1; },
    },
  );
  relay.connect();
  return {
    relay,
    sent,
    toTab,
    timers,
    ready() { handlers.onText(JSON.stringify({ op: "ready", protocol: 1 })); },
    frame(frame) { handlers.onText(JSON.stringify(frame)); },
    drop() { handlers.onClose(); },
  };
}

test("two tabs share one server subscription", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "terminal:t1", cursor: 12 });
  h.relay.fromTab("b", { type: "sub", channel: "terminal:t1" });
  assert.deepEqual(h.sent, [{ op: "sub", id: 1, channel: "terminal:t1", cursor: 12 }]);

  h.frame({ op: "ev", channel: "terminal:t1", seq: 5, data: { type: "output", offset: 30, data: "x" } });
  const delivered = h.toTab.filter(([, message]) => message.type === "frame" && message.frame.op === "ev");
  assert.deepEqual(delivered.map(([tab]) => tab), ["a", "b"]);

  h.relay.fromTab("a", { type: "unsub", channel: "terminal:t1" });
  assert.equal(h.sent.length, 1, "b still holds it");
  h.relay.fromTab("b", { type: "unsub", channel: "terminal:t1" });
  assert.deepEqual(h.sent.at(-1), { op: "unsub", id: 1 });
});

test("reconnect resubscribes with the last cursor", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "agent:s1" });
  h.frame({ op: "ev", channel: "agent:s1", seq: 42, data: { type: "message_update" } });
  h.drop();
  assert.equal(h.timers.length, 1);
  h.timers[0]();
  h.ready();
  assert.deepEqual(h.sent.at(-1), { op: "sub", id: 2, channel: "agent:s1", cursor: 42 });
});

test("a gap clears the cursor and asks the page to resync", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "terminal:t1" });
  h.frame({ op: "ev", channel: "terminal:t1", seq: 3, data: { type: "output", offset: 9, data: "x" } });
  h.frame({ op: "gap", channel: "terminal:t1", from: 4, to: 9 });
  assert.ok(h.toTab.some(([, message]) => message.type === "frame" && message.frame.op === "gap"));
  assert.equal(h.relay.snapshot().gaps, 1);
  h.relay.fromTab("a", { type: "resync", channel: "terminal:t1" });
  const resub = h.sent.filter((frame) => frame.op === "sub").at(-1);
  assert.equal(resub.cursor, null);
});

test("a send that throws while draining the ready queue does not spin", () => {
  // `send` re-queues the frame when the socket throws. Draining the queue in
  // an unbounded loop then shifted and re-queued the same frame forever,
  // pegging the page/SharedWorker at 100% CPU.
  const toTab = [];
  let handlers = null;
  const relay = createRelay(
    {
      connect(next) {
        handlers = next;
        return {
          send() { throw new Error("socket is closing"); },
          close() { next.onClose(); },
        };
      },
    },
    {
      toTab(tab, message) { toTab.push([tab, message]); },
      setTimeout(handler) { return handler; },
      clearTimeout() {},
      retryDelayMs() { return 1; },
    },
  );
  relay.connect();
  relay.fromTab("a", { type: "sub", channel: "agent:s1" });
  // Must return; the unbounded version never did.
  handlers.onText(JSON.stringify({ op: "ready", protocol: 1 }));
  assert.equal(relay.snapshot().reconnects, 0);
});

test("a late sessions tab asks for a fresh snapshot instead of waiting for a change", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "sessions:status", cursor: 12 });
  h.relay.fromTab("b", { type: "sub", channel: "sessions:status", cursor: 12 });
  assert.deepEqual(h.sent.slice(-2), [
    { op: "unsub", id: 1 },
    { op: "sub", id: 2, channel: "sessions:status", cursor: null },
  ]);
  h.frame({ op: "ev", channel: "sessions:status", seq: 13, data: { type: "snapshot" } });
  const evTabs = h.toTab
    .filter(([, message]) => message.type === "frame" && message.frame.op === "ev")
    .map(([tab]) => tab);
  assert.deepEqual(evTabs, ["a", "b"]);
  h.frame({ op: "sub_ok", id: 2, channel: "sessions:status" });
  const ackTabs = h.toTab
    .filter(([, message]) => message.type === "frame" && message.frame.op === "ack")
    .map(([tab]) => tab);
  assert.deepEqual(ackTabs, ["a", "b"]);
});

test("closing a tab releases its channels", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "agent:s1" });
  h.relay.fromTab("b", { type: "sub", channel: "agent:s1" });
  h.relay.tabGone("a");
  assert.equal(h.relay.snapshot().channels[0].tabs, 1);
  h.relay.tabGone("b");
  assert.deepEqual(h.relay.snapshot().channels, []);
});

test("an agent subscription asks for output deltas and a second tab renews its baseline", () => {
  const h = harness();
  h.ready();
  h.relay.fromTab("a", { type: "sub", channel: "agent:s1", outputDeltas: true });
  assert.deepEqual(h.sent[0], { op: "sub", id: 1, channel: "agent:s1", cursor: null, outputDeltas: true });
  h.relay.fromTab("b", { type: "sub", channel: "agent:s1", outputDeltas: true });
  assert.deepEqual(h.sent.slice(-2), [
    { op: "unsub", id: 1 },
    { op: "sub", id: 2, channel: "agent:s1", cursor: null, outputDeltas: true },
  ]);
});

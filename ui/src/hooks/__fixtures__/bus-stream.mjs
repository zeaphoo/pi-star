// A tiny fake transport for hook tests. It replaces the browser WebSocket with
// the stream bus's test link and exposes one logical source per `sub` message,
// so a test can emit server events and observe subscriptions being opened and
// closed without a real socket. Agent commands sent as `cmd` frames are
// forwarded to the test's fetch mock and answered as `cmd_result` frames, the
// same shape the server uses.
export async function installBusStream(jiti) {
  const bus = await jiti.import("@/lib/stream-bus.ts");
  const sent = [];
  const sources = [];
  const active = new Map();
  let seq = 0;

  bus.__resetBusForTests();

  function deliver(source, event) {
    source.readyState = 1;
    bus.__injectBusMessageForTests({
      type: "frame",
      frame: { op: "ev", channel: source.channel, seq: ++seq, data: event },
    });
  }

  async function forwardCommand(frame) {
    const channel = String(frame.channel ?? "");
    const payload = frame.payload ?? {};
    const sessionId = channel.slice(channel.indexOf(":") + 1);
    const { requestId, ...command } = payload;
    try {
      const response = await globalThis.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const body = await response.json().catch(() => ({}));
      bus.__injectBusMessageForTests({
        type: "frame",
        frame: { op: "cmd_result", channel, id: requestId, status: response.status, body },
      });
    } catch (error) {
      bus.__injectBusMessageForTests({
        type: "frame",
        frame: {
          op: "cmd_result",
          channel,
          id: requestId,
          status: 0,
          body: { error: error instanceof Error ? error.message : String(error) },
        },
      });
    }
  }

  function handle(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "sub") {
      const source = {
        channel: message.channel,
        readyState: 0,
        emit(event) {
          deliver(this, event);
        },
        connect() {
          deliver(this, { type: "connected", sessionId: "s1", isStreaming: false });
        },
        fail(detail) {
          bus.__injectBusMessageForTests({
            type: "frame",
            frame: {
              op: "sub_err",
              channel: this.channel,
              code: detail ? "unavailable" : "stream_error",
              message: detail ?? "The stream failed",
            },
          });
        },
        close() {
          this.readyState = 2;
          if (active.get(this.channel) === this) active.delete(this.channel);
        },
      };
      sources.push(source);
      active.set(message.channel, source);
      return;
    }
    if (message.type === "unsub") {
      const source = active.get(message.channel);
      if (source) source.close();
      return;
    }
    if (message.type === "send" && message.frame?.op === "cmd") {
      void forwardCommand(message.frame);
      return;
    }
    sent.push(message);
  }

  bus.__setBusLinkForTests({
    send(message) {
      handle(message);
    },
    dispose() {},
  });

  return { bus, sources, sent };
}

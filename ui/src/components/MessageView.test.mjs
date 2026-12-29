import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  AssistantMessageHeader,
  CompactionSummaryDetails,
  MessageView,
  PatchDiffFiles,
  ThinkingBlock,
  formatToolDuration,
  getModelDisplayName,
  getTokenEstimateText,
  getToolCallInputText,
  getToolPreview,
  replaceUserMessageText,
} = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { splitFinalAssistantBlocks } = await jiti.import("@/lib/message-display");
const { clearExpandedToolCalls, setToolCallExpanded } = await jiti.import("@/lib/tool-call-expansion");
const { parseUnifiedPatch } = await jiti.import("@/lib/patch");

function renderMessage(message, props = {}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, { message, ...props }),
    ),
  );
}

test("caps the user's text, not the bubble, so only one scrollbar shows (#1825)", () => {
  const source = readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8");
  // The cap sits on each stretch of the user's text...
  assert.match(source, /const USER_TEXT_MAX_HEIGHT = \d+;/);
  assert.match(source, /<SafeMarkdownBody[^>]*maxHeight=\{USER_TEXT_MAX_HEIGHT\}/);
  // ...and never on the bubble that holds them.
  const bubble = source.slice(source.indexOf("background: isEditing"));
  const bubbleEnd = bubble.indexOf("</div>");
  assert.ok(!/maxHeight/.test(bubble.slice(0, bubbleEnd)), "the bubble must not cap itself");

  // An oversized message reveals its <pre> at the same cap rather than inside a
  // second scroll area.
  const safe = readFileSync(new URL("./SafeMarkdownBody.tsx", import.meta.url), "utf8");
  assert.match(safe, /maxHeight\?: number/);
  assert.match(safe, /maxHeight \?\? 420/);
});

test("updates a reused message when its written files change", () => {
  const props = { message: { role: "assistant", content: [] } };
  assert.equal(MessageView.compare(props, props), true);
  assert.equal(MessageView.compare(props, { ...props, writtenFiles: [{ path: "/tmp/result.txt" }] }), false);
});

test("updates a reused message when its live turn state changes", () => {
  const props = { message: { role: "assistant", content: [] } };
  assert.equal(MessageView.compare(props, { ...props, liveToolCalls: true }), false);
});

test("on a narrow phone a message's actions drop their labels and keep their titles", () => {
  const html = renderMessage({ role: "user", content: "Hi", timestamp: 1 }, { entryId: "entry", onFork: () => {}, onEditContent: () => {} });
  assert.equal(html.match(/class="message-action-label"/g)?.length, 3);
  for (const title of ["Copy message", "Edit from here — branches within this session", "New session — creates an independent copy from here"]) {
    assert.ok(html.includes(`title="${title}"`), title);
  }
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 380px\) \{\s*\.message-action-label \{\s*display: none;\s*\}\s*\}/);
});

test("streaming headers preserve counts and speed without showing empty metrics", () => {
  const renderHeader = (props) => renderToStaticMarkup(React.createElement(
    I18nProvider, null, React.createElement(AssistantMessageHeader, { modelName: "Test Model", ...props }),
  ));
  for (const props of [{}, { estimatedTokens: 0, tps: 20 }]) {
    const html = renderHeader(props);
    assert.match(html, />Test Model<\/span>/);
    assert.doesNotMatch(html, /t\/s|Estimated token count while streaming/);
  }
  const tokensOnly = renderHeader({ estimatedTokens: 100 });
  assert.match(tokensOnly, />100<\/span>/);
  assert.doesNotMatch(tokensOnly, /t\/s/);
  const streaming = renderHeader({ estimatedTokens: 1234567, tps: 12345.6 });
  assert.match(streaming, />1234567<\/span>/);
  assert.match(streaming, /12345\.6 t\/s/);

  const message = { role: "assistant", provider: "test", model: "model", content: [{ type: "text", text: "Response" }] };
  const complete = renderMessage(message);
  assert.doesNotMatch(complete, /Estimated token count while streaming/);
  assert.match(renderMessage(message, { isStreaming: true }), /Estimated token count while streaming/);
  assert.doesNotMatch(renderMessage(message, { isStreaming: true, showStreamingMetrics: false }), /Estimated token count while streaming/);
});

test("matches response model aliases and otherwise includes the provider", () => {
  const names = {
    "gateway:claude-sonnet-5": "Sonnet 5",
    "custom-api:GLM-5.3": "GLM 5.3",
  };

  assert.equal(getModelDisplayName("gateway", "anthropic/claude-sonnet-5", names), "Sonnet 5");
  assert.equal(getModelDisplayName("CUSTOM-API", "glm-5.3", names), "GLM 5.3");
  assert.equal(getModelDisplayName("gateway", "unknown-model", names), "gateway/unknown-model");
});

test("previews the first thinking line and reveals the full text with the saved default", () => {
  const previousWindow = globalThis.window;
  try {
    for (const expanded of [false, true]) {
      globalThis.window = { localStorage: { getItem: () => String(expanded) } };
      const html = renderToStaticMarkup(React.createElement(
        I18nProvider,
        null,
        React.createElement(ThinkingBlock, {
          block: { type: "thinking", thinking: "**Independent reasoning**\n\nDetailed second line." },
          blockIndex: 2,
          duration: 3,
        }),
      ));
      assert.match(html, new RegExp(`aria-expanded="${expanded}"`));
      assert.equal((html.match(/>[^<]*Independent reasoning[^<]*</g) ?? []).length, 1);
      assert.equal(html.includes("Detailed second line."), expanded);
      assert.match(html, /aria-label="Thinking: /);
      assert.match(html, /3s/);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("renders long expanded thinking in pieces and short thinking as one text node (#1196)", () => {
  const previousWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => "true" } };
  const contentOf = (thinking) => {
    const html = renderToStaticMarkup(React.createElement(
      I18nProvider,
      null,
      React.createElement(ThinkingBlock, { block: { type: "thinking", thinking }, blockIndex: 0 }),
    ));
    return html.match(/overflow-wrap:anywhere[^"]*">([\s\S]*)<\/div><\/div>$/)[1];
  };
  const piecesOf = (thinking) => {
    const content = contentOf(thinking);
    const matches = [...content.matchAll(/<div style="[^"]*">([^<]*)<\/div>/g)];
    assert.equal(matches.map((match) => match[0]).join(""), content);
    assert.ok(matches.length > 1);
    return matches.map((match) => match[1]);
  };
  try {
    assert.equal(contentOf("First <b>line</b>\n\nSecond line."), "First &lt;b&gt;line&lt;/b&gt;\n\nSecond line.");

    // The block boundary stands in for the line break at a cut; a line with
    // no break is cut with nothing left out.
    const thinking = "Wait, let me check settings.json again.\n".repeat(2_000);
    assert.equal(piecesOf(thinking).join("\n"), thinking);
    const oneLine = "Wait, let me check settings.json again. ".repeat(2_000);
    assert.equal(piecesOf(oneLine).join(""), oneLine);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("shows deferred thinking previews without loading the full content", () => {
  const html = renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "Historical first line", deferred: true }],
  });
  assert.match(html, />Historical first line<\/span>/);
  assert.match(html, /aria-expanded="false"/);
});

test("keys an assistant message's blocks by their place, not the entry id (#1184)", () => {
  // A message of the running turn gets its entry id when the file is read again.
  // A block keyed by it remounted then: open thinking closed, a tool output's
  // scroll went back to the top. ThinkingBlock drops what it loaded for another id.
  const source = ts.createSourceFile("MessageView.tsx", readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys = [];
  (function visit(node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === "BlockView") {
      const key = node.attributes.properties.find((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === "key");
      keys.push(key?.initializer?.expression?.getText(source));
    }
    ts.forEachChild(node, visit);
  })(source);
  assert.deepEqual(keys, ["originalIndex"]);
});

test("marks only the matched text block after splitting thinking and the final answer", () => {
  const message = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "Thinking about the result" },
      { type: "text", text: "Process text" },
      { type: "toolCall", toolCallId: "read-1", toolName: "read", input: {} },
      { type: "text", text: "First answer" },
      { type: "text", text: "Matched pi-cwd-spark answer" },
    ],
  };
  const { processBlocks, answerBlocks } = splitFinalAssistantBlocks(message);
  for (const index of [2, 4, 5]) {
    const searchBlock = message.content[index];
    for (const content of [processBlocks, answerBlocks]) {
      const html = renderMessage({ ...message, content }, { searchBlock });
      assert.equal((html.match(/data-search-target="true"/g) ?? []).length, content.includes(searchBlock) ? 1 : 0);
      if (content.includes(searchBlock)) {
        assert.match(html, new RegExp(`data-search-target="true">(?:(?!data-message-text)[\\s\\S])*${searchBlock.text}`));
      }
    }
  }
});

test("keeps streamed tool input out of collapsed markup while counting it", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-write-1",
    toolName: "write",
    input: {},
    rawInput: '{"path":"/tmp/file","content":"secret-stream-fragment',
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { isStreaming: true });

  assert.match(html, /write/);
  assert.match(html, /Generating parameters/);
  assert.doesNotMatch(html, /secret-stream-fragment/);
  assert.equal(getToolCallInputText(block), block.rawInput);
  assert.equal(getTokenEstimateText(block), block.rawInput);
});

test("pi's read, edit, write and ls cards show the home folder as ~", () => {
  const preview = (toolName, input) => getToolPreview({ type: "toolCall", toolCallId: "call-preview", toolName, input }, null);
  assert.equal(preview("read", { path: "/Users/alex/repo/src/x.ts" }), "~/repo/src/x.ts");
  assert.equal(preview("edit", { path: "/home/alex/repo/x.ts", edits: [] }), "~/repo/x.ts");
  assert.equal(preview("write", { path: "/home/alex", content: "" }), "~");
  assert.equal(preview("ls", { path: "/Users/alex/repo" }), "~/repo");
  assert.equal(preview("read", { path: "C:\\Users\\alex\\repo\\x.ts" }), "~\\repo\\x.ts");
  // Other tools, and a command, keep the path as written.
  assert.equal(preview("mcp__fs__read", { path: "/Users/alex/repo/x.ts" }), "/Users/alex/repo/x.ts");
  assert.equal(preview("read", { command: "cat /Users/alex/repo/x.ts" }), "cat /Users/alex/repo/x.ts");
});

test("renders write tool content as readable file text", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-write-file",
    toolName: "write",
    input: { path: "src/example.ts", content: "first line\nsecond line\n" },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({
      role: "assistant",
      provider: "anthropic",
      model: "claude-test",
      content: [block],
    });

    assert.ok(html.includes("src/example.ts"));
    assert.match(html, /first line\nsecond line\n/);
    assert.ok(!html.includes("<table"));
    assert.doesNotMatch(textOf(html), /"content":/);
  } finally {
    clearExpandedToolCalls();
  }
});

test("a write with another argument or an empty file shows every argument as a row", () => {
  const cases = [
    { id: "call-write-mode", input: { path: "notes.md", content: "text", mode: "append" }, expect: "append" },
    { id: "call-write-empty", input: { path: "empty.txt", content: "" }, expect: "(empty)" },
  ];
  for (const { id, input, expect } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName: "write", input };
    clearExpandedToolCalls();
    setToolCallExpanded(id, true);
    try {
      const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
      assert.ok(textOf(html).includes(expect), id);
      assert.doesNotMatch(textOf(html), /"path":/, id);
    } finally {
      clearExpandedToolCalls();
    }
  }
});

test("streaming input shows the rows pi's partial parse has so far, else its raw text", () => {
  const cases = [
    // A multi-line command cut mid-escape: its lines, not `\n` escapes.
    { id: "call-bash-streaming", toolName: "bash", rawInput: "{\"command\":\"cd /tmp\\nls -l\\", rows: ["command", "cd /tmp\nls -l"] },
    { id: "call-bash-timeout", toolName: "bash", rawInput: "{\"command\":\"sleep 5\",\"timeout\":3", rows: ["timeout", "3"] },
    // Nothing parsed yet, or a nested argument begun: the raw text, as before.
    { id: "call-bash-empty", toolName: "bash", rawInput: "{\"comm", rows: null },
    { id: "call-edit-streaming", toolName: "edit", rawInput: "{\"path\":\"a.ts\",\"edits\":[{\"oldText\":\"x", rows: null },
  ];
  for (const { id, toolName, rawInput, rows } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName, input: {}, rawInput };
    clearExpandedToolCalls();
    setToolCallExpanded(id, true);
    try {
      const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
      if (rows) {
        assert.ok(html.includes("<table"), id);
        for (const text of rows) assert.ok(textOf(html).includes(text), id);
      } else {
        assert.ok(!html.includes("<table"), id);
        assert.ok(textOf(html).includes(getToolCallInputText(block)), id);
      }
    } finally {
      clearExpandedToolCalls();
    }
  }
});

test("a nested argument keeps the JSON body: a row cannot hold a subtree", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-mcp-nested",
    toolName: "mcp__issues__search",
    input: { query: "open bugs", filter: { labels: ["bug"], assignee: "me" }, limit: 10 },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(!html.includes("<table"));
    assert.ok(textOf(html).includes('"filter"'));
    assert.ok(textOf(html).includes('"labels"'));
  } finally {
    clearExpandedToolCalls();
  }
});

test("an edit call shows no table: its arguments are a list of patches", () => {
  const input = {
    path: "src/app/page.tsx",
    edits: [{ oldText: "const a = 1", newText: "const a = 2" }],
  };
  const block = { type: "toolCall", toolCallId: "call-edit-nested", toolName: "edit", input };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(!html.includes("<table"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("a read, a subagent and a flat MCP call show one row per argument", (t) => {
  const cases = [
    { id: "call-read-rows", toolName: "read", input: { path: "lib/tool-fields.ts", offset: 120, limit: 80 }, expect: [">path</td>", "lib/tool-fields.ts", ">120</td>"] },
    { id: "call-agent-rows", toolName: "Agent", input: { subagent_type: "Explore", prompt: "Find the parser" }, expect: [">subagent_type</td>", "Find the parser"] },
    { id: "call-mcp-flat-rows", toolName: "mcp__issues__search", input: { query: "open bugs", limit: 10 }, expect: [">query</td>", "open bugs", ">10</td>"] },
  ];
  for (const { id, toolName, input, expect } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName, input };
    setToolCallExpanded(id, true);
    t.after(() => setToolCallExpanded(id, false));
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(html.includes("<table"), id);
    for (const needle of expect) assert.ok(html.includes(needle), `${id}: ${needle}`);
  }
});

test("a long or multi-line value stays inside the card", (t) => {
  const content = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-long",
    toolName: "Agent",
    input: { subagent_type: "a".repeat(200), prompt: content },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
  // A single-line value wraps in its cell; a value with lines of its own scrolls in a block.
  assert.ok(html.includes("<table"));
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /calc\(12px \+ var\(--chat-font-size-offset, 0px\)\)/);
  assert.match(html, /max-height:260px/);
  assert.match(html, /overflow:auto/);
  assert.ok(textOf(html).includes("line 39"));
});

test("renders subagents as standard tool calls with an extra session button", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-1",
    toolName: "Agent",
    input: {
      subagent_type: "Explore",
      prompt: "Find the parser",
      description: "Find parser",
    },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Parser is in lib/parser.ts" }],
    details: {
      kind: "pi-star-subagent",
      sessionId: "child-session",
      profile: "Explore",
      description: "Find parser",
      status: "completed",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, result]]),
    onOpenSubagent() {},
  });

  assert.match(html, /border:1px solid rgba\(34,197,94,0\.25\)/);
  // A foreground Agent card and a waiting get_subagent_result card share one
  // user-facing label; the raw tool name stays in the title.
  assert.ok(textOf(html).includes("Waiting for sub-agent to complete"));
  assert.match(html, /title="Agent"/);
  // The description names the run; the recorded status is spelled out.
  assert.match(html, />Find parser</);
  assert.match(html, />Completed</);
  assert.match(html, /aria-label="View sub-agent transcript"/);
  // The button names what it opens, instead of leaving it to a 32px icon.
  assert.ok(textOf(html).includes("View session"));
  assert.doesNotMatch(html, />completed</);

  const ordinaryHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ ...block, toolCallId: "call-extension-1", toolName: "extension_tool" }],
  }, {
    toolResults: new Map(),
    onOpenSubagent() {},
  });
  assert.doesNotMatch(ordinaryHtml, /View sub-agent transcript/);

  // A result pi-web wrote keeps its own details kind and still opens the child.
  const piWebHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, { ...result, details: { ...result.details, kind: "pi-web-subagent" } }]]),
    onOpenSubagent() {},
  });
  assert.match(piWebHtml, /aria-label="View sub-agent transcript"/);
});

test("a running Agent call links to its live child and opens the transcript", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-running",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "F07: SkStrikeCache", prompt: "..." },
  };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const opened = [];
  const html = renderMessage(message, {
    liveToolCalls: true,
    toolResults: new Map(),
    onOpenSubagent: (sessionId, label) => opened.push([sessionId, label]),
    subagentStatuses: { "child-f07": "running" },
    subagentChildren: [{
      id: "child-f07",
      description: "F07: SkStrikeCache",
      profile: "general-purpose",
      status: "running",
      created: "2026-01-01T00:00:00.000Z",
    }],
  });
  // The linked child's own state replaces the ambiguous "waiting" pill.
  assert.ok(textOf(html).includes("Running"));
  assert.ok(!textOf(html).includes("Waiting for sub-agent…"));
  assert.match(html, /aria-label="View sub-agent transcript"/);
  assert.ok(textOf(html).includes("View session"));
  assert.equal(opened.length, 0);
});

test("a tool call waiting on a sub-agent says so while it runs", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-wait",
    toolName: "get_subagent_result",
    input: { session_id: "child-session" },
  };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const running = renderMessage(message, { isStreaming: true, toolResults: new Map() });
  assert.ok(textOf(running).includes("Waiting for sub-agent…"));
  assert.ok(!textOf(running).includes("Running"));
  assert.match(running, /sidebar-spin/);
  // Not a finished call: no success green, no result, neutral card.
  assert.match(running, /border:1px solid var\(--border\)/);

  // A foreground Agent call carries its child's details in the live tool
  // update before the result: the card shows the child's own Running state and
  // its transcript button instead of the generic waiting label.
  const agentBlock = {
    type: "toolCall",
    toolCallId: "call-agent-early",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "F07: SkStrikeCache", prompt: "..." },
  };
  const runningAgent = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [agentBlock] }, {
    liveToolCalls: true,
    runningToolCallIds: new Set([agentBlock.toolCallId]),
    toolResults: new Map([[agentBlock.toolCallId, {
      role: "toolResult",
      toolCallId: agentBlock.toolCallId,
      toolName: "Agent",
      content: [],
      details: {
        kind: "pi-star-subagent",
        sessionId: "child-running",
        profile: "general-purpose",
        description: "F07: SkStrikeCache",
        status: "running",
        runInBackground: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    }]]),
    onOpenSubagent() {},
  });
  assert.ok(textOf(runningAgent).includes("Running"));
  assert.ok(!textOf(runningAgent).includes("Waiting for sub-agent…"));
  assert.match(runningAgent, /aria-label="View sub-agent transcript"/);

  const done = renderMessage(message, {
    toolResults: new Map([[block.toolCallId, {
      role: "toolResult",
      toolCallId: block.toolCallId,
      content: [{ type: "text", text: "done" }],
      details: {
        kind: "pi-star-subagent",
        sessionId: "child-session",
        profile: "explore",
        description: "Inventory coverage",
        status: "completed",
        runInBackground: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    }]]),
  });
  assert.ok(!textOf(done).includes("Waiting for sub-agent"));
  assert.ok(textOf(done).includes("Completed"));
  assert.doesNotMatch(done, /sidebar-spin/);
});

test("a sub-agent card follows the child's live state, not the state it was called in", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-bg",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "Probe skia-rs buildability" },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Subagent started in background" }],
    details: {
      kind: "pi-star-subagent",
      sessionId: "child-bg",
      profile: "general-purpose",
      description: "Probe skia-rs buildability",
      status: "running",
      runInBackground: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const toolResults = new Map([[block.toolCallId, result]]);

  // The catalog says the child finished: the card says so too.
  const live = renderMessage(message, { toolResults, subagentStatuses: { "child-bg": "completed" } });
  assert.ok(textOf(live).includes("Completed"));
  assert.ok(!textOf(live).includes("Running"));
  // The call's own description names the run, not its subagent_type.
  assert.ok(textOf(live).includes("Probe skia-rs buildability"));

  // No live row (an old transcript): the returned call is done, and the pill
  // names the child as the thing still running.
  const stale = renderMessage(message, { toolResults });
  assert.ok(textOf(stale).includes("Sub-agent: Running"));
  assert.match(stale, /data-tool-state="done"/);
});

test("a completed call keeps its own result when the same child session is resumed", () => {
  const completedResult = (toolCallId, toolName) => ({
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: "done" }],
    details: {
      kind: "pi-star-subagent",
      sessionId: "child-resumed",
      profile: "general-purpose",
      description: "执行 W0-1 主题系统批次",
      status: "completed",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const agentBlock = {
    type: "toolCall",
    toolCallId: "call-agent-first",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "执行 W0-1 主题系统批次", prompt: "..." },
  };
  const pollBlock = {
    type: "toolCall",
    toolCallId: "call-poll-first",
    toolName: "get_subagent_result",
    input: { agent_id: "child-resumed", wait: true },
  };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [agentBlock] };
  const toolResults = new Map([
    [agentBlock.toolCallId, completedResult(agentBlock.toolCallId, "Agent")],
    [pollBlock.toolCallId, completedResult(pollBlock.toolCallId, "get_subagent_result")],
  ]);
  // A later call resumed the same child, so the catalog reports it running now.
  const live = { "child-resumed": "running" };

  const first = renderMessage(message, { toolResults, subagentStatuses: live, onOpenSubagent() {} });
  assert.match(first, /data-tool-state="done"/);
  assert.ok(textOf(first).includes("Completed"));
  assert.ok(!textOf(first).includes("Running"));
  assert.ok(!textOf(first).includes("Sub-agent: Running"));

  const polled = renderMessage({ ...message, content: [pollBlock] }, { toolResults, subagentStatuses: live });
  assert.match(polled, /data-tool-state="done"/);
  assert.ok(textOf(polled).includes("Completed"));
  assert.ok(!textOf(polled).includes("Running"));

  // The retry call itself has no result yet and still reads as running.
  const retryBlock = {
    type: "toolCall",
    toolCallId: "call-agent-retry",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "重试 W0-1 主题系统批次", prompt: "...", resume: "child-resumed" },
  };
  const retry = renderMessage({ ...message, content: [retryBlock] }, {
    liveToolCalls: true,
    toolResults,
    subagentStatuses: live,
    subagentChildren: [{
      id: "child-resumed",
      description: "执行 W0-1 主题系统批次",
      profile: "general-purpose",
      status: "running",
      created: "2026-01-01T00:00:00.000Z",
    }],
  });
  assert.match(retry, /data-tool-state="pending"/);
  assert.ok(textOf(retry).includes("Running"));
  assert.ok(!textOf(retry).includes("Completed"));
});

test("a returned wait that timed out is marked as timed out, not as a running call", () => {
  const timeoutResult = (toolCallId, toolName) => ({
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: "Subagent child-bg is running." }],
    durationMs: 1_800_000,
    details: {
      kind: "pi-star-subagent",
      sessionId: "child-bg",
      profile: "general-purpose",
      description: "Implement P2-G02 GM geometry batch",
      status: "running",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  });

  // The foreground Agent hit its 30-minute wait budget and returned while the
  // child kept running: the card is a finished wait, not a running call.
  const agentBlock = {
    type: "toolCall",
    toolCallId: "call-timeout-agent",
    toolName: "Agent",
    input: { subagent_type: "general-purpose", description: "Implement P2-G02 GM geometry batch", prompt: "..." },
  };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [agentBlock] };
  const timeout = renderMessage(message, {
    toolResults: new Map([[agentBlock.toolCallId, timeoutResult(agentBlock.toolCallId, "Agent")]]),
    onOpenSubagent() {},
  });
  assert.match(timeout, /data-tool-state="timeout"/);
  assert.ok(textOf(timeout).includes("Wait timed out"));
  assert.ok(textOf(timeout).includes("Waiting for sub-agent to complete"));
  assert.ok(!textOf(timeout).includes("Running"));
  assert.match(timeout, />30m 0s</);
  assert.match(timeout, /aria-label="View sub-agent transcript"/);
  assert.doesNotMatch(timeout, /sidebar-spin/);

  // A get_subagent_result with wait:true hit the same budget.
  const waitBlock = {
    type: "toolCall",
    toolCallId: "call-timeout-wait",
    toolName: "get_subagent_result",
    input: { agent_id: "child-bg", wait: true },
  };
  const waitMessage = { role: "assistant", provider: "anthropic", model: "claude-test", content: [waitBlock] };
  const waited = renderMessage(waitMessage, {
    toolResults: new Map([[waitBlock.toolCallId, timeoutResult(waitBlock.toolCallId, "get_subagent_result")]]),
  });
  assert.match(waited, /data-tool-state="timeout"/);
  assert.ok(textOf(waited).includes("Wait timed out"));
  assert.ok(textOf(waited).includes("Waiting for sub-agent to complete"));
  assert.ok(!textOf(waited).includes("Running"));

  // The same call without wait is an immediate status poll: returned, child still running.
  const pollBlock = { ...waitBlock, toolCallId: "call-poll", input: { agent_id: "child-bg" } };
  const poll = renderMessage({ ...waitMessage, content: [pollBlock] }, {
    toolResults: new Map([[pollBlock.toolCallId, timeoutResult(pollBlock.toolCallId, "get_subagent_result")]]),
  });
  assert.match(poll, /data-tool-state="done"/);
  assert.ok(textOf(poll).includes("Sub-agent: Running"));
  assert.ok(!textOf(poll).includes("Wait timed out"));
  // A non-waiting poll keeps its raw tool name: it is not a wait.
  assert.match(poll, />get_subagent_result</);

  // Once the child has completed, the timed-out call still says its wait timed out.
  const afterDone = renderMessage(message, {
    toolResults: new Map([[agentBlock.toolCallId, timeoutResult(agentBlock.toolCallId, "Agent")]]),
    subagentStatuses: { "child-bg": "completed" },
    onOpenSubagent() {},
  });
  assert.match(afterDone, /data-tool-state="timeout"/);
  assert.ok(textOf(afterDone).includes("Wait timed out"));
  assert.ok(!textOf(afterDone).includes("Completed"));
  // The left edge stays in the timeout tone instead of turning green with the
  // child's later completion.
  assert.match(afterDone, /box-shadow:inset 3px 0 0 var\(--warning\)/);
  assert.doesNotMatch(afterDone, /box-shadow:inset 3px 0 0 var\(--success\)/);
});

test("a tool card shows the run time pi recorded, else the timestamps' difference, never a tiny one", () => {
  const block = { type: "toolCall", toolCallId: "call-duration-1", toolName: "bash", arguments: { command: "make" } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block], timestamp: 1_000_000, durationMs: 4_000 };
  const header = (result) => renderMessage(message, { toolResults: new Map([[block.toolCallId, result]]) });
  const result = { role: "toolResult", toolCallId: block.toolCallId, toolName: "bash", content: [], isError: false };
  // pi 1.1 records the execution itself; the timestamps would count the model's 4 s of generation too.
  assert.match(header({ ...result, timestamp: 1_006_400, durationMs: 2_400 }), />2\.4s</);
  // A result saved before pi recorded durations falls back to the timestamps.
  assert.match(header({ ...result, timestamp: 1_006_400 }), />6\.4s</);
  assert.doesNotMatch(header({ ...result, timestamp: 1_006_400, durationMs: 40 }), />\d+\.\ds</);

  assert.equal(formatToolDuration(400), "0.4s");
  assert.equal(formatToolDuration(59_940), "59.9s");
  assert.equal(formatToolDuration(185_000), "3m 5s");
  assert.equal(formatToolDuration(3_725_000), "1h 2m 5s");
});

const COMPLETE_SKILL_EXPANSION = `<skill name="review" location="/skills/review/SKILL.md">
References are relative to /skills/review.

Review the supplied files.
</skill>

src/main.ts`;

test("a reply's usage line reads like pi's TUI footer, then the turn's time", () => {
  const usage = { input: 1_234, output: 567, cacheRead: 85_312, cacheWrite: 12, cost: { total: 0.00362 } };
  const html = renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [{ type: "text", text: "Done." }], stopReason: "stop", usage },
    { turnDurationMs: 10_000 },
  );
  // The arrows and the clock are drawn as SVG; their characters and words stay
  // as font-size 0 text, so a copied selection reads like the footer.
  assert.equal(html.match(/<svg[^>]*aria-hidden="true"/g)?.length, 3);
  const text = html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span style="font-size:0">([^<]*)<\/span>/g, "$1");
  // Each count is its own span; the spaces between them stay in the text.
  assert.match(text, /<span>↑1\.2k<\/span> <span>↓567<\/span> <span>R85k<\/span> <span>W12<\/span> <span>\$0\.0036<\/span> <span>·<\/span> <span>took 10s<\/span>/);
  // Zero counts are left out, as in the footer.
  const bare = renderMessage({
    role: "assistant", provider: "anthropic", model: "claude-test", content: [{ type: "text", text: "Done." }], stopReason: "stop",
    usage: { input: 12_000_000, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  });
  assert.match(bare.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span style="font-size:0">([^<]*)<\/span>/g, "$1"), /<span>↑12M<\/span><\/div>/);
});

test("renders a provider error when the assistant message has no content", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [],
    stopReason: "error",
    errorMessage: "OpenAI API error (403): <html>request forbidden</html>",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /Error: OpenAI API error \(403\)/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
});

test("renders a truncation notice for stopReason length", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "thinking", thinking: "Long reasoning chain" }],
    stopReason: "length",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /output limit was reached before an answer/i);
  assert.doesNotMatch(html, /follow-up/i);
});

test("keeps the follow-up hint when a truncated response already has text", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "text", text: "Partial answer" }],
    stopReason: "length",
  });

  assert.match(html, /Partial answer/);
  assert.match(html, /follow-up/i);
  assert.doesNotMatch(html, /Compact context/);
});

test("offers compaction on an unanswered truncation and keeps its error with the reply", () => {
  let compacted = 0;
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [],
    stopReason: "length",
  }, {
    onCompact: () => { compacted += 1; },
    compactError: "Summarization failed: generation hit the token cap",
  });

  assert.match(html, /Compact context/);
  assert.match(html, /generation hit the token cap/);
  assert.equal(compacted, 0);
});

test("the Compact context button does not hand its click event to the compaction", () => {
  // onClick={onCompact} passed the React click event as the compaction's
  // instructions. The event is not JSON-serializable, so the POST failed with
  // "Converting circular structure to JSON" and nothing was compacted.
  const source = ts.createSourceFile("MessageView.tsx", readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const buttons = [];
  (function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "button"
      && node.getText(source).includes("chat.compactContext")) {
      buttons.push(node);
    }
    ts.forEachChild(node, visit);
  })(source);
  assert.equal(buttons.length, 1, "the truncation notice keeps one Compact context button");
  const onClick = buttons[0].openingElement.attributes.properties
    .filter(ts.isJsxAttribute)
    .find((attribute) => attribute.name.getText(source) === "onClick");
  assert.ok(
    onClick?.initializer && ts.isJsxExpression(onClick.initializer)
      && onClick.initializer.expression && ts.isArrowFunction(onClick.initializer.expression),
    "the Compact context button must call the compaction without its click event",
  );
});

test("renders partial assistant content before the provider error", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "Connection closed",
  });

  assert.match(html, /Partial response/);
  assert.match(html, /Error: Connection closed/);
});

test("marks persisted assistant messages with their source entry", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Select this response" }],
  }, { entryId: "assistant-entry" });

  assert.match(html, /data-message-role="assistant"/);
  assert.match(html, /data-entry-id="assistant-entry"/);
});

test("renders a complete SDK skill expansion as a compact command", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION,
  });

  assert.match(html, /\/skill:review/);
  assert.match(html, /src\/main\.ts/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Review the supplied files/);
});

test("does not collapse incomplete skill-looking user text", () => {
  const html = renderMessage({
    role: "user",
    content: '<skill name="review" location="/skills/review/SKILL.md">\nordinary user text',
  });

  assert.match(html, /ordinary user text/);
  assert.doesNotMatch(html, /aria-expanded/);
});

test("shows every line of pasted plain text in a user message (#680)", () => {
  const lines = [
    "第1题（看门狗）",
    "嵌入式系统中，看门狗（WatchDog）的基本工作原理是（ ）",
    "A. 监控系统温度，过热时自动降频",
    "B. 计数器自动计数，程序定期将其重置；若程序跑飞计数器溢出，则系统复位重启",
  ];
  const expected = `<p>${lines.join("<br/>")}</p>`;

  for (const lineEnding of ["\n", "\r\n", "\r"]) {
    const html = renderMessage({ role: "user", content: lines.join(lineEnding) });
    assert.ok(html.includes(expected), JSON.stringify(lineEnding));
    assert.doesNotMatch(html, /\r/);
  }

  const listHtml = renderMessage({
    role: "user",
    content: [{ type: "text", text: "1. 看门狗的原理是（ ）\nA. 监控温度\nB. 计数器" }],
  });
  assert.match(listHtml, /<li>看门狗的原理是（ ）<br\/>A\. 监控温度<br\/>B\. 计数器<\/li>/);
});

test("keeps assistant soft line breaks as Markdown paragraphs", () => {
  const html = renderMessage({ role: "assistant", content: [{ type: "text", text: "one\ntwo" }] });

  assert.match(html, /<p>one\ntwo<\/p>/);
  assert.doesNotMatch(html, /<br/);
});

test("renders lone carriage returns in compact command arguments as line breaks", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION.replace("src/main.ts", "src/main.ts\rsrc/app.ts"),
  });

  assert.match(html, /\/skill:review/);
  assert.match(html, /src\/main\.ts\nsrc\/app\.ts/);
  assert.doesNotMatch(html, /\r/);
});

test("keeps attached images when restoring a compact command for editing", () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "QUJDRA==" },
  };
  const restored = replaceUserMessageText({
    role: "user",
    content: [{ type: "text", text: COMPLETE_SKILL_EXPANSION }, image],
  }, "/skill:review src/main.ts");

  assert.deepEqual(restored.content, [
    { type: "text", text: "/skill:review src/main.ts" },
    image,
  ]);
});

test("renders user-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("marks apply_patch returned failures as errors even when isError is unset", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-patch-1",
    toolName: "apply_patch",
    input: {
      input: "*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new\n*** End Patch",
    },
  };
  const failed = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "apply_patch failed.\nRecovery: MUST read src/a.ts before retrying." }],
    details: {
      result: { appliedFiles: [], failures: [{ filePath: "src/a.ts", message: "context mismatch" }] },
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, failed]]) });

  assert.match(html, /border:1px solid rgba\(248,113,113,0\.45\)/);
  assert.match(html, />apply_patch</);
  assert.doesNotMatch(html, /border:1px solid rgba\(34,197,94,0\.25\)/);
});

test("collapses a displayed custom message from its header alone", () => {
  const custom = (props) => renderMessage({
    role: "custom",
    customType: "extension",
    display: true,
    timestamp: Date.now(),
    ...props,
  });
  // The header is the card's first button and the only one holding the title.
  const header = (html) => html.slice(0, html.indexOf("</button>"));

  // The header is the toggle, so a message with no `details` can collapse too.
  const shown = custom({ content: [{ type: "text", text: "a message with no details" }] });
  assert.match(header(shown), /aria-expanded="true"/);
  assert.match(header(shown), />extension</);
  // The footer is for details only; it is not a second way to collapse.
  assert.doesNotMatch(shown, /Show details|Hide details/);

  // It starts expanded, as pi's TUI draws a displayed custom message in full.
  assert.match(shown, /a message with no details/);
  // A message with no text (images only) can collapse too.
  assert.match(header(custom({ content: [] })), /aria-expanded="true"/);

  // A message that does carry details keeps that button, for its details.
  assert.match(
    custom({ content: [{ type: "text", text: "a message with details" }], details: { files: ["a.ts"] } }),
    /Show details/,
  );
});

test("renders custom-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "custom",
    customType: "extension",
    content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("shows tool-result images while the tool details stay collapsed", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-shot-1",
    toolName: "page_screenshot",
    input: { tabId: 7 },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [
      { type: "text", text: "captured-1280x720" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, result]]) });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
  assert.doesNotMatch(html, /captured-1280x720/);
  assert.doesNotMatch(html, /"tabId"/);
});

test("uses the unanswered truncation notice for an empty length reply", () => {
  // A nearly full context can clamp the output so far that nothing, not even
  // thinking, comes back; the notice must not blame thinking alone.
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [],
    stopReason: "length",
  });

  assert.match(html, /output limit was reached before an answer/i);
  assert.match(html, /nearly full context/i);
  assert.doesNotMatch(html, /follow-up/i);
});

function textOf(html) {
  return html.replace(/<[^>]+>/g, "").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/&#x27;/g, "'");
}

function codemodeCall(toolCallId, code) {
  return { type: "toolCall", toolCallId, toolName: "codemode", input: { code } };
}

function renderCodemode(block, result) {
  return renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map(result ? [[block.toolCallId, result]] : []) });
}

const CODEMODE_SCRIPT = "// @options: {\"timeoutMs\": 5000}\nconst files = await tools.ls({ path: \".\" });\nreturn files.length;";

test("collapses a codemode call to its first script line and call count", (t) => {
  const block = codemodeCall("call-codemode-collapsed", CODEMODE_SCRIPT);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }, { type: "text", text: "3" }],
    details: {
      calls: [
        { id: "call-codemode-collapsed/1", name: "ls", args: "{\"path\":\".\"}", status: "ok", durationMs: 4 },
        { id: "call-codemode-collapsed/2", name: "read", args: "{\"path\":\"a\"}", status: "ok", durationMs: 2 },
      ],
    },
  });
  const text = textOf(html);
  assert.match(text, /codemode/);
  assert.match(text, /const files = await tools\.ls\(\{ path: "\." \}\);/);
  assert.match(text, /2 calls/);
  assert.doesNotMatch(text, /@options/);
  assert.doesNotMatch(text, /"code"/);
  assert.doesNotMatch(text, /Tool calls/);
});

test("expands a codemode call into its script, its calls, and the output without the header", (t) => {
  const block = codemodeCall("call-codemode-expanded", CODEMODE_SCRIPT);
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const calls = Array.from({ length: 23 }, (_, index) => ({
    id: `call-codemode-expanded/${index + 1}`,
    name: index === 22 ? "bash" : "read",
    args: `{"path":"file-${index + 1}"}`,
    status: index === 22 ? "error" : "ok",
    durationMs: 1500,
    ...(index === 22 ? { error: "exit code 2" } : {}),
  }));
  calls.push(
    { id: "call-codemode-expanded/24", name: "models.classify", args: "", status: "ok", cost: 0.004 },
    { id: "call-codemode-expanded/25", name: "models.classify", args: "", status: "ok", cost: 0.006 },
  );
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    isError: true,
    content: [
      { type: "text", text: "Script failed\nWall time 4.2 seconds\nOutput:\n" },
      { type: "text", text: "Script error:\nError: exit code 2" },
    ],
    details: { calls },
  });
  const text = textOf(html);

  // The script sits in the plain box any tool's input uses, not a highlighted code block.
  assert.doesNotMatch(html, /markdown-code-block/);
  assert.equal(textOf(html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/)[1]), CODEMODE_SCRIPT);
  assert.match(text, /Tool calls/);
  assert.match(text, /Show 5 earlier calls/);
  // The newest 20 of 25 calls are listed; the 5 oldest are folded.
  assert.doesNotMatch(text, /"file-5"/);
  assert.match(text, /"file-6"/);
  assert.match(text, /bash\{"path":"file-23"\}1\.5s/);
  assert.match(text, /exit code 2/);
  assert.match(html, /aria-label="Failed"/);
  assert.match(text, /Model calls: \$0\.01/);
  assert.match(text, /Script error:\nError: exit code 2/);
  assert.doesNotMatch(text, /Wall time/);
  assert.doesNotMatch(text, /"code":/);
});

test("shows a running script's calls without an empty output", (t) => {
  const block = codemodeCall("call-codemode-running", "await tools.read({ path: \"a\" })");
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [],
    details: {
      calls: [{ id: "call-codemode-running/201", name: "read", args: "{\"path\":\"a\"}", status: "running" }],
      omittedCalls: 200,
    },
  });
  const text = textOf(html);
  assert.match(text, /201 calls/);
  assert.match(text, /200 earlier calls not shown/);
  assert.match(html, /aria-label="Running"/);
  assert.doesNotMatch(text, /No output/i);
});

test("a codemode call with no script or streaming input falls back to a plain body", (t) => {
  const streaming = { ...codemodeCall("call-codemode-streaming", ""), input: {}, rawInput: "{\"code\":\"const secret" };
  setToolCallExpanded(streaming.toolCallId, true);
  t.after(() => setToolCallExpanded(streaming.toolCallId, false));
  const streamingText = textOf(renderCodemode(streaming));
  assert.match(streamingText, /Generating parameters/);
  // The script so far, through the partial parse, rather than its JSON.
  assert.match(streamingText, /codeconst secret/);
  assert.doesNotMatch(streamingText, /\{"code"/);
  assert.doesNotMatch(streamingText, /Tool calls/);

  const other = { type: "toolCall", toolCallId: "call-codemode-other", toolName: "codemode", input: { script: "x" } };
  setToolCallExpanded(other.toolCallId, true);
  t.after(() => setToolCallExpanded(other.toolCallId, false));
  // An argument this view does not understand is still an argument: no script box,
  // but the flat row shows it.
  const otherHtml = renderCodemode(other);
  assert.match(otherHtml, /<table/);
  assert.match(otherHtml, />x<\/td>/);
  assert.doesNotMatch(textOf(otherHtml), /"script": "x"/);
});

test("labels an MCP call server/tool and indents a JSON result", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-mcp-1",
    toolName: "mcp__docs_v2__search",
    input: { query: "codemode" },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, {
      role: "toolResult",
      toolCallId: block.toolCallId,
      content: [{ type: "text", text: "{\"hits\":[{\"title\":\"Code mode\"}]}" }],
      details: { server: "docs.v2", tool: "search" },
    }]]),
  });
  const text = textOf(html);
  assert.match(text, /docs\.v2\/search/);
  assert.match(html, /title="mcp__docs_v2__search"/);
  assert.match(text, /\{\n {2}"hits": \[\n {4}\{\n {6}"title": "Code mode"/);
});

test("keeps the registered name where no result names the server and tool", (t) => {
  // Sanitizing maps docs.v2/search.pages and docs_v2/search_pages to one name, so it is not split.
  const block = { type: "toolCall", toolCallId: "call-mcp-running", toolName: "mcp__docs_v2__search_pages", input: {} };
  const running = textOf(renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map() }));
  assert.match(running, /mcp__docs_v2__search_pages/);
  assert.doesNotMatch(running, /docs_v2\//);

  // A codemode script's calls carry only that name, which is also what the script calls.
  const script = codemodeCall("call-codemode-mcp", "await tools.mcp__docs_v2__search_pages({})");
  setToolCallExpanded(script.toolCallId, true);
  t.after(() => setToolCallExpanded(script.toolCallId, false));
  const html = renderCodemode(script, {
    role: "toolResult",
    toolCallId: script.toolCallId,
    content: [{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }],
    details: { calls: [{ id: "call-codemode-mcp/1", name: "mcp__docs_v2__search_pages", args: "{}", status: "ok" }] },
  });
  assert.match(textOf(html), /mcp__docs_v2__search_pages\{\}/);
});

test("collapses the compaction summary to its title and token count, as pi's TUI does (#1026)", () => {
  const summary = "## Goal\n\nShip the parser fix.\n\n<read-files>\nlib/read.ts\n</read-files>\n\n<modified-files>\nlib/changed.ts\n</modified-files>";
  const message = {
    role: "custom",
    customType: "compaction",
    content: summary,
    display: true,
    details: { tokensBefore: 123456, firstKeptEntryId: "kept0001" },
  };
  const html = renderMessage(message);

  assert.match(html, /<button type="button" aria-expanded="false" title="Expand"/);
  assert.match(html, /Conversation compacted/);
  assert.ok(html.includes(`Compacted from ${(123456).toLocaleString()} tokens`));
  assert.doesNotMatch(html, /Ship the parser fix|following summary|File context|lib\/read\.ts|lib\/changed\.ts/);
  assert.doesNotMatch(renderMessage({ ...message, details: undefined }), /Compacted from/);

  // What the toggle reveals.
  const details = renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(CompactionSummaryDetails, { summary }),
  ));
  assert.match(details, /following summary/);
  assert.match(details, /Ship the parser fix/);
  assert.match(details, /File context: 1 read, 1 modified/);
  assert.match(details, /lib\/read\.ts/);
  assert.match(details, /lib\/changed\.ts/);
});

// ── A tool card's patch: two columns where there is room, one where there is not ──

const EDIT_PATCH = `--- a/src/demo.ts
+++ b/src/demo.ts
@@ -10,3 +10,3 @@
 const keep = true;
-const value = "old";
+const value = "new";
done();
`;

const TWO_COLUMN_GRID = "grid-template-columns:minmax(0, 1fr) minmax(0, 1fr)";

function renderPatchFiles(files, layout) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(PatchDiffFiles, { files, layout })),
  );
}

function countIn(haystack, needle) {
  return haystack.split(needle).length - 1;
}

// pi-hashline-edit-pro's insert/replace address lines by anchor and name no file (#1460).
test("a call that names no file is labelled with the one file its result's patch changed", () => {
  const block = { type: "toolCall", toolCallId: "call-insert-path", toolName: "insert", input: { anchor: "kqzmv", direction: "after", text: "x" } };
  const resultWith = (patch) => ({
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "insert",
    content: [{ type: "text", text: "Successfully inserted in src/demo.ts." }],
    details: { patch },
  });
  const render = (result) => renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
    { toolResults: result ? new Map([[block.toolCallId, result]]) : new Map() },
  );

  const html = render(resultWith(EDIT_PATCH.replace("--- a/", "--- ").replace("+++ b/", "+++ ")));
  assert.match(html, />src\/demo\.ts</);
  assert.doesNotMatch(html, />kqzmv</);

  // No result yet, or a patch over two files: the first argument, as before.
  assert.match(render(undefined), />kqzmv</);
  const onePatch = (file) => `--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-old\n+new\n`;
  const twoFiles = onePatch("src/demo.ts") + onePatch("src/other.ts");
  assert.match(render(resultWith(twoFiles)), />kqzmv</);
});

test("a call's own path stays its label over its result's patch", () => {
  const block = { type: "toolCall", toolCallId: "call-edit-own-path", toolName: "edit", input: { path: "src/given.ts" } };
  const result = { role: "toolResult", toolCallId: block.toolCallId, toolName: "edit", content: [{ type: "text", text: "ok" }], details: { patch: EDIT_PATCH } };
  const html = renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
    { toolResults: new Map([[block.toolCallId, result]]) },
  );
  assert.match(html, />src\/given\.ts</);
});

test("an edit card draws the applied patch in two columns while there is room", () => {
  const block = { type: "toolCall", toolCallId: "call-edit-columns", toolName: "edit", input: { path: "src/demo.ts" } };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "edit",
    content: [{ type: "text", text: "ok" }],
    details: { patch: EDIT_PATCH },
  };
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage(
      { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
      { toolResults: new Map([[block.toolCallId, result]]) },
    );
    assert.ok(html.includes(TWO_COLUMN_GRID), "the card reaches the patch view");
    assert.ok(html.includes("const value = &quot;new&quot;;"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("the same patch in one column: no line twice, the removed line above what replaces it", () => {
  const stacked = renderPatchFiles(parseUnifiedPatch(EDIT_PATCH), "stacked");

  assert.ok(!stacked.includes("grid-template-columns"), "nothing stands beside anything");
  assert.equal(countIn(stacked, "const keep = true;"), 1);
  assert.equal(countIn(stacked, "const value = &quot;old&quot;;"), 1);
  assert.equal(countIn(stacked, "const value = &quot;new&quot;;"), 1);
  assert.ok(stacked.indexOf("&quot;old&quot;;") < stacked.indexOf("&quot;new&quot;;"));

  // The two columns pay for themselves by printing every context line twice.
  const split = renderPatchFiles(parseUnifiedPatch(EDIT_PATCH), "split");
  assert.ok(split.includes(TWO_COLUMN_GRID));
  assert.equal(countIn(split, "const keep = true;"), 2);
});

test("one column names a file section by the file's own path, not by Before and After", () => {
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b
--- a/two.ts
+++ b/two.ts
@@ -1 +1 @@
-c
+d
`);
  const html = renderPatchFiles(files, "stacked");

  assert.ok(html.includes(">one.ts<"), "the first file names its section");
  assert.ok(html.includes(">two.ts<"), "the second file names its section");
  assert.ok(!html.includes(">Before<") && !html.includes(">After<"), "two labels over one column read as two columns");
});

test("the layout is the viewport's choice, taken once for both the patch input and the patch result", () => {
  const source = readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8");
  const patchSource = readFileSync(new URL("./PatchDiffView.tsx", import.meta.url), "utf8");

  // The applied-patch card and a result's patch both render through the shared
  // SplitFilesView in PatchDiffView, so a phone never gets one of each.
  assert.match(patchSource, /const layout: PatchDiffLayout = useIsMobile\(\) \? "stacked" : "split";/);
  assert.equal(countIn(patchSource, "<SplitFilesView"), 1);
  assert.equal(countIn(source, "<SplitFilesView"), 1);
  assert.equal(countIn(source, "<SplitPatchView"), 1);
});

test("one column numbers a removed line by the old file and every other line by the new one", () => {
  const stacked = renderPatchFiles(parseUnifiedPatch(`--- a/src/demo.ts
+++ b/src/demo.ts
@@ -10,3 +10,4 @@
 const keep = true;
-const value = "old";
+const value = "new";
+const extra = 1;
 done();
@@ -30,1 +31,1 @@
-late
+LATE
`), "stacked");

  const gutter = [...stacked.matchAll(/width:42px[^>]*>(\d*)</g)].map((match) => match[1]);
  // done() is old line 12 but new line 13: the new file's number, as in the file viewer's gutter.
  assert.deepEqual(gutter, ["10", "11", "11", "12", "13", "30", "31"]);
  // The lines between the hunks stay marked, as in the two-column view.
  assert.equal(countIn(stacked, "⋯ 17 unchanged lines"), 1);
});

test("one column names a deleted file's section by its old path", () => {
  const html = renderPatchFiles(parseUnifiedPatch(`--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-bye
--- a/kept.ts
+++ b/kept.ts
@@ -1 +1 @@
-a
+b
`), "stacked");

  assert.ok(html.includes(">gone.ts<"));
  assert.ok(!html.includes("/dev/null"));
  assert.ok(!html.includes("a/gone.ts"));
});

test("a tool result's ANSI escapes are stripped instead of drawn as `[33m` text", (t) => {
  const block = { type: "toolCall", toolCallId: "call-ansi-1", toolName: "bash", input: { command: "./verify.sh" } };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, {
      role: "toolResult",
      toolCallId: block.toolCallId,
      toolName: "bash",
      content: [{ type: "text", text: "\x1b[33m== 目标 http://127.0.0.1:9020\x1b[0m\n\x1b[31m  ✘ 无响应\x1b[0m" }],
      isError: false,
    }]]),
  });
  const text = textOf(html);
  assert.match(text, /== 目标 http:\/\/127\.0\.0\.1:9020/);
  assert.match(text, /✘ 无响应/);
  assert.ok(!html.includes("\x1b"), "no escape byte reaches the DOM");
  assert.ok(!text.includes("[33m") && !text.includes("[0m"), "no SGR body left behind as text");
});

test("a tool card stays neutral until its call has a final result, as pi's TUI pending box (#2062)", () => {
  const block = { type: "toolCall", toolCallId: "call-bash-state", toolName: "bash", input: { command: "sleep 5" } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const stateOf = (props) => renderMessage(message, props).match(/data-tool-state="(\w+)"/)?.[1];
  const output = (isError, extra = {}) => ({ role: "toolResult", toolCallId: block.toolCallId, toolName: "bash", content: [{ type: "text", text: "out" }], isError, ...extra });

  assert.equal(stateOf({ toolResults: new Map(), isStreaming: true }), "pending", "no result yet while streaming");
  assert.equal(stateOf({ toolResults: new Map() }), "error", "settled with no result is interrupted, not a success");
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(false)]]) }), "done");
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(true)]]) }), "error");
  assert.equal(
    stateOf({ toolResults: new Map([[block.toolCallId, output(false, { piStarInterrupted: true })]]) }),
    "error",
    "the synthetic recovery result is an error even if isError were omitted",
  );
});

test("an interrupted settled tool call shows a badge and a turn notice instead of looking finished", () => {
  const block = { type: "toolCall", toolCallId: "call-bash-lost", toolName: "bash", input: { command: "sleep 9" } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };

  const missing = renderMessage(message, { toolResults: new Map() });
  assert.match(missing, /data-tool-state="error"/);
  assert.match(missing, /data-interrupted-tool-calls="1"/);
  assert.match(missing, /role="alert"/);
  assert.match(missing, /Interrupted/);

  const synthetic = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "bash",
    content: [{ type: "text", text: "Tool execution was interrupted before its result was recorded." }],
    isError: true,
    piStarInterrupted: true,
  };
  const repaired = renderMessage(message, { toolResults: new Map([[block.toolCallId, synthetic]]) });
  assert.match(repaired, /data-tool-state="error"/);
  assert.match(repaired, /data-interrupted-tool-calls="1"/);

  // A live call without its result is still pending, not an error yet.
  const streaming = renderMessage(message, { toolResults: new Map(), isStreaming: true });
  assert.match(streaming, /data-tool-state="pending"/);
  assert.doesNotMatch(streaming, /data-interrupted-tool-calls/);
});

test("a live turn's tool call without a result is pending, not interrupted", () => {
  const block = { type: "toolCall", toolCallId: "call-agent-live", toolName: "Agent", input: { description: "Implement C02", prompt: "..." } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const live = renderMessage(message, { toolResults: new Map(), liveToolCalls: true });
  assert.match(live, /data-tool-state="pending"/);
  assert.doesNotMatch(live, /data-interrupted-tool-calls/);
  assert.doesNotMatch(live, /role="alert"/);
  assert.ok(textOf(live).includes("Waiting for sub-agent"));
});

test("a collapsed custom message's preview never ends in half an emoji", async () => {
  const { customMessagePreview } = await jiti.import("./MessageView.tsx");
  // 299 letters, then an emoji whose two UTF-16 halves straddle the 300th place.
  const preview = customMessagePreview(`${"a".repeat(299)}\u{1F680} and more`);
  assert.equal(preview, "a".repeat(299));
  assert.equal(preview.isWellFormed(), true);
  assert.equal(customMessagePreview(`${"a".repeat(298)}\u{1F680} and more`), `${"a".repeat(298)}\u{1F680}`);
});

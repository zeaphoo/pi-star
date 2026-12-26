import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { AssistantOutline, countToolCalls, getUserPreview } = await jiti.import("./ChatMinimap.tsx");
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { loadKatex } = await jiti.import("@/lib/markdown");
await loadKatex();
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("renders math in headings without disabling heading navigation", () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: String.raw`# Inline $f_{k,t+1}$

## Parentheses \(x^2 + y^2\)`,
      onHeadingClick() {},
    }),
  );

  assert.match(html, /class="katex"/);
  assert.match(html, /data-preview-heading-index="0"/);
  assert.match(html, /data-preview-heading-index="1"/);
  assert.doesNotMatch(html, /disabled=""/);
});

test("counts tool calls per assistant reply, including replies that also answer", () => {
  // A reply can both answer and call tools, so counting text-less messages
  // would undercount this turn.
  assert.equal(countToolCalls({
    role: "assistant",
    content: [
      { type: "text", text: "Let me check that file." },
      { type: "toolCall", toolCallId: "1", toolName: "read", input: {} },
      { type: "toolCall", toolCallId: "2", toolName: "grep", input: {} },
    ],
  }), 2);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: "3", toolName: "bash", input: {} }],
  }), 1);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
  }), 0);
});

test("counts no tool calls for non-assistant or string-content messages", () => {
  assert.equal(countToolCalls({ role: "user", content: "run the tests" }), 0);
  assert.equal(countToolCalls({ role: "assistant", content: "plain string" }), 0);
  assert.equal(countToolCalls({ role: "assistant" }), 0);
});


test("a compaction anchor is labelled as compacted instead of showing summary markdown", () => {
  const t = (key) => ({ "i18n.conversationCompacted": "Conversation compacted" }[key] ?? key);
  const summary = { role: "custom", customType: "compaction", display: true, content: "## Goal\n用户要求..." };
  assert.equal(getUserPreview(summary, t), "Conversation compacted");
  assert.equal(getUserPreview({ role: "user", content: "plain **text**" }, t), "plain **text**");
});

test("the outline loads earlier turns directly instead of scrolling the transcript", () => {
  const source = readFileSync(new URL("./ChatMinimap.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /scrollTo\(\{ top: 0/, "the earlier-turns control must not scroll the chat to the top");
  assert.match(source, /onClick=\{\(\) => onLoadEarlier\?\.\(\)\}/);
  assert.match(source, /disabled=\{loadingEarlier \|\| !onLoadEarlier\}/);
});

test("an outline heading names its own place among the headings the reply renders", () => {
  const text = (html) => html.replace(/<[^>]*>/g, "");
  for (const markdown of [
    "# One\n\n## Two\n\n#### Deep\n\n### Three",
    "> ## Quoted\n\n## Real one\n\n## Real two",
    "- item\n\n  ## In a list\n\n## Real one",
    "<h2>Raw</h2>\n\n## Real one",
    "text <h3>inline</h3>\n\n## Real one",
    "<!-- <h2>gone</h2> -->\n\n## Real one",
    "```html\n<h2>code</h2>\n```\n\n## Real one",
    "note[^1]\n\n[^1]: ## Footnote\n\n## Real one",
  ]) {
    const outline = renderToStaticMarkup(React.createElement(AssistantOutline, { markdown, onHeadingClick() {} }));
    const reply = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(MarkdownBody, null, markdown)));
    // What a jump counts: the rendered reply's h1-h3 elements.
    const rendered = [...reply.matchAll(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/g)].map((match) => text(match[2]));
    const buttons = [...outline.matchAll(/data-preview-heading-index="(\d+)"[^>]*>(.*?)<\/button>/g)];
    assert.ok(buttons.length > 0, markdown);
    for (const [, index, label] of buttons) assert.equal(rendered[Number(index)], text(label), markdown);
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const chatInput = await readFile(new URL("./ChatInput.tsx", import.meta.url), "utf8");

const constant = (name) => Number(chatWindow.match(new RegExp(`const ${name} = (\\d+);`))[1]);

test("the composer's column centres in the transcript's box, its scrollbar gutter included (#1991)", () => {
  // The transcript: a scroll container with a stable gutter and no side
  // padding of its own, 16px padding inside it, and the column centred in
  // what is left. The inline turn outline is a sibling column on the right,
  // not an overlay the composer has to inset around.
  const transcript = chatWindow.match(/ref=\{scrollContainerRef\}[\s\S]*?className="([^"]+)"/)[1].split(/\s+/);
  assert.ok(transcript.includes("[scrollbar-gutter:stable]"));
  assert.ok(!transcript.some((name) => /^(p|px|pl|pr|border|border-[lrx])(-|$)/.test(name)), "border box less content box must be the gutter alone");
  assert.match(chatWindow, /ref=\{scrollContainerRef\}[\s\S]*?<div style=\{\{ minWidth: 0, padding: `0 \$\{CHAT_COLUMN_PADDING\}px`, display: "flex", flexDirection: "column", justifyContent: "flex-end", minHeight: "100%" \}\}>/);

  // ChatWindow measures that gutter onto its root, an ancestor of the composer.
  assert.match(chatWindow, /<div\s+ref=\{chatRootRef\}\s+className="chat-content /);
  assert.match(chatWindow, /observer\.observe\(container\);/);
  assert.match(chatWindow, /const next = `\$\{Math\.max\(0, border - content\)\}px`;/);
  assert.match(chatWindow, /root\.style\.setProperty\("--chat-scrollbar", next\);/);
  assert.match(chatWindow, /root\.style\.removeProperty\("--chat-scrollbar"\);/);

  // The history outline is a real sibling column, so only the transcript's
  // own padding and scrollbar gutter sit on the composer's right side.
  assert.match(chatWindow, /\{!isMobile && !pendingScrollRestore && !isEmptyNew && \(\s*<ChatMinimap/);
  assert.ok(!chatWindow.includes("CHAT_MINIMAP_WIDTH"), "no overlay minimap inset remains");

  // The composer's right padding is the transcript's right side: its padding
  // plus the gutter.
  const padding = chatInput.match(/paddingRight: compact \? 0 : "calc\((\d+)px \+ var\(--chat-scrollbar, 0px\)\)"/);
  assert.ok(padding, "the composer's right padding adds --chat-scrollbar");
  assert.equal(Number(padding[1]), constant("CHAT_COLUMN_PADDING"));
  assert.match(chatInput, /padding: compact \? 0 : "0 16px 8px",/);

  // The scroll-to-bottom button centres over the same column.
  assert.match(chatWindow, /right: "var\(--chat-scrollbar, 0px\)",\s*display: "flex",\s*justifyContent: "center",/);
});

test("short transcripts pack against the composer instead of leaving a bottom gap", () => {
  // The inner column fills at least the scroll viewport and justifies its rows
  // to the end, so a conversation shorter than the viewport sits just above the
  // composer rather than at the top with blank space below.
  assert.match(chatWindow, /display: "flex", flexDirection: "column", justifyContent: "flex-end", minHeight: "100%"/);
});

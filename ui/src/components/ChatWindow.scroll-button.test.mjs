import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("the scroll-to-bottom button only shows while the chat view is active", () => {
  // The chat stays mounted behind the other views; its scroll button's
  // `visibility: visible` would override the hidden ancestor and float over
  // the terminal, Git or Code view unless the inactive state drops `is-visible`.
  assert.match(source, /className=\{`chat-scroll-to-bottom\$\{active && showScrollToBottom && !pendingScrollRestore \? " is-visible" : ""\}`\}/);
});

test("the hidden state keeps the button out of sight", () => {
  const base = css.slice(css.indexOf(".chat-scroll-to-bottom {"), css.indexOf(".chat-scroll-to-bottom.is-visible {"));
  assert.match(base, /opacity: 0;/);
  assert.match(base, /visibility: hidden;/);
  assert.match(base, /pointer-events: none;/);
});

test("a composer growing taller keeps a followed transcript pinned to its tail", () => {
  const resize = source.slice(
    source.indexOf("let height = content.getBoundingClientRect().height;"),
    source.indexOf("const messageCwd ="),
  );
  assert.match(resize, /let viewportHeight = container\.clientHeight;/);
  assert.match(resize, /shouldFollowViewportShrink\(\{/);
  assert.match(resize, /previousHeight: previousViewportHeight,\s*nextHeight: viewportHeight/);
  assert.match(resize, /observer\.observe\(content\);\s*observer\.observe\(container\);/);
  assert.match(resize, /if \(isScrollAtTail\(scrollTop, clientHeight, scrollHeight\)\) return;\s*scrollToBottom\("auto"\);/);
});

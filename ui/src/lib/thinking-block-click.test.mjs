import assert from "node:assert/strict";
import test from "node:test";

import { selectionInsideElement, thinkingBlockClickAction } from "./thinking-block-click.ts";

test("a collapsed thinking card always expands, even with a selection or a double click", () => {
  assert.equal(thinkingBlockClickAction({ expanded: false, clickCount: 1, selectionInside: false }), "expand");
  assert.equal(thinkingBlockClickAction({ expanded: false, clickCount: 1, selectionInside: true }), "expand");
  assert.equal(thinkingBlockClickAction({ expanded: false, clickCount: 2, selectionInside: true }), "expand");
});

test("an expanded thinking card ignores a double click or a selection inside its text", () => {
  assert.equal(thinkingBlockClickAction({ expanded: true, clickCount: 2, selectionInside: false }), "ignore");
  assert.equal(thinkingBlockClickAction({ expanded: true, clickCount: 1, selectionInside: true }), "ignore");
  assert.equal(thinkingBlockClickAction({ expanded: true, clickCount: 1, selectionInside: false }), "collapse");
});

test("a selection elsewhere on the page does not count as inside the card", () => {
  const insideNode = { id: "inside" };
  const outsideNode = { id: "outside" };
  const element = { contains: (node) => node === insideNode };
  const selection = (anchorNode, focusNode = anchorNode, text = "selected", isCollapsed = false) => ({
    isCollapsed,
    anchorNode,
    focusNode,
    toString: () => text,
  });

  assert.equal(selectionInsideElement(selection(insideNode), element), true);
  assert.equal(selectionInsideElement(selection(outsideNode), element), false);
  assert.equal(selectionInsideElement(selection(outsideNode, insideNode), element), true);
  assert.equal(selectionInsideElement(selection(insideNode, insideNode, "   "), element), false);
  assert.equal(selectionInsideElement(selection(insideNode, insideNode, "x", true), element), false);
  assert.equal(selectionInsideElement(null, element), false);
});

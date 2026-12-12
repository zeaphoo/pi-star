import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { actionLabelsWidth, toolbarLayout, MAIN_VIEW_TABS_LABEL_WIDTH, TOOLBAR_LABEL_MAX_WIDTH } =
  await jiti.import("./toolbar-layout.ts");

const labels = 250;

test("a wide bar keeps both the action labels and the switch labels", () => {
  const layout = toolbarLayout({ width: 1600, leftInset: 700, rightInset: 400, visibleLabelWidth: labels, labelWidth: labels });
  assert.deepEqual(layout, { tight: false, compact: false });
});

test("the action labels collapse before the centre switch loses its text", () => {
  // The switch fits once the actions are icons (550px of room), but not with
  // their labels there too (550 - 250px).
  const layout = toolbarLayout({ width: 1400, leftInset: 700, rightInset: 400, visibleLabelWidth: labels, labelWidth: labels });
  assert.deepEqual(layout, { tight: true, compact: false });
});

test("with the action labels already collapsed the decision does not change", () => {
  // The same bar after the labels went away: the left group is narrower and no
  // label is laid out, so the remembered width keeps the answer stable.
  const layout = toolbarLayout({
    width: 1400,
    leftInset: 700 - labels,
    rightInset: 400,
    visibleLabelWidth: 0,
    labelWidth: labels,
  });
  assert.deepEqual(layout, { tight: true, compact: false });
});

test("only the switch labels go when the icons alone still leave no room", () => {
  const layout = toolbarLayout({ width: 1250, leftInset: 700, rightInset: 400, visibleLabelWidth: labels, labelWidth: labels });
  assert.deepEqual(layout, { tight: true, compact: true });
});

test("a narrow bar collapses both groups whatever the insets", () => {
  const layout = toolbarLayout({
    width: TOOLBAR_LABEL_MAX_WIDTH - 1,
    leftInset: 10,
    rightInset: 10,
    visibleLabelWidth: labels,
    labelWidth: labels,
  });
  assert.deepEqual(layout, { tight: true, compact: true });
});

test("compact follows the room the collapsed actions leave", () => {
  const layout = toolbarLayout({
    width: 1600,
    leftInset: 600 + labels,
    rightInset: 400,
    visibleLabelWidth: labels,
    labelWidth: labels,
  });
  // 600px without the labels is enough for the labelled switch; with the
  // labels it is only 350px, so they collapse and the switch keeps its text.
  assert.equal(1600 - 600 - 400, MAIN_VIEW_TABS_LABEL_WIDTH + 120);
  assert.deepEqual(layout, { tight: true, compact: false });
});

test("a collapsed action costs nothing beyond the square it becomes", () => {
  // The regression: hidden labels used to keep contributing their gap, which
  // kept the layout flipping between collapsed and labelled.
  assert.equal(actionLabelsWidth([36, 36, 36], 36), 0);
  assert.equal(actionLabelsWidth([], 36), 0);
  assert.equal(actionLabelsWidth([87, 76, 78], 36), 87 - 36 + 76 - 36 + 78 - 36);
});

/**
 * How the chat toolbar gives up room, in order.
 *
 * The centre switch keeps its labels as long as possible; the action labels on
 * the left collapse to icons first, and only then does the switch itself lose
 * its text. Measuring the groups' actual widths — not the viewport — matters
 * because an open dock leaves the chat column narrow inside a wide window.
 */

/** Width the labelled centre switch needs for the longest locales. */
export const MAIN_VIEW_TABS_LABEL_WIDTH = 480;

/**
 * The optical size of a toolbar action or tab icon. The bar's two edge handles
 * (the sidebar and the dock) stay one step larger, at 16px, because they open
 * panels rather than act on the current one.
 */
export const TOOLBAR_ICON_SIZE = 14;

/** Below this the bar is too narrow to try labelled tabs at all. */
export const TOOLBAR_LABEL_MAX_WIDTH = 940;

/**
 * What the action labels cost in the left group: every labelled button's width
 * beyond the square it collapses to. Measured from the buttons themselves, so
 * the label's gap and the button's padding are included without knowing either.
 * A collapsed button is exactly `compactWidth` wide and costs nothing.
 */
export function actionLabelsWidth(buttonWidths: readonly number[], compactWidth: number): number {
  let total = 0;
  for (const width of buttonWidths) {
    if (width > compactWidth) total += width - compactWidth;
  }
  return total;
}

export interface ToolbarLayoutInput {
  /** The toolbar's own width, not the viewport's. */
  width: number;
  /** Width of the left group as laid out right now. */
  leftInset: number;
  rightInset: number;
  /** Width of the action labels currently laid out; `0` while collapsed. */
  visibleLabelWidth: number;
  /** Last measured action-label width, kept while they are collapsed. */
  labelWidth: number;
}

export interface ToolbarLayout {
  /** Collapse the left group's action labels to their icons. */
  tight: boolean;
  /** Drop the centre switch's labels too. */
  compact: boolean;
}

/**
 * The gap the centre switch gets once the action labels collapse. This is
 * deliberately independent of whether they are collapsed right now: the same
 * numbers must come back on both sides of the change, or the state would flip
 * back and forth.
 */
export function toolbarLayout({
  width,
  leftInset,
  rightInset,
  visibleLabelWidth,
  labelWidth,
}: ToolbarLayoutInput): ToolbarLayout {
  const available = width - (leftInset - visibleLabelWidth) - rightInset;
  if (width < TOOLBAR_LABEL_MAX_WIDTH) return { tight: true, compact: true };
  return {
    tight: available - labelWidth < MAIN_VIEW_TABS_LABEL_WIDTH,
    compact: available < MAIN_VIEW_TABS_LABEL_WIDTH,
  };
}

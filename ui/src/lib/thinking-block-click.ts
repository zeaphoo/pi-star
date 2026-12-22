/** What a click on a thinking card should do. */
export type ThinkingBlockClickAction = "expand" | "collapse" | "ignore";

interface SelectionLike {
  isCollapsed: boolean;
  toString(): string;
  anchorNode: Node | null;
  focusNode: Node | null;
}

interface NodeContainer {
  contains(node: Node | null): boolean;
}

/**
 * Whether the current selection is non-empty and touches `element`. A selection
 * elsewhere on the page must not keep a thinking card from collapsing.
 */
export function selectionInsideElement(
  selection: SelectionLike | null,
  element: NodeContainer | null | undefined,
): boolean {
  if (!selection || selection.isCollapsed || selection.toString().trim() === "") return false;
  if (!element) return false;
  return Boolean(
    (selection.anchorNode && element.contains(selection.anchorNode))
    || (selection.focusNode && element.contains(selection.focusNode)),
  );
}

/**
 * A collapsed card always expands, even when the page still has a selection or
 * the click is the second half of a double-click: there is no expanded text to
 * preserve yet. Only collapse keeps the selection/double-click guards.
 */
export function thinkingBlockClickAction(options: {
  expanded: boolean;
  clickCount: number;
  selectionInside: boolean;
}): ThinkingBlockClickAction {
  if (!options.expanded) return "expand";
  if (options.clickCount > 1) return "ignore";
  if (options.selectionInside) return "ignore";
  return "collapse";
}

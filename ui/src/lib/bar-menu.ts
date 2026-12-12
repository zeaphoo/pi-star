/**
 * The bar's menus: which one may be open, and where it hangs.
 *
 * One stack, one rule — a press on any bar button replaces whatever menu was
 * open, so two of them can never cover each other. A menu is either *anchored*
 * under its own button (a panel that belongs to that button) or a *sheet* across
 * the bar (a table that needs the width). The choice follows the content, never
 * the button, and `barMenuBox()` is the only place that turns it into pixels.
 */

export type BarMenuId =
  | "session"
  | "stats"
  | "agents"
  | "branches"
  | "debug"
  | "project";

export type BarMenuMode = "anchored" | "sheet";

export interface BarMenuAnchor {
  left: number;
  bottom: number;
}

export interface BarMenuSpec {
  id: BarMenuId;
  mode: BarMenuMode;
  /** The widest an anchored menu may be; the bar and the window clamp it further. */
  width?: number;
  /** Where an anchored menu hangs from: its trigger's own box. */
  anchor?: BarMenuAnchor | null;
  /** The element that opened it, so closing can give the focus back. */
  trigger?: HTMLElement | null;
}

export interface BarRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

export interface BarMenuBox {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  /** A sheet's corners sit flush with the bar; an anchored one's are round. */
  mode: BarMenuMode;
}

/** A menu that belongs to its button: `width` is its own, the window clamps it. */
export function anchoredSpec(
  id: BarMenuId,
  width: number,
  trigger: HTMLElement | null,
): BarMenuSpec {
  const rect = trigger?.getBoundingClientRect();
  return {
    id,
    mode: "anchored",
    width,
    anchor: rect ? { left: rect.left, bottom: rect.bottom } : null,
    trigger,
  };
}

/** A menu that needs the bar's width: the toolbar's own tables. */
export function sheetSpec(id: BarMenuId, trigger: HTMLElement | null = null): BarMenuSpec {
  return { id, mode: "sheet", trigger };
}

/** The same menu, reopened for a trigger that moved (a resize, another row). */
export function isSameMenu(spec: BarMenuSpec | null, id: BarMenuId): boolean {
  return spec?.id === id;
}

/**
 * Where a menu's panel goes. Both kinds hang from the bar's own lower edge, so a
 * panel never floats with a gap above it: a sheet covers the bar's width, an
 * anchored one keeps its own width and its button's left, clamped by `gutter`.
 * `maxHeight` keeps it clear of the window's bottom edge — the panel scrolls.
 */
export function barMenuBox(
  spec: BarMenuSpec,
  bar: BarRect | null,
  windowSize: { width: number; height: number },
  gutter = 8,
): BarMenuBox {
  if (spec.mode === "sheet" && bar) {
    return {
      left: bar.left,
      top: bar.bottom,
      width: bar.width,
      maxHeight: Math.max(120, windowSize.height - bar.bottom - gutter),
      mode: "sheet",
    };
  }
  const width = Math.min(spec.width ?? 420, Math.max(0, windowSize.width - gutter * 2));
  const left = Math.max(
    gutter,
    Math.min(spec.anchor?.left ?? gutter, windowSize.width - width - gutter),
  );
  // Attached to the bar: the panel's top edge is the bar's own bottom edge. Only a
  // menu opened away from the bar (no bar on screen) sits below its button.
  const top = bar ? bar.bottom : (spec.anchor?.bottom ?? 0) + 6;
  return {
    left,
    top,
    width,
    maxHeight: Math.max(120, windowSize.height - top - gutter),
    mode: "anchored",
  };
}

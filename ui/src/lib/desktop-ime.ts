import { desktopBridge, desktopInvoke, desktopPlatform } from "@/lib/desktop";

/**
 * The caret's rectangle in viewport coordinates for an input or textarea,
 * measured with a hidden mirror element that copies the field's text styles.
 * WebKitGTK's own IME cursor rectangle is computed in document coordinates and
 * drifts after scrolling (Tauri issue #11412), so the desktop shell sends this
 * viewport rectangle to `notify_cursor_area` on focus, typing, composition and
 * scroll.
 */
export function caretViewportRect(field: HTMLInputElement | HTMLTextAreaElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const box = field.getBoundingClientRect();
  if (field instanceof HTMLInputElement) {
    return { left: box.left, top: box.top, width: 1, height: Math.max(1, box.height) };
  }
  const style = window.getComputedStyle(field);
  const mirror = document.createElement("div");
  const copy = [
    "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight",
    "textTransform", "textIndent", "whiteSpace", "wordBreak", "overflowWrap", "wordWrap",
    "tabSize",
  ] as const;
  mirror.style.position = "fixed";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflow = "hidden";
  for (const key of copy) mirror.style[key] = style[key];
  mirror.style.width = `${field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`;
  const text = field.value.slice(0, field.selectionStart ?? field.value.length);
  mirror.textContent = text;
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const markerRect = marker.getBoundingClientRect();
  const mirrorRect = mirror.getBoundingClientRect();
  document.body.removeChild(mirror);
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 16;
  const left = box.left + parseFloat(style.paddingLeft) + (markerRect.left - mirrorRect.left) - field.scrollLeft;
  const top = box.top + parseFloat(style.paddingTop) + (markerRect.top - mirrorRect.top) - field.scrollTop;
  return { left, top, width: 1, height: lineHeight };
}

function focusedEditable(): HTMLInputElement | HTMLTextAreaElement | null {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement) return active;
  if (active instanceof HTMLInputElement && !["button", "submit", "checkbox", "radio", "file", "range", "color"].includes(active.type)) return active;
  return null;
}

/** Keep WebKitGTK's IME candidate window on the caret on Linux desktops. */
export function installDesktopImeCursor(): () => void {
  if (typeof window === "undefined" || desktopPlatform() !== "linux") return () => {};
  // Chromium/Electron places the IME candidate window itself; only WebKitGTK needs this hint.
  if (desktopBridge()?.shell !== "tauri") return () => {};
  if (typeof window.__TAURI__?.core?.invoke !== "function") return () => {};
  let frame: number | null = null;
  const report = () => {
    frame = null;
    const field = focusedEditable();
    if (!field) return;
    const rect = caretViewportRect(field);
    const x = Math.max(0, Math.round(rect.left));
    const y = Math.max(0, Math.round(rect.top));
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const pending = desktopInvoke("ime_cursor_area", { x, y, width, height });
    if (pending) void pending.catch(() => {});
  };
  const schedule = () => {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(report);
  };
  const events: Array<[string, EventTarget]> = [
    ["focusin", document], ["focusout", document], ["selectionchange", document],
    ["input", document], ["keyup", document], ["compositionstart", document],
    ["compositionupdate", document], ["compositionend", document],
    ["scroll", window], ["resize", window], ["scroll", document],
  ];
  for (const [name, target] of events) target.addEventListener(name, schedule, true);
  return () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    for (const [name, target] of events) target.removeEventListener(name, schedule, true);
  };
}

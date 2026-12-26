"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useBackToClose } from "@/hooks/useBackToClose";
import { barMenuBox, isSameMenu, type BarMenuId, type BarMenuSpec } from "@/lib/bar-menu";

export interface BarMenuState {
  /** The one menu on screen, or null. */
  spec: BarMenuSpec | null;
  /** Open this menu, replacing whatever was open. */
  open: (spec: BarMenuSpec) => void;
  /** A press on a bar button: open it, or close it when it is the one showing. */
  toggle: (spec: BarMenuSpec) => void;
  close: () => void;
  /** Close only that menu, leaving another that took its place alone. */
  closeIf: (id: BarMenuId) => void;
  /** Close whatever is open except that one (a session switch keeps Debug). */
  closeExcept: (id: BarMenuId) => void;
  isOpen: (id: BarMenuId) => boolean;
}

const BarMenuContext = createContext<BarMenuState | null>(null);

/**
 * The bar's menus, in one stack: at most one is open, and every way of closing
 * one — its own button again, another bar button, Esc, a press outside — runs
 * through here, so the bar cannot end up with two panels over each other.
 *
 * The shell reads the stack from context; the bar's own buttons own it, so a
 * press can replace whatever was showing.
 */
export function useBarMenuStore(): BarMenuState {
  const [spec, setSpec] = useState<BarMenuSpec | null>(null);

  const open = useCallback((next: BarMenuSpec) => setSpec(next), []);
  const close = useCallback(() => setSpec(null), []);
  const toggle = useCallback((next: BarMenuSpec) => {
    setSpec((current) => (isSameMenu(current, next.id) ? null : next));
  }, []);
  const isOpen = useCallback((id: BarMenuId) => spec?.id === id, [spec]);
  const closeIf = useCallback((id: BarMenuId) => {
    setSpec((current) => (current && current.id === id ? null : current));
  }, []);
  const closeExcept = useCallback((keep: BarMenuId) => {
    setSpec((current) => (current && current.id !== keep ? null : current));
  }, []);

  return useMemo<BarMenuState>(
    () => ({ spec, open, toggle, close, closeIf, closeExcept, isOpen }),
    [close, closeExcept, closeIf, isOpen, open, spec, toggle],
  );
}

/**
 * The provider carries the stack down to the bar's children. The bar itself owns
 * it (`value`, so its own buttons can toggle); a piece mounted on its own — a
 * story, a test — gets one of its own, which keeps the components readable in
 * isolation.
 */
export function BarMenuProvider({
  value,
  children,
}: {
  value?: BarMenuState;
  children: ReactNode;
}) {
  const own = useBarMenuStore();
  return <BarMenuContext.Provider value={value ?? own}>{children}</BarMenuContext.Provider>;
}

/** Outside the bar — a component rendered on its own — the menus are inert. */
const NO_BAR_MENU: BarMenuState = {
  spec: null,
  open: () => {},
  toggle: () => {},
  close: () => {},
  closeIf: () => {},
  closeExcept: () => {},
  isOpen: () => false,
};

export function useBarMenu(): BarMenuState {
  return useContext(BarMenuContext) ?? NO_BAR_MENU;
}

/** The bar's own box, for a sheet: it spans the bar, not the window. */
function readBarRect(): { left: number; top: number; bottom: number; width: number } | null {
  const bar = document.querySelector<HTMLElement>("[data-top-bar]");
  if (!bar) return null;
  const rect = bar.getBoundingClientRect();
  return { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width };
}

interface ShellProps {
  /** The menu this shell renders; it draws nothing while another is showing. */
  id: BarMenuId;
  title: string;
  children: ReactNode;
  /**
   * A panel that draws its own header (Debug, with its session picker) keeps it;
   * the frame, the dismissal and the stacking still come from here.
   */
  header?: boolean;
}

/**
 * One bar menu's frame: the same border, radius, shadow, close button, Esc and
 * outside press for every menu in the bar, wherever its content lives.
 */
export function BarMenu({ id, title, children, header = true }: ShellProps) {
  const { t } = useI18n();
  const menu = useBarMenu();
  const spec = menu.spec;
  const active = spec?.id === id;
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; maxHeight: number; mode: string } | null>(null);

  useLayoutEffect(() => {
    if (!active || !spec) return;
    const update = () => setBox(barMenuBox(spec, readBarRect(), {
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    update();
    window.addEventListener("resize", update);
    // The bar itself can change width under a menu (a dock or the sidebar
    // opening); the panel follows it instead of closing.
    const bar = document.querySelector<HTMLElement>("[data-top-bar]");
    const observer = bar ? new ResizeObserver(update) : null;
    if (bar && observer) observer.observe(bar);
    return () => {
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [active, spec]);

  // One way out for every menu: Esc, a press outside it, or its own button.
  useEffect(() => {
    if (!active) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      // The trigger's own press toggles: the stack sees it as the same menu.
      if ((event.target as HTMLElement | null)?.closest?.("[data-bar-menu-trigger]")) return;
      menu.close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      menu.close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, menu]);

  // Closing gives the focus back to the button that opened it, as a menu should.
  const openedTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (active) openedTrigger.current = spec?.trigger ?? null;
    else if (openedTrigger.current) {
      openedTrigger.current.focus?.({ preventScroll: true });
      openedTrigger.current = null;
    }
  }, [active, spec?.trigger]);

  useBackToClose(active, menu.close);

  if (!active || !box) return null;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={title}
      className={`bar-menu is-${box.mode}`}
      data-bar-menu={id}
      style={{
        position: "fixed",
        top: box.top,
        left: box.left,
        width: box.width,
        maxHeight: box.maxHeight,
      }}
    >
      {header && (
        <header className="bar-menu-header">
          <h4 className="bar-menu-title">{title}</h4>
          <button
            type="button"
            className="bar-menu-close"
            onClick={menu.close}
            aria-label={t("i18n.close")}
            title={t("i18n.close")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </header>
      )}
      <div className="bar-menu-body">{children}</div>
    </div>,
    document.body,
  );
}

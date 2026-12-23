"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { PreviewTab, PreviewTabKind } from "@/lib/preview-workspace";

/** The kinds the `+` offers today; HTTP and report join it with their bodies. */
export type NewPreviewKind = "web" | "sqlite" | "dataset" | "log";

interface Props {
  tabs: PreviewTab[];
  activeTabId: string | null;
  canAdd: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: (kind: NewPreviewKind) => void;
}

/** One glyph per kind, so a mixed strip says what each tab is at a glance. */
export function PreviewKindIcon({ kind, size = 13 }: { kind: PreviewTabKind; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  switch (kind) {
    case "web":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18" />
          <path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18" />
        </svg>
      );
    case "http":
      return (
        <svg {...common}>
          <path d="M4 17h12l-3-3" />
          <path d="M20 7H8l3 3" />
        </svg>
      );
    case "sqlite":
      return (
        <svg {...common}>
          <ellipse cx="12" cy="6" rx="8" ry="3" />
          <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6" />
          <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </svg>
      );
    case "report":
      return (
        <svg {...common}>
          <path d="M9 3h6l4 4v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
          <path d="M9 13h6" />
          <path d="M9 17h6" />
        </svg>
      );
    case "dataset":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18" />
          <path d="M3 15h18" />
          <path d="M9 4v16" />
        </svg>
      );
    case "log":
      return (
        <svg {...common}>
          <path d="M4 6h16" />
          <path d="M4 12h16" />
          <path d="M4 18h10" />
          <path d="M17 16l2 2-2 2" />
        </svg>
      );
  }
}

function CloseGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <line x1="2" y1="2" x2="8" y2="8" />
      <line x1="8" y1="2" x2="2" y2="8" />
    </svg>
  );
}

/**
 * The tabs open in one project's preview, and the button that adds another.
 *
 * A strip, not the window's main tabs: every tab here is something being
 * looked at, and it stays mounted when another tab is showing so a dev server's
 * page keeps its state across switches.
 */
export function PreviewTabStrip({ tabs, activeTabId, canAdd, onSelect, onClose, onNew }: Props) {
  const { t } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    // The menu is fixed to where the button was; if that moves, close it.
    const dismiss = () => setMenuOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", dismiss);
    listRef.current?.addEventListener("scroll", dismiss, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", dismiss);
      listRef.current?.removeEventListener("scroll", dismiss);
    };
  }, [menuOpen]);

  // The `+` follows the tabs, so the menu opens under the button, pulled back
  // inside the window on whichever side would otherwise overflow.
  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPos(null);
      return;
    }
    const wrap = wrapRef.current;
    const menu = menuRef.current;
    if (!wrap || !menu) return;
    const rect = wrap.getBoundingClientRect();
    const width = menu.offsetWidth;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    setMenuPos({ top: rect.bottom - 2, left });
  }, [menuOpen]);

  // A newly added tab with no name yet still says what it will be.
  const label = (tab: PreviewTab) =>
    tab.title || t(
      tab.kind === "sqlite"
        ? "preview.sqlite.untitled"
        : tab.kind === "dataset"
          ? "preview.dataset.untitled"
          : tab.kind === "log"
            ? "preview.log.untitled"
            : "preview.tabUntitled",
    );

  return (
    <div className="preview-tabs">
      <div className="preview-tabs-list" role="tablist" aria-label={t("preview.tabs")} ref={listRef}>
        {tabs.map((tab) => {
          const selected = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={selected}
              aria-label={label(tab)}
              title={label(tab)}
              tabIndex={selected || (!activeTabId && tabs[0].id === tab.id) ? 0 : -1}
              className="preview-tab"
              onClick={() => onSelect(tab.id)}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose(tab.id);
              }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(tab.id);
                  return;
                }
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const index = tabs.findIndex((entry) => entry.id === tab.id);
                const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                  : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                onSelect(tabs[next].id);
                (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
              }}
            >
              <span className="preview-tab-icon"><PreviewKindIcon kind={tab.kind} /></span>
              <span className="preview-tab-title">{label(tab)}</span>
              <button
                type="button"
                className="preview-tab-close"
                aria-label={`${t("i18n.close")} ${label(tab)}`}
                title={t("i18n.close")}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(tab.id);
                }}
              >
                <CloseGlyph />
              </button>
            </div>
          );
        })}
      </div>
      <div className="preview-new-tab-wrap" ref={wrapRef}>
        <button
          type="button"
          className="preview-new-tab"
          onClick={() => setMenuOpen((value) => !value)}
          disabled={!canAdd}
          aria-label={t("preview.newTab")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={t("preview.newTab")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14" />
            <path d="M5 12h14" />
          </svg>
        </button>
        {menuOpen && (
          <div
            ref={menuRef}
            className="preview-new-menu"
            role="menu"
            aria-label={t("preview.newTab")}
            style={{
              top: menuPos?.top ?? 0,
              left: menuPos?.left ?? 0,
              visibility: menuPos ? undefined : "hidden",
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="preview-new-menu-item"
              autoFocus
              onClick={() => { setMenuOpen(false); onNew("web"); }}
            >
              <PreviewKindIcon kind="web" />
              {t("preview.newWebTab")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="preview-new-menu-item"
              onClick={() => { setMenuOpen(false); onNew("sqlite"); }}
            >
              <PreviewKindIcon kind="sqlite" />
              {t("preview.newSqliteTab")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="preview-new-menu-item"
              onClick={() => { setMenuOpen(false); onNew("dataset"); }}
            >
              <PreviewKindIcon kind="dataset" />
              {t("preview.newDatasetTab")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="preview-new-menu-item"
              onClick={() => { setMenuOpen(false); onNew("log"); }}
            >
              <PreviewKindIcon kind="log" />
              {t("preview.newLogTab")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

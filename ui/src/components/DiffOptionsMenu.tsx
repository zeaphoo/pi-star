"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { setDiffOptions, useDiffOptions, type DiffOptions } from "@/lib/diff-options";

/**
 * The Diff Options button and its anchored panel, as GitHub Desktop's Diff
 * Options: hide whitespace changes, and choose Unified or Split. The choice is
 * manual and shared by the file viewer and the Git panel.
 */
export function DiffOptionsMenu({ className = "file-viewer-icon-button" }: { className?: string }) {
  const { t } = useI18n();
  const { display, hideWhitespace } = useDiffOptions();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      const width = 248;
      setPosition({
        top: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 260)),
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      });
    }
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      if (buttonRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const closeOnScroll = () => setOpen(false);
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("resize", closeOnScroll);
    document.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
      window.removeEventListener("resize", closeOnScroll);
      document.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [open]);

  const update = (next: Partial<Pick<DiffOptions, "display" | "hideWhitespace">>) => {
    setDiffOptions({ display, hideWhitespace, ...next });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        onClick={openMenu}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("diff.options")}
        aria-label={t("diff.options")}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
          <circle cx="16" cy="6" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="18" cy="18" r="2" />
        </svg>
      </button>
      {open && position && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t("diff.options")}
          className="diff-options-panel"
          style={{ position: "fixed", top: position.top, left: position.left }}
        >
          <h4 className="diff-options-title">{t("diff.options")}</h4>
          <p className="diff-options-heading">{t("diff.whitespace")}</p>
          <label className="diff-options-check">
            <input
              type="checkbox"
              checked={hideWhitespace}
              onChange={(event) => update({ hideWhitespace: event.target.checked })}
            />
            <span>{t("diff.hideWhitespace")}</span>
          </label>
          <p className="diff-options-note">{t("diff.hideWhitespaceNote")}</p>
          <p className="diff-options-heading">{t("diff.display")}</p>
          <label className="diff-options-radio">
            <input
              type="radio"
              name="diff-display"
              checked={display === "unified"}
              onChange={() => update({ display: "unified" })}
            />
            <span>{t("diff.unified")}</span>
          </label>
          <label className="diff-options-radio">
            <input
              type="radio"
              name="diff-display"
              checked={display === "split"}
              onChange={() => update({ display: "split" })}
            />
            <span>{t("diff.split")}</span>
          </label>
        </div>,
        document.body,
      )}
    </>
  );
}

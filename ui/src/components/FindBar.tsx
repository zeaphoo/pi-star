"use client";

import { useEffect, useRef, useState } from "react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * A small in-view find bar for read-only or plain-text views. CodeMirror opens
 * its own search panel (the `pi-star:find-in-view` event) and never needs this.
 */
export function FindBar({ open, onClose }: Props) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<Element | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setQuery("");
    openerRef.current = document.activeElement;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => {
      cancelAnimationFrame(frame);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useBackToClose(open, onClose);

  if (!open) return null;

  const find = (direction: 1 | -1 = 1) => {
    const value = query.trim();
    if (!value) return;
    const host = window as unknown as { find?: (text: string, caseSensitive?: boolean, backwards?: boolean, wrapAround?: boolean) => boolean };
    try {
      host.find?.(value, false, direction === -1, true);
    } catch {
      // A WebView without window.find simply does nothing.
    }
  };

  return (
    <div
      className="shortcut-overlay"
      role="dialog"
      aria-modal="false"
      aria-label={t("shortcut.cmd.findInView")}
      data-find-bar
      style={{ position: "fixed", top: 48, right: 16, zIndex: 1200, width: 280, padding: 8 }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter") {
          event.preventDefault();
          find(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <div style={{ display: "flex", gap: 6 }}>
        <input
          ref={inputRef}
          type="text"
          className="shortcut-overlay-input"
          value={query}
          placeholder={t("shortcut.cmd.findInView")}
          aria-label={t("shortcut.cmd.findInView")}
          onChange={(event) => {
            setQuery(event.target.value);
            find(1);
          }}
        />
        <button type="button" className="shortcut-close-button" onClick={onClose}>
          {t("shortcuts.close")}
        </button>
      </div>
    </div>
  );
}

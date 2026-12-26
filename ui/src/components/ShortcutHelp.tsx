"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { useShortcuts } from "@/hooks/shortcuts-context";
import { chordMatchesEvent } from "@/lib/shortcuts";
import { filterShortcutCommands, groupByCategory, type SearchableCommand } from "@/lib/shortcuts/search";

interface Props {
  open: boolean;
  onClose: () => void;
}

/** Read-only shortcut help: browse by category, search, or press a chord to find it. */
export function ShortcutHelp({ open, onClose }: Props) {
  const { t } = useI18n();
  const api = useShortcuts();
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<Element | null>(null);
  const [query, setQuery] = useState("");
  const [listening, setListening] = useState(false);
  const [capturedId, setCapturedId] = useState<string | null>(null);

  const allCommands = useMemo<SearchableCommand[]>(() => (
    api.commands.map((view) => ({
      command: view.command,
      label: t(view.command.labelKey),
      chords: view.chords,
      keycaps: view.keycaps,
      locked: view.locked,
      available: true,
    }))
  ), [api, api.commands, t]);
  const visibleCommands = useMemo(
    () => (api.preset === "web" ? allCommands.filter((item) => item.chords.length > 0) : allCommands),
    [allCommands, api.preset],
  );
  const hiddenDesktopCount = api.preset === "web"
    ? allCommands.filter((item) => item.chords.length === 0).length
    : 0;

  const items = useMemo(() => filterShortcutCommands(visibleCommands, query), [visibleCommands, query]);
  const groups = useMemo(() => groupByCategory(items), [items]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setListening(false);
    setCapturedId(null);
    openerRef.current = document.activeElement;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open || !capturedId) return;
    const node = document.querySelector<HTMLElement>(`[data-help-command-id="${capturedId}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [open, capturedId]);

  useBackToClose(open, () => {
    if (listening) {
      setListening(false);
      return;
    }
    onClose();
  });

  if (!open || typeof document === "undefined") return null;

  const capture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (listening) {
        setListening(false);
        return;
      }
      onClose();
      return;
    }
    if (event.key === "Tab") return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.key === "Shift") {
      if (event.key === "Control" || event.key === "Meta" || event.key === "Alt" || event.key === "Shift") return;
    }
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    const functionKey = /^F([1-9]|1[0-2])$/.test(event.key);
    const shouldCapture = listening || (query.trim() === "" && (modified || functionKey));
    if (!shouldCapture) return;
    const match = api.bindings.find((binding) => (
      !binding.hidden && chordMatchesEvent(binding.chord, event.nativeEvent, api.platform)
    ));
    event.preventDefault();
    event.stopPropagation();
    if (match) {
      setCapturedId(match.command.id);
      setListening(false);
    } else {
      setCapturedId(null);
    }
  };

  return createPortal(
    <div
      className="shortcut-overlay-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="shortcut-overlay shortcut-help"
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcuts.helpTitle")}
        onKeyDown={capture}
      >
        <div className="shortcut-overlay-glyph" aria-hidden="true">?</div>
        <div className="shortcut-help-header">
          <h2 className="shortcut-help-title">{t("shortcuts.helpTitle")}</h2>
          <div className="shortcut-overlay-search">
            <input
              ref={inputRef}
              type="text"
              className="shortcut-overlay-input"
              value={query}
              placeholder={t("shortcuts.searchPlaceholder")}
              aria-label={t("shortcuts.searchPlaceholder")}
              onChange={(event) => {
                setQuery(event.target.value);
                setCapturedId(null);
              }}
            />
          </div>
          <button
            type="button"
            className={`shortcut-listen-button${listening ? " is-listening" : ""}`}
            onClick={() => {
              setListening((value) => !value);
              setCapturedId(null);
              inputRef.current?.focus();
            }}
          >
            {listening ? t("shortcuts.listening") : t("shortcuts.pressKeys")}
          </button>
        </div>
        <div className="shortcut-help-list">
          {groups.length === 0 ? (
            <div className="shortcut-overlay-empty">{t("shortcuts.noResults")}</div>
          ) : groups.map((group) => (
            <section key={group.category} className="shortcut-help-group">
              <h3 className="shortcut-help-category">{t(`shortcuts.category.${group.category}`)}</h3>
              {group.items.map((item) => {
                const captured = item.command.id === capturedId;
                return (
                  <div
                    key={item.command.id}
                    data-help-command-id={item.command.id}
                    className={`shortcut-help-row${captured ? " is-captured" : ""}`}
                  >
                    <span className="shortcut-help-label">{item.label}</span>
                    <span className="shortcut-help-meta">
                      {item.locked && <span className="shortcut-help-lock">{t("shortcuts.locked")}</span>}
                      {item.keycaps.length > 0 ? (
                        <span className="shortcut-help-keys">
                          {item.keycaps.map((keycap) => <kbd key={keycap} className="shortcut-keycap">{keycap}</kbd>)}
                        </span>
                      ) : (
                        <span className="shortcut-help-unbound">{t("shortcuts.unbound")}</span>
                      )}
                    </span>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
        <div className="shortcut-help-footer">
          <span>{t("shortcuts.helpHint")}</span>
          {api.preset === "web" && (
            <span>
              {t("shortcuts.webNote")}
              {hiddenDesktopCount > 0 ? ` ${t("shortcuts.webHidden", { count: hiddenDesktopCount })}` : ""}
            </span>
          )}
          <button type="button" className="shortcut-close-button" onClick={onClose}>
            {t("shortcuts.close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { useShortcuts } from "@/hooks/shortcuts-context";
import { filterShortcutCommands, type SearchableCommand } from "@/lib/shortcuts/search";

interface Props {
  open: boolean;
  onClose: () => void;
}

/** Command palette: search every registered command, see its keycap, run it. */
export function CommandPalette({ open, onClose }: Props) {
  const { t } = useI18n();
  const api = useShortcuts();
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<Element | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const searchable = useMemo<SearchableCommand[]>(() => (
    api.commands.map((view) => ({
      command: view.command,
      label: t(view.command.labelKey),
      chords: view.chords,
      keycaps: view.keycaps,
      locked: view.locked,
      available: view.command.local === true || api.hasHandler(view.command.id),
    }))
  ), [api, api.commands, t]);

  const items = useMemo(() => filterShortcutCommands(searchable, query), [searchable, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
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

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(Math.max(0, items.length - 1));
  }, [items.length, activeIndex]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  useBackToClose(open, onClose);

  if (!open || typeof document === "undefined") return null;

  const runnable = (item: SearchableCommand) => (
    !item.command.local && api.hasHandler(item.command.id) && api.isEnabled(item.command.id)
  );

  const execute = (item: SearchableCommand | undefined) => {
    if (!item || !runnable(item)) return;
    if (api.run(item.command.id)) onClose();
  };

  return createPortal(
    <div
      className="shortcut-overlay-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="shortcut-overlay shortcut-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcut.cmd.commandPalette")}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            if (items.length > 0) setActiveIndex((index) => (index + 1) % items.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (items.length > 0) setActiveIndex((index) => (index - 1 + items.length) % items.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            execute(items[activeIndex]);
          }
        }}
      >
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
              setActiveIndex(0);
            }}
          />
        </div>
        <div ref={listRef} className="shortcut-palette-list" role="listbox" aria-label={t("shortcut.cmd.commandPalette")}>
          {items.length === 0 ? (
            <div className="shortcut-overlay-empty">{t("shortcuts.noResults")}</div>
          ) : items.map((item, index) => {
            const active = index === activeIndex;
            const enabled = runnable(item);
            return (
              <button
                key={item.command.id}
                type="button"
                role="option"
                aria-selected={active}
                data-palette-index={index}
                data-command-id={item.command.id}
                className={`shortcut-palette-item${active ? " is-active" : ""}${enabled ? "" : " is-disabled"}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => execute(item)}
                onMouseDown={(event) => event.preventDefault()}
              >
                <span className="shortcut-palette-label">{item.label}</span>
                <span className="shortcut-palette-category">{t(`shortcuts.category.${item.command.category}`)}</span>
                {item.keycaps.length > 0 && (
                  <kbd className="shortcut-keycap">{item.keycaps.join(" / ")}</kbd>
                )}
                {!enabled && (
                  <span className="shortcut-palette-note">{t("shortcuts.unavailable")}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

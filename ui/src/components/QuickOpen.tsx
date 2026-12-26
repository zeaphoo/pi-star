"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";

interface Props {
  open: boolean;
  onClose: () => void;
  sessions: readonly SessionInfo[];
  cwd: string | null;
  /** Code/Diff/Terminal/Preview sort files first; Chat sorts sessions first. */
  preferFiles: boolean;
  onSelectSession: (session: SessionInfo) => void;
  onSelectFile: (relativePath: string) => void;
}

type QuickItem =
  | { kind: "session"; key: string; label: string; detail: string; session: SessionInfo }
  | { kind: "file"; key: string; label: string; detail: string; path: string };

function sessionLabel(session: SessionInfo): string {
  return session.name || session.firstMessage || session.id;
}

function fuzzyMatch(haystack: string, needle: string): boolean {
  const value = haystack.toLowerCase();
  const query = needle.trim().toLowerCase();
  if (!query) return true;
  if (value.includes(query)) return true;
  // Subsequence match: `cw` finds `components/Widget.tsx`.
  let index = 0;
  for (const char of value) {
    if (char === query[index]) index += 1;
    if (index === query.length) return true;
  }
  return false;
}

/** Quick open: sessions and project files from one search box. */
export function QuickOpen({
  open,
  onClose,
  sessions,
  cwd,
  preferFiles,
  onSelectSession,
  onSelectFile,
}: Props) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<Element | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);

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
    if (!open || !cwd) {
      setFiles([]);
      return;
    }
    let cancelled = false;
    setLoadingFiles(true);
    fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { files?: unknown } | null) => {
        if (cancelled) return;
        const list = Array.isArray(data?.files)
          ? data.files.filter((entry): entry is string => typeof entry === "string")
          : [];
        setFiles(list);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, cwd]);

  const items = useMemo<QuickItem[]>(() => {
    const sessionItems: QuickItem[] = sessions
      .filter((session) => session.relation?.kind !== "subagent")
      .filter((session) => fuzzyMatch(`${sessionLabel(session)} ${session.cwd ?? ""}`, query))
      .slice(0, query.trim() ? 30 : 50)
      .map((session) => ({
        kind: "session",
        key: `session:${session.id}`,
        label: sessionLabel(session),
        detail: session.cwd || "",
        session,
      }));
    const fileItems: QuickItem[] = files
      .filter((path) => fuzzyMatch(path, query))
      .slice(0, query.trim() ? 60 : 40)
      .map((path) => ({
        kind: "file",
        key: `file:${path}`,
        label: path.slice(path.lastIndexOf("/") + 1) || path,
        detail: path,
        path,
      }));
    return preferFiles ? [...fileItems, ...sessionItems] : [...sessionItems, ...fileItems];
  }, [files, preferFiles, query, sessions]);

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(Math.max(0, items.length - 1));
  }, [items.length, activeIndex]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-quick-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  useBackToClose(open, onClose);

  if (!open || typeof document === "undefined") return null;

  const choose = (item: QuickItem | undefined) => {
    if (!item) return;
    if (item.kind === "session") onSelectSession(item.session);
    else onSelectFile(item.path);
    onClose();
  };

  return createPortal(
    <div
      className="shortcut-overlay-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="shortcut-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcut.cmd.quickOpen")}
        data-quick-open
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
            choose(items[activeIndex]);
          }
        }}
      >
        <div className="shortcut-overlay-search">
          <input
            ref={inputRef}
            type="text"
            className="shortcut-overlay-input"
            value={query}
            placeholder={t("shortcut.cmd.quickOpen")}
            aria-label={t("shortcut.cmd.quickOpen")}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
        </div>
        <div ref={listRef} className="shortcut-palette-list" role="listbox" aria-label={t("shortcut.cmd.quickOpen")}>
          {items.length === 0 ? (
            <div className="shortcut-overlay-empty">
              {loadingFiles && files.length === 0 ? t("i18n.loading") : t("shortcuts.noResults")}
            </div>
          ) : items.map((item, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={active}
                data-quick-index={index}
                data-quick-kind={item.kind}
                className={`shortcut-palette-item${active ? " is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(item)}
                onMouseDown={(event) => event.preventDefault()}
              >
                <span className="shortcut-palette-label">{item.label}</span>
                <span className="shortcut-palette-category">{item.detail}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

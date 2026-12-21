"use client";

import { useI18n } from "@/hooks/useI18n";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type { MainView } from "@/lib/code-workspace";
import { useShortcuts, shortcutTitle } from "@/hooks/shortcuts-context";
import { ShortcutBadge } from "./ShortcutHint";
import type { CommandId } from "@/lib/shortcuts";
import { TOOLBAR_ICON_SIZE } from "@/lib/toolbar-layout";

interface Props {
  value: MainView;
  onChange: (view: MainView) => void;
  /** Icon-only presentation for a toolbar that has no room for the labels. */
  compact?: boolean;
  /** A phone keeps its toolbar's icons at the larger touch size. */
  iconSize?: number;
}

function ChatIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function CodeIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8 6-6 6 6 6" />
      <path d="m16 6 6 6-6 6" />
    </svg>
  );
}

/** Lucide's file-diff: a file with a plus and a minus, not a Git branch:
 *  the tab will hold diffs from more than Git (revisions, comparisons). */
function DiffIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M9 10h6" />
      <path d="M12 13V7" />
      <path d="M9 17h6" />
    </svg>
  );
}

function TerminalIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <polyline points="7 9 10 12 7 15" />
      <line x1="13" y1="15" x2="17" y2="15" />
    </svg>
  );
}

/** The trace view's switch icon: three log entries on a spine, the shape of
 *  the lane rail it opens next to. */
function TraceIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="12" r="2" />
      <circle cx="6" cy="19" r="2" />
      <path d="M11 5h3.5A3.5 3.5 0 0 1 18 8.5v0" />
      <path d="M11 12h7" />
      <path d="M11 19h3.5A3.5 3.5 0 0 0 18 15.5v0" />
    </svg>
  );
}

/** The preview's app-window icon: a frame with a title bar, the shape of the
 *  page it embeds. */
function PreviewIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <circle cx="6.5" cy="6.5" r="0.5" />
      <circle cx="9" cy="6.5" r="0.5" />
    </svg>
  );
}

const VIEW_COMMAND_IDS: Record<MainView, CommandId> = {
  chat: "view.chat",
  trace: "view.trace",
  code: "view.code",
  git: "view.git",
  terminal: "view.terminal",
  preview: "view.preview",
};

/** The chat/code switch that sits in the centre of the chat toolbar. */
export function MainViewTabs({ value, onChange, compact = false, iconSize = TOOLBAR_ICON_SIZE }: Props) {
  const { t } = useI18n();
  const shortcuts = useShortcuts();
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabs: Array<{ id: MainView; label: string; icon: ReactNode }> = [
    { id: "chat", label: t("mainView.chat"), icon: <ChatIcon size={iconSize} /> },
    // The trace is bound to the session, so it sits next to the conversation it
    // inspects rather than with the project-scoped panes on the right.
    { id: "trace", label: t("mainView.trace"), icon: <TraceIcon size={iconSize} /> },
    { id: "code", label: t("mainView.code"), icon: <CodeIcon size={iconSize} /> },
    { id: "git", label: t("mainView.diff"), icon: <DiffIcon size={iconSize} /> },
    { id: "terminal", label: t("mainView.terminal"), icon: <TerminalIcon size={iconSize} /> },
    { id: "preview", label: t("mainView.preview"), icon: <PreviewIcon size={iconSize} /> },
  ];

  const move = (index: number) => {
    const next = tabs[index];
    if (!next) return;
    onChange(next.id);
    buttonRefs.current[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    move(next);
  };

  return (
    <div role="tablist" aria-label={t("mainView.label")} className="main-view-tabs">
      {tabs.map((tab, index) => {
        const selected = tab.id === value;
        const commandId = VIEW_COMMAND_IDS[tab.id];
        const keycap = shortcuts.keycap(commandId);
        return (
          <button
            key={tab.id}
            ref={(node) => { buttonRefs.current[index] = node; }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            aria-keyshortcuts={shortcuts.ariaKeyShortcuts(commandId) || undefined}
            title={shortcutTitle(tab.label, keycap)}
            aria-label={compact ? tab.label : undefined}
            data-compact={compact ? "true" : undefined}
            className="main-view-tab shortcut-badge-host"
            onClick={(event) => {
              if (event.detail > 0) shortcuts.showShortcutTip(commandId);
              onChange(tab.id);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {tab.icon}
            {!compact && <span>{tab.label}</span>}
            <ShortcutBadge commandId={commandId} />
          </button>
        );
      })}
    </div>

  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { shortError } from "@/lib/short-error";
import type { ToolEntry } from "@/lib/tool-presets";
import { SessionContextPanel } from "./SessionContextPanel";
import { BarMenu, useBarMenu } from "./BarMenu";
import { anchoredSpec } from "@/lib/bar-menu";

/**
 * The session itself, in the top bar: the bar reads `project › title ▾`, and
 * pressing it opens one panel that answers "which session is this and what is it
 * sending" — the name at the top, the system prompt and the tool definitions
 * below it. Everything that changes the name happens here, so the first press
 * writes nothing: the old "Generate title" button spent a model call and renamed
 * the session from a button that sat among the panels' toggles.
 *
 * The title's slot is a constant width (see `TITLE_SLOT_WIDTH`), so renaming
 * never reflows the bar and the label-collapse thresholds stay put; a long name
 * ends in an ellipsis with the whole of it in the tooltip and the panel's field.
 * The bar shows the title alone — a value with a caret, not an action — and a
 * tag when a narrow bar has given up the labels.
 */
const TITLE_SLOT_WIDTH = 140;
/** The width this menu asks the bar for; `barMenuBox()` clamps it to the window. */
const MENU_WIDTH = 720;

interface Props {
  sessionId: string | null;
  /** The title as the app shows it: the stored name, or one derived from the first message. */
  title: string;
  /** The stored name, `""` when the session has none (undo puts it back). */
  storedName: string;
  /** A saved session with at least one message: the model has something to read. */
  canGenerate: boolean;
  /** Why the session cannot be renamed or named now, when it cannot. */
  disabledReason: string | null;
  /** The system prompt and tools the agent is sent, as the chat last read them. */
  prompt: string | null;
  tools: ToolEntry[] | null;
  contextLoading: boolean;
  /** Ask the chat to read the prompt and tools again. */
  onLoadContext: () => void;
  mobile?: boolean;
  /** A name was written; the app re-reads the row and the window title. */
  onTitleChanged: (name: string) => void;
}

function PencilSparkleIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m15 4 5 5L7 22l-5-5Z" />
      <path d="m14 5 5 5" />
      <path d="M6 4V2M5 3H3M19 19v3M17.5 20.5h3" />
    </svg>
  );
}

function TagIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.6 3.4a2 2 0 0 0-1.4-.6H5a2 2 0 0 0-2 2v6.2a2 2 0 0 0 .6 1.4l7.8 7.8a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8Z" />
      <circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function SessionMenu({
  sessionId,
  title,
  storedName,
  canGenerate,
  disabledReason,
  prompt,
  tools,
  contextLoading,
  onLoadContext,
  mobile = false,
  onTitleChanged,
}: Props) {
  const { t } = useI18n();
  const menu = useBarMenu();
  const open = menu.isOpen("session");
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The stored name a generated title replaced, so it can be put back.
  const [undoName, setUndoName] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    menu.close();
    setSuggestion(null);
    setError(null);
  }, [menu]);

  const toggleMenu = useCallback((trigger: HTMLElement | null) => {
    if (menu.isOpen("session")) {
      close();
      return;
    }
    setDraft(title);
    setError(null);
    menu.toggle(anchoredSpec("session", MENU_WIDTH, trigger));
  }, [close, menu, title]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.select());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Another session is another title, and another session's undo.
  useEffect(() => {
    setUndoName(null);
    setSuggestion(null);
    setError(null);
    menu.close();
    // A session switch closes the menu; `menu` changes identity with the stack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const writeName = useCallback(async (name: string) => {
    if (!sessionId) return false;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      onTitleChanged(name);
      setDraft(name);
      return true;
    } catch (failure) {
      setError(shortError(failure instanceof Error ? failure.message : String(failure)));
      return false;
    } finally {
      setSaving(false);
    }
  }, [onTitleChanged, sessionId]);

  const saveRename = useCallback(async () => {
    const name = draft.trim();
    if (!name || name === title) return;
    if (await writeName(name)) {
      setUndoName(null);
      close();
    }
  }, [close, draft, title, writeName]);

  const suggest = useCallback(async () => {
    if (!sessionId || suggesting) return;
    setSuggesting(true);
    setSuggestion(null);
    setError(null);
    try {
      // `dry=1`: the model writes nothing, so the new title waits as a suggestion.
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name?dry=1`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!response.ok || !body.title) throw new Error(body.error || `HTTP ${response.status}`);
      setSuggestion(body.title.trim());
    } catch (failure) {
      setError(shortError(failure instanceof Error ? failure.message : String(failure)));
    } finally {
      setSuggesting(false);
    }
  }, [sessionId, suggesting]);

  const applySuggestion = useCallback(async () => {
    if (!suggestion) return;
    if (await writeName(suggestion)) {
      // pi refuses an empty name, so undo puts back the name that was stored, or
      // the title the app showed before (the one derived from the first message).
      setUndoName(storedName || title);
      setSuggestion(null);
    }
  }, [storedName, suggestion, title, writeName]);

  const undo = useCallback(async () => {
    if (undoName === null) return;
    if (await writeName(undoName)) setUndoName(null);
  }, [undoName, writeName]);

  const renameable = Boolean(sessionId) && !disabledReason;
  const generateBlocked = !canGenerate || Boolean(disabledReason) || suggesting;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="main-toolbar-action"
        onClick={(event) => toggleMenu(event.currentTarget)}
        disabled={!sessionId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("title.menu")}: ${title}`}
        title={disabledReason ?? title}
        data-bar-menu-trigger="session"
        data-session-menu-button="true"
        data-mobile-toolbar-action={mobile ? "name" : undefined}
        style={{
          position: "relative",
          display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
          width: mobile ? "var(--top-bar-height)" : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          color: open ? "var(--text)" : sessionId ? "var(--text-muted)" : "var(--text-dim)",
          cursor: sessionId ? "pointer" : "not-allowed",
          opacity: sessionId ? 1 : 0.45,
          flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => {
          if (!sessionId) return;
          event.currentTarget.style.color = "var(--text)";
          event.currentTarget.style.background = open ? "var(--bg-selected)" : "var(--bg-hover)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.color = open ? "var(--text)" : sessionId ? "var(--text-muted)" : "var(--text-dim)";
          event.currentTarget.style.background = open ? "var(--bg-selected)" : "none";
        }}
      >
        {/* The bar's own icon for this entry, for when the labels are gone: a tag,
            because what it opens is the session's identity, not an edit. */}
        <span className="session-menu-tag">
          <TagIcon size={mobile ? 16 : 15} />
        </span>
        {!mobile && (
          // The label span carries no inline `display`: the bar's tight rule hides
          // it (globals.css, `[data-toolbar-tight="true"] …`), and an inline style
          // would win over that rule and keep the slot on screen.
          <span data-main-toolbar-label>
            <span
              data-title-slot="true"
              style={{
                display: "flex", alignItems: "center", gap: 4,
                // A constant slot: the title's own length never moves the bar.
                width: TITLE_SLOT_WIDTH, minWidth: 0,
              }}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>
                {title || t("title.menu")}
              </span>
            </span>
          </span>
        )}
      </button>
      <BarMenu id="session" title={t("title.menu")}>
          <div className="session-menu-body">
          {/* The shell's header names the panel; this block starts at the field. */}
          <div className="session-menu-head">
          <p className="session-menu-label">{t("title.section")}</p>
          <div className="session-title-rename">
            <input
              ref={inputRef}
              className="session-title-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void saveRename();
                }
              }}
              placeholder={t("title.renameHint")}
              aria-label={t("title.renameHint")}
              disabled={!renameable || saving}
            />
            <button
              type="button"
              className="session-title-button"
              onClick={() => void saveRename()}
              disabled={!renameable || saving || !draft.trim() || draft.trim() === title}
            >
              {t("sidebar.rename")}
            </button>
            <button
              type="button"
              className="session-title-generate"
              onClick={() => void suggest()}
              disabled={generateBlocked}
            >
              {suggesting ? (
                <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                  <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              ) : <PencilSparkleIcon size={13} />}
              <span>{suggesting ? t("title.generating") : t("title.generateSession")}</span>
            </button>
          </div>

          {suggestion && (
            <div className="session-title-suggestion" data-title-suggestion="true">
              <p className="session-title-suggested-label">{t("title.suggested")}</p>
              <p className="session-title-suggested-text">{suggestion}</p>
              <div className="session-title-suggestion-actions">
                <button
                  type="button"
                  className="session-title-button is-primary"
                  onClick={() => void applySuggestion()}
                  disabled={saving}
                >
                  {t("title.apply")}
                </button>
                <button
                  type="button"
                  className="session-title-button"
                  onClick={() => setSuggestion(null)}
                  disabled={saving}
                >
                  {t("title.discard")}
                </button>
              </div>
            </div>
          )}

          {undoName !== null && (
            <button type="button" className="session-title-undo" onClick={() => void undo()} disabled={saving}>
              {t("title.undo")}
            </button>
          )}

          {error && <p className="session-title-error" role="alert">{error}</p>}
          {disabledReason && <p className="session-title-note">{disabledReason}</p>}

          </div>

          <div className="session-menu-divider" />

          <div className="session-menu-context">
            {sessionId && (
              <SessionContextPanel
                sessionId={sessionId}
                prompt={prompt}
                tools={tools}
                loading={contextLoading}
                onLoad={onLoadContext}
                embedded
              />
            )}
          </div>
          </div>
      </BarMenu>
    </>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { chordFromKeyEvent, useShortcuts } from "@/hooks/shortcuts-context";
import { filterShortcutCommands, groupByCategory, type SearchableCommand } from "@/lib/shortcuts/search";
import type { CommandId } from "@/lib/shortcuts";

/** Settings › Shortcuts: search, rebind, conflict feedback and reset. */
export function ShortcutsSettings() {
  const { t } = useI18n();
  const api = useShortcuts();
  const [query, setQuery] = useState("");
  const [capturingId, setCapturingId] = useState<CommandId | null>(null);
  const [error, setError] = useState<{ commandId: CommandId; message: string } | null>(null);
  const capturingRef = useRef<CommandId | null>(null);
  capturingRef.current = capturingId;

  // Browser mode keeps web-safe bindings only; listing every desktop-only
  // command as "unbound" is noise. Hide them and say how many live on desktop.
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

  // Capture the next chord while a row is in edit mode.
  useEffect(() => {
    if (!capturingId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCapturingId(null);
        return;
      }
      if (["Control", "Meta", "Alt", "Shift"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const chord = chordFromKeyEvent(event, api.platform);
      if (!chord) return;
      const commandId = capturingId;
      const result = api.setOverride(commandId, chord);
      if (result.ok) {
        setCapturingId(null);
        setError(null);
      } else if (result.reason === "conflict" && result.conflict) {
        const conflictLabel = t(
          api.commands.find((view) => view.command.id === result.conflict?.commandId)?.command.labelKey
            ?? "shortcuts.unavailable",
        );
        setError({ commandId, message: t("shortcuts.conflict", { command: conflictLabel }) });
        setCapturingId(null);
      } else {
        setError({ commandId, message: t("shortcuts.unavailable") });
        setCapturingId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [api, capturingId, t]);

  return (
    <div className="shortcuts-settings-root">
    <section aria-label={t("settings.shortcuts")}>
      <p className="shortcut-settings-note">{t("settings.shortcutsDescription")}</p>
      {api.preset === "web" && (
        <p className="shortcut-settings-note">
          {t("shortcuts.webNote")}
          {hiddenDesktopCount > 0 ? ` ${t("shortcuts.webHidden", { count: hiddenDesktopCount })}` : ""}
        </p>
      )}
      <div className="shortcut-settings-toolbar">
        <input
          type="text"
          className="shortcut-settings-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("shortcuts.searchPlaceholder")}
          aria-label={t("shortcuts.searchPlaceholder")}
        />
        <button
          type="button"
          className="shortcut-row-button"
          onClick={() => {
            api.resetAllOverrides();
            setError(null);
            setCapturingId(null);
          }}
          disabled={Object.keys(api.overrides).length === 0}
        >
          {t("shortcuts.resetAll")}
        </button>
      </div>
      {groups.length === 0 ? (
        <div className="shortcut-overlay-empty">{t("shortcuts.noResults")}</div>
      ) : groups.map((group) => (
        <div key={group.category} className="shortcut-settings-group">
          <h4 className="shortcut-help-category">{t(`shortcuts.category.${group.category}`)}</h4>
          {group.items.map((item) => {
            const id = item.command.id;
            const capturing = capturingId === id;
            const locked = api.isLocked(id);
            const overridden = id in api.overrides;
            const keycap = item.keycaps.join(" / ");
            return (
              <div key={id} className="shortcut-row" data-settings-command-id={id}>
                <div className="shortcut-row-info">
                  <span className="shortcut-row-label">{item.label}</span>
                  <span className="shortcut-row-meta">
                    <span>{t(`shortcuts.scope.${item.command.scope}`)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t(`shortcuts.terminal.${item.command.terminalPolicy === "mod-only" ? "modOnly" : item.command.terminalPolicy}`)}</span>
                    {locked && <><span aria-hidden="true">·</span><span>{t("shortcuts.locked")}</span></>}
                  </span>
                </div>
                <div className="shortcut-row-actions">
                  {capturing ? (
                    <kbd className="shortcut-keycap">{t("shortcuts.captureHint")}</kbd>
                  ) : keycap ? (
                    <kbd className="shortcut-keycap">{keycap}</kbd>
                  ) : (
                    <span className="shortcut-row-unbound">{t("shortcuts.unbound")}</span>
                  )}
                  <button
                    type="button"
                    className="shortcut-row-button"
                    disabled={locked || capturing}
                    onClick={() => {
                      setError(null);
                      setCapturingId(id);
                    }}
                  >
                    {t("shortcuts.change")}
                  </button>
                  <button
                    type="button"
                    className="shortcut-row-button"
                    disabled={locked || !overridden}
                    onClick={() => {
                      api.resetOverride(id);
                      setError(null);
                    }}
                  >
                    {t("shortcuts.reset")}
                  </button>
                </div>
                {error?.commandId === id && <div className="shortcut-row-error" role="alert">{error.message}</div>}
              </div>
            );
          })}
        </div>
      ))}
    </section>
    </div>
  );
}

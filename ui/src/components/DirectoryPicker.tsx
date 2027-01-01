"use client";

import { type CSSProperties, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { loadDirectorySort, loadShowHiddenFolders, saveDirectorySort, saveShowHiddenFolders } from "@/lib/sidebar-prefs";
import { formatDirectoryModified, sortDirectoryEntries, filterDirectoryEntries, directoryFilterText, directorySuggestionDirectory, sameDirectory, type DirectorySort } from "@/lib/directory-picker";

interface DirectoryEntry {
  name: string;
  path: string;
  modifiedMs?: number | null;
}

interface BrowseResponse {
  path?: string;
  homePath?: string | null;
  parentPath?: string | null;
  directories?: DirectoryEntry[];
  drives?: DirectoryEntry[];
  error?: string;
}

interface CreateDirectoryResponse {
  success?: boolean;
  path?: string;
  error?: string;
}

const panelSurfaceStyle: CSSProperties = {
  overflow: "hidden",
  background: "var(--bg)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  boxShadow: "0 8px 32px rgba(0,0,0,0.18)",
};

const textInputStyle: CSSProperties = {
  height: 36,
  padding: "0 10px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  outline: "none",
  background: "var(--bg-panel)",
  color: "var(--text)",
  fontFamily: "var(--font-mono)",
  fontSize: 12,
};

const actionButtonStyle: CSSProperties = {
  padding: "6px 16px",
  borderRadius: 6,
  fontSize: 13,
};

const primaryActionStyle: CSSProperties = {
  ...actionButtonStyle,
  border: 0,
  background: "var(--accent)",
  color: "var(--accent-contrast)",
  fontWeight: 600,
};

const secondaryActionStyle: CSSProperties = {
  ...actionButtonStyle,
  border: "1px solid var(--border)",
  background: "none",
  color: "var(--text-muted)",
};

async function loadDirectories(directory?: string, showHidden = true): Promise<BrowseResponse> {
  const params = new URLSearchParams();
  if (directory) params.set("path", directory);
  params.set("showHidden", showHidden ? "1" : "0");
  const response = await fetch(`/api/cwd/browse?${params.toString()}`);
  const data = await response.json() as BrowseResponse;
  if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

async function createDirectory(parentPath: string, name: string): Promise<string> {
  const response = await fetch("/api/cwd/browse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: parentPath, name }),
  });
  const data = await response.json() as CreateDirectoryResponse;
  if (!response.ok || data.error || !data.path) {
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
  return data.path;
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M1.5 3h4l1.5 2h7.5v7.5h-13z" />
    </svg>
  );
}

function DriveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 9h12" />
      <circle cx="11.5" cy="11" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function isWindowsDriveRoot(directory: string): boolean {
  return /^[a-zA-Z]:[\\/]?$/.test(directory);
}

interface Props {
  onCancel: () => void;
  onSelect: (path: string) => void;
  initialPath?: string;
  busy?: boolean;
  error?: string | null;
}

export function DirectoryPicker({ onCancel, onSelect, initialPath, busy = false, error }: Props) {
  const { t, locale } = useI18n();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [currentPath, setCurrentPath] = useState("");
  const [homePath, setHomePath] = useState("");
  const [parentDirectory, setParentDirectory] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [directories, setDirectories] = useState<DirectoryEntry[]>([]);
  const [drives, setDrives] = useState<DirectoryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showHidden, setShowHidden] = useState(loadShowHiddenFolders);
  const [sortBy, setSortBy] = useState<DirectorySort>(loadDirectorySort);
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;
  const [createOpen, setCreateOpen] = useState(false);
  const [directoryName, setDirectoryName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const backdropPressRef = useRef(false);
  const createBackdropPressRef = useRef(false);
  // Each listing is numbered, and only the newest one's answer applies: an
  // earlier one answering late (dev's StrictMode opens with two) neither lists
  // over it nor ends its loading.
  const browseRef = useRef(0);
  // Counts edits of the path field. A listing that answers after the person
  // typed shows its folder but keeps their text, which Select then browses.
  const editRef = useRef(0);

  const navigateTo = useCallback(async (directory?: string, hidden?: boolean, keepInput = false) => {
    const browse = ++browseRef.current;
    const edit = editRef.current;
    setLoading(true);
    if (!keepInput) setLoadError(null);
    try {
      const data = await loadDirectories(directory, hidden ?? showHiddenRef.current);
      if (browse !== browseRef.current) return;
      const nextPath = data.path ?? directory ?? "/";
      setCurrentPath(nextPath);
      setHomePath(data.homePath ?? "");
      setParentDirectory(data.parentPath ?? null);
      if (!keepInput && edit === editRef.current) setPathInput(nextPath);
      setDirectories(data.directories ?? []);
      setDrives(data.drives ?? null);
    } catch (cause) {
      // A suggestion lookup for a partially typed parent may miss; keep the last
      // listing quietly and let an explicit Go report the bad path.
      if (!keepInput && browse === browseRef.current) setLoadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (browse === browseRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setPortalTarget(document.body);
    void navigateTo(initialPath || undefined);
  }, [initialPath, navigateTo]);

  const handlePathSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = pathInput.trim();
    if (candidate) void navigateTo(candidate);
  };

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateOpen(false);
    setDirectoryName("");
    setCreateError(null);
  };

  // Android's Back closes what is on top, before the drawer under it.
  useBackToClose(!busy, onCancel);
  useBackToClose(createOpen && !creating, closeCreateDialog);

  // Open the new directory rather than selecting it, so "Select this folder" stays the
  // picker's only commit point and nested folders can be created the same way.
  const handleCreateDirectory = async () => {
    const name = directoryName.trim();
    if (!currentPath || !name || creating) return;

    setCreating(true);
    setCreateError(null);
    try {
      const createdPath = await createDirectory(currentPath, name);
      setCreateOpen(false);
      setDirectoryName("");
      await navigateTo(createdPath);
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  };

  const handleShowHiddenChange = (next: boolean) => {
    if (next === showHidden) return;
    setShowHidden(next);
    showHiddenRef.current = next;
    saveShowHiddenFolders(next);
    void navigateTo(currentPath || initialPath || undefined, next);
  };

  const sortedDirectories = useMemo(
    () => sortDirectoryEntries(directories, sortBy, locale),
    [directories, locale, sortBy],
  );
  // While a folder name is being typed, the list narrows to it, so an existing
  // folder can be opened without knowing the whole path.
  const filterText = directoryFilterText(pathInput, currentPath);
  const visibleDirectories = useMemo(
    () => filterDirectoryEntries(sortedDirectories, filterText),
    [sortedDirectories, filterText],
  );
  const handleSortChange = (value: string) => {
    const next: DirectorySort = value === "modified" ? "modified" : "name";
    setSortBy(next);
    saveDirectorySort(next);
  };

  const hasUncommittedPath = !sameDirectory(pathInput.trim(), currentPath);
  const canSelect = Boolean(currentPath) && !hasUncommittedPath && !busy && !loading;
  const canNavigateUp = Boolean(parentDirectory) || isWindowsDriveRoot(currentPath);

  if (!portalTarget) return null;

  return createPortal(
    <div
      className="directory-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("directoryPicker.selectDirectory")}
      onPointerDown={(event) => {
        backdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // A click's target is the common ancestor of where the press started and
        // ended, so selecting text in the path input and releasing on the backdrop
        // dispatches a backdrop click. Only a press that began on the backdrop
        // dismisses the picker.
        const pressedBackdrop = backdropPressRef.current;
        backdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget && !busy) onCancel();
      }}
      onPointerCancel={() => {
        backdropPressRef.current = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onCancel();
      }}
      style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" }}
    >
      <div className="directory-picker-panel" style={{ ...panelSurfaceStyle, position: "relative", width: 520, maxWidth: "calc(100vw - 16px)", height: "min(620px, calc(100dvh - 16px))", maxHeight: "calc(100dvh - 16px)", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0, padding: "12px 18px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ color: "var(--text)", fontWeight: 700, fontSize: 15 }}>{t("directoryPicker.selectDirectory")}</div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            title={t("i18n.close")}
            aria-label={t("i18n.close")}
            style={{ padding: "2px 6px", border: 0, background: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: busy ? "default" : "pointer", opacity: busy ? 0.5 : 1 }}
          >
            ×
          </button>
        </div>

        <form onSubmit={handlePathSubmit} style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, padding: "10px 14px", borderBottom: "1px solid var(--border)" }}>
          <button className="directory-picker-back" type="button" onClick={() => void navigateTo(parentDirectory ?? undefined)} disabled={loading || !canNavigateUp} title={t("directoryPicker.goToParent")} aria-label={t("directoryPicker.goToParent")} style={{ width: 36, height: 36, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: canNavigateUp ? "pointer" : "default", opacity: canNavigateUp ? 1 : 0.45 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m18 15-6-6-6 6" />
            </svg>
          </button>
          <label htmlFor="directory-path" style={{ position: "absolute", width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 }}>
            {t("directoryPicker.directoryPath")}
          </label>
          <input
            className="directory-picker-path"
            id="directory-path"
            type="text"
            value={pathInput}
            placeholder="/path/to/project or ~/project"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(loadError || error)}
            onChange={(event) => {
              const value = event.target.value;
              setPathInput(value);
              editRef.current += 1;
              setLoadError(null);
              // Suggest from the directory the typed path points into, not from
              // the folder that happened to be open before editing. Leaving the
              // typed text untouched lets the list narrow while it loads.
              const suggestion = directorySuggestionDirectory(value);
              if (suggestion && !sameDirectory(suggestion, currentPath) && !sameDirectory(value, currentPath)) {
                void navigateTo(suggestion, undefined, true);
              }
            }}
            style={{ ...textInputStyle, minWidth: 0, flex: 1 }}
          />
          <button
            className="directory-picker-action"
            type="submit"
            disabled={loading || !pathInput.trim()}
            title={t("directoryPicker.goToDirectory")}
            style={{ minWidth: 58, height: 36, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: loading || !pathInput.trim() ? "default" : "pointer", opacity: loading || !pathInput.trim() ? 0.6 : 1 }}
          >
            {t("directoryPicker.go")}
          </button>
        </form>

        {/* Above the list, not at its end: a failed "Go" must be read without scrolling. */}
        {(loadError || error) && (
          <div
            className="directory-picker-error"
            role="alert"
            style={{ flexShrink: 0, padding: "8px 14px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--danger)", fontSize: 11, lineHeight: 1.35, overflowWrap: "anywhere" }}
          >
            {loadError ?? error}
          </div>
        )}

        <div
          className="directory-picker-options"
          role="group"
          aria-label={t("directoryPicker.browsingOptions")}
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, rowGap: 4, flexShrink: 0, padding: "6px 14px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <button
              className="directory-picker-home-link"
              type="button"
              onClick={() => void navigateTo(homePath)}
              disabled={loading || !homePath || currentPath === homePath}
              title={t("directoryPicker.goToHome")}
            >
              {t("directoryPicker.homeDirectory")}
            </button>
            {!loading && drives === null && (
              <>
                <span aria-hidden="true" style={{ color: "var(--text-dim)", fontSize: 11 }}>·</span>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 11 }} aria-live="polite">
                  {t("directoryPicker.folderCount", { count: visibleDirectories.length })}
                </span>
              </>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexShrink: 0 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--text-dim)", fontSize: 11 }}>
              <span>{t("directoryPicker.sortBy")}</span>
              <select
                className="directory-picker-sort"
                value={sortBy}
                disabled={loading}
                onChange={(event) => handleSortChange(event.target.value)}
                title={t("directoryPicker.sortBy")}
                aria-label={t("directoryPicker.sortBy")}
              >
                <option value="name">{t("directoryPicker.sortByName")}</option>
                <option value="modified">{t("directoryPicker.sortByModified")}</option>
              </select>
            </label>
            <label
              className="directory-picker-option"
              title={t("directoryPicker.showHiddenFolders")}
              style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, padding: "3px 4px", borderRadius: 4, color: showHidden ? "var(--text)" : "var(--text-muted)", fontSize: 11, cursor: loading ? "default" : "pointer", userSelect: "none" }}
            >
              <input
                type="checkbox"
                checked={showHidden}
                disabled={loading}
                onChange={(event) => handleShowHiddenChange(event.target.checked)}
                style={{ width: 13, height: 13, margin: 0, accentColor: "var(--accent)", cursor: loading ? "default" : "pointer" }}
              />
              <span>{t("directoryPicker.showHiddenFolders")}</span>
            </label>
          </div>
        </div>

        <div className="directory-picker-list" style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "8px 10px" }}>
          {loading ? (
            <div style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.loadingDirectories")}</div>
          ) : drives !== null ? (
            <>
              {drives.length > 0 ? (
                drives.map((drive) => (
                  <button
                    key={drive.path}
                    className="directory-picker-entry"
                    type="button"
                    onClick={() => void navigateTo(drive.path)}
                    title={drive.path}
                    style={{ width: "100%", minHeight: 34, display: "flex", alignItems: "center", gap: 7, padding: "6px 8px", border: 0, borderRadius: 5, background: "none", color: "var(--text-muted)", cursor: "pointer", textAlign: "left", fontFamily: "var(--font-mono)", fontSize: 11 }}
                  >
                    <DriveIcon />
                    <span>{drive.name}</span>
                  </button>
                ))
              ) : (
                <div style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.noDrives")}</div>
              )}
            </>
          ) : visibleDirectories.length > 0 ? (
            visibleDirectories.map((entry) => {
              const modified = formatDirectoryModified(entry.modifiedMs, locale);
              const modifiedTitle = entry.modifiedMs
                ? new Date(entry.modifiedMs).toLocaleString(locale)
                : undefined;
              return (
                <button
                  key={entry.path}
                  className="directory-picker-entry"
                  type="button"
                  onClick={() => void navigateTo(entry.path)}
                  title={entry.path}
                  style={{ width: "100%", minHeight: 30, display: "flex", alignItems: "center", gap: 7, padding: "5px 8px", border: 0, borderRadius: 5, background: "none", color: "var(--text-muted)", cursor: "pointer", textAlign: "left", fontFamily: "var(--font-mono)", fontSize: 11 }}
                >
                  <FolderIcon />
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.name}</span>
                  {modified && (
                    <span
                      title={modifiedTitle ? `${t("directoryPicker.lastModified")}: ${modifiedTitle}` : undefined}
                      style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10, fontVariantNumeric: "tabular-nums" }}
                    >
                      {modified}
                    </span>
                  )}
                </button>
              );
            })
          ) : (
            <div style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>
              {filterText ? t("directoryPicker.noMatchingFolders") : t("directoryPicker.noSubdirectories")}
            </div>
          )}
        </div>

        <div className="directory-picker-footer" style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, flexShrink: 0, padding: "10px 18px", borderTop: "1px solid var(--border)" }}>
          <button
            className="directory-picker-action"
            type="button"
            onClick={() => {
              setCreateOpen(true);
              setCreateError(null);
            }}
            disabled={!canSelect}
            style={{ ...secondaryActionStyle, marginRight: "auto", opacity: canSelect ? 1 : 0.6, cursor: canSelect ? "pointer" : "default" }}
          >
            {t("directoryPicker.newDirectory")}
          </button>
          <button className="directory-picker-action" type="button" onClick={onCancel} disabled={busy} style={{ ...secondaryActionStyle, cursor: busy ? "default" : "pointer" }}>{t("i18n.cancel")}</button>
          <button
            className="directory-picker-action"
            type="button"
            onClick={() => onSelect(currentPath)}
            disabled={!canSelect}
            title={hasUncommittedPath ? t("directoryPicker.openBeforeSelecting") : t("directoryPicker.selectCurrentDirectory")}
            style={{ ...primaryActionStyle, opacity: canSelect ? 1 : 0.6, cursor: canSelect ? "pointer" : "default" }}
          >
            {busy ? t("i18n.checking") : t("directoryPicker.selectThisFolder")}
          </button>
        </div>

        {createOpen && (
          <div
            style={{ position: "absolute", inset: 0, zIndex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 12, background: "rgba(0,0,0,0.35)" }}
            onPointerDown={(event) => {
              createBackdropPressRef.current = event.target === event.currentTarget;
            }}
            onClick={(event) => {
              const pressedBackdrop = createBackdropPressRef.current;
              createBackdropPressRef.current = false;
              if (pressedBackdrop && event.target === event.currentTarget) closeCreateDialog();
            }}
            onPointerCancel={() => {
              createBackdropPressRef.current = false;
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") closeCreateDialog();
            }}
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-label={t("directoryPicker.createDirectory")}
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateDirectory();
              }}
              style={{ ...panelSurfaceStyle, width: 400, maxWidth: "100%" }}
            >
              <div style={{ padding: "12px 18px", borderBottom: "1px solid var(--border)", color: "var(--text)", fontSize: 15, fontWeight: 700 }}>
                {t("directoryPicker.createDirectory")}
              </div>
              <div style={{ padding: "12px 18px" }}>
                <label htmlFor="new-directory-name" style={{ display: "block", marginBottom: 6, color: "var(--text-muted)", fontSize: 11 }}>
                  {t("directoryPicker.directoryName")}
                </label>
                <input
                  id="new-directory-name"
                  value={directoryName}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("directoryPicker.directoryNamePlaceholder")}
                  onChange={(event) => {
                    setDirectoryName(event.target.value);
                    setCreateError(null);
                  }}
                  disabled={creating}
                  className="directory-picker-path"
                  style={{ ...textInputStyle, width: "100%", boxSizing: "border-box" }}
                />
                {createError && <div style={{ marginTop: 7, color: "var(--danger)", fontSize: 11, lineHeight: 1.35 }}>{createError}</div>}
                <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                  <button
                    className="directory-picker-action"
                    type="submit"
                    disabled={creating || !directoryName.trim()}
                    style={{ ...primaryActionStyle, flex: 1, opacity: creating ? 0.65 : 1, cursor: creating || !directoryName.trim() ? "default" : "pointer" }}
                  >
                    {creating ? t("directoryPicker.creating") : t("directoryPicker.create")}
                  </button>
                  <button
                    className="directory-picker-action"
                    type="button"
                    onClick={closeCreateDialog}
                    disabled={creating}
                    style={{ ...secondaryActionStyle, flex: 1, cursor: creating ? "default" : "pointer" }}
                  >
                    {t("i18n.cancel")}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>,
    portalTarget,
  );
}

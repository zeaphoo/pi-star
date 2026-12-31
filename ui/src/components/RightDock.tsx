"use client";

import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { DockNodeView } from "./DockNodeView";
import {
  DockChevronDownIcon,
  DockCloseIcon,
  DockExpandIcon,
  DockPanelIcon,
  DockPlusIcon,
  SplitColumnIcon,
  SplitRowIcon,
  dockViewIcon,
} from "./dock-icons";
import {
  DOCK_VIEWS,
  addDockView,
  canAddDockLeaf,
  clearDockLeafContent,
  closeDockLeaf,
  dockLeafCount,
  focusDockLeaf,
  focusedDockLeaf,
  splitDockLeaf,
  type DockContext,
  type DockState,
  type DockStateUpdater,
  type DockView,
} from "@/lib/dock-state";
import type { SplitDirection } from "@/lib/split-tree";
import type { AddImagesResult } from "@/lib/image-attachments";

interface Props {
  context: DockContext;
  state: DockState;
  /** False when the dock is hidden: leaves stop fetching and watching. */
  active: boolean;
  isMobile: boolean;
  codeRoot: string | null;
  gitRoot: string | null;
  defaultCwd: string | null;
  projectName: string | null;
  /** The project's context row for the header; null shows the generic dock title. */
  projectContextNode?: ReactNode;
  refreshKey: number;
  expanded: boolean;
  onChange: (next: DockStateUpdater) => void;
  onToggleExpanded: () => void;
  onClose: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenPreview?: (url: string) => void;
  onAttachImages?: (files: File[]) => AddImagesResult;
  style?: CSSProperties;
}

/** The dock is tall and narrow; only a genuinely wide pane earns a side-by-side split. */
function autoSplitDirection(leafId: string | null): SplitDirection {
  if (!leafId || typeof document === "undefined") return "column";
  const element = document.querySelector<HTMLElement>(`[data-dock-leaf="${CSS.escape(leafId)}"]`);
  const rect = element?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return "column";
  return rect.width > rect.height ? "row" : "column";
}

/**
 * The right dock: a project's own workbench beside the chat. It holds
 * independent Code, Diff and Terminal instances arranged in a split tree, so a
 * wide screen can show two of them at once without the main view losing its
 * place. Nothing here shares state with the main view.
 */
export const RightDock = forwardRef<HTMLDivElement, Props>(function RightDock({
  context,
  state,
  active,
  isMobile,
  codeRoot,
  gitRoot,
  defaultCwd,
  projectName,
  projectContextNode,
  refreshKey,
  expanded,
  onChange,
  onToggleExpanded,
  onClose,
  onAtMention,
  onMentionLines,
  onOpenFile,
  onOpenPreview,
  onAttachImages,
  style,
}, ref) {
  const { t } = useI18n();
  const leafCount = dockLeafCount(state.layout);
  const canSplit = canAddDockLeaf(state);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const splitMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!splitMenuOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (splitMenuRef.current?.contains(event.target as Node)) return;
      setSplitMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setSplitMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [splitMenuOpen]);

  const handleFocusLeaf = useCallback((leafId: string) => {
    onChange((current) => focusDockLeaf(current, leafId));
  }, [onChange]);

  const closeLeaf = useCallback((leafId: string) => {
    const result = closeDockLeaf(state, leafId);
    for (const terminalId of result.killedTerminalIds) {
      void fetch(`/api/terminal/${encodeURIComponent(terminalId)}`, { method: "DELETE", keepalive: true })
        .catch(() => { /* the shell may already be gone */ });
    }
    // Closing a pane never hides the dock: with no panes left it shows the
    // dock's own view picker, ready for the next view.
    onChange(result.state);
  }, [onChange, state]);

  const handleCloseLeaf = useCallback((leafId: string) => {
    closeLeaf(leafId);
  }, [closeLeaf]);

  const handleAdd = useCallback((view: DockView) => {
    onChange((current) => addDockView(current, view, "row", context));
  }, [context, onChange]);

  const handleSplit = useCallback((direction?: SplitDirection) => {
    setSplitMenuOpen(false);
    onChange((current) => {
      const focused = focusedDockLeaf(current);
      const targetId = focused?.id ?? "";
      return splitDockLeaf(current, targetId, direction ?? autoSplitDirection(targetId || null), context);
    });
  }, [context, onChange]);

  const handleClearContent = useCallback((leafId: string) => {
    // With one pane there is no layout to keep: closing its view removes the
    // pane in one step, instead of leaving an empty "New pane" strip above a
    // picker the empty dock already shows. The dock itself stays open.
    if (leafCount <= 1) {
      closeLeaf(leafId);
      return;
    }
    const result = clearDockLeafContent(state, leafId);
    for (const terminalId of result.killedTerminalIds) {
      void fetch(`/api/terminal/${encodeURIComponent(terminalId)}`, { method: "DELETE", keepalive: true })
        .catch(() => { /* the shell may already be gone */ });
    }
    onChange(result.state);
  }, [closeLeaf, leafCount, onChange, state]);

  return (
    <div
      ref={ref}
      id="right-dock"
      data-focus-region="dock"
      tabIndex={-1}
      className={`dock-panel${expanded ? " is-expanded" : ""}`}
      style={style}
      role="complementary"
      aria-label={t("dock.title")}
    >
      <div className="dock-header">
        <span className="dock-header-icon" aria-hidden="true"><DockPanelIcon size={14} /></span>
        {projectContextNode ? (
          <div className="dock-header-project">{projectContextNode}</div>
        ) : (
          <span className="dock-header-title">{t("dock.title")}</span>
        )}
        <span className="dock-header-spacer" />
        <div ref={splitMenuRef} className="dock-split-control">
          <button
            type="button"
            className="dock-header-button dock-header-split"
            data-dock-split="true"
            disabled={!canSplit}
            onClick={() => handleSplit()}
            title={canSplit ? t("dock.splitPane") : t("dock.limitReached")}
            aria-label={t("dock.splitPane")}
          >
            <DockPlusIcon size={14} />
            <span>{t("dock.splitPane")}</span>
          </button>
          <button
            type="button"
            className="dock-header-button dock-split-toggle"
            data-dock-split-toggle="true"
            disabled={!canSplit}
            onClick={() => setSplitMenuOpen((open) => !open)}
            title={canSplit ? t("dock.splitDirection") : t("dock.limitReached")}
            aria-label={t("dock.splitDirection")}
            aria-haspopup="menu"
            aria-expanded={splitMenuOpen}
          >
            <DockChevronDownIcon size={12} />
          </button>
          {splitMenuOpen && (
            <div className="dock-split-menu" role="menu" aria-label={t("dock.splitDirection")}>
              <button
                type="button"
                role="menuitem"
                className="dock-split-menu-item"
                onClick={() => handleSplit("row")}
              >
                <SplitRowIcon size={13} />
                <span>{t("dock.splitRight")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dock-split-menu-item"
                onClick={() => handleSplit("column")}
              >
                <SplitColumnIcon size={13} />
                <span>{t("dock.splitDown")}</span>
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="dock-header-button"
          onClick={onToggleExpanded}
          aria-pressed={expanded}
          title={t(expanded ? "dock.restoreWidth" : "dock.expand")}
          aria-label={t(expanded ? "dock.restoreWidth" : "dock.expand")}
        >
          <DockExpandIcon size={15} expanded={expanded} />
        </button>
        <button
          type="button"
          className="dock-header-button"
          onClick={onClose}
          title={t("dock.hide")}
          aria-label={t("dock.hide")}
        >
          <DockCloseIcon size={14} />
        </button>
      </div>

      <div className="dock-body">
        {state.layout.root ? (
          <DockNodeView
            node={state.layout.root}
            dock={state}
            context={context}
            active={active}
            isMobile={isMobile}
            refreshKey={refreshKey}
            focusedLeafId={state.layout.focusedLeafId}
            leafCount={leafCount}
            codeRoot={codeRoot}
            gitRoot={gitRoot}
            defaultCwd={defaultCwd}
            projectName={projectName}
            onChange={onChange}
            onFocusLeaf={handleFocusLeaf}
            onCloseLeaf={handleCloseLeaf}
            onClearContent={handleClearContent}
            onAtMention={onAtMention}
            onMentionLines={onMentionLines}
            onOpenFile={onOpenFile}
            onOpenPreview={onOpenPreview}
            onAttachImages={onAttachImages}
          />
        ) : (
          <div className="dock-empty" role="group" aria-label={t("dock.pickView")}>
            <div className="dock-empty-title">{t("dock.emptyTitle")}</div>
            <div className="dock-empty-hint">{t("dock.emptyHint")}</div>
            <div className="dock-empty-choices">
              {DOCK_VIEWS.map((view) => (
                <button
                  key={view}
                  type="button"
                  className="dock-empty-choice"
                  data-dock-add={view}
                  onClick={() => handleAdd(view)}
                >
                  <span className="dock-empty-choice-icon">{dockViewIcon(view, 22)}</span>
                  <span>{t(view === "code" ? "dock.addCode" : view === "diff" ? "dock.addDiff" : view === "preview" ? "dock.addPreview" : "dock.addTerminal")}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
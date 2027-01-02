"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { openStackedDialog } from "@/lib/stacked-dialog";
import { CodeWorkspace } from "./CodeWorkspace";
import { GitWorkspace } from "./GitWorkspace";
import { TerminalWorkspace } from "./TerminalWorkspace";
import { PreviewWorkspace } from "./PreviewWorkspace";
import { DockCloseIcon, DockPlusIcon, dockViewIcon } from "./dock-icons";
import { openCodeFileTab, rewriteCodeWorkspacePaths } from "@/lib/code-workspace";
import { getFileName } from "@/lib/file-paths";
import {
  DOCK_VIEWS,
  canSetDockLeafView,
  resizeDockSplit,
  setDockLeafCode,
  setDockLeafDiff,
  setDockLeafPreview,
  setDockLeafTerminal,
  setDockLeafView,
  type DockContext,
  type DockLeafNode,
  type DockNode,
  type DockSplitNode,
  type DockState,
  type DockStateUpdater,
} from "@/lib/dock-state";
import type { SplitDirection } from "@/lib/split-tree";
import type { AddImagesResult } from "@/lib/image-attachments";

const SASH_SIZE = 5;
const MIN_LEAF_RATIO = 0.15;

interface SharedProps {
  dock: DockState;
  context: DockContext;
  active: boolean;
  isMobile: boolean;
  refreshKey: number;
  focusedLeafId: string | null;
  leafCount: number;
  codeRoot: string | null;
  gitRoot: string | null;
  defaultCwd: string | null;
  projectName: string | null;
  onChange: (next: DockStateUpdater) => void;
  onFocusLeaf: (leafId: string) => void;
  onCloseLeaf: (leafId: string) => void;
  onClearContent: (leafId: string) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenPreview?: (url: string) => void;
  onAttachImages?: (files: File[]) => AddImagesResult;
}

function Sash({
  direction,
  containerRef,
  index,
  sizes,
  onResize,
}: {
  direction: SplitDirection;
  containerRef: React.RefObject<HTMLDivElement | null>;
  index: number;
  sizes: number[];
  onResize: (sizes: number[]) => void;
}) {
  const startRef = useRef<{ position: number; sizes: number[] } | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    startRef.current = {
      position: direction === "row" ? event.clientX : event.clientY,
      sizes: [...sizes],
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    const container = containerRef.current;
    if (!start || !container) return;
    const rect = container.getBoundingClientRect();
    const total = direction === "row" ? rect.width : rect.height;
    if (total <= 0) return;
    const position = direction === "row" ? event.clientX : event.clientY;
    const delta = (position - start.position) / total;
    const first = start.sizes[index] + delta;
    const second = start.sizes[index + 1] - delta;
    if (first < MIN_LEAF_RATIO || second < MIN_LEAF_RATIO) return;
    const next = [...start.sizes];
    next[index] = first;
    next[index + 1] = second;
    onResize(next);
  };

  const finish = (event: React.PointerEvent<HTMLDivElement>) => {
    startRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Capture may already be released.
    }
  };

  return (
    <div
      role="separator"
      aria-orientation={direction === "row" ? "vertical" : "horizontal"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={() => { startRef.current = null; }}
      className="dock-sash"
      data-dock-sash={direction}
      style={{
        flex: `0 0 ${SASH_SIZE}px`,
        alignSelf: "stretch",
        cursor: direction === "row" ? "col-resize" : "row-resize",
        touchAction: "none",
      }}
    />
  );
}

function DockLeaf({ leaf, ...shared }: SharedProps & { leaf: DockLeafNode }) {
  const { t } = useI18n();
  const {
    dock, context, active, isMobile, refreshKey, focusedLeafId, leafCount,
    codeRoot, gitRoot, defaultCwd, projectName,
    onChange, onFocusLeaf, onCloseLeaf, onClearContent, onAtMention, onMentionLines,
    onOpenFile, onOpenPreview, onAttachImages,
  } = shared;
  const focused = leafCount > 1 && focusedLeafId === leaf.id;
  const [confirmingClose, setConfirmingClose] = useState(false);
  const closeDialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!confirmingClose) return;
    return openStackedDialog(document, closeDialogRef.current, () => setConfirmingClose(false));
  }, [confirmingClose]);

  const title = useMemo(() => {
    if (leaf.view === null) return t("dock.newPane");
    if (leaf.view === "code") {
      const state = dock.code[leaf.id];
      const tab = state?.tabs.find((item) => item.id === state.activeTabId);
      return tab?.label ?? t("dock.code");
    }
    if (leaf.view === "diff") {
      const state = dock.diff[leaf.id];
      return state?.selectedRepoPath ? getFileName(state.selectedRepoPath) || t("dock.diff") : t("dock.diff");
    }
    if (leaf.view === "preview") {
      const state = dock.preview[leaf.id];
      const tab = state?.tabs.find((item) => item.id === state.activeTabId);
      return tab
        ? tab.title || t(
          tab.kind === "sqlite"
            ? "preview.sqlite.untitled"
            : tab.kind === "dataset"
              ? "preview.dataset.untitled"
              : tab.kind === "log"
                ? "preview.log.untitled"
                : "preview.tabUntitled",
        )
        : t("dock.preview");
    }
    const state = dock.terminal[leaf.id];
    const tab = state?.tabs.find((item) => item.id === state.activeTabId);
    return tab?.title ?? t("dock.terminal");
  }, [dock, leaf.id, leaf.view, t]);

  const closeLabel = leaf.view === null ? t("dock.closePane") : t("dock.closeContent");

  const handleClose = () => {
    if (leaf.view === null) {
      onCloseLeaf(leaf.id);
      return;
    }
    if (leaf.view === "terminal") {
      setConfirmingClose(true);
      return;
    }
    onClearContent(leaf.id);
  };

  return (
    <div
      className={`dock-leaf${focused ? " is-focused" : ""}`}
      data-dock-leaf={leaf.id}
      data-dock-view={leaf.view}
      onPointerDownCapture={() => onFocusLeaf(leaf.id)}
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
        background: "var(--bg)",
      }}
    >
      <div className="dock-leaf-header">
        <span className="dock-leaf-icon" data-view={leaf.view ?? "empty"}>
          {leaf.view ? dockViewIcon(leaf.view) : <DockPlusIcon size={13} />}
        </span>
        <span className="dock-leaf-title" title={title}>{title}</span>
        <button
          type="button"
          className="dock-leaf-action dock-leaf-close"
          onClick={handleClose}
          title={closeLabel}
          aria-label={closeLabel}
        >
          <DockCloseIcon />
        </button>
      </div>
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", overflow: "hidden" }}>
        {leaf.view === null ? (
          <div className="dock-empty dock-pane-picker" role="group" aria-label={t("dock.chooseView")}>
            <div className="dock-empty-title">{t("dock.chooseView")}</div>
            <div className="dock-empty-hint">{t("dock.emptyPaneHint")}</div>
            <div className="dock-empty-choices">
              {DOCK_VIEWS.map((view) => {
                const disabled = !canSetDockLeafView(dock, view);
                return (
                  <button
                    key={view}
                    type="button"
                    className="dock-empty-choice"
                    data-dock-add={view}
                    disabled={disabled}
                    title={disabled ? t("dock.limitReached") : undefined}
                    onClick={() => onChange((current) => setDockLeafView(current, leaf.id, view, context))}
                  >
                    <span className="dock-empty-choice-icon">{dockViewIcon(view, 22)}</span>
                    <span>{t(view === "code" ? "dock.code" : view === "diff" ? "dock.diff" : view === "preview" ? "dock.preview" : "dock.terminal")}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : leaf.view === "code" ? (
          <CodeWorkspace
            root={codeRoot}
            projectKey={context.projectKey}
            projectName={projectName}
            state={dock.code[leaf.id] ?? null}
            active={active}
            isMobile={isMobile}
            refreshKey={refreshKey}
            instanceId={leaf.id}
            onOpenFile={(filePath, fileName, page, lines, modeHint) => {
              onChange((current) => {
                const currentCode = current.code[leaf.id];
                if (!currentCode) return current;
                return setDockLeafCode(current, leaf.id, openCodeFileTab(currentCode, filePath, fileName, { page, lines, modeHint }));
              });
            }}
            onChange={(next) => onChange((current) => setDockLeafCode(current, leaf.id, next))}
            onAtMention={onAtMention}
            onMentionLines={onMentionLines}
            onPathMoved={(from, to) => onChange((current) => {
              const currentCode = current.code[leaf.id];
              if (!currentCode) return current;
              return setDockLeafCode(current, leaf.id, rewriteCodeWorkspacePaths(currentCode, from, to));
            })}
          />
        ) : leaf.view === "diff" ? (
          <GitWorkspace
            projectRoot={gitRoot}
            state={dock.diff[leaf.id] ?? null}
            active={active}
            isMobile={isMobile}
            onChange={(next) => onChange((current) => setDockLeafDiff(current, leaf.id, next))}
          />
        ) : leaf.view === "preview" ? (
          <PreviewWorkspace
            root={context.root}
            projectKey={context.projectKey}
            state={dock.preview[leaf.id] ?? null}
            active={active}
            isMobile={isMobile}
            captureHost="dock"
            onChange={(next) => onChange((current) => setDockLeafPreview(current, leaf.id, next))}
            onOpenFile={onOpenFile}
            onOpenPreview={onOpenPreview}
            onAttachImages={onAttachImages}
          />
        ) : (
          <TerminalWorkspace
            projectRoot={gitRoot}
            defaultCwd={defaultCwd}
            state={dock.terminal[leaf.id] ?? null}
            active={active}
            isMobile={isMobile}
            onChange={(next) => onChange((current) => setDockLeafTerminal(current, leaf.id, next))}
          />
        )}
      </div>
      {confirmingClose && (
        <div
          role="presentation"
          className="terminal-close-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirmingClose(false);
          }}
        >
          <div
            ref={closeDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`dock-close-terminal-title-${leaf.id}`}
            aria-describedby={`dock-close-terminal-body-${leaf.id}`}
            tabIndex={-1}
            className="terminal-close-dialog"
          >
            <div id={`dock-close-terminal-title-${leaf.id}`} className="terminal-close-title">
              {t("dock.closeTerminalTitle")}
            </div>
            <div id={`dock-close-terminal-body-${leaf.id}`} className="terminal-close-body">
              {t("dock.closeTerminalBody")}
            </div>
            <div className="terminal-close-actions">
              <button type="button" className="terminal-close-button" onClick={() => setConfirmingClose(false)}>
                {t("terminal.cancel")}
              </button>
              <button
                type="button"
                className="terminal-close-button is-primary"
                onClick={() => {
                  setConfirmingClose(false);
                  onClearContent(leaf.id);
                }}
              >
                {t("dock.closeTerminal")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type LeafRenderer = (leaf: DockLeafNode) => React.ReactNode;
type LeafSlotAttacher = (leafId: string, slot: HTMLDivElement | null) => void;

function createDockLeafHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.className = "dock-leaf-host";
  host.style.display = "flex";
  host.style.flex = "1";
  host.style.width = "100%";
  host.style.height = "100%";
  host.style.minWidth = "0";
  host.style.minHeight = "0";
  host.style.overflow = "hidden";
  return host;
}

function collectDockLeaves(node: DockNode): DockLeafNode[] {
  if (node.kind === "leaf") return [node];
  return node.children.flatMap(collectDockLeaves);
}

function DockLayoutNode({
  node,
  renderLeaf,
  attachLeafSlot,
  onResizeSplit,
}: {
  node: DockNode;
  renderLeaf?: LeafRenderer;
  attachLeafSlot?: LeafSlotAttacher;
  onResizeSplit: (splitId: string, sizes: number[]) => void;
}) {
  if (node.kind === "leaf") {
    if (renderLeaf) return <>{renderLeaf(node)}</>;
    return (
      <div
        ref={(slot) => attachLeafSlot?.(node.id, slot)}
        style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", overflow: "hidden" }}
      />
    );
  }
  return (
    <DockSplitLayout
      split={node}
      renderLeaf={renderLeaf}
      attachLeafSlot={attachLeafSlot}
      onResizeSplit={onResizeSplit}
    />
  );
}

function DockSplitLayout({
  split,
  renderLeaf,
  attachLeafSlot,
  onResizeSplit,
}: {
  split: DockSplitNode;
  renderLeaf?: LeafRenderer;
  attachLeafSlot?: LeafSlotAttacher;
  onResizeSplit: (splitId: string, sizes: number[]) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const style: CSSProperties = {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: split.direction,
  };
  return (
    <div ref={containerRef} style={style} data-dock-split={split.id}>
      {split.children.map((child, index) => (
        <div key={child.id} style={{ display: "contents" }}>
          <div
            style={{
              flexGrow: split.sizes[index] ?? 1 / split.children.length,
              flexBasis: 0,
              minWidth: 0,
              minHeight: 0,
              display: "flex",
              overflow: "hidden",
            }}
          >
            <DockLayoutNode
              node={child}
              renderLeaf={renderLeaf}
              attachLeafSlot={attachLeafSlot}
              onResizeSplit={onResizeSplit}
            />
          </div>
          {index < split.children.length - 1 && (
            <Sash
              direction={split.direction}
              containerRef={containerRef}
              index={index}
              sizes={split.sizes}
              onResize={(sizes) => onResizeSplit(split.id, sizes)}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function StaticDockNodeView({ node, ...shared }: SharedProps & { node: DockNode }) {
  const renderLeaf = (leaf: DockLeafNode) => <DockLeaf key={leaf.id} leaf={leaf} {...shared} />;
  return (
    <DockLayoutNode
      node={node}
      renderLeaf={renderLeaf}
      onResizeSplit={(splitId, sizes) => shared.onChange((current) => resizeDockSplit(current, splitId, sizes))}
    />
  );
}

function LiveDockNodeView({ node, ...shared }: SharedProps & { node: DockNode }) {
  // Like the main terminal workspace: a leaf's React subtree stays in a portal
  // whose host element moves between layout slots, so splitting or resizing the
  // dock never tears down the leaf and replays its terminal.
  const leafHostsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const leaves = collectDockLeaves(node);
  for (const leaf of leaves) {
    if (!leafHostsRef.current.has(leaf.id)) {
      leafHostsRef.current.set(leaf.id, createDockLeafHost());
    }
  }
  const leafIdsKey = leaves.map((leaf) => leaf.id).join("\u0000");
  useEffect(() => {
    const keep = new Set(leafIdsKey ? leafIdsKey.split("\u0000") : []);
    for (const [leafId, host] of leafHostsRef.current) {
      if (keep.has(leafId)) continue;
      host.remove();
      leafHostsRef.current.delete(leafId);
    }
  }, [leafIdsKey]);
  const attachLeafSlot = useCallback((leafId: string, slot: HTMLDivElement | null) => {
    if (!slot) return;
    const host = leafHostsRef.current.get(leafId);
    if (!host) return;
    if (host.parentElement !== slot) slot.replaceChildren(host);
  }, []);
  const resizeSplit = useCallback((splitId: string, sizes: number[]) => {
    shared.onChange((current) => resizeDockSplit(current, splitId, sizes));
  }, [shared.onChange]);
  return (
    <>
      <DockLayoutNode node={node} attachLeafSlot={attachLeafSlot} onResizeSplit={resizeSplit} />
      {leaves.map((leaf) => {
        const host = leafHostsRef.current.get(leaf.id);
        if (!host) return null;
        return createPortal(<DockLeaf leaf={leaf} {...shared} />, host, leaf.id);
      })}
    </>
  );
}

export function DockNodeView({ node, ...shared }: SharedProps & { node: DockNode }) {
  if (typeof document === "undefined") return <StaticDockNodeView node={node} {...shared} />;
  return <LiveDockNodeView node={node} {...shared} />;
}

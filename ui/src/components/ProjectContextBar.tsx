"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { ProjectContext } from "@/lib/project-context";
import type { WorktreeChoice } from "@/lib/new-session-context";
import { projectNameOf } from "@/lib/session-tree";
import { TOOLBAR_ICON_SIZE } from "@/lib/toolbar-layout";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import { BranchIcon, ChevronIcon, FolderIcon } from "./SidebarIcons";

type Variant = "bar" | "dock" | "inline";

interface Props {
  context: ProjectContext;
  /** `bar`: the chat composer. `inline`: the Git and Terminal toolbars. `dock`: the right dock's header. */
  variant?: Variant;
  /** The menu opens as a bottom sheet on a phone. */
  isMobile: boolean;
  /** Open the sidebar on the project's group. */
  onRevealInSidebar: () => void;
  /** Pick one of the project's checkouts: starts a session there. */
  onOpenWorktree: (worktree: WorktreeChoice) => void;
  /** Open the project settings dialog (name, color and future settings). */
  onOpenProjectSettings?: () => void;
}

/** The full paths behind the row: what its tooltip says. */
function contextTitle(context: ProjectContext): string {
  const paths = [context.projectRoot];
  if (context.worktreePath && context.worktreePath !== context.projectRoot) paths.push(context.worktreePath);
  if (context.cwdRelative) paths.push(`${context.worktreePath ?? context.projectRoot}/${context.cwdRelative}`);
  return [...new Set(paths)].join("\n");
}

/**
 * The current project, and the checkout a view works in: one small row above
 * a chat's composer, at the top of the Git and Terminal views, and in the
 * right dock's header. A click opens the project's actions; the label itself
 * stays quiet so it does not compete with the conversation or the code.
 */
export function ProjectContextBar({
  context,
  variant = "bar",
  isMobile,
  onRevealInSidebar,
  onOpenWorktree,
  onOpenProjectSettings,
}: Props) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ anchor: SidebarMenuAnchor; opener: HTMLElement } | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
  }, []);

  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (menu) {
      setMenu(null);
      return;
    }
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    setMenu({
      anchor: {
        kind: "rect",
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        align: variant === "dock" ? "end" : "start",
      },
      opener: element,
    });
  };

  const copyProjectPath = () => {
    void copyText(context.projectRoot).then(() => {
      setCopied(true);
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1400);
    }).catch(() => { /* the clipboard may be blocked; leave the label as it is */ });
  };

  const items: SidebarMenuItem[] = [
    ...(onOpenProjectSettings ? [{
      type: "item" as const,
      id: "project-settings",
      label: t("sidebar.projectSettings"),
      title: t("sidebar.projectSettings"),
      onSelect: onOpenProjectSettings,
    }] : []),
    {
      type: "item",
      id: "copy-path",
      label: copied ? t("project.copied") : t("project.copyPath"),
      title: context.projectRoot,
      onSelect: (event) => {
        event.keepOpen();
        copyProjectPath();
      },
    },
    {
      type: "item",
      id: "reveal",
      label: t("project.revealInSidebar"),
      icon: <FolderIcon size={13} />,
      onSelect: onRevealInSidebar,
    },
  ];
  if (context.worktrees.length > 1) {
    items.push(
      { type: "separator", id: "worktrees-separator" },
      { type: "header", id: "worktrees", label: t("project.worktrees") },
      ...context.worktrees.map((worktree): SidebarMenuItem => {
        const current = context.worktreePath !== null ? context.worktreePath === worktree.path : worktree.isMain;
        return {
          type: "item",
          id: `worktree:${worktree.path}`,
          label: worktree.branch ?? projectNameOf(worktree.path),
          title: worktree.path,
          note: worktree.isMain ? t("project.mainCheckout") : undefined,
          checked: current,
          icon: <BranchIcon size={13} />,
          // The current checkout is already where the chat works: its row says
          // so with a check rather than starting another session in it.
          onSelect: () => {
            if (!current) onOpenWorktree(worktree);
          },
        };
      }),
    );
  }

  const worktree = context.worktreeLabel ? ` · ${context.worktreeLabel}` : "";
  const label = t("project.contextLabel", { name: context.displayName, worktree });
  return (
    <>
      <button
        type="button"
        className={`project-context project-context-${variant}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title={contextTitle(context)}
        onClick={openMenu}
      >
        {variant !== "dock" && <FolderIcon size={TOOLBAR_ICON_SIZE} />}
        <span
          className="project-context-name"
          data-project-color={context.color ?? undefined}
        >
          {context.displayName}
        </span>
        {context.worktreeLabel && (
          <span className="project-context-worktree">
            <BranchIcon size={11} />
            <span className="project-context-worktree-name">{context.worktreeLabel}</span>
          </span>
        )}
        <ChevronIcon size={9} className="project-context-chevron" />
      </button>
      <SidebarMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        sheet={isMobile}
        ariaLabel={t("project.actions")}
        title={context.displayName}
        items={items}
        cancelLabel={t("sidebar.cancel")}
        onClose={() => setMenu(null)}
        returnFocusTo={menu?.opener ?? null}
        width={264}
      />
    </>
  );
}

// The Git view's two drag widths, remembered per project. The keys the panels
// used before they were project-scoped stay readable, so an existing width is
// not lost when the scoped keys appear.

export type GitPanelPart = "sidebar" | "commit-file";

export const GIT_LEGACY_WIDTH_KEYS: Record<GitPanelPart, string> = {
  sidebar: "pi-star:git-sidebar-width",
  "commit-file": "pi-star:git-commit-file-width",
};

/** `pi-star:git-sidebar-width:/path/to/project` and siblings. */
export function gitPanelStorageKey(part: GitPanelPart, projectKey: string | null | undefined): string {
  return `pi-star:git-${part}-width:${projectKey || "default"}`;
}

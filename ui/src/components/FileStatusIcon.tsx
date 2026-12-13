"use client";

import { fileStatusColor } from "@/lib/file-status";

/**
 * GitHub Desktop's changed-file glyph: a rounded square holding a plus (added
 * or untracked), a dot (modified), a minus (deleted), an arrow (renamed) or an
 * exclamation (conflict).
 *
 * Every list that names a changed file draws this one, so a file reads the same
 * in the explorer, in Git's change list, in a turn's changed files and in the
 * diff header. See `lib/file-status.ts` for the colours.
 */
export function FileStatusIcon({
  status,
  size = 16,
  title,
}: {
  status: string;
  size?: number;
  /** The announced, hovered name — `title`/`aria-label` on a wrapper. */
  title?: string;
}) {
  const added = status === "added" || status === "untracked";
  const deleted = status === "deleted";
  const renamed = status === "renamed" || status === "copied";
  const conflict = status === "conflict";
  const glyph = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, color: fileStatusColor(status) }}
    >
      <rect x="1.6" y="1.6" width="12.8" height="12.8" rx="2.6" stroke="currentColor" strokeWidth="1.3" />
      {added && <path d="M8 4.6v6.8M4.6 8h6.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
      {deleted && <path d="M4.6 8h6.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
      {renamed && <path d="M4.6 8h6.8M8.9 5.6 11.4 8l-2.5 2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />}
      {conflict && (
        <>
          <path d="M8 4.6v4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.1" r="0.85" fill="currentColor" />
        </>
      )}
      {!added && !deleted && !renamed && !conflict && <circle cx="8" cy="8" r="2.4" fill="currentColor" />}
    </svg>
  );
  if (!title) return glyph;
  return (
    <span
      role="img"
      title={title}
      aria-label={title}
      style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}
    >
      {glyph}
    </span>
  );
}

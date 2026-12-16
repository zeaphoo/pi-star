# Git: the Diff view, its tabs and its folds

The project's Git state as the Diff view shows it: repositories, the changes and
history lists, the diff itself (unified or split, folded or expanded) and the
per-file tabs that hold what was opened.

## Repositories and scope

- The repo picker scans the top two levels of the project directory
  (`/api/git/repos`), remembers the selected repo per project, and says so when
  nothing is found. A subdirectory of a repository is never widened into the
  repository: paths are scoped to the project.
- The sidebar is one column shared by Changes and History, so switching tabs never
  jumps its width; the width is persisted per project and opens at 360px, wide
  enough for a grouped path and its `+n -n` counts.

## Changes and History

- Changes groups files into conflicts / staged / unstaged / untracked, and a
  directory row expands into its files (untracked directories arrive folded from
  `git status --porcelain=v2`, and the expansion reads them on demand).
- The list is capped (`filesTruncated`, `untrackedTruncated`); the panel says how
  many it shows instead of pretending it has everything.
- A changed file wears one glyph, `FileStatusIcon`: GitHub Desktop's rounded
  square with a plus (added, untracked), a dot (modified), a minus (deleted), an
  arrow (renamed, copied) or an exclamation (conflict). The explorer's Git
  decorations, this list, a turn's changed files in the transcript and the diff
  header all draw it, and none of them shows `M`/`A`/`D`: `lib/file-status.ts`
  owns the glyph's colours (`--file-status-*`, taken from the status tokens —
  except the conflict's own orange, which no status token supplies) and the name
  it is announced with.
- History lists commits (50 at a time) and shows a commit's message and files;
  the file-list header repeats the commit's or selected range's `+n -n` totals on
  its right, matching the header above. Selecting a file in a commit opens its
  diff in the same pane, with its own tab.
- Push state follows the remote-tracking ref a push would update
  (`origin/<branch>` when present, else the upstream remote's branch), not only
  the configured upstream. History marks each commit not yet on that ref with
  GitHub Desktop's up-arrow pill on the commit row itself — never in the pane
  header. A branch with an `origin` remote but no remote-tracking ref yet marks
  its commits as waiting for the first push; a repository without a remote marks
  none.
- A Shift-click in History selects the run between the anchor and the click. The
  pane reads that run as one net change, from the oldest selected commit's first
  parent (the empty tree when it is a root) to the newest selected commit, so
  the files and the patch are the range's, not a stack of per-commit diffs. A
  run's tab id is its two ends (`oldest..newest`).
- Refresh happens when the Diff tab is actually brought to the front, not when the
  window merely regains focus; a refresh keeps the runs a diff had expanded,
  re-reading them from the file as it is now.

## The diff

- A gap row is drawn only when it stands for something. The patch on screen is
  `-U3`, so its last hunk ends on a full run of context whether or not the file
  continues, and the row that opens the tail is a question the patch alone cannot
  answer: the widest patch (`DIFF_CONTEXT_MAX`) answers it, and a row that hides
  nothing is dropped. A run that patch cannot reach — it was cut short, or it is
  another revision's — keeps its count and loses its arrow, so an unfold row
  never stands there printing no line.
- The same pane serves the working tree, a commit and a single file's diff; the
  pipeline is `GitDiffView` → `DiffFileBody` → `SplitDiffView` (paired rows) with
  `diff-split.ts` pairing additions and deletions and `diff-highlight.ts` marking
  the changed words inside a line. The file viewer's diff tab draws its rows
  through the same `DiffFileBody`, so a file's diff reads the same in both panes.
- Rows are GitHub Desktop's: a changed line wears a full-width band, the unchanged
  lines around it carry a faint wash, and the half a side lacks stays solid grey.
- `@@` headers and the runs a diff leaves out are banner rows (`DiffHunkRow`,
  `DiffGapRow`): a run of twenty lines or fewer opens whole, a longer one offers a
  step from either side, and the lines filled in belong to the hunk they were cut
  from. A header that still hides a run keeps its arrow.
- Diff options are remembered (`diff-options.ts`, `DiffOptionsMenu`): unified or
  split, and hide whitespace changes. The layout does not change with the panel's
  width; a narrow panel shows the same choice, scrolled.
- "Expand all" opens every unchanged run of the file at once and folds them back
  again; a tab keeps the runs it had opened and the line it was scrolled to.
- Binary files show that there is no text diff; an image diff shows the two images
  and their size delta. A patch that is too large says so rather than truncating
  silently.

## Tabs in the diff pane

- The file a diff shows is a tab in the diff's own header row; Changes and History
  share that strip. One file open reads as its path and line totals; several
  shorten to their file names, with the totals of the one on screen.
- A single click opens a slanted preview tab that the next single click takes the
  place of; a double click keeps it. A tab closes with × or a middle click, and its
  neighbour takes over. Closing the last tab returns to "select a file".
- A tab's id is the file's path (`lib/diff-tabs.ts`); the same file from Changes
  and from a commit is one tab, and a revision change remounts it.

Files: `ui/src/components/GitWorkspace.tsx`, `ui/src/components/GitDiffView.tsx`, `ui/src/components/SplitDiffView.tsx`, `ui/src/components/DiffHunkRow.tsx`, `ui/src/components/DiffGapRow.tsx`, `ui/src/components/DiffFoldGlyph.tsx`, `ui/src/components/DiffOptionsMenu.tsx`, `ui/src/lib/diff-split.ts`, `ui/src/lib/diff-highlight.ts`, `ui/src/lib/diff-options.ts`, `ui/src/lib/diff-tabs.ts`, `ui/src/lib/git-workspace.ts`, `ui/src/lib/git-panel-layout.ts`, `ui/src/lib/git-types.ts`

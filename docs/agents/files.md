# Files: the tree, the viewer, tabs and watchers

The project's files: the tree in the code view, the file panel beside the chat, the
viewer (source, diff, previews, in-place editing) and the tabs that hold them.

## One file has one tab id

- A tab's id is `file:<path>` in the artifacts pane and `code:<path>` in the code
  view. The path is normalized with `normalizeFilePathSlashes()` first: a Windows
  drive or UNC path becomes `/`-separated, POSIX paths are left alone (there a
  backslash is a file name).
- Why it matters: the changed-files list opens the server's `C:\p\a.ts` while the
  tree, chat links and the API encode `C:/p/a.ts`. Two spellings meant two tabs of
  one file, a move in the tree (which writes the tree's spelling) missed the tab,
  and the `file:<path>` watch subscription never matched the event.
- `rewriteFileTabPaths()` compares and writes normalized paths; `moveFileDraft()`
  follows the same event, so an edited draft moves with its tab.

## The last three file tabs stay mounted

- The three most recently shown file tabs keep their viewer mounted and hidden
  (`display: none`) in the artifacts pane and in the code view, in the tab bar's
  order (so toggling never reorders the DOM). Going back is instant: no read, no
  highlight, no iframe reload.
- Audio and video are never kept — a hidden player would keep playing with no
  control in sight. An evicted tab remounts from the viewer state it saved.
- A hidden viewer passes `watchEnabled={false}`, so its file subscription stops;
  showing it again re-subscribes and re-reads if the file changed.
- Which tabs are kept lives in `updateKeptFileTabIds()`; it returns the same array
  identity when nothing moved, so the caller's effect does not loop.

## Viewer state

- `viewerRevision` guards against a stale unmount cleanup writing the closed tab
  back: `saveFileViewerState()` only accepts the revision the viewer rendered in.
- A viewer saves on scroll (`onStateChange`) and on unmount. Its scroll, wrap
  choice and display mode come back with the tab; a line link clears them and
  starts at the link's lines.

## In-place editing

- One existing text file, one save. The editor is CodeMirror, lazily loaded; a
  binary file, a symlink, a `.git` path or a file outside the project is refused
  (outside the project needs a confirmation).
- A save that finds the file changed on disk is a 409 with Reload / Copy text —
  never a merge, never a silent overwrite. The agent's writes are independent: a
  running agent is only flagged in the editor.
- Drafts live in `file-edit-drafts.ts`, keyed by path, so they survive a tab close
  and follow a rename.

## Watching and links

- A viewer subscribes to the `file:<path>` channel of the stream bus; the channel
  carries size/mtime changes and the viewer re-reads only when the version moved.
- Local links in Markdown (`path`, `path:42`, `path#L10-L20`) open in the viewer;
  `#L10-20`, `#L10-L20` and `path:42` all resolve to the same line target. A link
  outside the project is offered, never followed silently.
- Uploads report per-file conflicts rather than overwriting; the dialog offers
  overwrite or skip, never a silent replace.

Files: `ui/src/components/FileExplorer.tsx`, `ui/src/components/FileViewer.tsx`, `ui/src/components/FileEditor.tsx`, `ui/src/components/FileCodeEditor.tsx`, `ui/src/components/SessionArtifactsPane.tsx`, `ui/src/components/CodeWorkspace.tsx`, `ui/src/components/file-tab-state.ts`, `ui/src/components/DirectoryPicker.tsx`, `ui/src/lib/file-paths.ts`, `ui/src/lib/file-types.ts`, `ui/src/lib/file-links.ts`, `ui/src/lib/file-viewer-state.ts`, `ui/src/lib/file-edit-drafts.ts`, `ui/src/lib/file-version.ts`, `ui/src/lib/file-tree-expansion.ts`, `ui/src/lib/file-tree-visibility.ts`, `ui/src/lib/file-upload-client.ts`, `ui/src/lib/session-artifacts.ts`

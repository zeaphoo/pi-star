export type GitFileStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflict";

export type GitFileKind = "file" | "directory";

export type GitDiffKind =
  | "text"
  | "binary"
  | "too_large"
  | "directory"
  | "no_changes"
  | "unsupported";

export interface GitFileStatus {
  filePath: string;
  status: GitFileStatusKind;
  code: "M" | "A" | "D" | "R" | "U" | "C";
  indexStatus: string;
  worktreeStatus: string;
  /** Renames only: the path the file moved from. */
  originalPath?: string | null;
  /** Directories only appear when the untracked list was capped. */
  kind?: GitFileKind;
}

export interface GitStatusResponse {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  branch?: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  stagedCount?: number;
  unstagedCount?: number;
  untrackedCount?: number;
  conflictsCount?: number;
  files: GitFileStatus[];
  /** The server capped `files` because the change list was too large. */
  filesTruncated?: boolean;
  /** The untracked enumeration was capped; directories can be expanded. */
  untrackedTruncated?: boolean;
  additions: number;
  deletions: number;
}

export interface GitRepo {
  path: string;
  name: string;
  relativePath: string;
  isCurrent: boolean;
}

export interface GitHistoryCommit {
  sha: string;
  shortSha: string;
  parents: string[];
  author: string;
  authorEmail: string;
  date: string;
  subject: string;
  refs: string[];
}

export interface GitCommitFile {
  path: string;
  oldPath?: string | null;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface GitCommitDetail extends GitHistoryCommit {
  body: string;
  additions: number;
  deletions: number;
  files: GitCommitFile[];
}

export interface GitFileDiffResponse {
  supported: boolean;
  kind?: GitDiffKind;
  status?: GitFileStatusKind;
  patch?: string;
  additions?: number;
  deletions?: number;
  /** The patch was cut at the server's byte cap. */
  truncated?: boolean;
}

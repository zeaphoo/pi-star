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
  code: "M" | "A" | "D" | "R" | "T" | "U" | "C";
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
  /** The remote-tracking ref a push would update, e.g. `origin/main`. */
  pushTarget?: string | null;
  /** The remote-tracking ref exists; false means the branch has not been pushed. */
  pushPublished?: boolean;
  /** Local commits the remote-tracking ref does not contain. */
  pushAhead?: number;
  /** Remote commits HEAD does not contain. */
  pushBehind?: number;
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
  /** This commit is on HEAD but not yet on the branch's remote origin ref. */
  unpushed?: boolean;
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

/** A Shift-clicked run of commits, read as one net change. */
export interface GitCommitRangeDetail {
  oldest: string;
  newest: string;
  /** The oldest commit's first parent; absent when the range starts at a root. */
  base?: string | null;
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
  source?: "git" | "checkpoint";
  rev?: string;
}

/** One changed file in a turn checkpoint record. */
export interface CheckpointFileChange {
  filePath: string;
  status: string;
  originalPath?: string | null;
}

/** The turn checkpoint fields the chat renders and maps to an answer. */
export interface TurnCheckpointSummary {
  afterEntryId: string;
  oid: string;
  turn?: number;
  files?: CheckpointFileChange[] | null;
}

/** One turn's commit metadata, from the session's checkpoint list. */
export interface CheckpointTurn {
  oid: string;
  shortOid: string;
  parent?: string | null;
  turn: number;
  afterEntryId?: string | null;
  kind: "baseline" | "turn";
  createdAt: string;
  message: string;
  /** Embedded at commit time; older records omit it and can be read from status. */
  files?: CheckpointFileChange[] | null;
}

export interface CheckpointListResponse {
  enabled: boolean;
  state:
    | "ready"
    | "initializing"
    | "foreign-repository"
    | "ancestor-repository"
    | "unsupported"
    | "error";
  cwd: string;
  baseline?: string | null;
  latest?: string | null;
  turn: number;
  turns: CheckpointTurn[];
  truncated: boolean;
  error?: string | null;
}

/** A checkpoint diff needs the session and turn oid, not the Git working tree. */
export interface CheckpointDiffSource {
  sessionId: string;
  oid: string;
}

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use anyhow::{Result, anyhow};
use serde::Serialize;

use pi_star_tools::utils::process::{output_with_timeout, output_with_timeout_capped};

/// Deadline for read-only git queries (status, rev-parse, diff, history).
/// macOS volumes with iCloud/network I/O can leave `git` stuck indefinitely.
pub const GIT_TIMEOUT: Duration = Duration::from_secs(12);
/// Worktree add/remove checks out files and may legitimately take longer.
const WORKTREE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub file_path: String,
    pub status: String,
    pub code: String,
    pub index_status: String,
    pub worktree_status: String,
    /// The path a rename moved the file from, so the UI can read `old → new`
    /// instead of only the current path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
    /// `file` or `directory`. Directories only appear when the untracked list
    /// was capped and falls back to collapsed entries the client can expand.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResponse {
    pub is_git_repository: bool,
    pub repository_root: Option<String>,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The remote-tracking ref a push would update, e.g. `origin/main`.
    pub push_target: Option<String>,
    /// Whether the remote-tracking ref exists; false means the branch has not
    /// been pushed to its remote yet.
    pub push_published: bool,
    /// Local commits the remote-tracking ref does not contain.
    pub push_ahead: u32,
    /// Remote commits HEAD does not contain.
    pub push_behind: u32,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub untracked_count: u32,
    pub conflicts_count: u32,
    pub files: Vec<GitFileStatus>,
    /// More changed files existed than were returned; `files` is capped so a
    /// huge untracked tree cannot freeze the renderer.
    pub files_truncated: bool,
    /// The untracked enumeration hit its byte or row cap. `untrackedCount` is
    /// then a lower bound and the list ends with expandable directory rows.
    pub untracked_truncated: bool,
    pub additions: u64,
    pub deletions: u64,
}

/// How many tracked file records one status response may carry.
const MAX_STATUS_FILES: usize = 2_000;
/// How many untracked file records one status response may carry.
const MAX_UNTRACKED_FILES: usize = 2_000;
/// Hard cap on the stdout kept from the tracked status call.
const MAX_STATUS_BYTES: usize = 2 * 1024 * 1024;
/// Hard cap on the stdout kept from the untracked enumeration.
const MAX_UNTRACKED_BYTES: usize = 2 * 1024 * 1024;
/// How many files one directory expansion may return.
const MAX_DIR_FILES: usize = 500;
/// Hard cap on one directory expansion's stdout.
const MAX_DIR_BYTES: usize = 1024 * 1024;
/// How large a patch may be before it is returned as a truncated prefix.
const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
/// How large one file version may be when previewing an image.
const MAX_BLOB_BYTES: usize = 24 * 1024 * 1024;

/// How large a new (untracked) file may be and still be shown as a diff. A
/// tracked file's diff comes from git and is bounded by what changed, never by
/// the file's size; only a new file has to be read whole, so only that read is
/// capped. pi-web caps it at its 256 KiB text preview.
const MAX_UNTRACKED_DIFF_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResponse {
    pub supported: bool,
    /// `text`, `binary`, `too_large`, `directory`, `no_changes`, or
    /// `unsupported`. `supported` is kept for older clients.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    /// The patch was cut at [`MAX_DIFF_BYTES`].
    pub truncated: bool,
}

impl GitDiffResponse {
    fn empty(kind: &str, status: Option<&str>) -> Self {
        Self {
            supported: false,
            kind: kind.to_string(),
            status: status.map(str::to_owned),
            patch: None,
            additions: 0,
            deletions: 0,
            truncated: false,
        }
    }
}

#[derive(Debug, Clone)]
struct PorcelainEntry {
    path: String,
    original_path: Option<String>,
    index_status: String,
    worktree_status: String,
    is_directory: bool,
}

impl PorcelainEntry {
    fn untracked(path: String, is_directory: bool) -> Self {
        Self {
            path,
            original_path: None,
            index_status: "?".to_string(),
            worktree_status: "?".to_string(),
            is_directory,
        }
    }
}

pub fn status(cwd: &Path) -> GitStatusResponse {
    status_with_stats(cwd, false)
}

/// Read the working tree's status. `include_stats` runs the whole-repository
/// `git diff --numstat HEAD`; only the file explorer's `+N/-N` summary needs
/// it, so the changes tab leaves it off.
pub fn status_with_stats(cwd: &Path, include_stats: bool) -> GitStatusResponse {
    let Some(root) = repository_root(cwd) else {
        return GitStatusResponse {
            is_git_repository: false,
            repository_root: None,
            branch: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            push_target: None,
            push_published: false,
            push_ahead: 0,
            push_behind: 0,
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
            conflicts_count: 0,
            files: Vec::new(),
            files_truncated: false,
            untracked_truncated: false,
            additions: 0,
            deletions: 0,
        };
    };
    let PorcelainV2 {
        branch,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        conflicts,
        entries,
        truncated: tracked_output_truncated,
        ..
    } = read_porcelain_v2(&root);

    let tracked_truncated = tracked_output_truncated || entries.len() > MAX_STATUS_FILES;
    let mut all = entries
        .into_iter()
        .take(MAX_STATUS_FILES)
        .collect::<Vec<_>>();
    let (mut untracked, untracked_truncated) = read_untracked_entries(&root);
    // `.fodelta/` is pi-star's own metadata. Default `init` adds it to Git's
    // local exclude, but that write can fail (read-only .git, non-Git cwd), so
    // filter it here as well as in the UI.
    untracked.retain(|entry| !is_fodelta_path(cwd, &root, &entry.path));
    all.retain(|entry| !is_fodelta_path(cwd, &root, &entry.path));
    untracked.truncate(MAX_UNTRACKED_FILES);
    let untracked_count = untracked.len() as u32;
    all.extend(untracked);
    all.sort_by(|left, right| left.path.cmp(&right.path));

    let mut files = Vec::with_capacity(all.len());
    for entry in all {
        let file_path = root.join(&entry.path);
        let relative = file_path.strip_prefix(cwd).unwrap_or(&file_path);
        let file_path = cwd.join(relative).to_string_lossy().into_owned();
        let (status, code) = classify(&entry.index_status, &entry.worktree_status);
        files.push(GitFileStatus {
            file_path,
            status: status.to_string(),
            code: code.to_string(),
            index_status: entry.index_status,
            worktree_status: entry.worktree_status,
            original_path: entry.original_path,
            kind: if entry.is_directory {
                "directory".to_string()
            } else {
                "file".to_string()
            },
        });
    }
    let (additions, deletions) = if include_stats {
        numstat(&root)
    } else {
        (0, 0)
    };
    let push = push_state(&root, branch.as_deref(), upstream.as_deref());
    GitStatusResponse {
        is_git_repository: true,
        repository_root: Some(root.to_string_lossy().into_owned()),
        branch,
        upstream,
        ahead,
        behind,
        push_target: push.target,
        push_published: push.published,
        push_ahead: push.ahead,
        push_behind: push.behind,
        staged_count: staged,
        unstaged_count: unstaged,
        untracked_count,
        conflicts_count: conflicts,
        files,
        files_truncated: tracked_truncated || untracked_truncated,
        untracked_truncated,
        additions,
        deletions,
    }
}

pub fn diff(cwd: &Path, file_path: &Path) -> GitDiffResponse {
    diff_scoped(cwd, file_path, "all")
}

pub fn diff_scoped(cwd: &Path, file_path: &Path, scope: &str) -> GitDiffResponse {
    diff_scoped_with_context(cwd, file_path, scope, 3)
}

pub fn diff_scoped_with_context(
    cwd: &Path,
    file_path: &Path,
    scope: &str,
    context: u32,
) -> GitDiffResponse {
    diff_scoped_with_origin(cwd, file_path, None, scope, context)
}

/// Like [`diff_scoped_with_context`], but with the path a rename came from.
///
/// `git status -- <new path>` cannot pair a rename (the old path is not in the
/// pathspec), so it reports an added file and the diff would name `/dev/null`
/// as its source. The status list already knows the original path; passing it
/// here lets git diff both sides as the rename it is.
pub fn diff_scoped_with_origin(
    cwd: &Path,
    file_path: &Path,
    old_path: Option<&Path>,
    scope: &str,
    context: u32,
) -> GitDiffResponse {
    diff_scoped_with_origin_and_whitespace(cwd, file_path, old_path, scope, context, false)
}

/// [`diff_scoped_with_origin`] with `--ignore-all-space`, for Diff Options ›
/// Hide whitespace changes.
pub fn diff_scoped_with_origin_and_whitespace(
    cwd: &Path,
    file_path: &Path,
    old_path: Option<&Path>,
    scope: &str,
    context: u32,
    ignore_whitespace: bool,
) -> GitDiffResponse {
    let unified = format!("--unified={}", context.min(500));
    let Some(root) =
        repository_root(cwd).or_else(|| repository_root(file_path.parent().unwrap_or(cwd)))
    else {
        return GitDiffResponse::empty("unsupported", None);
    };
    // `git` answers in its own spelling (long path, forward slashes) while a
    // caller may hold a short 8.3 or backslash spelling. Resolve both before
    // asking whether the target is inside the repository.
    let root = crate::config::simplify_path(&root);
    let resolved_root = crate::file_access::resolve_existing(&root);
    let resolved_file = crate::file_access::resolve_existing(file_path);
    if resolved_file.is_dir() {
        return GitDiffResponse::empty("directory", None);
    }
    let Ok(relative) = resolved_file.strip_prefix(&resolved_root) else {
        return GitDiffResponse::empty("unsupported", None);
    };
    let relative = relative.to_string_lossy().replace('\\', "/");
    let old_relative = old_path
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .filter(|path| {
            !path.is_empty()
                && path != &relative
                && Path::new(path).components().all(|part| {
                    matches!(
                        part,
                        std::path::Component::Normal(_) | std::path::Component::CurDir
                    )
                })
        });
    // Only ask git about this one path. The previous implementation ran a
    // whole-repository `git status` on every file click just to find this row.
    let Some(entry) = read_porcelain_scoped(&root, &relative) else {
        return GitDiffResponse::empty(
            if resolved_file.exists() {
                "no_changes"
            } else {
                "unsupported"
            },
            None,
        );
    };
    let (mut status, _) = classify(&entry.index_status, &entry.worktree_status);
    if status == "untracked" {
        if scope == "staged" {
            return GitDiffResponse::empty("no_changes", Some(status));
        }
        // A new file's diff is its whole content, so the read is bounded: a
        // multi-gigabyte log would otherwise be read and copied into a patch.
        let too_large = std::fs::metadata(&resolved_file)
            .map(|metadata| metadata.len() > MAX_UNTRACKED_DIFF_BYTES)
            .unwrap_or(false);
        if too_large {
            return GitDiffResponse::empty("too_large", Some(status));
        }
        let Ok(bytes) = std::fs::read(&resolved_file) else {
            return GitDiffResponse::empty("unsupported", Some(status));
        };
        let Ok(content) = String::from_utf8(bytes) else {
            return GitDiffResponse::empty("binary", Some(status));
        };
        if content.as_bytes().contains(&0) {
            return GitDiffResponse::empty("binary", Some(status));
        }
        let patch = added_patch(&relative, &content);
        let (additions, deletions) = patch_stats(&patch);
        return GitDiffResponse {
            supported: true,
            kind: "text".to_string(),
            status: Some(status.to_string()),
            patch: Some(patch),
            additions,
            deletions,
            truncated: false,
        };
    }
    let paths = match old_relative.or_else(|| {
        entry
            .original_path
            .clone()
            .filter(|original| original != &relative)
    }) {
        Some(original) => {
            // The scoped status could not pair the rename; the caller did.
            if status == "added" {
                status = "renamed";
            }
            vec![original, relative.clone()]
        }
        None => vec![relative.clone()],
    };
    let mut args = vec![
        "diff".to_string(),
        "--no-color".to_string(),
        "--no-ext-diff".to_string(),
        unified,
    ];
    if ignore_whitespace {
        args.push("--ignore-all-space".to_string());
    }
    match scope {
        "staged" => args.push("--cached".to_string()),
        "unstaged" => {}
        _ => args.push("HEAD".to_string()),
    }
    args.push("--".to_string());
    args.extend(paths);
    let Some((patch, truncated)) = capped_text(&root, &args, MAX_DIFF_BYTES) else {
        return GitDiffResponse::empty("unsupported", Some(status));
    };
    if !patch.contains("\n@@ ") {
        let kind = if patch.contains("Binary files") || patch.contains("GIT binary patch") {
            "binary"
        } else {
            "no_changes"
        };
        return GitDiffResponse::empty(kind, Some(status));
    }
    let (additions, deletions) = patch_stats(&patch);
    GitDiffResponse {
        supported: true,
        kind: "text".to_string(),
        status: Some(status.to_string()),
        patch: Some(patch),
        additions,
        deletions,
        truncated,
    }
}

/// Run a git command and keep at most `max_bytes` of stdout.
fn capped_text(root: &Path, args: &[String], max_bytes: usize) -> Option<(String, bool)> {
    let mut command = Command::new("git");
    command.arg("-C").arg(root).args(args).env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout_capped(&mut command, GIT_TIMEOUT, max_bytes).ok()?;
    if !output.status.success() {
        return None;
    }
    Some((
        String::from_utf8_lossy(&output.stdout).into_owned(),
        output.truncated,
    ))
}

pub(crate) fn patch_stats(patch: &str) -> (u64, u64) {
    let mut additions = 0;
    let mut deletions = 0;
    for line in patch.lines() {
        if line.starts_with("+++") || line.starts_with("---") {
            continue;
        }
        if line.starts_with('+') {
            additions += 1;
        } else if line.starts_with('-') {
            deletions += 1;
        }
    }
    (additions, deletions)
}

/// Is `value` safe to use as a revision prefix in `<rev>:<path>`? Commits and
/// their parents (`<sha>^`) are what the image history needs, but branch and
/// tag names are accepted too. A leading `-` is refused so `git show` cannot
/// read the value as an option.
pub fn is_revision(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '^' | '~' | '.' | '/' | '_' | '-'))
}

/// Read one version of a repository file for an image preview: the working
/// tree, the index (`:<path>`), `HEAD:<path>`, or a commit (`<sha>:<path>`).
/// Binary only, and bounded so a huge asset cannot be copied into memory.
pub fn blob(root: &Path, relative: &str, rev: &str) -> Option<Vec<u8>> {
    if relative.is_empty()
        || Path::new(relative).components().any(|part| {
            !matches!(
                part,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
    {
        return None;
    }
    if rev == "worktree" {
        let canonical_root = fs::canonicalize(root).ok()?;
        let path = fs::canonicalize(canonical_root.join(relative)).ok()?;
        // A symlink inside the repository must not read a file outside it.
        if !path.starts_with(&canonical_root) {
            return None;
        }
        let metadata = fs::metadata(&path).ok()?;
        if !metadata.is_file() || metadata.len() > MAX_BLOB_BYTES as u64 {
            return None;
        }
        return fs::read(path).ok();
    }
    let spec = match rev {
        "head" => format!("HEAD:{relative}"),
        "index" => format!(":{relative}"),
        value if is_revision(value) => format!("{value}:{relative}"),
        _ => return None,
    };
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(root)
        .args(["show", &spec])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout_capped(&mut command, GIT_TIMEOUT, MAX_BLOB_BYTES).ok()?;
    if !output.status.success() || output.truncated {
        return None;
    }
    Some(output.stdout)
}

fn added_patch(path: &str, content: &str) -> String {
    let has_trailing = content.ends_with('\n');
    let mut lines: Vec<&str> = content.split('\n').collect();
    if has_trailing {
        lines.pop();
    }
    let body = lines
        .iter()
        .map(|line| format!("+{line}"))
        .collect::<Vec<_>>()
        .join("\n");
    let no_newline = if !has_trailing && !lines.is_empty() {
        "\n\\ No newline at end of file"
    } else {
        ""
    };
    format!(
        "diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{} @@\n{body}{no_newline}",
        lines.len()
    )
}

fn is_fodelta_path(cwd: &Path, root: &Path, path: &str) -> bool {
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let Ok(relative) = cwd.strip_prefix(&root) else {
        return false;
    };
    let mut prefix = relative.to_string_lossy().replace('\\', "/");
    if !prefix.is_empty() {
        prefix.push('/');
    }
    prefix.push_str(".fodelta");
    path == prefix || path.starts_with(&format!("{prefix}/"))
}

fn classify(index: &str, worktree: &str) -> (&'static str, &'static str) {
    let pair = format!("{index}{worktree}");
    if pair == "??" {
        ("untracked", "U")
    } else if ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].contains(&pair.as_str())
        || pair.contains('U')
    {
        ("conflict", "C")
    } else if pair.contains('D') {
        ("deleted", "D")
    } else if pair.contains('R') || pair.contains('C') {
        ("renamed", "R")
    } else if pair.contains('A') {
        ("added", "A")
    } else {
        ("modified", "M")
    }
}

/// Split NUL-delimited git output. When the reader was stopped at its byte
/// cap the last record may be half-written, so drop it.
fn complete_records(text: String, truncated: bool) -> Vec<String> {
    let text = if truncated && !text.ends_with('\0') {
        match text.rfind('\0') {
            Some(index) => text[..index].to_string(),
            None => String::new(),
        }
    } else {
        text
    };
    text.split('\0')
        .filter(|record| !record.is_empty())
        .map(str::to_owned)
        .collect()
}

fn untracked_entry(path: String) -> PorcelainEntry {
    let is_directory = path.ends_with('/');
    PorcelainEntry::untracked(path.trim_end_matches('/').to_string(), is_directory)
}

fn read_untracked_paths(root: &Path) -> (Vec<String>, bool) {
    let args = ["ls-files", "--others", "--exclude-standard", "-z"]
        .map(String::from)
        .to_vec();
    let Some((text, truncated)) = capped_text(root, &args, MAX_UNTRACKED_BYTES) else {
        return (Vec::new(), false);
    };
    let paths = complete_records(text, truncated);
    let row_truncated = paths.len() > MAX_UNTRACKED_FILES;
    (
        paths.into_iter().take(MAX_UNTRACKED_FILES).collect(),
        truncated || row_truncated,
    )
}

fn read_untracked_directories(root: &Path) -> (Vec<String>, bool) {
    let args = [
        "ls-files",
        "--others",
        "--exclude-standard",
        "--directory",
        "-z",
    ]
    .map(String::from)
    .to_vec();
    let Some((text, truncated)) = capped_text(root, &args, MAX_UNTRACKED_BYTES) else {
        return (Vec::new(), false);
    };
    let mut paths = complete_records(text, truncated)
        .into_iter()
        .map(|path| path.trim_end_matches('/').to_string())
        .collect::<Vec<_>>();
    let row_truncated = paths.len() > MAX_UNTRACKED_FILES;
    paths.truncate(MAX_UNTRACKED_FILES);
    (paths, truncated || row_truncated)
}

/// Enumerate untracked files. `git status -unormal` collapses a directory into
/// one row; `ls-files --others` gives the per-file list GitHub Desktop shows.
/// The list is bounded by bytes and rows; when either cap hits, the partial
/// prefix is replaced by top-level files plus collapsed directories so the
/// client can expand what it needs.
fn read_untracked_entries(root: &Path) -> (Vec<PorcelainEntry>, bool) {
    let (paths, truncated) = read_untracked_paths(root);
    if !truncated {
        return (paths.into_iter().map(untracked_entry).collect(), false);
    }
    let mut entries = paths
        .into_iter()
        .filter(|path| !path.contains('/'))
        .map(untracked_entry)
        .collect::<Vec<_>>();
    let (directories, _) = read_untracked_directories(root);
    entries.extend(
        directories
            .into_iter()
            .map(|path| PorcelainEntry::untracked(path, true)),
    );
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    entries.dedup_by(|left, right| left.path == right.path);
    entries.truncate(MAX_UNTRACKED_FILES);
    (entries, true)
}

/// List the untracked files under one directory, for the client's on-demand
/// expansion of a collapsed row.
pub fn untracked_in_dir(repo_root: &Path, dir: &Path, limit: usize) -> (Vec<GitFileStatus>, bool) {
    let limit = limit.clamp(1, MAX_DIR_FILES);
    let Ok(relative) = dir.strip_prefix(repo_root) else {
        return (Vec::new(), false);
    };
    let mut relative = relative.to_string_lossy().replace('\\', "/");
    if !relative.is_empty() && !relative.ends_with('/') {
        relative.push('/');
    }
    let mut args = vec![
        "ls-files".to_string(),
        "--others".to_string(),
        "--exclude-standard".to_string(),
        "-z".to_string(),
    ];
    if !relative.is_empty() {
        args.push("--".to_string());
        args.push(relative);
    }
    let Some((text, capped)) = capped_text(repo_root, &args, MAX_DIR_BYTES) else {
        return (Vec::new(), false);
    };
    // A nested repository (or anything else git refuses to descend into) comes
    // back as `dir/`; expanding it again would just repeat the same row.
    let paths = complete_records(text, capped)
        .into_iter()
        .filter(|path| !path.ends_with('/'))
        .collect::<Vec<_>>();
    let row_truncated = paths.len() > limit;
    let files = paths
        .into_iter()
        .take(limit)
        .map(|path| {
            let absolute = repo_root.join(&path);
            GitFileStatus {
                file_path: absolute.to_string_lossy().into_owned(),
                status: "untracked".to_string(),
                code: "A".to_string(),
                index_status: "?".to_string(),
                worktree_status: "?".to_string(),
                original_path: None,
                kind: "file".to_string(),
            }
        })
        .collect();
    (files, capped || row_truncated)
}

fn read_porcelain_scoped(root: &Path, relative: &str) -> Option<PorcelainEntry> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(root)
        .args([
            "status",
            "--porcelain=v2",
            "--find-renames",
            "--untracked-files=normal",
            "-z",
            "--",
            relative,
        ])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, GIT_TIMEOUT).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut records = text.split('\0');
    while let Some(record) = records.next() {
        if record.is_empty() || record.starts_with('#') {
            continue;
        }
        if let Some(entry) = parse_v2_entry(record, &mut records) {
            return Some(entry);
        }
    }
    None
}

fn numstat(root: &Path) -> (u64, u64) {
    let Ok(text) = git_text(
        root,
        &[
            "diff".to_string(),
            "--numstat".to_string(),
            "HEAD".to_string(),
        ],
    ) else {
        return (0, 0);
    };
    let mut additions = 0;
    let mut deletions = 0;
    for line in text.lines() {
        let mut parts = line.split('\t');
        if let (Some(a), Some(d)) = (parts.next(), parts.next()) {
            additions += a.parse::<u64>().unwrap_or(0);
            deletions += d.parse::<u64>().unwrap_or(0);
        }
    }
    (additions, deletions)
}

pub fn repository_root(dir: &Path) -> Option<PathBuf> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--show-toplevel"])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, GIT_TIMEOUT).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then(|| PathBuf::from(text))
}

fn git_text(root: &Path, args: &[String]) -> Result<String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(root).args(args).env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, GIT_TIMEOUT)?;
    if !output.status.success() {
        return Err(anyhow!("git command failed"));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub is_main: bool,
    pub bare: bool,
}

pub fn list_worktrees(cwd: &Path) -> Vec<WorktreeInfo> {
    let Ok(text) = git_text(
        cwd,
        &[
            "worktree".to_string(),
            "list".to_string(),
            "--porcelain".to_string(),
        ],
    ) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    let mut current: Option<WorktreeInfo> = None;
    for line in text.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(info) = current.take() {
                result.push(info);
            }
            current = Some(WorktreeInfo {
                path: path.to_string(),
                branch: None,
                head: None,
                is_main: result.is_empty(),
                bare: false,
            });
        } else if let Some(head) = line.strip_prefix("HEAD ") {
            if let Some(info) = current.as_mut() {
                info.head = Some(head.to_string());
            }
        } else if let Some(branch) = line.strip_prefix("branch ") {
            if let Some(info) = current.as_mut() {
                info.branch = Some(branch.trim_start_matches("refs/heads/").to_string());
            }
        } else if line == "bare" {
            if let Some(info) = current.as_mut() {
                info.bare = true;
            }
        }
    }
    if let Some(info) = current {
        result.push(info);
    }
    result
}

pub fn add_worktree(cwd: &Path, path: &Path, branch: &str, create_branch: bool) -> Result<()> {
    let mut args = vec![
        "worktree".to_string(),
        "add".to_string(),
        path.to_string_lossy().into_owned(),
    ];
    if create_branch {
        args.push("-b".to_string());
        args.push(branch.to_string());
    } else {
        args.push(branch.to_string());
    }
    let mut command = Command::new("git");
    command.arg("-C").arg(cwd).args(&args).env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, WORKTREE_TIMEOUT)?;
    if !output.status.success() {
        return Err(anyhow!(
            String::from_utf8_lossy(&output.stderr).trim().to_string()
        ));
    }
    Ok(())
}

pub fn remove_worktree(cwd: &Path, path: &Path, force: bool) -> Result<()> {
    let mut args = vec!["worktree".to_string(), "remove".to_string()];
    if force {
        args.push("--force".to_string());
    }
    args.push(path.to_string_lossy().into_owned());
    let mut command = Command::new("git");
    command.arg("-C").arg(cwd).args(&args).env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, WORKTREE_TIMEOUT)?;
    if !output.status.success() {
        return Err(anyhow!(
            String::from_utf8_lossy(&output.stderr).trim().to_string()
        ));
    }
    Ok(())
}

/// How far HEAD is from the remote-tracking branch a push would update.
/// `origin` is preferred, matching GitHub Desktop; when a repository has no
/// remote named `origin`, the configured upstream's remote stands in.
#[derive(Debug, Clone, Default)]
struct PushState {
    /// The remote-tracking ref without its `refs/remotes/` prefix, e.g.
    /// `origin/main`.
    target: Option<String>,
    /// The remote-tracking ref exists. A branch not yet pushed has no ref, and
    /// every commit on it is waiting for that first push.
    published: bool,
    ahead: u32,
    behind: u32,
}

fn parse_git_count(text: &str) -> u32 {
    text.trim().parse().unwrap_or(0)
}

fn remote_exists(root: &Path, remote: &str) -> bool {
    git_text(
        root,
        &[
            "remote".to_string(),
            "get-url".to_string(),
            remote.to_string(),
        ],
    )
    .is_ok()
}

fn push_state(root: &Path, branch: Option<&str>, upstream: Option<&str>) -> PushState {
    let Some(branch) = branch
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "(detached)" && *value != "HEAD")
    else {
        return PushState::default();
    };
    let upstream = upstream.map(str::trim).filter(|value| !value.is_empty());
    let upstream_remote = upstream.and_then(|value| value.split_once('/'));
    let remote = if remote_exists(root, "origin") {
        "origin"
    } else if let Some((remote, _)) =
        upstream_remote.filter(|(remote, _)| remote_exists(root, remote))
    {
        remote
    } else {
        return PushState::default();
    };
    let target_branch = upstream_remote
        .filter(|(upstream_remote, _)| *upstream_remote == remote)
        .map(|(_, branch)| branch)
        .unwrap_or(branch);
    let target = format!("{remote}/{target_branch}");
    let tracking = format!("refs/remotes/{target}");
    let published = git_text(
        root,
        &[
            "rev-parse".to_string(),
            "--verify".to_string(),
            "--quiet".to_string(),
            tracking.clone(),
        ],
    )
    .is_ok();
    if published {
        let ahead = git_text(
            root,
            &[
                "rev-list".to_string(),
                "--count".to_string(),
                format!("{tracking}..HEAD"),
            ],
        )
        .map(|text| parse_git_count(&text))
        .unwrap_or(0);
        let behind = git_text(
            root,
            &[
                "rev-list".to_string(),
                "--count".to_string(),
                format!("HEAD..{tracking}"),
            ],
        )
        .map(|text| parse_git_count(&text))
        .unwrap_or(0);
        PushState {
            target: Some(target),
            published: true,
            ahead,
            behind,
        }
    } else {
        let ahead = git_text(
            root,
            &[
                "rev-list".to_string(),
                "--count".to_string(),
                "HEAD".to_string(),
            ],
        )
        .map(|text| parse_git_count(&text))
        .unwrap_or(0);
        PushState {
            target: Some(target),
            published: false,
            ahead,
            behind: 0,
        }
    }
}

/// The commits on HEAD the push target does not contain. One `rev-list` answers
/// every row of the History page instead of asking Git once per commit.
struct UnpushedCommits {
    all: bool,
    shas: HashSet<String>,
}

impl UnpushedCommits {
    fn contains(&self, sha: &str) -> bool {
        self.all || self.shas.contains(sha)
    }
}

/// Keep a little more than the history list can show at once, so a long
/// unpushed branch still marks the commits on screen.
const MAX_UNPUSHED_BYTES: usize = 2 * 1024 * 1024;

fn unpushed_commits(root: &Path, branch: Option<&str>, upstream: Option<&str>) -> UnpushedCommits {
    let state = push_state(root, branch, upstream);
    let Some(target) = state.target else {
        return UnpushedCommits {
            all: false,
            shas: HashSet::new(),
        };
    };
    if !state.published {
        return UnpushedCommits {
            all: state.ahead > 0,
            shas: HashSet::new(),
        };
    }
    if state.ahead == 0 {
        return UnpushedCommits {
            all: false,
            shas: HashSet::new(),
        };
    }
    let args = vec![
        "rev-list".to_string(),
        format!("refs/remotes/{target}..HEAD"),
    ];
    let Some((text, _)) = capped_text(root, &args, MAX_UNPUSHED_BYTES) else {
        return UnpushedCommits {
            all: false,
            shas: HashSet::new(),
        };
    };
    UnpushedCommits {
        all: false,
        shas: text
            .lines()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepo {
    pub path: String,
    pub name: String,
    pub relative_path: String,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryCommit {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    pub date: String,
    pub subject: String,
    pub refs: Vec<String>,
    /// This commit is on HEAD but not yet on the branch's remote origin ref.
    pub unpushed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetail {
    #[serde(flatten)]
    pub commit: GitHistoryCommit,
    pub body: String,
    pub additions: u64,
    pub deletions: u64,
    pub files: Vec<GitCommitFile>,
}

/// The net change of a run of commits: everything from the oldest selected
/// commit's first parent (the empty tree when that commit is a root) to the
/// newest selected commit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitRangeDetail {
    pub oldest: String,
    pub newest: String,
    /// The oldest commit's first parent; `None` when the range starts at a root
    /// commit and therefore at the empty tree.
    pub base: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    pub files: Vec<GitCommitFile>,
}

#[derive(Debug, Default)]
struct PorcelainV2 {
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    staged: u32,
    unstaged: u32,
    untracked: u32,
    conflicts: u32,
    entries: Vec<PorcelainEntry>,
    /// The status output was cut at the byte cap.
    truncated: bool,
}

fn split_xy(xy: &str) -> (String, String) {
    let mut chars = xy.chars();
    let index = chars.next().unwrap_or('.');
    let worktree = chars.next().unwrap_or('.');
    let normalize = |c: char| if c == '.' { ' ' } else { c };
    (
        normalize(index).to_string(),
        normalize(worktree).to_string(),
    )
}

fn count_entry(result: &mut PorcelainV2, entry: &PorcelainEntry) {
    if entry.index_status == "?" {
        result.untracked += 1;
        return;
    }
    if entry.index_status == "U" || entry.worktree_status == "U" {
        result.conflicts += 1;
        return;
    }
    if entry.index_status != " " {
        result.staged += 1;
    }
    if entry.worktree_status != " " {
        result.unstaged += 1;
    }
}

fn parse_v2_entry(record: &str, records: &mut std::str::Split<'_, char>) -> Option<PorcelainEntry> {
    let mut entry = match record.as_bytes()[0] {
        b'1' => {
            let parts: Vec<&str> = record.splitn(9, ' ').collect();
            if parts.len() < 9 {
                return None;
            }
            let (index, worktree) = split_xy(parts[1]);
            PorcelainEntry {
                path: parts[8].to_string(),
                original_path: None,
                index_status: index,
                worktree_status: worktree,
                is_directory: false,
            }
        }
        b'2' => {
            let parts: Vec<&str> = record.splitn(10, ' ').collect();
            if parts.len() < 10 {
                return None;
            }
            let (index, worktree) = split_xy(parts[1]);
            PorcelainEntry {
                path: parts[9].to_string(),
                original_path: records.next().map(str::to_owned),
                index_status: index,
                worktree_status: worktree,
                is_directory: false,
            }
        }
        b'u' => {
            let parts: Vec<&str> = record.splitn(11, ' ').collect();
            if parts.len() < 11 {
                return None;
            }
            let (index, worktree) = split_xy(parts[1]);
            PorcelainEntry {
                path: parts[10].to_string(),
                original_path: None,
                index_status: index,
                worktree_status: worktree,
                is_directory: false,
            }
        }
        b'?' => PorcelainEntry::untracked(record[2..].to_string(), false),
        _ => return None,
    };
    // A trailing slash is how `--directory` marks a collapsed untracked dir.
    if entry.index_status == "?" && entry.path.ends_with('/') {
        entry.path = entry.path.trim_end_matches('/').to_string();
        entry.is_directory = true;
    }
    Some(entry)
}

fn read_porcelain_v2(root: &Path) -> PorcelainV2 {
    let mut result = PorcelainV2::default();
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(root)
        .args([
            "status",
            "--porcelain=v2",
            "--find-renames",
            "--branch",
            // Untracked files are enumerated separately by `ls-files`, with
            // byte and row caps. `normal` here would collapse a directory into
            // one row and hide the per-file list.
            "--untracked-files=no",
            "-z",
        ])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = match output_with_timeout_capped(&mut command, GIT_TIMEOUT, MAX_STATUS_BYTES) {
        Ok(output) => output,
        Err(_) => return result,
    };
    if !output.status.success() {
        return result;
    }
    result.truncated = output.truncated;
    let text = String::from_utf8_lossy(&output.stdout);
    let mut records = text.split('\0');
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if let Some(rest) = record.strip_prefix("# branch.head ") {
            result.branch = (rest != "(detached)").then(|| rest.to_string());
            continue;
        }
        if let Some(rest) = record.strip_prefix("# branch.upstream ") {
            result.upstream = Some(rest.to_string());
            continue;
        }
        if let Some(rest) = record.strip_prefix("# branch.ab ") {
            let mut parts = rest.split_whitespace();
            if let Some(ahead) = parts.next().and_then(|v| v.strip_prefix('+')) {
                result.ahead = ahead.parse().unwrap_or(0);
            }
            if let Some(behind) = parts.next().and_then(|v| v.strip_prefix('-')) {
                result.behind = behind.parse().unwrap_or(0);
            }
            continue;
        }
        if let Some(entry) = parse_v2_entry(record, &mut records) {
            count_entry(&mut result, &entry);
            result.entries.push(entry);
        }
    }
    result
}

fn should_skip_repo_scan_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "vendor"
                | "coverage"
                | "test-results"
                | "__pycache__"
                | ".venv"
                | "venv"
        )
}

fn same_repo_path(a: &Path, b: &Path) -> bool {
    fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf())
        == fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf())
}

fn add_repo(found: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, path: &Path, limit: usize) {
    if found.len() >= limit {
        return;
    }
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if seen.insert(canonical.clone()) {
        found.push(canonical);
    }
}

fn collect_git_dirs(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    found: &mut Vec<PathBuf>,
    seen: &mut HashSet<PathBuf>,
    limit: usize,
) {
    if found.len() >= limit || depth > max_depth {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut children = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || should_skip_repo_scan_dir(&name) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !kind.is_dir() || kind.is_symlink() {
            continue;
        }
        let child = entry.path();
        if child.join(".git").exists() {
            add_repo(found, seen, &child, limit);
            // A repository's own dependencies are not where sibling repos live.
            continue;
        }
        if depth < max_depth {
            children.push(child);
        }
    }
    children.sort();
    for child in children {
        collect_git_dirs(&child, depth + 1, max_depth, found, seen, limit);
    }
}

fn repo_entry(root: &Path, scan_root: &Path, is_current: bool) -> GitRepo {
    let relative = root
        .strip_prefix(scan_root)
        .ok()
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .filter(|path| !path.is_empty())
        .unwrap_or_default();
    GitRepo {
        path: root.to_string_lossy().into_owned(),
        name: root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_else(|| root.to_str().unwrap_or("repository"))
            .to_string(),
        relative_path: relative,
        is_current,
    }
}

pub fn scan_repositories(root: &Path, max_depth: usize) -> Vec<GitRepo> {
    // A workspace often holds many sibling repositories; 20 silently hid most
    // of them. Keep the response bounded but large enough for that layout.
    const LIMIT: usize = 100;
    let max_depth = max_depth.clamp(1, 5);
    let current_repo = repository_root(root);
    let mut found = Vec::new();
    let mut seen = HashSet::new();

    if let Some(repo) = current_repo.as_ref() {
        add_repo(&mut found, &mut seen, repo, LIMIT);
    } else if root.join(".git").exists() {
        add_repo(&mut found, &mut seen, root, LIMIT);
    }
    collect_git_dirs(root, 1, max_depth, &mut found, &mut seen, LIMIT);

    // Discovery must stay cheap: it only answers "is this a repository?" and
    // leaves branch/dirty details to `/api/git/status` when one is opened.
    let current = current_repo
        .as_deref()
        .or_else(|| root.join(".git").exists().then_some(root));
    let mut repos: Vec<GitRepo> = found
        .into_iter()
        .map(|path| {
            let is_current = current.is_some_and(|repo| same_repo_path(repo, &path));
            repo_entry(&path, root, is_current)
        })
        .collect();
    repos.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    repos
}

pub fn history(cwd: &Path, limit: usize, skip: usize) -> Vec<GitHistoryCommit> {
    let Some(root) = repository_root(cwd) else {
        return Vec::new();
    };
    let branch = git_text(
        &root,
        &[
            "symbolic-ref".to_string(),
            "--quiet".to_string(),
            "--short".to_string(),
            "HEAD".to_string(),
        ],
    )
    .ok();
    let upstream = git_text(
        &root,
        &[
            "rev-parse".to_string(),
            "--abbrev-ref".to_string(),
            "--symbolic-full-name".to_string(),
            "@{upstream}".to_string(),
        ],
    )
    .ok();
    let unpushed = unpushed_commits(&root, branch.as_deref(), upstream.as_deref());
    let limit = limit.clamp(1, 200).to_string();
    let skip = skip.to_string();
    let Ok(text) = git_text(
        &root,
        &[
            "log".to_string(),
            "--no-color".to_string(),
            "--date=iso-strict".to_string(),
            "--pretty=format:%H%x00%h%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D%x1e".to_string(),
            "-n".to_string(),
            limit,
            "--skip".to_string(),
            skip,
            "HEAD".to_string(),
            "--".to_string(),
        ],
    ) else {
        return Vec::new();
    };
    text.split('\x1e')
        .map(|record| record.trim_start_matches(['\n', '\r']))
        .filter(|record| !record.is_empty())
        .filter_map(|record| {
            let fields: Vec<&str> = record.splitn(8, '\0').collect();
            if fields.len() < 8 {
                return None;
            }
            let sha = fields[0].to_string();
            let unpushed = unpushed.contains(&sha);
            Some(GitHistoryCommit {
                sha,
                short_sha: fields[1].to_string(),
                parents: fields[2].split_whitespace().map(str::to_string).collect(),
                author: fields[3].to_string(),
                author_email: fields[4].to_string(),
                date: fields[5].to_string(),
                subject: fields[6].to_string(),
                refs: fields[7]
                    .split(',')
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
                    .collect(),
                unpushed,
            })
        })
        .collect()
}

fn valid_commit_sha(sha: &str) -> bool {
    (4..=64).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit())
}

fn safe_repo_relative(path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    if path.is_absolute()
        || path.components().any(|component| {
            matches!(
                component,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
    {
        return None;
    }
    Some(path.to_path_buf())
}

fn commit_files(root: &Path, sha: &str) -> Vec<GitCommitFile> {
    diff_files(
        root,
        &[
            "show".to_string(),
            "--format=".to_string(),
            "--name-status".to_string(),
            "-z".to_string(),
            "--find-renames".to_string(),
            sha.to_string(),
        ],
        &[
            "show".to_string(),
            "--format=".to_string(),
            "--numstat".to_string(),
            "-z".to_string(),
            "--find-renames".to_string(),
            sha.to_string(),
        ],
    )
}

/// The files a two-tree diff touches. `git diff` names a range's net change
/// while `git show` names one commit's change; both answer with the same
/// `--name-status`/`--numstat` records, so they share this parser.
fn diff_files(root: &Path, status_args: &[String], numstat_args: &[String]) -> Vec<GitCommitFile> {
    let Ok(status_text) = git_text(root, status_args) else {
        return Vec::new();
    };
    let mut entries: Vec<(String, Option<String>, String)> = Vec::new();
    let mut records = status_text.split('\0');
    while let Some(status) = records.next() {
        if status.is_empty() {
            continue;
        }
        let kind = status.chars().next().unwrap_or('M');
        let mapped = match kind {
            'A' => "added",
            'D' => "deleted",
            'R' => "renamed",
            'C' => "copied",
            _ => "modified",
        }
        .to_string();
        if matches!(kind, 'R' | 'C') {
            let old = records.next().unwrap_or("").to_string();
            let new = records.next().unwrap_or("").to_string();
            entries.push((new, Some(old), mapped));
        } else {
            let path = records.next().unwrap_or("").to_string();
            entries.push((path, None, mapped));
        }
    }

    let mut stats: HashMap<String, (u64, u64, bool)> = HashMap::new();
    if let Ok(numstat_text) = git_text(root, numstat_args) {
        let mut records = numstat_text.split('\0');
        while let Some(record) = records.next() {
            if record.is_empty() {
                continue;
            }
            let mut parts = record.splitn(3, '\t');
            let additions = parts.next().unwrap_or("");
            let deletions = parts.next().unwrap_or("");
            let path = parts.next().unwrap_or("");
            let (path, binary) = if path.is_empty() {
                let _old = records.next();
                (
                    records.next().unwrap_or("").to_string(),
                    additions == "-" || deletions == "-",
                )
            } else {
                (path.to_string(), additions == "-" || deletions == "-")
            };
            stats.insert(
                path,
                (
                    additions.parse().unwrap_or(0),
                    deletions.parse().unwrap_or(0),
                    binary,
                ),
            );
        }
    }

    entries
        .into_iter()
        .map(|(path, old_path, status)| {
            let (additions, deletions, binary) = stats.get(&path).copied().unwrap_or((0, 0, false));
            GitCommitFile {
                path,
                old_path,
                status,
                additions,
                deletions,
                binary,
            }
        })
        .collect()
}

/// The commit's first parent, or `None` when it is a root commit.
fn first_parent(root: &Path, sha: &str) -> Option<String> {
    let text = git_text(
        root,
        &[
            "rev-parse".to_string(),
            "--verify".to_string(),
            "-q".to_string(),
            format!("{sha}^1"),
        ],
    )
    .ok()?;
    let parent = text.lines().next()?.trim().to_string();
    (!parent.is_empty()).then_some(parent)
}

/// The hash of Git's empty tree. `hash-object` reads nothing from its closed
/// stdin and answers with it without writing an object, which keeps SHA-1 and
/// SHA-256 repositories working without hard-coding either hash.
fn empty_tree(root: &Path) -> Option<String> {
    let text = git_text(
        root,
        &[
            "hash-object".to_string(),
            "-t".to_string(),
            "tree".to_string(),
            "--stdin".to_string(),
        ],
    )
    .ok()?;
    let tree = text.trim().to_string();
    (tree.len() == 40 || tree.len() == 64).then_some(tree)
}

/// The files a run of commits changed, from the oldest commit's first parent
/// to the newest commit.
fn range_files(root: &Path, base: Option<&str>, newest: &str) -> Vec<GitCommitFile> {
    let base = match base {
        Some(base) => base.to_string(),
        None => match empty_tree(root) {
            Some(tree) => tree,
            None => return Vec::new(),
        },
    };
    diff_files(
        root,
        &[
            "diff".to_string(),
            "--name-status".to_string(),
            "-z".to_string(),
            "--find-renames".to_string(),
            base.clone(),
            newest.to_string(),
        ],
        &[
            "diff".to_string(),
            "--numstat".to_string(),
            "-z".to_string(),
            "--find-renames".to_string(),
            base,
            newest.to_string(),
        ],
    )
}

pub fn commit_detail(cwd: &Path, sha: &str) -> Option<GitCommitDetail> {
    if !valid_commit_sha(sha) {
        return None;
    }
    let root = repository_root(cwd)?;
    let text = git_text(
        &root,
        &[
            "show".to_string(),
            "-s".to_string(),
            "--no-color".to_string(),
            "--date=iso-strict".to_string(),
            "--pretty=format:%H%x00%h%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D%x00%B".to_string(),
            sha.to_string(),
        ],
    )
    .ok()?;
    let fields: Vec<&str> = text.splitn(9, '\0').collect();
    if fields.len() < 9 {
        return None;
    }
    let files = commit_files(&root, sha);
    let additions = files.iter().map(|file| file.additions).sum();
    let deletions = files.iter().map(|file| file.deletions).sum();
    Some(GitCommitDetail {
        commit: GitHistoryCommit {
            sha: fields[0].to_string(),
            short_sha: fields[1].to_string(),
            parents: fields[2].split_whitespace().map(str::to_string).collect(),
            author: fields[3].to_string(),
            author_email: fields[4].to_string(),
            date: fields[5].to_string(),
            subject: fields[6].to_string(),
            refs: fields[7]
                .split(',')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .collect(),
            unpushed: false,
        },
        body: fields[8].trim_end().to_string(),
        additions,
        deletions,
        files,
    })
}

pub fn commit_range_detail(cwd: &Path, oldest: &str, newest: &str) -> Option<GitCommitRangeDetail> {
    if !valid_commit_sha(oldest) || !valid_commit_sha(newest) {
        return None;
    }
    let root = repository_root(cwd)?;
    let base = first_parent(&root, oldest);
    let files = range_files(&root, base.as_deref(), newest);
    let additions = files.iter().map(|file| file.additions).sum();
    let deletions = files.iter().map(|file| file.deletions).sum();
    Some(GitCommitRangeDetail {
        oldest: oldest.to_string(),
        newest: newest.to_string(),
        base,
        additions,
        deletions,
        files,
    })
}

pub fn commit_range_diff_with_context_and_whitespace(
    cwd: &Path,
    oldest: &str,
    newest: &str,
    path: &str,
    old_path: Option<&str>,
    context: u32,
    ignore_whitespace: bool,
) -> Option<String> {
    if !valid_commit_sha(oldest) || !valid_commit_sha(newest) {
        return None;
    }
    let root = repository_root(cwd)?;
    let base = first_parent(&root, oldest).or_else(|| empty_tree(&root))?;
    let path = safe_repo_relative(path)?;
    let mut paths = vec![path];
    if let Some(old_path) = old_path.and_then(safe_repo_relative) {
        paths.push(old_path);
    }
    let mut args = vec![
        "diff".to_string(),
        "--no-color".to_string(),
        "--no-ext-diff".to_string(),
        "--patch".to_string(),
        "--find-renames".to_string(),
        format!("--unified={}", context.min(500)),
    ];
    if ignore_whitespace {
        args.push("--ignore-all-space".to_string());
    }
    args.extend([base, newest.to_string(), "--".to_string()]);
    args.extend(
        paths
            .into_iter()
            .map(|path| path.to_string_lossy().into_owned()),
    );
    let patch = git_text(&root, &args).ok()?;
    (!patch.trim().is_empty()).then_some(patch)
}

pub fn commit_diff(cwd: &Path, sha: &str, path: &str, old_path: Option<&str>) -> Option<String> {
    commit_diff_with_context(cwd, sha, path, old_path, 3)
}

pub fn commit_diff_with_context(
    cwd: &Path,
    sha: &str,
    path: &str,
    old_path: Option<&str>,
    context: u32,
) -> Option<String> {
    commit_diff_with_context_and_whitespace(cwd, sha, path, old_path, context, false)
}

/// [`commit_diff_with_context`] with `--ignore-all-space`, for Diff Options ›
/// Hide whitespace changes.
pub fn commit_diff_with_context_and_whitespace(
    cwd: &Path,
    sha: &str,
    path: &str,
    old_path: Option<&str>,
    context: u32,
    ignore_whitespace: bool,
) -> Option<String> {
    if !valid_commit_sha(sha) {
        return None;
    }
    let root = repository_root(cwd)?;
    let path = safe_repo_relative(path)?;
    let mut paths = vec![path];
    if let Some(old_path) = old_path.and_then(safe_repo_relative) {
        paths.push(old_path);
    }
    let mut args = vec![
        "show".to_string(),
        "--no-color".to_string(),
        "--format=".to_string(),
        "--patch".to_string(),
        "--find-renames".to_string(),
        format!("--unified={}", context.min(500)),
    ];
    if ignore_whitespace {
        args.push("--ignore-all-space".to_string());
    }
    args.extend([sha.to_string(), "--".to_string()]);
    args.extend(
        paths
            .into_iter()
            .map(|path| path.to_string_lossy().into_owned()),
    );
    let patch = git_text(&root, &args).ok()?;
    (!patch.trim().is_empty()).then_some(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(repo: &Path, args: &[&str]) {
        let output = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("LC_ALL", "C")
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(dir: &Path) {
        git(dir, &["init", "-q"]);
        git(dir, &["config", "user.name", "Pi Star Test"]);
        git(
            dir,
            &["config", "user.email", "pi-star-test@example.invalid"],
        );
    }

    #[test]
    fn checkpoint_metadata_is_not_a_git_change() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        std::fs::create_dir(repo.join(".fodelta")).unwrap();
        std::fs::write(repo.join(".fodelta/pi-star.json"), "{}").unwrap();
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        let status = status(repo);
        assert!(
            status
                .files
                .iter()
                .all(|file| !file.file_path.contains(".fodelta"))
        );
        assert!(
            status
                .files
                .iter()
                .any(|file| file.file_path.ends_with("a.txt"))
        );
    }

    #[test]
    fn a_huge_untracked_file_gets_no_diff_but_a_big_tracked_one_does() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let line = "abcdefghijklmnopqrstuvwxyz0123456789\n";
        let long = line.repeat(MAX_UNTRACKED_DIFF_BYTES as usize / line.len() + 64);

        // A new file's diff is its whole body, so it is capped...
        let untracked = repo.join("new.txt");
        std::fs::write(&untracked, &long).unwrap();
        let result = diff(repo, &untracked);
        assert!(!result.supported);
        assert_eq!(result.kind, "too_large");

        // ...while a tracked file's comes from git and is bounded by the change.
        let tracked = repo.join("tracked.ts");
        std::fs::write(&tracked, &long).unwrap();
        git(repo, &["add", "tracked.ts"]);
        git(repo, &["commit", "-qm", "seed"]);
        std::fs::write(&tracked, format!("{long}CHANGED_SENTINEL\n")).unwrap();
        let patch = diff(repo, &tracked);
        assert!(patch.supported);
        assert!(patch.patch.unwrap().contains("+CHANGED_SENTINEL"));
    }

    #[test]
    fn a_rename_reports_the_path_it_came_from() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        std::fs::write(repo.join("old.ts"), "line1\nline2\nline3\nline4\n").unwrap();
        git(repo, &["add", "old.ts"]);
        git(repo, &["commit", "-qm", "seed"]);
        git(repo, &["mv", "old.ts", "new.ts"]);
        std::fs::write(repo.join("new.ts"), "line1\nline2\nline3\nline4\nline5\n").unwrap();

        let result = status(repo);
        let renamed = result
            .files
            .iter()
            .find(|file| file.file_path.ends_with("new.ts"))
            .expect("the rename is listed");
        assert_eq!(renamed.status, "renamed");
        assert_eq!(
            renamed.original_path.as_deref(),
            Some("old.ts"),
            "the UI reads `old → new` from this path"
        );

        // The per-file status lookup cannot pair the rename on its own, which
        // is why the client hands the original path back to the diff.
        let scoped = diff_scoped_with_origin(
            repo,
            &repo.join("new.ts"),
            Some(Path::new("old.ts")),
            "all",
            3,
        );
        assert_eq!(scoped.status.as_deref(), Some("renamed"));
        let patch = scoped.patch.expect("a rename with edits has a patch");
        assert!(patch.contains("rename from old.ts"));
        assert!(patch.contains("rename to new.ts"));
        assert!(!patch.contains("/dev/null"));
    }

    #[test]
    fn ignoring_whitespace_hides_a_whitespace_only_change() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let file = repo.join("app.ts");
        std::fs::write(&file, "one\ntwo\n").unwrap();
        git(repo, &["add", "app.ts"]);
        git(repo, &["commit", "-qm", "seed"]);
        // A trailing space only: no content changed.
        std::fs::write(&file, "one \ntwo\n").unwrap();
        git(repo, &["commit", "-qam", "space"]);

        // The commit diff takes the same flag.
        let sha = git_text(repo, &["rev-parse".into(), "HEAD".into()])
            .unwrap()
            .trim()
            .to_string();
        assert!(commit_diff_with_context(repo, &sha, "app.ts", None, 3).is_some());
        assert!(
            commit_diff_with_context_and_whitespace(repo, &sha, "app.ts", None, 3, true).is_none()
        );

        // Another whitespace-only change, now in the working tree.
        std::fs::write(&file, "one  \ntwo\n").unwrap();
        let normal = diff_scoped_with_origin(repo, &file, None, "all", 3);
        assert_eq!(normal.kind, "text");
        assert!(
            normal
                .patch
                .as_deref()
                .unwrap_or_default()
                .contains("+one  ")
        );

        let ignored = diff_scoped_with_origin_and_whitespace(repo, &file, None, "all", 3, true);
        assert_eq!(ignored.kind, "no_changes");
        assert!(ignored.patch.is_none());
    }

    #[test]
    fn a_run_of_commits_diffs_from_the_oldest_parent() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(repo, &["add", "a.txt"]);
        git(repo, &["commit", "-qm", "first"]);
        let first = git_text(repo, &["rev-parse".into(), "HEAD".into()])
            .unwrap()
            .trim()
            .to_string();

        std::fs::write(repo.join("a.txt"), "two\n").unwrap();
        git(repo, &["commit", "-qam", "second"]);
        let second = git_text(repo, &["rev-parse".into(), "HEAD".into()])
            .unwrap()
            .trim()
            .to_string();

        std::fs::write(repo.join("b.txt"), "new\n").unwrap();
        git(repo, &["add", "b.txt"]);
        git(repo, &["commit", "-qm", "third"]);
        let third = git_text(repo, &["rev-parse".into(), "HEAD".into()])
            .unwrap()
            .trim()
            .to_string();

        // `second..third` is read from first's own tree, not from second's
        // parent alone: both commits' changes arrive as one net diff.
        let range = commit_range_detail(repo, &second, &third).expect("range detail");
        assert_eq!(range.base.as_deref(), Some(first.as_str()));
        assert!(
            range
                .files
                .iter()
                .any(|file| file.path == "a.txt" && file.status == "modified")
        );
        assert!(
            range
                .files
                .iter()
                .any(|file| file.path == "b.txt" && file.status == "added")
        );
        let patch = commit_range_diff_with_context_and_whitespace(
            repo, &second, &third, "a.txt", None, 3, false,
        )
        .expect("range patch");
        assert!(
            patch.contains("-one"),
            "the older commit's edit is in the range"
        );
        assert!(patch.contains("+two"));

        // A range that starts at the root commit compares the whole tree with
        // the empty tree, so the root's own file reads as added.
        let root_range = commit_range_detail(repo, &first, &third).expect("root range");
        assert!(root_range.base.is_none());
        assert!(
            root_range
                .files
                .iter()
                .any(|file| file.path == "a.txt" && file.status == "added")
        );
        let root_patch = commit_range_diff_with_context_and_whitespace(
            repo, &first, &third, "a.txt", None, 3, false,
        )
        .expect("root range patch");
        assert!(root_patch.contains("+two"));
        assert!(root_patch.contains("/dev/null"));
    }

    #[test]
    fn an_untracked_directory_lists_every_file() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        for path in [
            "site/package.json",
            "site/src/index.astro",
            "site/public/logo.svg",
        ] {
            std::fs::create_dir_all(repo.join(path).parent().unwrap()).unwrap();
            std::fs::write(repo.join(path), "x").unwrap();
        }
        let result = status(repo);
        assert!(result.is_git_repository);
        assert_eq!(result.files.len(), 3, "one row per untracked file");
        assert_eq!(result.untracked_count, 3);
        assert!(!result.files_truncated);
        assert!(!result.untracked_truncated);
        assert!(result.files.iter().all(|file| file.status == "untracked"));
        assert!(result.files.iter().all(|file| file.kind == "file"));
        assert!(
            !result
                .files
                .iter()
                .any(|file| file.file_path.ends_with("site"))
        );
    }

    #[test]
    fn an_untracked_nested_repository_stays_one_directory_row() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let nested = repo.join("site");
        std::fs::create_dir_all(&nested).unwrap();
        init_repo(&nested);
        std::fs::write(nested.join("a.txt"), "x").unwrap();
        let result = status(repo);
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].kind, "directory");
        assert!(result.files[0].file_path.ends_with("site"));
    }

    #[test]
    fn expanding_a_nested_repository_yields_no_files() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let nested = repo.join("site");
        std::fs::create_dir_all(&nested).unwrap();
        init_repo(&nested);
        std::fs::write(nested.join("a.txt"), "x").unwrap();
        let (files, truncated) = untracked_in_dir(repo, &nested, 500);
        assert!(files.is_empty());
        assert!(!truncated);
    }

    #[test]
    fn a_long_untracked_list_falls_back_to_directories() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let dir = repo.join("blob");
        std::fs::create_dir_all(&dir).unwrap();
        for index in 0..(MAX_UNTRACKED_FILES + 5) {
            std::fs::write(dir.join(format!("f{index}.txt")), "x").unwrap();
        }
        let result = status(repo);
        assert!(result.untracked_truncated);
        assert!(result.files_truncated);
        assert!(result.files.iter().any(|file| file.kind == "directory"));
        assert!(result.files.len() <= MAX_UNTRACKED_FILES + 1);
    }

    #[test]
    fn a_file_inside_an_untracked_directory_gets_a_diff() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let file = repo.join("site/src/index.astro");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "hello\n").unwrap();
        let result = diff(repo, &file);
        assert!(result.supported);
        assert_eq!(result.kind, "text");
        assert_eq!(result.status.as_deref(), Some("untracked"));
        assert_eq!(result.additions, 1);
        assert!(result.patch.unwrap().contains("+hello"));
    }

    #[test]
    fn a_directory_diff_is_reported_as_a_directory() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let dir = repo.join("site");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "x").unwrap();
        let result = diff(repo, &dir);
        assert!(!result.supported);
        assert_eq!(result.kind, "directory");
    }

    #[test]
    fn a_binary_untracked_file_is_reported_as_binary() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let file = repo.join("logo.png");
        std::fs::write(&file, [0u8, 1, 2, 3]).unwrap();
        let result = diff(repo, &file);
        assert!(!result.supported);
        assert_eq!(result.kind, "binary");
    }

    #[test]
    fn an_image_blob_reads_head_index_and_worktree_versions() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let image = repo.join("logo.png");
        std::fs::write(&image, b"old-bytes").unwrap();
        git(repo, &["add", "logo.png"]);
        git(repo, &["commit", "-qm", "seed"]);
        std::fs::write(&image, b"new-bytes").unwrap();

        assert_eq!(
            blob(repo, "logo.png", "head").as_deref(),
            Some(b"old-bytes".as_slice())
        );
        assert_eq!(
            blob(repo, "logo.png", "index").as_deref(),
            Some(b"old-bytes".as_slice())
        );
        assert_eq!(
            blob(repo, "logo.png", "worktree").as_deref(),
            Some(b"new-bytes".as_slice())
        );

        git(repo, &["add", "logo.png"]);
        assert_eq!(
            blob(repo, "logo.png", "index").as_deref(),
            Some(b"new-bytes".as_slice())
        );
        assert!(blob(repo, "../outside.png", "head").is_none());
    }

    #[test]
    fn the_numstat_summary_is_opt_in() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(repo, &["add", "a.txt"]);
        git(repo, &["commit", "-qm", "seed"]);
        std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        let plain = status(repo);
        assert_eq!((plain.additions, plain.deletions), (0, 0));
        let with_stats = status_with_stats(repo, true);
        assert!(with_stats.additions >= 1);
    }

    #[test]
    fn a_huge_change_list_is_capped_for_the_renderer() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        for i in 0..(MAX_STATUS_FILES + 1) {
            std::fs::write(repo.join(format!("f{i}.txt")), "base").unwrap();
        }
        git(repo, &["add", "-A"]);
        git(repo, &["commit", "-qm", "base"]);
        for i in 0..(MAX_STATUS_FILES + 1) {
            std::fs::write(repo.join(format!("f{i}.txt")), "changed").unwrap();
        }
        let result = status(repo);
        assert_eq!(result.files.len(), MAX_STATUS_FILES);
        assert!(
            result.files_truncated,
            "the client must know the list is partial"
        );
    }

    #[test]
    fn status_and_history_mark_commits_waiting_for_origin() {
        let local = tempfile::tempdir().unwrap();
        let remote = tempfile::tempdir().unwrap();
        let repo = local.path();
        init_repo(repo);
        git(repo, &["symbolic-ref", "HEAD", "refs/heads/main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(repo, &["add", "a.txt"]);
        git(repo, &["commit", "-qm", "first"]);

        // Without a remote there is nowhere to push.
        let no_remote = status(repo);
        assert_eq!(no_remote.push_target, None);
        assert_eq!(no_remote.push_ahead, 0);

        let remote_path = remote.path().to_string_lossy().into_owned();
        git(repo, &["init", "--bare", "-q", &remote_path]);
        git(repo, &["remote", "add", "origin", &remote_path]);

        // The branch has not been published yet: its commits are waiting.
        let unpublished = status(repo);
        assert_eq!(unpublished.push_target.as_deref(), Some("origin/main"));
        assert!(!unpublished.push_published);
        assert_eq!(unpublished.push_ahead, 1);
        let commits = history(repo, 10, 0);
        assert_eq!(commits.len(), 1);
        assert!(commits[0].unpushed);

        git(repo, &["push", "-q", "-u", "origin", "main"]);
        let synced = status(repo);
        assert_eq!(synced.push_target.as_deref(), Some("origin/main"));
        assert!(synced.push_published);
        assert_eq!((synced.push_ahead, synced.push_behind), (0, 0));
        assert!(history(repo, 10, 0).iter().all(|commit| !commit.unpushed));

        // A local commit ahead of origin is marked in status and in history,
        // while the pushed commit before it is not.
        std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        git(repo, &["commit", "-qam", "second"]);
        let ahead = status(repo);
        assert_eq!((ahead.push_ahead, ahead.push_behind), (1, 0));
        let commits = history(repo, 10, 0);
        assert_eq!(commits.len(), 2);
        assert!(commits[0].unpushed);
        assert!(!commits[1].unpushed);
    }
}

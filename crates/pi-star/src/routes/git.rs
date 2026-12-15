use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use pi_star_core::files;
use pi_star_core::git;
use pi_star_core::process::output_with_timeout;
use pi_star_core::project::ProjectInfo;

use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct CwdQuery {
    cwd: Option<String>,
    // Request the whole-repository `--numstat` summary.
    stats: Option<String>,
}

pub async fn status(State(state): State<Arc<AppState>>, Query(query): Query<CwdQuery>) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let include_stats = matches!(query.stats.as_deref(), Some("1") | Some("true"));
    let result = match blocking(move || git::status_with_stats(&cwd, include_stats)).await {
        Ok(result) => result,
        Err(response) => return response,
    };
    no_store(result)
}

#[derive(Debug, Deserialize, Default)]
pub struct DiffQuery {
    cwd: Option<String>,
    path: Option<String>,
    scope: Option<String>,
    context: Option<u32>,
    /// A rename's source path (repository-relative), so git diffs both sides.
    #[serde(rename = "oldPath")]
    old_path: Option<String>,
    /// `ignore` hides whitespace-only changes (`git diff --ignore-all-space`).
    whitespace: Option<String>,
}

pub async fn diff(State(state): State<Arc<AppState>>, Query(query): Query<DiffQuery>) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    let path = PathBuf::from(path);
    if !cwd.is_absolute() || !path.is_absolute() {
        return bad_request("cwd and path must be absolute paths");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed(&path) {
        return forbidden("Access denied");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let scope = query.scope.unwrap_or_else(|| "all".to_string());
    let context = query.context.unwrap_or(3);
    let old_path = query
        .old_path
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from);
    let ignore_whitespace = query.whitespace.as_deref() == Some("ignore");
    let result = match blocking(move || {
        git::diff_scoped_with_origin_and_whitespace(
            &cwd,
            &path,
            old_path.as_deref(),
            &scope,
            context,
            ignore_whitespace,
        )
    })
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    no_store(result)
}

#[derive(Debug, Deserialize, Default)]
pub struct UntrackedQuery {
    cwd: Option<String>,
    path: Option<String>,
    limit: Option<usize>,
}

/// List the untracked files under one collapsed directory. The status list
/// only returns directories when its untracked enumeration was capped; this is
/// the on-demand expansion for those rows.
pub async fn untracked(
    State(state): State<Arc<AppState>>,
    Query(query): Query<UntrackedQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    let path = PathBuf::from(&path);
    if !cwd.is_absolute() || !path.is_absolute() {
        return bad_request("cwd and path must be absolute paths");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed(&path) {
        return forbidden("Access denied");
    }
    if !state.roots.is_allowed_existing(&cwd) || !state.roots.is_allowed_existing(&path) {
        return forbidden("Access denied");
    }
    if !path.is_dir() {
        return bad_request("path must be a directory");
    }
    let limit = query.limit.unwrap_or(500);
    let path_label = path.to_string_lossy().into_owned();
    let outcome = blocking(
        move || -> Result<(Vec<git::GitFileStatus>, bool), Response> {
            let Some(root) = git::repository_root(&cwd) else {
                return Err(bad_request("Not a git repository"));
            };
            let root = std::fs::canonicalize(&root).map_err(|error| internal(error.to_string()))?;
            let target =
                std::fs::canonicalize(&path).map_err(|_| not_found("Directory not found"))?;
            if !target.starts_with(&root) {
                return Err(forbidden("Access denied"));
            }
            Ok(git::untracked_in_dir(&root, &target, limit))
        },
    )
    .await;
    match outcome {
        Ok(Ok((files, truncated))) => no_store(json!({
            "path": path_label,
            "files": files,
            "truncated": truncated,
        })),
        Ok(Err(response)) => response,
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct BlobQuery {
    cwd: Option<String>,
    path: Option<String>,
    rev: Option<String>,
}

/// Serve one image version for a binary diff: the working tree, the index, or
/// HEAD. Only image MIME types are returned, so this route cannot be used as a
/// general file/blob reader.
pub async fn blob(State(state): State<Arc<AppState>>, Query(query): Query<BlobQuery>) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    let path = PathBuf::from(&path);
    if !cwd.is_absolute() || !path.is_absolute() {
        return bad_request("cwd and path must be absolute paths");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed(&path) {
        return forbidden("Access denied");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let Some(mime) = files::media_mime_for(&path).filter(|mime| mime.starts_with("image/")) else {
        return bad_request("Not an image");
    };
    let rev = query.rev.unwrap_or_else(|| "worktree".to_string());
    let outcome = blocking(move || -> Result<Option<Vec<u8>>, Response> {
        let Some(root) = git::repository_root(&cwd) else {
            return Err(bad_request("Not a git repository"));
        };
        let root = std::fs::canonicalize(&root).map_err(|error| internal(error.to_string()))?;
        // Resolve the parent so `..` and symlinks cannot leave the repository;
        // the file itself may be deleted in the worktree and still live in
        // HEAD or the index.
        let Some(parent) = path.parent() else {
            return Err(bad_request("path must name a file"));
        };
        let parent = std::fs::canonicalize(parent).map_err(|_| not_found("File not found"))?;
        let Some(name) = path.file_name() else {
            return Err(bad_request("path must name a file"));
        };
        let target = parent.join(name);
        let Ok(relative) = target.strip_prefix(&root) else {
            return Err(forbidden("Access denied"));
        };
        let relative = relative.to_string_lossy().replace('\\', "/");
        Ok(git::blob(&root, &relative, &rev))
    })
    .await;
    match outcome {
        Ok(Ok(Some(bytes))) => image_bytes_response(bytes, mime),
        Ok(Ok(None)) => not_found("Blob not found"),
        Ok(Err(response)) => response,
        Err(response) => response,
    }
}

pub(crate) fn image_bytes_response(bytes: Vec<u8>, mime: &'static str) -> Response {
    let length = bytes.len();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, length)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(bytes))
        .unwrap_or_else(|error| internal(error.to_string()))
}

#[derive(Debug, Deserialize, Default)]
pub struct CommitBlobQuery {
    cwd: Option<String>,
    /// A commit id (or `<sha>^` for its parent).
    rev: Option<String>,
    /// Repository-relative path, so a file that no longer exists in the
    /// working tree still previews.
    path: Option<String>,
}

/// Serve one image version from a commit for the history view's before/after
/// diff. Only image MIME types are returned.
pub async fn commit_blob(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CommitBlobQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(rev) = query.rev.filter(|value| !value.trim().is_empty()) else {
        return bad_request("rev is required");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path is required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) {
        return forbidden("Access denied");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    if !git::is_revision(&rev) {
        return bad_request("rev must name a commit");
    }
    let relative = path.replace('\\', "/");
    let Some(mime) =
        files::media_mime_for(Path::new(&relative)).filter(|mime| mime.starts_with("image/"))
    else {
        return bad_request("Not an image");
    };
    let outcome = blocking(move || -> Result<Option<Vec<u8>>, Response> {
        let Some(root) = git::repository_root(&cwd) else {
            return Err(bad_request("Not a git repository"));
        };
        let root = std::fs::canonicalize(&root).map_err(|error| internal(error.to_string()))?;
        Ok(git::blob(&root, &relative, &rev))
    })
    .await;
    match outcome {
        Ok(Ok(Some(bytes))) => image_bytes_response(bytes, mime),
        Ok(Ok(None)) => not_found("Blob not found"),
        Ok(Err(response)) => response,
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct WorktreeQuery {
    cwd: Option<String>,
}

/// Whether `cwd` is a repository root or a linked worktree's top-level directory,
/// rather than a subdirectory inside a repository. Worktree mutations belong to a
/// root: a subdirectory workspace could otherwise create (and auto-allow) or
/// delete worktrees of its enclosing repository (#1972).
fn is_worktree_root(cwd: &Path) -> bool {
    if let Some(repo_root) = git::repository_root(cwd)
        && pi_star_core::project::same_path(&repo_root, cwd)
    {
        return true;
    }
    git::list_worktrees(cwd)
        .iter()
        .any(|worktree| pi_star_core::project::same_path(Path::new(&worktree.path), cwd))
}

pub async fn worktrees(
    State(state): State<Arc<AppState>>,
    Query(query): Query<WorktreeQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd is required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let prepared = match blocking(move || {
        let project = ProjectInfo::for_cwd(&cwd);
        let list = git::list_worktrees(&cwd);
        let current = list
            .iter()
            .find(|worktree| pi_star_core::project::same_path(Path::new(&worktree.path), &cwd))
            .map(|worktree| worktree.path.clone());
        let project_key = pi_star_core::project::project_key(Path::new(&project.project_root));
        (project, list, current, project_key)
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let (project, mut list, mut current, project_key) = prepared;
    // Only a repository root or a worktree's own top level may see the
    // repository's worktrees and grant the file explorer access to them. A
    // subdirectory keeps its own project root and file allow-list boundary:
    // keep `isGit` for the sidebar's disabled "Open repo root" guide, but do
    // not expose or grant access to the enclosing repo or its worktrees.
    let is_top_level = project.is_top_level && current.is_some();
    if is_top_level {
        for worktree in &list {
            state.roots.add(&worktree.path);
        }
    } else {
        list.clear();
        current = None;
    }
    no_store(json!({
        "projectRoot": project.project_root,
        "projectKey": project_key,
        "isGit": is_top_level || !list.is_empty() || git_has_repository(&project.project_root),
        "isTopLevel": is_top_level,
        "currentWorktreePath": current,
        "worktrees": list,
    }))
}

/// Whether the folder is inside any git checkout (for the sidebar's guide),
/// without granting file access to anything.
fn git_has_repository(dir: &str) -> bool {
    git::repository_root(Path::new(dir)).is_some()
}

#[derive(Debug, Deserialize)]
pub struct AddWorktreeBody {
    cwd: String,
    branch: String,
}

/// The folder holding a repository's linked worktrees is `<repository path>` plus
/// this suffix. `PI_STAR_WORKTREE_BASE_SUFFIX` replaces it; blank falls back to
/// the default, so nothing changes until someone sets it.
fn worktree_base_suffix() -> String {
    std::env::var("PI_STAR_WORKTREE_BASE_SUFFIX")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "-worktrees".to_string())
}

pub async fn add_worktree(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AddWorktreeBody>,
) -> Response {
    let cwd = PathBuf::from(&body.cwd);
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let branch = body.branch.trim().to_string();
    if branch.is_empty() {
        return bad_request("Branch name is required");
    }
    let branch_for_work = branch.clone();
    let outcome = match blocking(move || -> Result<PathBuf, Response> {
        if !is_worktree_root(&cwd) {
            return Err(forbidden(
                "Worktrees can only be managed from a repository or worktree root",
            ));
        }
        let Some(repo_root) = git::repository_root(&cwd) else {
            return Err(bad_request("Not a git repository"));
        };
        if let Some(holder) = git::list_worktrees(&cwd)
            .into_iter()
            .find(|worktree| worktree.branch.as_deref() == Some(branch_for_work.as_str()))
        {
            return Err((
                axum::http::StatusCode::CONFLICT,
                axum::Json(json!({
                    "error": format!(
                        "Branch {branch_for_work} is already checked out in {}",
                        holder.path
                    ),
                    "code": "branch_in_use",
                    "branch": branch_for_work,
                    "worktreePath": holder.path,
                })),
            )
                .into_response());
        }
        let dir_name = sanitize_branch(&branch_for_work);
        let base = PathBuf::from(format!(
            "{}{}",
            repo_root.to_string_lossy(),
            worktree_base_suffix()
        ));
        let worktree_path = base.join(dir_name);
        if worktree_path.exists() {
            return Err(bad_request(format!(
                "Directory already exists: {}",
                worktree_path.display()
            )));
        }
        if let Err(error) = std::fs::create_dir_all(&base) {
            return Err(internal(error));
        }
        let mut command = Command::new("git");
        command.arg("-C").arg(&repo_root).args([
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch_for_work}"),
        ]);
        pi_star_core::sanitize_std_command(&mut command);
        let branch_exists = output_with_timeout(&mut command, git::GIT_TIMEOUT)
            .map(|output| output.status.success())
            .unwrap_or(false);
        if let Err(error) =
            git::add_worktree(&repo_root, &worktree_path, &branch_for_work, !branch_exists)
        {
            return Err(bad_request(error.to_string()));
        }
        Ok(worktree_path)
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(response) => return response,
    };
    let worktree_path = match outcome {
        Ok(path) => path,
        Err(response) => return response,
    };
    // The new worktree changes how its cwd resolves: drop cached identities.
    pi_star_core::project::invalidate_project_cache();
    state.roots.add(&worktree_path);
    no_store(json!({ "path": worktree_path.to_string_lossy(), "branch": branch }))
}

fn sanitize_branch(branch: &str) -> String {
    branch
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
                ch
            } else {
                '-'
            }
        })
        .collect()
}

#[derive(Debug, Deserialize)]
pub struct RemoveWorktreeBody {
    cwd: String,
    path: String,
    force: Option<bool>,
}

pub async fn remove_worktree(
    State(state): State<Arc<AppState>>,
    Json(body): Json<RemoveWorktreeBody>,
) -> Response {
    let cwd = PathBuf::from(&body.cwd);
    let path = PathBuf::from(&body.path);
    if !state.roots.is_allowed(&cwd) {
        return forbidden("Access denied");
    }
    let force = body.force.unwrap_or(false);
    let outcome = match blocking(move || -> Result<(), Response> {
        if !is_worktree_root(&cwd) {
            return Err(forbidden(
                "Worktrees can only be managed from a repository or worktree root",
            ));
        }
        let list = git::list_worktrees(&cwd);
        let Some(target) = list
            .iter()
            .find(|worktree| pi_star_core::project::same_path(Path::new(&worktree.path), &path))
        else {
            return Err(bad_request("Not a worktree of this repository"));
        };
        if target.is_main {
            return Err(bad_request("Cannot remove the main worktree"));
        }
        match git::remove_worktree(&cwd, Path::new(&target.path), force) {
            Ok(()) => Ok(()),
            Err(error) => {
                let message = error.to_string();
                let dirty = message.contains("contains modified or untracked files")
                    || message.contains("is dirty")
                    || message.to_lowercase().contains("containing submodules");
                if dirty {
                    Err((
                        axum::http::StatusCode::CONFLICT,
                        axum::Json(json!({ "error": message, "dirty": true })),
                    )
                        .into_response())
                } else {
                    Err(bad_request(message))
                }
            }
        }
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(response) => return response,
    };
    match outcome {
        Ok(()) => {
            // The removed worktree's cwd now resolves elsewhere: drop caches.
            pi_star_core::project::invalidate_project_cache();
            no_store(json!({ "success": true }))
        }
        Err(response) => response,
    }
}

use axum::response::IntoResponse;

#[derive(Debug, Deserialize, Default)]
pub struct ReposQuery {
    root: Option<String>,
    depth: Option<usize>,
}

/// Scans the current project's directory for Git repositories. The root must be
/// one of the project roots the server has already admitted; discoveries stay
/// inside that root and are filtered through the same allow-list again.
pub async fn repos(
    State(state): State<Arc<AppState>>,
    Query(query): Query<ReposQuery>,
) -> Response {
    let Some(root) = query.root.filter(|value| !value.trim().is_empty()) else {
        return bad_request("root must be an absolute path");
    };
    let root = PathBuf::from(root);
    if !root.is_absolute() {
        return bad_request("root must be an absolute path");
    }
    if !state.roots.is_allowed(&root) || !state.roots.is_allowed_existing(&root) {
        return forbidden("Access denied");
    }
    if !root.is_dir() {
        return not_found("Directory not found");
    }
    // Two levels below the project root are enough for the sibling-repo
    // layouts the Changes tab targets; deeper recursion mostly walks
    // directories that hold no repositories and makes the first open slower.
    let depth = query.depth.unwrap_or(2).clamp(1, 5);
    let roots = state.roots.clone();
    let index_root = root.clone();
    let repositories = match blocking(move || {
        let mut repositories = git::scan_repositories(&index_root, depth);
        repositories.retain(|repository| roots.is_allowed_existing(Path::new(&repository.path)));
        repositories
    })
    .await
    {
        Ok(repositories) => repositories,
        Err(response) => return response,
    };
    no_store(json!({
        "root": root.to_string_lossy(),
        "repos": repositories,
    }))
}

#[derive(Debug, Deserialize, Default)]
pub struct HistoryQuery {
    cwd: Option<String>,
    limit: Option<usize>,
    skip: Option<usize>,
}

pub async fn history(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HistoryQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let limit = query.limit.unwrap_or(50);
    let skip = query.skip.unwrap_or(0);
    let commits = match blocking(move || git::history(&cwd, limit, skip)).await {
        Ok(commits) => commits,
        Err(response) => return response,
    };
    no_store(json!({ "commits": commits }))
}

#[derive(Debug, Deserialize, Default)]
pub struct CommitQuery {
    cwd: Option<String>,
    sha: Option<String>,
}

pub async fn commit(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CommitQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(sha) = query.sha.filter(|value| !value.trim().is_empty()) else {
        return bad_request("sha is required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let detail = match blocking(move || git::commit_detail(&cwd, &sha)).await {
        Ok(detail) => detail,
        Err(response) => return response,
    };
    match detail {
        Some(detail) => no_store(detail),
        None => not_found("Commit not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CommitDiffQuery {
    cwd: Option<String>,
    sha: Option<String>,
    path: Option<String>,
    #[serde(rename = "oldPath")]
    old_path: Option<String>,
    context: Option<u32>,
    /// `ignore` hides whitespace-only changes (`git show --ignore-all-space`).
    whitespace: Option<String>,
}

pub async fn commit_diff(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CommitDiffQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(sha) = query.sha.filter(|value| !value.trim().is_empty()) else {
        return bad_request("sha is required");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path is required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let old_path = query.old_path;
    let context = query.context.unwrap_or(3);
    let ignore_whitespace = query.whitespace.as_deref() == Some("ignore");
    let patch = match blocking(move || {
        git::commit_diff_with_context_and_whitespace(
            &cwd,
            &sha,
            &path,
            old_path.as_deref(),
            context,
            ignore_whitespace,
        )
    })
    .await
    {
        Ok(patch) => patch,
        Err(response) => return response,
    };
    match patch {
        Some(patch) => no_store(json!({ "patch": patch })),
        None => not_found("Diff not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CommitRangeQuery {
    cwd: Option<String>,
    /// The oldest selected commit; the range starts at its first parent.
    oldest: Option<String>,
    /// The newest selected commit, which the range ends at.
    newest: Option<String>,
}

/// The files and totals of a Shift-clicked run of commits, read as the net
/// change from the oldest commit's parent to the newest commit.
pub async fn commit_range(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CommitRangeQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(oldest) = query.oldest.filter(|value| !value.trim().is_empty()) else {
        return bad_request("oldest is required");
    };
    let Some(newest) = query.newest.filter(|value| !value.trim().is_empty()) else {
        return bad_request("newest is required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let detail = match blocking(move || git::commit_range_detail(&cwd, &oldest, &newest)).await {
        Ok(detail) => detail,
        Err(response) => return response,
    };
    match detail {
        Some(detail) => no_store(detail),
        None => not_found("Commit range not found"),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CommitRangeDiffQuery {
    cwd: Option<String>,
    oldest: Option<String>,
    newest: Option<String>,
    path: Option<String>,
    #[serde(rename = "oldPath")]
    old_path: Option<String>,
    context: Option<u32>,
    whitespace: Option<String>,
}

/// One file's patch across a run of commits, from the oldest commit's parent
/// to the newest commit.
pub async fn commit_range_diff(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CommitRangeDiffQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd must be an absolute path");
    };
    let Some(oldest) = query.oldest.filter(|value| !value.trim().is_empty()) else {
        return bad_request("oldest is required");
    };
    let Some(newest) = query.newest.filter(|value| !value.trim().is_empty()) else {
        return bad_request("newest is required");
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path is required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_absolute() {
        return bad_request("cwd must be an absolute path");
    }
    if !state.roots.is_allowed(&cwd) || !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let old_path = query.old_path;
    let context = query.context.unwrap_or(3);
    let ignore_whitespace = query.whitespace.as_deref() == Some("ignore");
    let patch = match blocking(move || {
        git::commit_range_diff_with_context_and_whitespace(
            &cwd,
            &oldest,
            &newest,
            &path,
            old_path.as_deref(),
            context,
            ignore_whitespace,
        )
    })
    .await
    {
        Ok(patch) => patch,
        Err(response) => return response,
    };
    match patch {
        Some(patch) => no_store(json!({ "patch": patch })),
        None => not_found("Diff not found"),
    }
}

//! Read-only turn checkpoints for a session's cwd.
//!
//! The repository is the cwd's own `.fodelta/`; these routes never restore or
//! check out files. They only list commits, read status/diffs and serve image
//! versions.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::{Value, json};

use pi_star_core::checkpoints::{
    CheckpointAvailability, CheckpointStore, OpenStore, read_status, turns,
};
use pi_star_core::files;
use pi_star_core::session;

use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

const MAX_TURNS: usize = 500;

#[derive(Debug, Clone)]
struct SessionTarget {
    path: PathBuf,
    cwd: PathBuf,
}

async fn target(state: &Arc<AppState>, id: String) -> Result<SessionTarget, Response> {
    let Some(path) = crate::routes::session_path(state.config.clone(), id).await else {
        return Err(not_found("Session not found"));
    };
    let read_path = path.clone();
    let header = match blocking(move || session::read_header(&read_path)).await {
        Ok(Ok(header)) => header,
        Ok(Err(error)) => return Err(not_found(error.to_string())),
        Err(response) => return Err(response),
    };
    let cwd = PathBuf::from(&header.cwd);
    if !cwd.is_absolute() {
        return Err(bad_request("session cwd must be an absolute path"));
    }
    if !state.roots.is_allowed(&cwd) {
        return Err(forbidden("Access denied"));
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return Err(forbidden("Access denied"));
    }
    state.roots.add(&cwd);
    Ok(SessionTarget { path, cwd })
}

#[derive(Debug, Deserialize, Default)]
pub struct RevQuery {
    rev: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct BlobQuery {
    rev: Option<String>,
    path: Option<String>,
    side: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct DiffQuery {
    rev: Option<String>,
    path: Option<String>,
    context: Option<u32>,
    whitespace: Option<String>,
}

pub async fn list(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    let target = match target(&state, id).await {
        Ok(target) => target,
        Err(response) => return response,
    };
    let manager = state.checkpoints.clone();
    let result = blocking(move || -> Result<Value, String> {
        // Recover a commit whose session entry was lost to a crash before the
        // list is read; this is the lazy startup reconciliation.
        let _ = manager.reconcile(&target.path, &target.cwd);
        let records = turns::list(&target.path).map_err(|error| error.to_string())?;
        let availability = manager
            .inspect(&target.cwd)
            .map_err(|error| error.to_string())?;
        let baseline = turns::baseline(&records).map(|record| record.oid.clone());
        let latest = turns::latest(&records).map(|record| record.oid.clone());
        let turn = records
            .iter()
            .filter(|record| record.kind == turns::CheckpointKind::Turn)
            .map(|record| record.turn)
            .max()
            .unwrap_or(0);
        let mut selected: Vec<_> = records
            .iter()
            .filter(|record| record.kind == turns::CheckpointKind::Turn)
            .collect();
        let truncated = selected.len() > MAX_TURNS;
        if truncated {
            selected = selected.split_off(selected.len() - MAX_TURNS);
        }
        selected.reverse();
        let turns_json: Vec<Value> = selected
            .into_iter()
            .map(|record| {
                json!({
                    "oid": record.oid,
                    "shortOid": short_oid(&record.oid),
                    "parent": record.parent,
                    "turn": record.turn,
                    "afterEntryId": record.after_entry_id,
                    "kind": record.kind,
                    "createdAt": record.created_at,
                    "message": record.message,
                    "files": record.files,
                })
            })
            .collect();
        let (state_name, enabled, error) = describe(&availability);
        Ok(json!({
            "enabled": enabled,
            "state": state_name,
            "cwd": target.cwd.to_string_lossy(),
            "baseline": baseline,
            "latest": latest,
            "turn": turn,
            "turns": turns_json,
            "truncated": truncated,
            "error": error,
        }))
    })
    .await;
    match result {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn status(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<RevQuery>,
) -> Response {
    let target = match target(&state, id).await {
        Ok(target) => target,
        Err(response) => return response,
    };
    let rev = query.rev.unwrap_or_else(|| "worktree".to_string());
    let cache_state = state.clone();
    let result = blocking(move || -> Result<Value, String> {
        let records = turns::list(&target.path).map_err(|error| error.to_string())?;
        let baseline = turns::baseline(&records)
            .map(|record| record.oid.clone())
            .ok_or_else(|| "the session has no checkpoint baseline".to_string())?;
        let latest = turns::latest(&records).map(|record| record.oid.clone());
        let (base, target_oid) = range(&records, &baseline, &rev)?;
        let cache_key = format!(
            "status:{}:{}:{}:{}",
            target.cwd.to_string_lossy(),
            base,
            target_oid.as_deref().unwrap_or("worktree"),
            rev
        );
        if let Some(value) = cache_state.checkpoint_cache.lock().get(&cache_key) {
            return Ok(value.clone());
        }
        let store = ready_store(&target.cwd)?;
        let status =
            read_status(&store, &base, target_oid.as_deref()).map_err(|error| error.to_string())?;
        let added = count(&status.files, "added");
        let modified = count(&status.files, "modified");
        let deleted = count(&status.files, "deleted");
        let renamed = count(&status.files, "renamed");
        let value = json!({
            "source": "checkpoint",
            "rev": rev,
            "isGitRepository": false,
            "repositoryRoot": Value::Null,
            "branch": Value::Null,
            "upstream": Value::Null,
            "ahead": 0,
            "behind": 0,
            "stagedCount": 0,
            "unstagedCount": 0,
            "untrackedCount": 0,
            "conflictsCount": 0,
            "staged": [],
            "unstaged": [],
            "addedCount": added,
            "modifiedCount": modified,
            "deletedCount": deleted,
            "renamedCount": renamed,
            "files": status.files,
            "filesTruncated": status.truncated,
            "untrackedTruncated": false,
            "baseline": baseline,
            "latest": latest,
            "additions": 0,
            "deletions": 0,
        });
        let mut cache = cache_state.checkpoint_cache.lock();
        if cache.len() >= 256 {
            cache.clear();
        }
        cache.insert(cache_key, value.clone());
        Ok(value)
    })
    .await;
    match result {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => bad_request(error),
        Err(response) => response,
    }
}

pub async fn diff(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<DiffQuery>,
) -> Response {
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path must be an absolute path");
    };
    let target = match target(&state, id).await {
        Ok(target) => target,
        Err(response) => return response,
    };
    let rev = query.rev.unwrap_or_else(|| "worktree".to_string());
    let context = query.context.unwrap_or(3).min(500);
    let whitespace = query.whitespace;
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return bad_request("path must be an absolute path");
    }
    let cache_state = state.clone();
    let result = blocking(move || -> Result<Value, String> {
        let relative = relative_to(&target.cwd, &path)?;
        if path.is_dir() {
            return Ok(json!({
                "supported": false, "kind": "directory", "source": "checkpoint",
                "rev": rev, "path": path.to_string_lossy(), "truncated": false,
                "additions": 0, "deletions": 0,
            }));
        }
        let records = turns::list(&target.path).map_err(|error| error.to_string())?;
        let baseline = turns::baseline(&records)
            .map(|record| record.oid.clone())
            .ok_or_else(|| "the session has no checkpoint baseline".to_string())?;
        let (base, target_oid) = range(&records, &baseline, &rev)?;
        let cache_key = format!(
            "diff:{}:{}:{}:{}:{}:{}:{}",
            target.cwd.to_string_lossy(),
            base,
            target_oid.as_deref().unwrap_or("worktree"),
            relative.to_string_lossy(),
            context,
            whitespace.as_deref().unwrap_or(""),
            rev
        );
        if let Some(value) = cache_state.checkpoint_cache.lock().get(&cache_key) {
            return Ok(value.clone());
        }
        let store = ready_store(&target.cwd)?;
        let diff = pi_star_core::checkpoints::diff::read(
            &store,
            &base,
            target_oid.as_deref(),
            &relative,
            context,
            whitespace.as_deref(),
        )
        .map_err(|error| error.to_string())?;
        let value = json!({
            "supported": diff.kind == "text",
            "kind": diff.kind,
            "source": "checkpoint",
            "rev": rev,
            "path": path.to_string_lossy(),
            // From the patch's own header: fodelta's `--name-status` for the
            // range is a second walk of the store for one word.
            "status": diff.status,
            "patch": diff.patch,
            "additions": diff.additions,
            "deletions": diff.deletions,
            "truncated": diff.truncated,
        });
        let mut cache = cache_state.checkpoint_cache.lock();
        if cache.len() >= 256 {
            cache.clear();
        }
        cache.insert(cache_key, value.clone());
        Ok(value)
    })
    .await;
    match result {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => bad_request(error),
        Err(response) => response,
    }
}

pub async fn blob(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<BlobQuery>,
) -> Response {
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return bad_request("path must be an absolute path");
    };
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return bad_request("path must be an absolute path");
    }
    let Some(mime) = files::media_mime_for(&path).filter(|mime| mime.starts_with("image/")) else {
        return bad_request("Not an image");
    };
    let target = match target(&state, id).await {
        Ok(target) => target,
        Err(response) => return response,
    };
    let rev = query.rev.unwrap_or_else(|| "worktree".to_string());
    let side = query.side.unwrap_or_else(|| "after".to_string());
    let result = blocking(move || -> Result<Vec<u8>, String> {
        let relative = relative_to(&target.cwd, &path)?;
        let records = turns::list(&target.path).map_err(|error| error.to_string())?;
        let baseline = turns::baseline(&records)
            .map(|record| record.oid.clone())
            .ok_or_else(|| "the session has no checkpoint baseline".to_string())?;
        let store = ready_store(&target.cwd)?;
        let revision = if side == "before" {
            if rev == "worktree" || rev == "baseline" {
                Some(baseline)
            } else {
                records
                    .iter()
                    .find(|record| record.oid == rev)
                    .and_then(|record| record.parent.clone())
            }
        } else if rev == "worktree" || rev == "baseline" {
            None
        } else {
            Some(rev.clone())
        };
        match revision {
            Some(rev) => {
                let output = store
                    .show(&rev, &relative)
                    .map_err(|error| error.to_string())?;
                output
                    .ensure_success("show")
                    .map_err(|error| error.to_string())?;
                if output.truncated {
                    return Err("image is larger than the 24 MiB limit".to_string());
                }
                Ok(output.stdout)
            }
            None => {
                let absolute = target.cwd.join(relative);
                let meta = fs::metadata(&absolute).map_err(|_| "File not found".to_string())?;
                if meta.len() > 24 * 1024 * 1024 {
                    return Err("image is larger than the 24 MiB limit".to_string());
                }
                fs::read(&absolute).map_err(|error| error.to_string())
            }
        }
    })
    .await;
    match result {
        Ok(Ok(bytes)) => crate::routes::git::image_bytes_response(bytes, mime),
        Ok(Err(error)) => bad_request(error),
        Err(response) => response,
    }
}

fn ready_store(cwd: &Path) -> Result<CheckpointStore, String> {
    match CheckpointStore::open(cwd).map_err(|error| error.to_string())? {
        OpenStore::Ready(store) => Ok(store),
        OpenStore::NotInitialized => Err("the checkpoint repository is not initialized".into()),
        OpenStore::ForeignRepository => {
            Err("the .fodelta directory is not managed by pi-star".into())
        }
        OpenStore::AncestorRepository => {
            Err("an ancestor directory owns a .fodelta repository".into())
        }
        OpenStore::Unsupported(error) => Err(error),
    }
}

fn range(
    records: &[turns::CheckpointRecord],
    baseline: &str,
    rev: &str,
) -> Result<(String, Option<String>), String> {
    if rev == "worktree" || rev == "baseline" {
        return Ok((baseline.to_string(), None));
    }
    let record = records
        .iter()
        .find(|record| record.oid == rev && record.kind == turns::CheckpointKind::Turn)
        .ok_or_else(|| "unknown checkpoint revision".to_string())?;
    let parent = record
        .parent
        .clone()
        .ok_or_else(|| "the checkpoint has no parent".to_string())?;
    Ok((parent, Some(record.oid.clone())))
}

fn relative_to(cwd: &Path, path: &Path) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "path must name a file".to_string())?
        .canonicalize()
        .map_err(|_| "file not found".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "path must name a file".to_string())?;
    let target = parent.join(name);
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let relative = target
        .strip_prefix(&cwd)
        .map_err(|_| "path is outside the session cwd".to_string())?;
    Ok(relative.to_path_buf())
}

fn short_oid(oid: &str) -> String {
    oid.chars().take(10).collect()
}

fn count(files: &[pi_star_core::git::GitFileStatus], status: &str) -> usize {
    files.iter().filter(|file| file.status == status).count()
}

fn describe(availability: &CheckpointAvailability) -> (&'static str, bool, Option<String>) {
    match availability {
        CheckpointAvailability::Ready => ("ready", true, None),
        CheckpointAvailability::NotInitialized => ("initializing", false, None),
        CheckpointAvailability::ForeignRepository => (
            "foreign-repository",
            false,
            Some("the .fodelta directory is not managed by pi-star".to_string()),
        ),
        CheckpointAvailability::AncestorRepository => (
            "ancestor-repository",
            false,
            Some("an ancestor directory owns a .fodelta repository".to_string()),
        ),
        CheckpointAvailability::Unsupported(error) => ("unsupported", false, Some(error.clone())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pi_star_core::checkpoints::{CheckpointKind, CheckpointRecord};

    fn turn(oid: &str, parent: &str) -> CheckpointRecord {
        CheckpointRecord {
            format: 1,
            cwd: "/repo".to_string(),
            kind: CheckpointKind::Turn,
            turn: 1,
            oid: oid.to_string(),
            parent: Some(parent.to_string()),
            after_entry_id: Some("e1".to_string()),
            message: "pi-star: test turn 1".to_string(),
            created_at: "2026-12-11T00:00:00.000Z".to_string(),
            files: None,
        }
    }

    #[test]
    fn a_turn_compares_with_its_parent_and_worktree_with_the_baseline() {
        let records = vec![turn("turn", "base")];
        assert_eq!(
            range(&records, "base", "worktree").unwrap(),
            ("base".to_string(), None)
        );
        assert_eq!(
            range(&records, "base", "turn").unwrap(),
            ("base".to_string(), Some("turn".to_string()))
        );
        assert!(range(&records, "base", "missing").is_err());
    }

    #[test]
    fn only_paths_below_the_cwd_are_accepted() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        std::fs::write(cwd.join("a.txt"), "x").unwrap();
        assert_eq!(
            relative_to(cwd, &cwd.join("a.txt")).unwrap(),
            PathBuf::from("a.txt")
        );
        assert!(relative_to(cwd, &dir.path().join("../outside.txt")).is_err());
    }

    #[test]
    fn availability_becomes_a_stable_ui_state() {
        assert_eq!(
            describe(&CheckpointAvailability::Ready),
            ("ready", true, None)
        );
        assert_eq!(
            describe(&CheckpointAvailability::NotInitialized).0,
            "initializing"
        );
        assert!(!describe(&CheckpointAvailability::ForeignRepository).1);
    }
}

//! Project tasks for the UI and the RPC backend: the list a project declares,
//! and the runs started from it.
//!
//! The terminal's Run menu, the in-process `task` tool and the pi extension all
//! read the same files and name the same runs, so the agent and the user see one
//! list. Discovery is cheap (a few small files), but it is file I/O: it runs on
//! the blocking pool.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::routes::{bad_request, blocking, forbidden, no_store, not_found};
use crate::state::AppState;

const MAX_TAIL_LINES: usize = 5000;

#[derive(Debug, Deserialize)]
pub struct TasksQuery {
    cwd: Option<String>,
    /// Only this checkout's manifests (absolute path).
    repo: Option<String>,
}

fn allowed_root(state: &AppState, cwd: &str) -> Result<PathBuf, Response> {
    let root = PathBuf::from(cwd);
    if !root.is_dir() {
        return Err(bad_request("cwd must be a directory"));
    }
    if !state.roots.is_allowed_existing(&root) {
        return Err(forbidden("Access denied"));
    }
    Ok(root)
}

/// `GET /api/tasks?cwd=` — what this project can run, scanned from the
/// manifests it already has.
pub async fn list(State(state): State<Arc<AppState>>, Query(query): Query<TasksQuery>) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd is required");
    };
    let root = match allowed_root(&state, &cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let filter = query.repo.filter(|repo| !repo.trim().is_empty());
    match blocking(move || {
        let filter = filter.map(PathBuf::from);
        pi_star_core::tasks::discover_in(&root, filter.as_deref())
    })
    .await
    {
        Ok(scan) => no_store(scan),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct StartBody {
    cwd: String,
    /// Only scan this checkout; the task id came from a filtered list.
    #[serde(default)]
    repo: Option<String>,
    /// A task's label or id.
    task: String,
    #[serde(default)]
    background: Option<bool>,
    #[serde(default)]
    timeout: Option<f64>,
    #[serde(default)]
    tail: Option<u32>,
}

/// `POST /api/tasks/run` — start a task, optionally waiting for it.
pub async fn start(State(state): State<Arc<AppState>>, Json(body): Json<StartBody>) -> Response {
    let root = match allowed_root(&state, &body.cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let find_root = root.clone();
    let needle = body.task.clone();
    let filter = body
        .repo
        .clone()
        .filter(|repo| !repo.trim().is_empty())
        .map(PathBuf::from);
    let task = match blocking(move || {
        let scan = pi_star_core::tasks::discover_in(&find_root, filter.as_deref());
        let local = pi_star_core::tasks::in_repo_scope(&scan, &scan.tasks);
        pi_star_core::tasks::find_task(&local, &needle)
            .or_else(|_| pi_star_core::tasks::find_task(&scan.tasks, &needle))
    })
    .await
    {
        Ok(Ok(task)) => task,
        Ok(Err(error)) => return bad_request(&error),
        Err(response) => return response,
    };
    let runner = pi_star_core::tasks::runner();
    let run = match runner.start(&root, &task).await {
        Ok(run) => run,
        Err(error) => return bad_request(&error.to_string()),
    };
    let tail = body
        .tail
        .map(|value| value as usize)
        .unwrap_or(200)
        .min(MAX_TAIL_LINES);
    let view = if body.background.unwrap_or(false) {
        run.view(tail)
    } else {
        let seconds = body.timeout.unwrap_or(30.0).clamp(1.0, 600.0);
        match runner
            .wait(&run.id, Duration::from_secs_f64(seconds), tail)
            .await
        {
            Some(view) => view,
            None => return not_found("Task run expired"),
        }
    };
    no_store(json!({ "run": view }))
}

#[derive(Debug, Deserialize)]
pub struct RunsQuery {
    cwd: Option<String>,
    tail: Option<u32>,
}

/// `GET /api/tasks/runs?cwd=` — this project's runs, oldest first.
pub async fn runs(State(state): State<Arc<AppState>>, Query(query): Query<RunsQuery>) -> Response {
    let cwd = query.cwd.as_deref().unwrap_or_default();
    let root = if cwd.is_empty() {
        None
    } else {
        match allowed_root(&state, cwd) {
            Ok(root) => Some(root),
            Err(response) => return response,
        }
    };
    let tail = query
        .tail
        .map(|value| value as usize)
        .unwrap_or(0)
        .min(MAX_TAIL_LINES);
    let runs = pi_star_core::tasks::runner().runs_for(root.as_deref(), tail);
    no_store(json!({ "runs": runs }))
}

#[derive(Debug, Deserialize)]
pub struct RunQuery {
    tail: Option<u32>,
}

/// `GET /api/tasks/runs/{id}` — one run, with its output.
pub async fn run(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<RunQuery>,
) -> Response {
    let _ = state;
    let tail = query
        .tail
        .map(|value| value as usize)
        .unwrap_or(200)
        .min(MAX_TAIL_LINES);
    match pi_star_core::tasks::runner().get(&id) {
        Some(run) => no_store(json!({ "run": run.view(tail) })),
        None => not_found("Task run not found"),
    }
}

/// `POST /api/tasks/runs/{id}/stop` — end a run and everything it started.
pub async fn stop(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    let _ = state;
    let stopped = pi_star_core::tasks::runner().stop(&id);
    no_store(json!({ "stopped": stopped }))
}

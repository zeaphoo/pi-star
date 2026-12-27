//! Read-only log routes for the preview workspace's `log` tab.
//!
//! Sources are limited to the project's `*.log` files and the server-owned
//! task runs of that same project. There are no write, delete, stop or input
//! endpoints here.

use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;

use pi_star_core::tasks::{TaskOutputLine, TaskRunSummary};

use crate::logs::{self, LogError};
use crate::routes::{blocking, no_store};
use crate::state::AppState;

const DEFAULT_LINES: usize = logs::MAX_LINES;

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        [
            ("Content-Type", "application/json"),
            ("Cache-Control", "no-store"),
        ],
        json!({ "error": message.into() }).to_string(),
    )
        .into_response()
}

fn project_root(state: &AppState, cwd: Option<&str>) -> Result<PathBuf, Response> {
    let Some(cwd) = cwd.filter(|value| !value.trim().is_empty()) else {
        return Err(error_response(StatusCode::BAD_REQUEST, "cwd is required"));
    };
    let root = PathBuf::from(cwd);
    if !root.is_dir() {
        return Err(error_response(StatusCode::BAD_REQUEST, "cwd must be a directory"));
    }
    if !state.roots.is_allowed_existing(&root) {
        return Err(error_response(StatusCode::FORBIDDEN, "Access denied"));
    }
    Ok(root)
}

fn log_error(error: LogError) -> Response {
    match error {
        LogError::BadRequest(message) => error_response(StatusCode::BAD_REQUEST, message),
        LogError::Forbidden(message) => error_response(StatusCode::FORBIDDEN, message),
        LogError::NotFound(message) => error_response(StatusCode::NOT_FOUND, message),
        LogError::Unsupported(message) => {
            error_response(StatusCode::UNPROCESSABLE_ENTITY, message)
        }
        LogError::Internal(message) => error_response(StatusCode::INTERNAL_SERVER_ERROR, message),
    }
}

fn encode_task_cursor(offset: u64) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(format!("task:{offset}"))
}

fn decode_task_cursor(raw: &str) -> Result<u64, LogError> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| LogError::BadRequest("Invalid cursor".to_string()))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| LogError::BadRequest("Invalid cursor".to_string()))?;
    let value = text
        .strip_prefix("task:")
        .ok_or_else(|| LogError::BadRequest("Invalid cursor".to_string()))?;
    value
        .parse::<u64>()
        .map_err(|_| LogError::BadRequest("Invalid cursor".to_string()))
}

fn expired_response() -> Response {
    (
        StatusCode::NOT_FOUND,
        [
            ("Content-Type", "application/json"),
            ("Cache-Control", "no-store"),
        ],
        json!({ "error": "Task run expired", "expired": true }).to_string(),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct SourcesQuery {
    cwd: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourcesResponse {
    files: Vec<logs::LogFile>,
    runs: Vec<TaskRunSummary>,
}

/// `GET /api/logs/sources?cwd=` — project `*.log` files and task runs.
pub async fn sources(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SourcesQuery>,
) -> Response {
    let root = match project_root(&state, query.cwd.as_deref()) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let listing_root = root.clone();
    match blocking(move || SourcesResponse {
        files: logs::discover(&listing_root),
        runs: pi_star_core::tasks::runner().summaries_for(&listing_root),
    })
    .await
    {
        Ok(response) => no_store(response),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct FileQuery {
    cwd: Option<String>,
    path: Option<String>,
    cursor: Option<String>,
    tail: Option<u32>,
    #[serde(rename = "maxLines")]
    max_lines: Option<u32>,
}

/// `GET /api/logs/file?cwd=&path=&cursor=&tail=&maxLines=`
pub async fn file(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FileQuery>,
) -> Response {
    let root = match project_root(&state, query.cwd.as_deref()) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let Some(path) = query.path.filter(|value| !value.trim().is_empty()) else {
        return error_response(StatusCode::BAD_REQUEST, "path is required");
    };
    let cursor = query.cursor.filter(|value| !value.is_empty());
    let tail = query.tail.map(|value| value as usize);
    let max_lines = query
        .max_lines
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LINES);
    match blocking(move || logs::read_file(&root, &path, cursor.as_deref(), tail, Some(max_lines))).await {
        Ok(Ok(read)) => no_store(read),
        Ok(Err(error)) => log_error(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct TaskQuery {
    cwd: Option<String>,
    cursor: Option<String>,
    #[serde(rename = "maxLines")]
    max_lines: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskLogResponse {
    source: &'static str,
    run: TaskRunSummary,
    lines: Vec<TaskOutputLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    partial: Option<String>,
    cursor: String,
    truncated: bool,
    eof: bool,
    has_more: bool,
}

/// `GET /api/logs/task/{run_id}?cwd=&cursor=&maxLines=`
pub async fn task(
    State(state): State<Arc<AppState>>,
    AxumPath(run_id): AxumPath<String>,
    Query(query): Query<TaskQuery>,
) -> Response {
    let root = match project_root(&state, query.cwd.as_deref()) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let Some(run) = pi_star_core::tasks::runner().get(&run_id) else {
        return expired_response();
    };
    if !pi_star_core::project::same_path(&run.root, &root) {
        return error_response(StatusCode::NOT_FOUND, "Task run not found");
    }
    let cursor = match query.cursor.as_deref().filter(|value| !value.is_empty()) {
        Some(raw) => match decode_task_cursor(raw) {
            Ok(cursor) => Some(cursor),
            Err(error) => return log_error(error),
        },
        None => None,
    };
    let tail = query
        .max_lines
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LINES)
        .clamp(1, logs::MAX_LINES);
    let read = match blocking(move || {
        (
            run.read_from(cursor, logs::MAX_BYTES, tail),
            run.summary(),
        )
    })
    .await
    {
        Ok((Ok(read), summary)) => (read, summary),
        Ok((Err(message), _)) => return error_response(StatusCode::BAD_REQUEST, message),
        Err(response) => return response,
    };
    let (read, summary) = read;
    no_store(TaskLogResponse {
        source: "task",
        run: summary,
        lines: read.lines,
        partial: read.partial,
        cursor: encode_task_cursor(read.cursor),
        truncated: read.truncated,
        eof: read.eof,
        has_more: read.has_more,
    })
}

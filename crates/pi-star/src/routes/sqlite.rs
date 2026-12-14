//! Read-only SQLite browsing for the preview workspace.
//!
//! The UI names a project-relative file; the server resolves it against the
//! project, proves it is inside an allowed root, and only then opens it. Every
//! path here is read-only (`crate::sqlite`), and a query is one statement whose
//! result is bounded by rows, bytes and time.

use std::path::PathBuf;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::routes::{bad_request, blocking, forbidden, no_store, not_found};
use crate::state::AppState;

/// The SQL a person can type in one go; longer is a paste, not a query.
const MAX_SQL_BYTES: usize = 100_000;
const DEFAULT_LIMIT: usize = 100;

#[derive(Debug, Deserialize)]
pub struct FilesQuery {
    cwd: Option<String>,
}

fn project_root(state: &AppState, cwd: &str) -> Result<PathBuf, Response> {
    let root = PathBuf::from(cwd);
    if !root.is_dir() {
        return Err(bad_request("cwd must be a directory"));
    }
    if !state.roots.is_allowed_existing(&root) {
        return Err(forbidden("Access denied"));
    }
    Ok(root)
}

/// `GET /api/sqlite/files?cwd=` — the SQLite files the project already has.
pub async fn files(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FilesQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd is required");
    };
    let root = match project_root(&state, &cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    match blocking(move || crate::sqlite::discover(&root)).await {
        Ok(files) => no_store(json!({ "files": files })),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct OpenBody {
    cwd: String,
    /// Relative to `cwd`, or absolute.
    path: String,
}

/// `POST /api/sqlite/open` — register a SQLite file and prove it is one.
pub async fn open(State(state): State<Arc<AppState>>, Json(body): Json<OpenBody>) -> Response {
    let root = match project_root(&state, &body.cwd) {
        Ok(root) => root,
        Err(response) => return response,
    };
    let requested = PathBuf::from(&body.path);
    let resolve_root = root.clone();
    let resolved =
        match blocking(move || crate::sqlite::resolve_sqlite_path(&resolve_root, &requested)).await
        {
            Ok(Ok(path)) => path,
            Ok(Err(error)) => return bad_request(error.to_string()),
            Err(response) => return response,
        };
    if !state.roots.is_allowed_existing(&resolved) {
        return forbidden("Access denied");
    }
    let registry = state.sqlite.clone();
    match blocking(move || registry.open(&root, &resolved)).await {
        Ok(Ok(connection)) => no_store(json!({ "connection": connection })),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

fn connection_path(state: &AppState, id: &str) -> Result<PathBuf, Response> {
    state
        .sqlite
        .get(id)
        .map(|connection| PathBuf::from(connection.path))
        .ok_or_else(|| not_found("SQLite database not found"))
}

/// `GET /api/sqlite/{id}/schema` — tables and views with their columns and keys.
pub async fn schema(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let path = match connection_path(&state, &id) {
        Ok(path) => path,
        Err(response) => return response,
    };
    match blocking(move || crate::sqlite::read_schema(&path)).await {
        Ok(Ok(schema)) => no_store(json!({ "schema": schema })),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct RowsQuery {
    table: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    order: Option<String>,
    dir: Option<String>,
    q: Option<String>,
    /// JSON array of `{ column, op, value }` filters.
    filters: Option<String>,
}

/// `GET /api/sqlite/{id}/rows` — one page of one table.
pub async fn rows(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<RowsQuery>,
) -> Response {
    let path = match connection_path(&state, &id) {
        Ok(path) => path,
        Err(response) => return response,
    };
    let Some(table) = query.table.filter(|table| !table.trim().is_empty()) else {
        return bad_request("table is required");
    };
    let limit = query
        .limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, crate::sqlite::MAX_ROWS);
    let offset = query.offset.unwrap_or(0) as usize;
    let filters = match query.filters.filter(|raw| !raw.trim().is_empty()) {
        Some(raw) => match serde_json::from_str::<Vec<crate::sqlite::SqliteFilter>>(&raw) {
            Ok(filters) => filters,
            Err(error) => return bad_request(format!("Invalid filters: {error}")),
        },
        None => Vec::new(),
    };
    match crate::sqlite::table_page(
        path,
        table,
        limit,
        offset,
        query.order.filter(|order| !order.trim().is_empty()),
        query.dir.as_deref() == Some("desc"),
        query.q.filter(|search| !search.trim().is_empty()),
        filters,
    )
    .await
    {
        Ok(result) => no_store(json!({ "result": result })),
        Err(error) => bad_request(error.to_string()),
    }
}

#[derive(Debug, Deserialize)]
pub struct QueryBody {
    sql: String,
    limit: Option<u32>,
    /// Explicitly unlocked by the UI's confirmation; defaults to read-only.
    #[serde(default)]
    write: bool,
}

/// `POST /api/sqlite/{id}/query` — one read-only statement.
pub async fn run(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<QueryBody>,
) -> Response {
    let path = match connection_path(&state, &id) {
        Ok(path) => path,
        Err(response) => return response,
    };
    let sql = body.sql.trim().to_string();
    if sql.is_empty() {
        return bad_request("Enter a statement");
    }
    if sql.len() > MAX_SQL_BYTES {
        return bad_request("That statement is too long");
    }
    let limit = body
        .limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, crate::sqlite::MAX_ROWS);
    match crate::sqlite::execute_mode(path, sql, limit, body.write).await {
        Ok(result) => no_store(json!({ "result": result })),
        Err(error) => bad_request(error.to_string()),
    }
}

#[derive(Debug, Deserialize)]
pub struct CellBody {
    table: String,
    column: String,
    rowid: serde_json::Value,
}

/// `POST /api/sqlite/{id}/cell` — one cell's full value (and BLOB preview data).
pub async fn cell(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<CellBody>,
) -> Response {
    let path = match connection_path(&state, &id) {
        Ok(path) => path,
        Err(response) => return response,
    };
    match crate::sqlite::read_cell(path, body.table, body.column, body.rowid).await {
        Ok(cell) => no_store(json!({ "cell": cell })),
        Err(error) => bad_request(error.to_string()),
    }
}

/// `GET /api/sqlite/{id}/stat` — file size and modification time for refresh hints.
pub async fn stat(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    let path = match connection_path(&state, &id) {
        Ok(path) => path,
        Err(response) => return response,
    };
    match blocking(move || crate::sqlite::file_stat(&path)).await {
        Ok(Ok(stat)) => no_store(json!({ "stat": stat })),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

/// `DELETE /api/sqlite/{id}` — forget a connection; the file is untouched.
pub async fn close(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    if state.sqlite.remove(&id) {
        no_store(json!({ "removed": true }))
    } else {
        not_found("SQLite database not found")
    }
}

use std::path::PathBuf;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct CreateTerminalBody {
    id: Option<String>,
    cwd: String,
    cols: Option<u16>,
    rows: Option<u16>,
}

pub async fn create(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateTerminalBody>,
) -> Response {
    if let Some(id) = &body.id {
        if id.len() != 32 || !id.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return bad_request("Invalid terminal id");
        }
    }
    let cwd = PathBuf::from(&body.cwd);
    if !cwd.is_dir() {
        return bad_request("cwd must be a directory");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let terminals = state.terminals.clone();
    let cols = body.cols.unwrap_or(80);
    let rows = body.rows.unwrap_or(24);
    let id = body.id;
    let logged_cwd = cwd.display().to_string();
    match blocking(move || terminals.create(&cwd, cols, rows, id)).await {
        Ok(Ok(id)) => {
            tracing::debug!(terminal = %id, cwd = %logged_cwd, "terminal started");
            no_store(json!({ "id": id }))
        }
        Ok(Err(error)) => {
            tracing::warn!(cwd = %logged_cwd, %error, "terminal could not start");
            internal(error)
        }
        Err(response) => response,
    }
}

pub async fn get_terminal(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.terminals.cwd(&id) {
        Some(cwd) => no_store(json!({ "id": id, "cwd": cwd })),
        None => not_found("Terminal expired or closed"),
    }
}

#[derive(Debug, Deserialize)]
pub struct TerminalCommand {
    #[serde(rename = "type")]
    kind: String,
    data: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
}

pub async fn command(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<TerminalCommand>,
) -> Response {
    match body.kind.as_str() {
        "input" => {
            let Some(data) = body.data else {
                return bad_request("Invalid terminal command");
            };
            if data.len() > 64 * 1024 {
                return bad_request("Invalid terminal command");
            }
            let terminals = state.terminals.clone();
            let terminal_id = id.clone();
            match blocking(move || terminals.write(&terminal_id, &data)).await {
                Ok(true) => no_store(json!({ "success": true })),
                Ok(false) => not_found("Terminal not found"),
                Err(response) => response,
            }
        }
        "resize" => {
            let cols = body.cols.unwrap_or(80).clamp(2, 1000);
            let rows = body.rows.unwrap_or(24).clamp(2, 1000);
            let terminals = state.terminals.clone();
            let terminal_id = id.clone();
            match blocking(move || terminals.resize(&terminal_id, cols, rows)).await {
                Ok(true) => no_store(json!({ "success": true })),
                Ok(false) => not_found("Terminal not found"),
                Err(response) => response,
            }
        }
        _ => bad_request("Invalid terminal command"),
    }
}

pub async fn kill(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    let terminals = state.terminals.clone();
    let _ = blocking(move || terminals.kill(&id)).await;
    no_store(json!({ "success": true }))
}

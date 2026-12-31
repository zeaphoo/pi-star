//! Preview targets: register a dev-server URL, get the origin its proxy
//! listener answers on.
//!
//! Registration is the only thing the UI asks for. The proxy itself runs on a
//! separate listener per target (`crate::preview`), so no route here ever serves
//! a project's page on pi-star's own origin.

use std::path::PathBuf;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::routes::{bad_request, forbidden, json_error, no_store, not_found};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct PortsQuery {
    cwd: Option<String>,
}

/// `GET /api/previews/ports?cwd=` — HTTP listeners of processes associated with
/// this project. Only the project path is accepted; there is no host/port/pid
/// parameter a caller could use to probe arbitrary local services.
pub async fn ports(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PortsQuery>,
) -> Response {
    let Some(cwd) = query.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd is required");
    };
    let root = PathBuf::from(&cwd);
    if !root.is_dir() {
        return bad_request("cwd must be a directory");
    }
    if !state.roots.is_allowed_existing(&root) {
        return forbidden("Access denied");
    }
    let project = root.canonicalize().unwrap_or(root);
    let scan = state.port_discovery.scan(&state, &project).await;
    no_store(scan)
}

#[derive(Debug, Deserialize)]
pub struct RegisterBody {
    cwd: String,
    url: String,
}

/// `POST /api/previews` — probe a target and start (or reuse) its proxy.
///
/// A target that is not up yet is still registered: the dev server may be
/// compiling, and the toolbar's reload asks again.
pub async fn register(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RegisterBody>,
) -> Response {
    let root = PathBuf::from(&body.cwd);
    if !root.is_dir() {
        return bad_request("cwd must be a directory");
    }
    if !state.roots.is_allowed_existing(&root) {
        return forbidden("Access denied");
    }
    let project = root.canonicalize().unwrap_or(root);
    // The proxy origin must be an address this browser can reach: in a LAN
    // session that is the LAN name it used for the window, not loopback.
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("127.0.0.1")
        .to_string();
    match state
        .previews
        .register(&project.to_string_lossy(), &body.url, state.server_port())
        .await
    {
        Ok(target) => no_store(json!({ "preview": target.view(&host) })),
        Err(error) => bad_request(error.to_string()),
    }
}

/// `POST /api/previews/captures` — save a PNG preview screenshot in the
/// temporary capture directory. The file name is always generated server-side.
pub async fn save_capture(
    State(state): State<Arc<AppState>>,
    request: axum::extract::Request,
) -> Response {
    let is_png = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .is_some_and(|media| media.eq_ignore_ascii_case("image/png"));
    if !is_png {
        return bad_request("Content-Type must be image/png");
    }

    let bytes = match axum::body::to_bytes(
        request.into_body(),
        pi_star_core::preview_captures::MAX_CAPTURE_BYTES,
    )
    .await
    {
        Ok(bytes) => bytes,
        Err(_) => {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Preview capture exceeds the 10 MiB limit",
            );
        }
    };
    if let Err(error) = pi_star_core::preview_captures::validate_png(&bytes) {
        return bad_request(error.to_string());
    }

    let config = state.config.clone();
    let saved = match crate::routes::blocking(move || {
        pi_star_core::preview_captures::save_capture(&config, &bytes)
    })
    .await
    {
        Ok(Ok(saved)) => saved,
        Ok(Err(error)) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Could not save preview capture: {error}"),
            );
        }
        Err(response) => return response,
    };

    no_store(json!({
        "path": saved.path.to_string_lossy(),
        "name": saved.name,
        "bytes": saved.bytes,
        "width": saved.width,
        "height": saved.height,
    }))
}

/// `DELETE /api/previews/{id}` — stop a target's proxy.
pub async fn remove(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if state.previews.remove(&id) {
        no_store(json!({ "removed": true }))
    } else {
        not_found("Preview target not found")
    }
}

use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use pi_star_core::workspace_state::{SectionWrite, WriteOutcome};

use crate::routes::{bad_request, blocking, internal, json_error, no_store};
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct WorkspaceQuery {
    #[serde(rename = "projectKey")]
    project_key: Option<String>,
}

pub async fn get_workspace(
    State(state): State<Arc<AppState>>,
    Query(query): Query<WorkspaceQuery>,
) -> Response {
    let Some(project_key) = query.project_key.filter(|key| !key.is_empty()) else {
        return bad_request("projectKey is required");
    };
    let store = state.workspaces.clone();
    match blocking(move || store.get_project(&project_key)).await {
        Ok(Ok(Some(document))) => no_store(json!({ "document": document })),
        Ok(Ok(None)) => json_error(StatusCode::NOT_FOUND, "Workspace state not found"),
        Ok(Err(error)) if error.is_invalid() => bad_request(error.to_string()),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct PutWorkspaceBody {
    #[serde(rename = "projectKey")]
    project_key: Option<String>,
    section: Option<String>,
    #[serde(rename = "baseRevision")]
    base_revision: Option<u64>,
    state: Option<Value>,
    #[serde(rename = "createOnly", default)]
    create_only: bool,
}

pub async fn put_workspace(
    State(state): State<Arc<AppState>>,
    Json(body): Json<PutWorkspaceBody>,
) -> Response {
    let (Some(project_key), Some(section), Some(base_revision), Some(state_value)) = (
        body.project_key,
        body.section,
        body.base_revision,
        body.state,
    ) else {
        return bad_request("projectKey, section, baseRevision and state are required");
    };
    let store = state.workspaces.clone();
    let request = SectionWrite {
        project_key,
        section,
        base_revision,
        state: state_value,
        create_only: body.create_only,
    };
    match blocking(move || store.put(request)).await {
        Ok(Ok(WriteOutcome::Written { revision })) => no_store(json!({ "revision": revision })),
        Ok(Ok(WriteOutcome::Conflict { current })) => (
            StatusCode::CONFLICT,
            [
                ("Content-Type", "application/json"),
                ("Cache-Control", "no-store"),
            ],
            json!({
                "error": "Workspace section changed; reload and try again",
                "code": "conflict",
                "current": current,
            })
            .to_string(),
        )
            .into_response(),
        Ok(Err(error)) if error.is_invalid() => bad_request(error.to_string()),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

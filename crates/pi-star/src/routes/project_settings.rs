use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::response::Response;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::routes::{bad_request, blocking, internal, no_store};
use crate::state::AppState;

pub async fn get_project_settings(State(state): State<Arc<AppState>>) -> Response {
    let store = state.project_settings.clone();
    match blocking(move || store.read_document()).await {
        Ok(Ok(document)) => no_store(document),
        Ok(Err(error)) if error.is_invalid() => bad_request(error.to_string()),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct PatchProjectSettingsBody {
    #[serde(rename = "projectKey")]
    project_key: Option<String>,
    patch: Option<Value>,
}

pub async fn patch_project_settings(
    State(state): State<Arc<AppState>>,
    Json(body): Json<PatchProjectSettingsBody>,
) -> Response {
    let (Some(project_key), Some(patch)) = (body.project_key, body.patch) else {
        return bad_request("projectKey and patch are required");
    };
    let store = state.project_settings.clone();
    match blocking(move || store.patch(&project_key, &patch)).await {
        Ok(Ok(outcome)) => no_store(json!({
            "revision": outcome.revision,
            "settings": outcome.settings,
        })),
        Ok(Err(error)) if error.is_invalid() => bad_request(error.to_string()),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

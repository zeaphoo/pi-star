//! Renderer liveness for the desktop shell.
//!
//! The shell injects a small script into every webview that POSTs a beat once a
//! second. A beat runs on the page's main thread, so if the renderer wedges
//! (an infinite loop, a stuck effect chain) the beats stop even while the HTTP
//! server keeps running. `app/src/watchdog.rs` polls the GET form and rebuilds
//! the main window when it goes quiet.
//!
//! The endpoints are deliberately public (loopback-only by default): the login
//! page has to beat before a session cookie exists, and a beat carries no data.
//! The beat also reports the page's UI language so the shell can localize its
//! own quit confirmation; that value is only ever used to pick one of the
//! shell's built-in strings.

use std::sync::Arc;
use std::time::Instant;

use axum::extract::{Query, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;

use crate::routes::{bad_request, no_store};
use crate::state::AppState;

const DEFAULT_CLIENT: &str = "main";
const MAX_CLIENT_LEN: usize = 64;
/// BCP-47 tags are short; anything longer is not a locale we can use.
const MAX_LANG_LEN: usize = 35;
/// Only the desktop pages beat; keep a small map so a stray caller cannot grow it.
const MAX_CLIENTS: usize = 16;

/// One renderer heartbeat: when it arrived, and the UI language of that page.
#[derive(Debug, Clone)]
pub struct Beat {
    pub at: Instant,
    pub lang: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct AliveQuery {
    client: Option<String>,
    /// The page's UI language (`localStorage["pi-locale"]` or `navigator.language`).
    lang: Option<String>,
}

fn client_name(query: &AliveQuery) -> Result<String, Response> {
    let client = query.client.as_deref().unwrap_or(DEFAULT_CLIENT).trim();
    if client.is_empty() || client.len() > MAX_CLIENT_LEN {
        return Err(bad_request("client must be 1-64 characters"));
    }
    Ok(client.to_string())
}

/// `POST /api/desktop/alive?client=main`: record a renderer heartbeat.
pub async fn beat(State(state): State<Arc<AppState>>, Query(query): Query<AliveQuery>) -> Response {
    let client = match client_name(&query) {
        Ok(client) => client,
        Err(response) => return response,
    };
    {
        let mut beats = state.desktop_beats.lock();
        if beats.len() >= MAX_CLIENTS && !beats.contains_key(&client) {
            beats.clear();
        }
        beats.insert(
            client,
            Beat {
                at: Instant::now(),
                lang: lang_tag(query.lang.as_deref()),
            },
        );
    }
    no_store(json!({ "ok": true }))
}

/// `GET /api/desktop/alive?client=main`: how long ago the renderer last beat.
pub async fn status(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AliveQuery>,
) -> Response {
    let client = match client_name(&query) {
        Ok(client) => client,
        Err(response) => return response,
    };
    let age_ms = state
        .desktop_beats
        .lock()
        .get(&client)
        .map(|beat| beat.at.elapsed().as_millis() as u64);
    no_store(json!({
        "client": client,
        "alive": age_ms.is_some(),
        "ageMs": age_ms,
    }))
}

/// `GET /api/desktop/running`: sessions with work under way.
///
/// The desktop shell reads this before quitting so closing the window does not
/// silently kill a running turn. It is public for the same reason as the
/// heartbeat: the shell has no cookie while the login page is still up, and the
/// response only lists session ids (no prompt, no paths, no content).
pub async fn running(State(state): State<Arc<AppState>>) -> Response {
    let mut sessions = state.pi_rpc.running_ids();
    sessions.extend(state.agents.running_ids());
    sessions.sort();
    sessions.dedup();
    // The main window's last reported language lets the shell localize its
    // quit dialog with the same language the user picked in the UI.
    let lang = state
        .desktop_beats
        .lock()
        .get(DEFAULT_CLIENT)
        .and_then(|beat| beat.lang.clone());
    no_store(json!({ "sessions": sessions, "lang": lang }))
}

/// Keep only a plausible BCP-47 tag; anything else is ignored by the shell.
fn lang_tag(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() || value.len() > MAX_LANG_LEN {
        return None;
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(value.to_string())
}

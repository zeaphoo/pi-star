use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use pi_star_core::project::{ProjectInfo, project_key};
use pi_star_core::settings;

use crate::auth::{check_password, login_cookie, logout_cookie};
use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

pub async fn web_auth_status(
    State(state): State<Arc<AppState>>,
    headers: axum::http::HeaderMap,
) -> Response {
    let enabled = state.password.is_some();
    let authenticated = !enabled || crate::auth::authenticated(&state, &headers);
    no_store(json!({"enabled": enabled, "authenticated": authenticated}))
}

#[derive(Debug, Deserialize)]
pub struct LoginBody {
    password: String,
}

pub async fn web_auth_login(
    State(state): State<Arc<AppState>>,
    Json(body): Json<LoginBody>,
) -> Response {
    if state.password.is_none() {
        return not_found("Password authentication is disabled");
    }
    if let Some(retry_after) = state.auth_throttle.lock().retry_after() {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [
                (header::CONTENT_TYPE, "application/json".to_string()),
                (header::RETRY_AFTER, retry_after.to_string()),
            ],
            json!({"error": "Too many failed attempts", "retryAfterMs": retry_after * 1000})
                .to_string(),
        )
            .into_response();
    }
    if !check_password(&state, &body.password) {
        let retry_after = state.auth_throttle.lock().fail();
        return (
            StatusCode::UNAUTHORIZED,
            [
                (header::CONTENT_TYPE, "application/json".to_string()),
                (header::RETRY_AFTER, retry_after.to_string()),
            ],
            json!({"error": "Invalid password", "retryAfterMs": retry_after * 1000}).to_string(),
        )
            .into_response();
    }
    state.auth_throttle.lock().succeed();
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (header::SET_COOKIE, login_cookie(&state.auth_token)),
        ],
        json!({"ok": true}).to_string(),
    )
        .into_response()
}

pub async fn web_auth_logout() -> Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (header::SET_COOKIE, logout_cookie()),
        ],
        json!({"ok": true}).to_string(),
    )
        .into_response()
}

fn parse_version(value: &str) -> Option<Vec<u64>> {
    let value = value.trim().trim_start_matches('v');
    let core = value.split(['-', '+']).next().unwrap_or(value);
    let parts: Option<Vec<u64>> = core.split('.').map(|part| part.parse().ok()).collect();
    parts.filter(|parts| !parts.is_empty())
}

fn is_newer_stable(candidate: &str, current: &str) -> bool {
    let (Some(candidate), Some(current)) = (parse_version(candidate), parse_version(current))
    else {
        return false;
    };
    for index in 0..candidate.len().max(current.len()) {
        let left = candidate.get(index).copied().unwrap_or(0);
        let right = current.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

/// Whether anything may reach the network: one rule for the model catalog and
/// this update check alike. `PI_OFFLINE` is pi's own switch, so a user who set
/// it for pi does not also have to know pi-star's.
pub fn offline() -> bool {
    std::env::var_os("PI_OFFLINE").is_some()
}

/// The checks that turn the update check off: `PI_OFFLINE` (nothing may reach
/// the network), and pi-star's own switches, which pi-web users already know
/// under its name.
fn skips_version_check(offline: bool, star_skip: bool, web_skip: bool) -> bool {
    offline || star_skip || web_skip
}

pub async fn app_update(State(state): State<Arc<AppState>>) -> Response {
    let current = env!("CARGO_PKG_VERSION");
    let skip = skips_version_check(
        offline(),
        std::env::var("PI_STAR_SKIP_VERSION_CHECK").ok().as_deref() == Some("1"),
        std::env::var("PI_WEB_SKIP_VERSION_CHECK").ok().as_deref() == Some("1"),
    );
    if skip {
        return no_store(json!({
            "currentVersion": current,
            "latestVersion": current,
            "updateAvailable": false,
            "releaseUrl": "",
        }));
    }
    {
        let cache = state.update_cache.lock();
        if let Some((at, value)) = cache.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(12 * 60 * 60) {
                return no_store(value.clone());
            }
        }
    }
    let url = std::env::var("PI_STAR_UPDATE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            std::env::var("PI_WEB_UPDATE_URL")
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| {
            "https://api.github.com/repos/zeaphoo/pi-star/releases/latest".to_string()
        });
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_default()
        .get(&url)
        .header("Accept", "application/json")
        .header("User-Agent", "pi-star")
        .send()
        .await;
    let value = match response {
        Ok(response) if response.status().is_success() => {
            let payload: Value = response.json().await.unwrap_or(Value::Null);
            let latest = payload
                .get("version")
                .and_then(Value::as_str)
                .or_else(|| payload.get("tag_name").and_then(Value::as_str))
                .map(|value| value.trim_start_matches('v').to_string())
                .unwrap_or_else(|| current.to_string());
            let release_url = payload
                .get("releaseUrl")
                .and_then(Value::as_str)
                .or_else(|| payload.get("html_url").and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
            json!({
                "currentVersion": current,
                "latestVersion": latest,
                "updateAvailable": is_newer_stable(&latest, current),
                "releaseUrl": release_url,
            })
        }
        _ => {
            if let Some((_, value)) = state.update_cache.lock().as_ref() {
                return no_store(value.clone());
            }
            return crate::routes::json_error(
                axum::http::StatusCode::BAD_GATEWAY,
                "Could not query the release feed",
            );
        }
    };
    *state.update_cache.lock() = Some((std::time::Instant::now(), value.clone()));
    no_store(value)
}

pub async fn home() -> Response {
    let home = settings::home_dir().unwrap_or_default();
    no_store(json!({"home": home.to_string_lossy()}))
}

#[derive(Debug, Deserialize)]
pub struct CwdBody {
    cwd: Option<String>,
}

pub async fn validate_cwd(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CwdBody>,
) -> Response {
    let Some(cwd) = body.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("Path is required");
    };
    let cwd = normalize_cwd(&cwd);
    let lookup_cwd = cwd.clone();
    let prepared = match blocking(move || -> Option<(String, String)> {
        if !lookup_cwd.is_dir() {
            return None;
        }
        let project = ProjectInfo::for_cwd(&lookup_cwd);
        let key = project_key(Path::new(&project.project_root));
        Some((project.project_root, key))
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let Some((project_root, project_key)) = prepared else {
        return bad_request(format!("Directory does not exist: {}", cwd.display()));
    };
    state.roots.add(&cwd);
    no_store(json!({
        "success": true,
        "cwd": cwd.to_string_lossy(),
        "projectRoot": project_root,
        "projectKey": project_key,
    }))
}

fn normalize_cwd(cwd: &str) -> PathBuf {
    // pi normalizes what a user types or a shell hands over: `~`/`~/`/`~\` and,
    // on Windows, Git Bash/MSYS/WSL drive paths (`/c/Users/me`).
    let expanded = pi_star_core::config::expand_tilde(cwd);
    let path = PathBuf::from(pi_star_core::config::windows_shell_path(
        &expanded.to_string_lossy(),
    ));
    let path = if path.is_absolute() {
        path
    } else {
        std::env::current_dir().unwrap_or_default().join(path)
    };
    // Windows spells an absolute path `\\?\C:\...` after canonicalize; the
    // picker shows this, and the picker's choice becomes a session folder name.
    pi_star_core::config::simplify_path(&path)
}

#[derive(Debug, Deserialize, Default)]
pub struct BrowseQuery {
    path: Option<String>,
    #[serde(rename = "showHidden")]
    show_hidden: Option<String>,
}

/// Dot-prefixed names are hidden on every platform; Windows also marks files
/// with the hidden attribute, which a leading dot does not cover.
fn is_hidden_directory(entry: &std::fs::DirEntry) -> bool {
    if entry.file_name().to_string_lossy().starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        return entry
            .metadata()
            .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    false
}

pub async fn browse_cwd(Query(query): Query<BrowseQuery>) -> Response {
    let start = query
        .path
        .filter(|value| !value.trim().is_empty())
        .map(|value| normalize_cwd(&value))
        .or_else(settings::home_dir)
        .unwrap_or_default();
    // Older callers omitted the switch; they keep seeing hidden folders.
    let show_hidden = query
        .show_hidden
        .as_deref()
        .map(|value| matches!(value, "1" | "true"))
        .unwrap_or(true);
    let resolved = pi_star_core::config::simplify_path(&start.canonicalize().unwrap_or(start));
    let home_path = settings::home_dir();
    let browse_path = resolved.clone();
    let prepared = match blocking(move || -> Option<Vec<Value>> {
        if !browse_path.is_dir() {
            return None;
        }
        let mut directories = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&browse_path) {
            for entry in entries.flatten() {
                if !show_hidden && is_hidden_directory(&entry) {
                    continue;
                }
                let path = entry.path();
                let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
                    || (entry
                        .file_type()
                        .map(|kind| kind.is_symlink())
                        .unwrap_or(false)
                        && path.is_dir());
                if is_dir {
                    let modified_ms = std::fs::metadata(&path)
                        .and_then(|metadata| metadata.modified())
                        .ok()
                        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|elapsed| elapsed.as_millis() as u64);
                    directories.push(json!({
                        "name": entry.file_name().to_string_lossy(),
                        "path": path.to_string_lossy(),
                        "modifiedMs": modified_ms,
                    }));
                }
            }
        }
        directories.sort_by(|a, b| {
            a.get("name")
                .and_then(Value::as_str)
                .cmp(&b.get("name").and_then(Value::as_str))
        });
        Some(directories)
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let Some(directories) = prepared else {
        return not_found("Directory does not exist");
    };
    no_store(json!({
        "path": resolved.to_string_lossy(),
        "homePath": home_path.as_ref().map(|path| path.to_string_lossy().into_owned()),
        "parentPath": resolved.parent().map(|parent| parent.to_string_lossy().into_owned()),
        "directories": directories,
    }))
}

#[derive(Debug, Deserialize)]
pub struct CreateDirBody {
    path: String,
    name: String,
}

pub async fn create_cwd(Json(body): Json<CreateDirBody>) -> Response {
    let parent = normalize_cwd(&body.path);
    let name = body.name.trim().to_string();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return bad_request("Directory name must be a single folder name");
    }
    let target = parent.join(&name);
    let create_target = target.clone();
    match blocking(move || {
        if !parent.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "parent is not a directory",
            ));
        }
        std::fs::create_dir(&create_target)
    })
    .await
    {
        Ok(Ok(())) => no_store(json!({"success": true, "path": target.to_string_lossy()})),
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            crate::routes::json_error(
                StatusCode::CONFLICT,
                "A file or directory with this name already exists",
            )
        }
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            bad_request("Parent path is not a directory")
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn open_in_explorer_status(headers: axum::http::HeaderMap) -> Response {
    let loopback = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_none_or(|host| {
            host.starts_with("127.0.0.1")
                || host.starts_with("localhost")
                || host.starts_with("[::1]")
        });
    no_store(json!({
        "supported": loopback && matches!(std::env::consts::OS, "linux" | "macos" | "windows"),
        "reason": if loopback { Value::Null } else { Value::String("remote".into()) },
        "platform": std::env::consts::OS,
    }))
}

#[derive(Debug, Deserialize)]
pub struct OpenBody {
    /// Open this directory. Ignored when `path` is given.
    #[serde(default)]
    cwd: Option<String>,
    /// Reveal this file or directory in the system file manager.
    #[serde(default)]
    path: Option<String>,
}

pub async fn open_in_explorer(
    State(state): State<Arc<AppState>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<OpenBody>,
) -> Response {
    let loopback = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_none_or(|host| {
            host.starts_with("127.0.0.1")
                || host.starts_with("localhost")
                || host.starts_with("[::1]")
        });
    if !loopback {
        return forbidden("remote");
    }
    let target = if let Some(path) = body.path.filter(|value| !value.trim().is_empty()) {
        let target = PathBuf::from(path);
        if !state.roots.is_allowed_existing(&target) {
            return forbidden("access-denied");
        }
        if !target.exists() {
            return not_found("not-found");
        }
        target
    } else {
        let Some(cwd) = body.cwd.filter(|value| !value.trim().is_empty()) else {
            return bad_request("cwd or path is required");
        };
        let cwd = PathBuf::from(cwd);
        if !state.roots.is_allowed_existing(&cwd) {
            return forbidden("access-denied");
        }
        if !cwd.is_dir() {
            return bad_request("not-a-directory");
        }
        cwd
    };
    #[cfg(target_os = "macos")]
    let (program, args) = (
        "open",
        vec!["-R".to_string(), target.to_string_lossy().into_owned()],
    );
    #[cfg(target_os = "windows")]
    let (program, args) = (
        "explorer",
        vec![format!("/select,{}", target.to_string_lossy())],
    );
    #[cfg(all(unix, not(target_os = "macos")))]
    let (program, args) = {
        // Most Linux file managers have no portable "select this entry": open
        // the containing directory instead.
        let directory = if target.is_dir() {
            target.clone()
        } else {
            target.parent().unwrap_or(&target).to_path_buf()
        };
        ("xdg-open", vec![directory.to_string_lossy().into_owned()])
    };
    let mut command = std::process::Command::new(program);
    command.args(args);
    // Reap the launcher: a dropped `Child` stays a zombie until this server
    // exits, and those zombies cannot be killed from Activity Monitor.
    match crate::launcher::spawn_and_reap(command) {
        Ok(()) => no_store(json!({"opened": true})),
        Err(error) => internal(error),
    }
}

pub async fn _unused(_body: Json<Value>) -> Response {
    no_store(json!({}))
}

/// `GET /manifest.webmanifest`: the Rust server generates the web app manifest
/// and reads `PI_STAR_APP_NAME` (or the legacy `PI_WEB_APP_NAME`) per request.
pub async fn manifest() -> Response {
    let name = std::env::var("PI_STAR_APP_NAME")
        .or_else(|_| std::env::var("PI_WEB_APP_NAME"))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Pi Star".to_string());
    let body = json!({
        "id": "/",
        "name": name,
        "short_name": name,
        "description": "Pi Star, local web interface for the pi coding agent",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": "#ffffff",
        "theme_color": "#1a1a1a",
        "categories": ["developer", "productivity"],
        "lang": "en",
        "icons": [
            {"src": "/icons/pi-star.svg", "sizes": "any", "type": "image/svg+xml", "purpose": "any"},
            {"src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
            {"src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}
        ]
    });
    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/manifest+json",
            ),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
        body.to_string(),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::skips_version_check;

    #[test]
    fn any_offline_switch_skips_the_version_check() {
        assert!(!skips_version_check(false, false, false));
        // PI_OFFLINE is pi's switch: setting it for pi must silence this too.
        assert!(skips_version_check(true, false, false));
        assert!(skips_version_check(false, true, false));
        assert!(skips_version_check(false, false, true));
    }
}

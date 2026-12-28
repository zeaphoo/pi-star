use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};

use pi_star_core::models;
use pi_star_core::session::{
    self, append_lines, append_session_info, build_context_turns_with_through,
    build_context_with_through, build_tree, compute_stats, create_session_file, entry_id,
    entry_type, is_tool_selection_type, read_session, read_session_repairing_interruptions,
    session_active_spans, slice_active_branch,
};
use pi_star_core::session_search;
use pi_star_core::settings;
use pi_star_core::transcript_notices;

use pi_star_core::agent::backend::BackendKind;

use crate::routes::{
    bad_request, blocking, internal, json_error, no_store, not_found, session_path,
};
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct ListQuery {
    /// Full sidebar details (`messageCount`, `firstMessage`, relation).
    /// The list is summary-only unless a client explicitly asks for them.
    details: Option<String>,
    /// Kept for older clients: `summary=0` asks for details, `summary=1` for
    /// the header-only listing.
    summary: Option<String>,
}

pub async fn list(State(state): State<Arc<AppState>>, Query(query): Query<ListQuery>) -> Response {
    // Default to the cheap listing: a naked `/api/sessions` must not parse
    // every transcript. The sidebar hydrates details once it has painted.
    let summary = query.details.as_deref() != Some("1") && query.summary.as_deref() != Some("0");
    let index = state.session_index.clone();
    let config = state.config.clone();
    let sessions = match blocking(move || index.scan(&config, summary)).await {
        Ok(sessions) => sessions,
        Err(response) => return response,
    };
    // A session's folder is a place the UI may inspect. The startup scan only
    // saw the sessions that existed then, and a session created from the CLI
    // arrives here first. The containment check is a string compare, so a poll
    // over hundreds of known sessions adds nothing.
    for session in &sessions {
        if !state.roots.is_allowed(Path::new(&session.cwd)) {
            state.roots.add(&session.cwd);
        }
        if let Some(root) = &session.project_root
            && !state.roots.is_allowed(Path::new(root))
        {
            state.roots.add(root);
        }
    }
    // Same numeric generation the running poll returns. A timestamp or an
    // uptime here never matches it, so every poll looked like a list change.
    let version = state.session_index.version();
    let mut running = state.agents.running_ids();
    let mut awaiting = state.agents.awaiting_input_ids();
    running.extend(state.pi_rpc.running_ids());
    awaiting.extend(state.pi_rpc.awaiting_input_ids());
    let mut subagents_active: Vec<String> = Vec::new();
    let mut sessions = sessions;
    let controller = state.agents.subagent_controller();
    if let Some(controller) = controller {
        for id in controller.live_ids() {
            if !running.contains(&id) {
                running.push(id.clone());
            }
            if let Some(info) = controller.live_run(&id)
                && !info.parent_session_id.is_empty()
                && !subagents_active.contains(&info.parent_session_id)
            {
                subagents_active.push(info.parent_session_id);
            }
        }
    }
    let lock_config = state.config.clone();
    let locks = match blocking(move || session::subagent_locks(&lock_config)).await {
        Ok(locks) => locks,
        Err(response) => return response,
    };
    let locked_ids: std::collections::HashSet<&str> =
        locks.iter().map(|lock| lock.id.as_str()).collect();
    for lock in &locks {
        if !running.contains(&lock.id) {
            running.push(lock.id.clone());
        }
        if let Some(parent) = &lock.parent_session_id
            && !subagents_active.contains(parent)
        {
            subagents_active.push(parent.clone());
        }
    }
    // A persisted `running`/`queued` status with no live run was cut off by a
    // restart: report it as interrupted instead of a spinner that never ends.
    // A standard PI child's lock marker is its live run.
    for session in &mut sessions {
        let Some(relation) = session.relation.as_mut() else {
            continue;
        };
        let session::SessionRelation::Subagent {
            status,
            parent_session_id,
            ..
        } = relation
        else {
            continue;
        };
        if let Some(info) = controller.and_then(|controller| controller.live_run(&session.id)) {
            if !info.status.is_terminal() {
                *status = info.status.as_str().to_string();
            }
        } else if matches!(status.as_str(), "running" | "queued" | "starting") {
            if locked_ids.contains(session.id.as_str()) {
                if !parent_session_id.is_empty() && !subagents_active.contains(parent_session_id) {
                    subagents_active.push(parent_session_id.clone());
                }
            } else {
                *status = "interrupted".to_string();
            }
        }
    }
    no_store(json!({
        "sessions": sessions,
        "sessionListVersion": version,
        "runningSessionIds": running,
        "awaitingInputSessionIds": awaiting,
        "completionNotificationSuppressedSessionIds": [],
        "sessionUiStateRevision": state.ui_state.revision(),
        "subagentsActiveSessionIds": subagents_active,
    }))
}

#[derive(Debug, Deserialize, Default)]
pub struct SessionQuery {
    tail: Option<usize>,
    turns: Option<usize>,
    before: Option<String>,
    /// A search hit the page must reach (far older than the loaded window).
    through: Option<String>,
    tree: Option<String>,
    #[serde(rename = "deferThinking")]
    defer_thinking: Option<String>,
    #[serde(rename = "deferMedia")]
    defer_media: Option<String>,
}

pub async fn get_session(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<SessionQuery>,
) -> Response {
    let path = match session_path(state.config.clone(), id.clone()).await {
        Some(path) => path,
        None => return not_found("Session not found"),
    };
    let read_path = path.clone();
    let build_id = id.clone();
    let tail_query = query.tail;
    let turns_query = query.turns;
    let before = query.before.clone();
    let through = query.through.clone();
    let defer_thinking = query.defer_thinking.clone();
    let defer_media = query.defer_media.clone();
    let notices_config = state.config.clone();
    let live_backend = state.active_backend(&id).is_some();
    let prepared = match blocking(move || -> Result<_, String> {
        let repair_interrupted = !live_backend
            && !notices_config
                .subagent_locks_dir()
                .join(format!("{build_id}.json"))
                .is_file();
        let session = if repair_interrupted {
            read_session_repairing_interruptions(&read_path)
        } else {
            read_session(&read_path)
        }
        .map_err(|error| error.to_string())?;
        // The v3 file is the source of truth, live wrapper or not: the harness
        // appends through to it, and every other read path (`/context`,
        // `/entries`, `/stats`) already reads it. A wrapper used to shadow the
        // file here, which made this one route disagree with the rest and left
        // `?force=1` with nothing to rebuild.
        //
        // Borrow the entries: cloning the whole transcript here doubled the
        // peak heap of opening a large session. Every builder below only reads.
        let entries = &session.entries;
        let info = session.info();
        let leaf_id = session.leaf_id();
        let tail = tail_query
            .unwrap_or(session::DEFAULT_TAIL)
            .clamp(1, session::MAX_TAIL);
        let defer_thinking = defer_thinking.as_deref().is_some_and(|value| value != "0");
        let defer_media = defer_media.as_deref().is_some_and(|value| value != "0");
        let branch_start = before
            .clone()
            .or_else(|| leaf_id.clone())
            .or_else(|| entries.last().and_then(entry_id));
        let context = if through
            .as_deref()
            .is_some_and(|hit| !session::branch_holds(entries, branch_start.as_deref(), hit))
        {
            None
        } else {
            let mut context = match turns_query {
                Some(turns) => build_context_turns_with_through(
                    &build_id,
                    entries,
                    leaf_id.as_deref(),
                    turns,
                    before.as_deref(),
                    through.as_deref(),
                    defer_thinking,
                    defer_media,
                ),
                None => build_context_with_through(
                    &build_id,
                    entries,
                    leaf_id.as_deref(),
                    tail,
                    before.as_deref(),
                    through.as_deref(),
                    defer_thinking,
                    defer_media,
                ),
            };
            attach_transcript_notices(
                &mut context,
                entries,
                leaf_id.as_deref(),
                &notices_config,
                &session.header.cwd,
            );
            Some(context)
        };
        let tree = build_tree(entries);
        let labels = session::entry_labels(entries);
        let stats = compute_stats(entries);
        let tool_names = entries
            .iter()
            .find(|entry| {
                entry_type(entry) == Some("custom")
                    && is_tool_selection_type(entry.get("customType").and_then(Value::as_str))
            })
            .and_then(|entry| entry.pointer("/data/tools").cloned());
        let latest = entries.last().and_then(entry_id).unwrap_or_default();
        let revision = format!("{}:{}:{}", info.modified, entries.len(), latest);
        let activity = session_active_spans(entries);
        let turn_checkpoints: Vec<Value> = pi_star_core::checkpoints::turns::from_entries(entries)
            .into_iter()
            .filter(|record| record.kind == pi_star_core::checkpoints::CheckpointKind::Turn)
            .filter_map(|record| {
                let after_entry_id = record.after_entry_id?;
                Some(json!({
                    "afterEntryId": after_entry_id,
                    "oid": record.oid,
                    "turn": record.turn,
                    "files": record.files,
                }))
            })
            .collect();
        Ok((
            info,
            leaf_id,
            context,
            tree,
            labels,
            stats,
            tool_names,
            revision,
            activity,
            turn_checkpoints,
        ))
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let (
        info,
        leaf_id,
        context,
        tree,
        labels,
        stats,
        tool_names,
        revision,
        activity,
        turn_checkpoints,
    ) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => return internal(error),
    };
    state.roots.add(&info.cwd);
    if let Some(root) = &info.project_root {
        state.roots.add(root);
    }
    let mut info = info;
    // Same settlement as the list: a live controller or a standard PI child's
    // lock marker owns a running subagent's status; a persisted one with no
    // live run was cut off by a restart.
    let lock_config = state.config.clone();
    let lock_id = info.id.clone();
    let locked = match blocking(move || session::has_subagent_lock(&lock_config, &lock_id)).await {
        Ok(locked) => locked,
        Err(response) => return response,
    };
    if let Some(relation) = info.relation.as_mut()
        && let session::SessionRelation::Subagent { status, .. } = relation
    {
        if let Some(live) = state
            .agents
            .subagent_controller()
            .and_then(|controller| controller.live_run(&info.id))
        {
            if !live.status.is_terminal() {
                *status = live.status.as_str().to_string();
            }
        } else if !locked && matches!(status.as_str(), "running" | "queued" | "starting") {
            *status = "interrupted".to_string();
        }
    }
    let mut response = json!({
        "sessionId": id,
        "filePath": path.to_string_lossy(),
        "info": info,
        "leafId": leaf_id,
        "tree": tree,
        "snapshotRevision": revision,
        "context": context.map(|context| json!(context)).unwrap_or(Value::Null),
        "stats": stats,
        "totalActiveMs": activity.active_ms,
        "activeMs": activity.active_ms,
        "activeSpans": activity.active_spans,
        "turnCheckpoints": turn_checkpoints,
    });
    if query.tree.as_deref() == Some("summary") {
        response["treeFormat"] = Value::String("summary".into());
    }
    if let Some(tool_names) = tool_names {
        response["toolNames"] = tool_names;
    }
    if !labels.is_empty() {
        response["labels"] = json!(labels);
    }
    no_store(response)
}

#[derive(Debug, Deserialize)]
pub struct RenameBody {
    name: String,
}

pub async fn rename(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<RenameBody>,
) -> Response {
    if state.route_backend_async(&id).await == BackendKind::Rpc {
        if let Some(active) = state.pi_rpc.get(&id) {
            let active = match state
                .pi_rpc
                .fresh_for_write(active, "set_session_name")
                .await
            {
                Ok(active) => active,
                Err(error) => return internal(error),
            };
            return match active
                .send(&json!({"type": "set_session_name", "name": body.name.trim()}))
                .await
            {
                Ok(_) => no_store(json!({ "ok": true })),
                Err(error) => internal(error),
            };
        }
    }
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let name = body.name.trim().to_string();
    match blocking(move || append_session_info(&path, &name)).await {
        Ok(Ok(())) => no_store(json!({ "ok": true })),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn delete(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    state.agents.remove(&id);
    state.pi_rpc.remove(&id);
    state.remember_session_deleted(&id);
    let state_for_delete = state.clone();
    let deleted = match blocking(move || delete_session_file(&state_for_delete, &path)).await {
        Ok(deleted) => deleted,
        Err(response) => return response,
    };
    no_store(json!({ "ok": true, "deleted": deleted }))
}

#[derive(Debug, Deserialize)]
pub struct DeleteManyBody {
    ids: Vec<String>,
}

pub async fn delete_many(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DeleteManyBody>,
) -> Response {
    let state_for_delete = state.clone();
    let ids = body.ids;
    let (deleted, missing) = match blocking(move || {
        let mut deleted = Vec::new();
        let mut missing = Vec::new();
        for id in ids {
            match session::resolve_session_path(&state_for_delete.config, &id) {
                Some(path) => {
                    state_for_delete.agents.remove(&id);
                    state_for_delete.pi_rpc.remove(&id);
                    state_for_delete.remember_session_deleted(&id);
                    delete_session_file(&state_for_delete, &path);
                    deleted.push(id);
                }
                None => missing.push(id),
            }
        }
        (deleted, missing)
    })
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    no_store(json!({ "deleted": deleted, "missing": missing }))
}

fn delete_session_file(state: &AppState, path: &Path) -> usize {
    let target_id = read_session(path).ok().map(|session| session.header.id);
    let mut deleted = 0usize;
    for candidate in state.session_index.scan(&state.config, false) {
        let parent_matches = candidate
            .parent_session_id
            .as_deref()
            .zip(target_id.as_deref())
            .is_some_and(|(parent, target)| parent == target);
        let subagent_matches = matches!(
            &candidate.relation,
            Some(session::SessionRelation::Subagent { parent_session_id, .. })
                if target_id.as_deref() == Some(parent_session_id.as_str())
        );
        if parent_matches || subagent_matches {
            state.remember_session_deleted(&candidate.id);
            let _ = std::fs::remove_file(&candidate.path);
            deleted += 1;
        }
    }
    if let Some(id) = target_id {
        state.remember_session_deleted(&id);
    }
    if std::fs::remove_file(path).is_ok() {
        deleted += 1;
    }
    state.session_index.invalidate(path);
    deleted
}

#[derive(Debug, Deserialize)]
pub struct StatsBody {
    ids: Vec<String>,
}

pub async fn stats(State(state): State<Arc<AppState>>, Json(body): Json<StatsBody>) -> Response {
    let config = state.config.clone();
    let ids = body.ids;
    let stats = match blocking(move || {
        let mut stats = serde_json::Map::new();
        for id in ids {
            if let Some(path) = session::resolve_session_path(&config, &id)
                && let Some(summary) = pi_star_core::session_stats::summary_for_path(&path)
            {
                stats.insert(id, summary);
            }
        }
        stats
    })
    .await
    {
        Ok(stats) => stats,
        Err(response) => return response,
    };
    no_store(json!({ "stats": stats }))
}

#[derive(Debug, Deserialize, Default)]
pub struct SearchQuery {
    q: Option<String>,
}

pub async fn search(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SearchQuery>,
) -> Response {
    let query = query.q.unwrap_or_default().trim().to_string();
    if query.chars().count() > 200 {
        return bad_request("Search query exceeds 200 characters");
    }
    if query.is_empty() {
        return no_store(json!({ "results": [], "truncated": false }));
    }
    let config = state.config.clone();
    let index = state.session_index.clone();
    let query_for_search = query.clone();
    let response = match blocking(move || {
        let sessions = index.scan(&config, false);
        session_search::search_sessions(sessions, &query_for_search)
    })
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    match response {
        Ok(response) => no_store(json!(response)),
        Err(error) => internal(error),
    }
}

pub async fn ui_state_get(State(state): State<Arc<AppState>>) -> Response {
    let store = state.ui_state.clone();
    match blocking(move || store.read()).await {
        Ok(state) => no_store(json!({ "state": state })),
        Err(response) => response,
    }
}

pub async fn ui_state_post(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let store = state.ui_state.clone();
    match blocking(move || store.apply(&body)).await {
        Ok(Ok(state)) => no_store(json!({ "state": state })),
        Ok(Err(error)) => json_error(StatusCode::BAD_REQUEST, error.to_string()),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct ForkBody {
    #[serde(rename = "entryId")]
    entry_id: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    id: Option<String>,
    /// Copy the whole session into this folder instead of forking in place.
    cwd: Option<String>,
}

pub async fn fork_body(State(state): State<Arc<AppState>>, Json(body): Json<ForkBody>) -> Response {
    let id = body.session_id.or(body.id).unwrap_or_default();
    fork_session_inner(&state, &id, body.entry_id.as_deref(), body.cwd.as_deref()).await
}

pub async fn fork_session(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<ForkBody>,
) -> Response {
    fork_session_inner(&state, &id, body.entry_id.as_deref(), body.cwd.as_deref()).await
}

fn fork_refusal(status: StatusCode, code: &str, error: impl Into<String>) -> Response {
    (status, Json(json!({"error": error.into(), "code": code}))).into_response()
}

/// pi's whole-session Fork when the session's folder is gone: copy every
/// branch into a new session filed under `target`, whose header points at the
/// source. The source stays untouched, so the old project keeps its history.
async fn fork_session_into_cwd(state: &Arc<AppState>, source_id: &str, target: &str) -> Response {
    // The chosen folder becomes the new session's cwd and its folder name.
    let target_path = pi_star_core::config::simplify_path(&PathBuf::from(target));
    if target.trim().is_empty() || !target_path.is_absolute() {
        return fork_refusal(
            StatusCode::BAD_REQUEST,
            "cwd-invalid",
            "The selected folder must be an absolute path",
        );
    }
    let target_for_meta = target_path.clone();
    match blocking(move || -> Result<bool, String> {
        std::fs::metadata(&target_for_meta)
            .map(|metadata| metadata.is_dir())
            .map_err(|error| error.to_string())
    })
    .await
    {
        Ok(Ok(true)) => {}
        Ok(Ok(false)) => {
            return fork_refusal(
                StatusCode::BAD_REQUEST,
                "cwd-invalid",
                "The selected folder is not a directory",
            );
        }
        _ => {
            return fork_refusal(
                StatusCode::BAD_REQUEST,
                "cwd-invalid",
                format!("Directory does not exist: {target}"),
            );
        }
    }

    let Some(path) = session_path(state.config.clone(), source_id.to_string()).await else {
        return fork_refusal(StatusCode::NOT_FOUND, "not_found", "Session not found");
    };
    let config = state.config.clone();
    let source_path = path.clone();
    let target_owned = target_path.clone();
    let source_id_owned = source_id.to_string();
    let result = match blocking(
        move || -> Result<Value, (StatusCode, &'static str, String)> {
            let session = read_session(&source_path)
                .map_err(|error| (StatusCode::NOT_FOUND, "not_found", error.to_string()))?;
            let info = session.info();
            if !info.cwd.is_empty() && Path::new(&info.cwd).exists() {
                return Err((
                    StatusCode::CONFLICT,
                    "cwd-exists",
                    format!("The session's folder still exists: {}", info.cwd),
                ));
            }
            if matches!(
                info.relation,
                Some(pi_star_core::session::SessionRelation::Subagent { .. })
            ) {
                return Err((
                    StatusCode::CONFLICT,
                    "subagent",
                    "A subagent session cannot be forked".into(),
                ));
            }
            if !session
                .entries
                .iter()
                .any(|entry| entry_type(entry) == Some("message"))
            {
                return Err((
                    StatusCode::CONFLICT,
                    "empty",
                    "Nothing to fork: the session has no messages".into(),
                ));
            }

            let new_path = pi_star_core::session::create_session_file_with_parent(
                &config,
                &target_owned,
                Some(&source_path),
            )
            .map_err(|error| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed",
                    error.to_string(),
                )
            })?;
            append_lines(&new_path, &session.entries).map_err(|error| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed",
                    error.to_string(),
                )
            })?;
            let mut new_info = read_session(&new_path)
                .map(|session| serde_json::to_value(session.info()))
                .ok()
                .and_then(Result::ok)
                .unwrap_or(Value::Null);
            if new_info.is_object() {
                new_info["parentSessionId"] = Value::String(source_id_owned.clone());
                new_info["relation"] = json!({"kind": "fork", "originSessionId": source_id_owned});
            }
            let new_id = new_info
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            Ok(json!({"sessionId": new_id, "session": new_info}))
        },
    )
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    match result {
        Ok(value) => {
            state.roots.add(&target_path);
            no_store(value)
        }
        Err((status, code, error)) => fork_refusal(status, code, error),
    }
}

async fn fork_session_inner(
    state: &Arc<AppState>,
    id: &str,
    entry_id: Option<&str>,
    cwd: Option<&str>,
) -> Response {
    if let Some(target) = cwd.filter(|target| !target.trim().is_empty()) {
        return fork_session_into_cwd(state, id, target).await;
    }
    if state.route_backend_async(id).await == BackendKind::Rpc {
        if let Some(active) = state.pi_rpc.get(id) {
            // With an entry, pi forks before that user message. Without one the
            // session is copied as it stands, which is what the file-backed path
            // below does. Asking pi to fork the leaf was wrong: pi's fork splits
            // before a *user* message and rejects a leaf that is the assistant's
            // reply, so forking any settled session failed with "Invalid entry ID
            // for forking".
            let command_type = if entry_id.is_some_and(|entry| !entry.is_empty()) {
                "fork"
            } else {
                "clone"
            };
            let active = match state.pi_rpc.fresh_for_write(active, command_type).await {
                Ok(active) => active,
                Err(error) => return internal(error),
            };
            let result = match entry_id {
                Some(entry) if !entry.is_empty() => {
                    match active.send(&json!({"type":"fork", "entryId": entry})).await {
                        Ok(result) => result,
                        Err(error) => return internal(error),
                    }
                }
                _ => match active.send(&json!({"type":"clone"})).await {
                    Ok(result) => result,
                    Err(error) => return internal(error),
                },
            };
            let new_id = result
                .get("newSessionId")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| active.id());
            let new_path = active.path();
            let info_path = new_path.clone();
            let mut info = match blocking(move || {
                read_session(&info_path)
                    .map(|session| serde_json::to_value(session.info()))
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or(Value::Null)
            })
            .await
            {
                Ok(info) => info,
                Err(response) => return response,
            };
            if info.is_object() {
                info["parentSessionId"] = Value::String(id.to_string());
                info["relation"] = json!({"kind":"fork","originSessionId": id});
            }
            return no_store(json!({ "sessionId": new_id, "session": info }));
        }
    }
    let Some(path) = session_path(state.config.clone(), id.to_string()).await else {
        return not_found("Session not found");
    };
    let config = state.config.clone();
    let id_owned = id.to_string();
    let entry_owned = entry_id.map(str::to_owned);
    let path_for_fork = path.clone();
    let result = match blocking(move || -> Result<Value, String> {
        let path = path_for_fork;
        let session = read_session(&path).map_err(|error| error.to_string())?;
        let leaf = entry_owned.or_else(|| session.leaf_id());
        let entries = slice_active_branch(&session.entries, leaf.as_deref(), 100_000, false);
        let new_path = create_session_file(&config, Path::new(&session.cwd()))
            .map_err(|error| error.to_string())?;
        append_lines(&new_path, &entries).map_err(|error| error.to_string())?;
        let Ok(mut new_session) = read_session(&new_path) else {
            return Err("The forked session could not be read".to_string());
        };
        let source_title = session.name().unwrap_or_else(|| "Session".into());
        let title = format!("{} · {:04x}", source_title, rand_suffix());
        let _ = append_session_info(&new_path, &title);
        new_session.header.parent_session = Some(path.to_string_lossy().into_owned());
        let _ = rewrite_header(&new_path, &new_session.header);
        let mut info = read_session(&new_path)
            .map(|session| serde_json::to_value(session.info()))
            .ok()
            .and_then(Result::ok)
            .unwrap_or(Value::Null);
        if info.is_object() {
            info["parentSessionId"] = Value::String(id_owned.clone());
            info["relation"] = json!({"kind": "fork", "originSessionId": id_owned});
        }
        Ok(json!({
            "sessionId": new_session.header.id,
            "session": info,
        }))
    })
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    match result {
        Ok(value) => no_store(value),
        Err(error) => internal(error),
    }
}

fn rewrite_header(path: &Path, header: &session::SessionHeader) -> std::io::Result<()> {
    let text = std::fs::read_to_string(path)?;
    let mut lines = text.lines();
    let _ = lines.next();
    let rest = lines.collect::<Vec<_>>().join("\n");
    let header = serde_json::to_string(header).unwrap_or_default();
    std::fs::write(path, format!("{header}\n{rest}\n"))
}

fn rand_suffix() -> u16 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    uuid::Uuid::new_v4().to_string().hash(&mut hasher);
    hasher.finish() as u16
}

#[derive(Debug, Deserialize, Default)]
pub struct ContextQuery {
    #[serde(rename = "leafId")]
    leaf_id: Option<String>,
    tail: Option<usize>,
    turns: Option<usize>,
    before: Option<String>,
    /// A search hit the page must reach (far older than the loaded window).
    through: Option<String>,
    #[serde(rename = "deferThinking")]
    defer_thinking: Option<String>,
    #[serde(rename = "deferMedia")]
    defer_media: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ArtifactsQuery {
    #[serde(rename = "leafId")]
    leaf_id: Option<String>,
}

/// The session's files: explicit write/edit/apply_patch calls merged with the
/// files each checkpoint turn changed (which includes bash and script edits).
pub async fn artifacts(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<ArtifactsQuery>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let requested_leaf = query.leaf_id.filter(|leaf| !leaf.is_empty());
    let read_path = path.clone();
    let cache_key = format!("{}:{}", id, requested_leaf.as_deref().unwrap_or(""));
    let result = blocking(move || -> Result<Value, String> {
        let metadata = std::fs::metadata(&read_path).ok();
        let modified = metadata
            .as_ref()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        let len = metadata.as_ref().map(|meta| meta.len()).unwrap_or(0);
        let quick_revision = format!(
            "{}:{}:{}",
            modified,
            len,
            requested_leaf.as_deref().unwrap_or("")
        );
        let cached = state
            .artifacts_cache
            .lock()
            .get(&cache_key)
            .filter(|(revision, _)| revision == &quick_revision)
            .map(|(_, value)| value.clone());
        if let Some(mut value) = cached {
            // The transcript revision does not change when a previously
            // recorded file is deleted on disk; refresh presence cheaply.
            if let Some(artifacts) = value.get_mut("artifacts").and_then(Value::as_array_mut) {
                for artifact in artifacts {
                    let Some(object) = artifact.as_object_mut() else {
                        continue;
                    };
                    let Some(file_path) = object.get("filePath").and_then(Value::as_str) else {
                        continue;
                    };
                    object.insert(
                        "missing".to_string(),
                        Value::Bool(!std::path::Path::new(file_path).exists()),
                    );
                }
            }
            return Ok(value);
        }
        let session = read_session(&read_path).map_err(|error| error.to_string())?;
        let cwd = PathBuf::from(&session.header.cwd);
        let leaf = requested_leaf.or_else(|| session.leaf_id());
        let computed =
            pi_star_core::artifacts::collect_session_artifacts(&read_path, &cwd, leaf.as_deref())
                .map_err(|error| error.to_string())?;
        let revision = format!(
            "{}:{}:{}",
            modified,
            session.entries.len(),
            leaf.unwrap_or_default()
        );
        let value = json!({
            "artifacts": computed.artifacts,
            "checkpointAvailable": computed.checkpoint_available,
            "incomplete": computed.incomplete,
            "revision": revision,
        });
        let mut cache = state.artifacts_cache.lock();
        if cache.len() >= 128 {
            cache.clear();
        }
        cache.insert(cache_key, (quick_revision, value.clone()));
        Ok(value)
    })
    .await;
    match result {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn context(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<ContextQuery>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let build_id = id.clone();
    let tail_query = query.tail;
    let turns_query = query.turns;
    let leaf_id = query.leaf_id.clone();
    let before = query.before.clone();
    let through = query.through.clone();
    let defer_thinking = query.defer_thinking.clone();
    let defer_media = query.defer_media.clone();
    let notices_config = state.config.clone();
    let live_backend = state.active_backend(&id).is_some();
    let prepared = match blocking(move || -> Result<_, String> {
        let repair_interrupted = !live_backend
            && !notices_config
                .subagent_locks_dir()
                .join(format!("{build_id}.json"))
                .is_file();
        let session = if repair_interrupted {
            read_session_repairing_interruptions(&read_path)
        } else {
            read_session(&read_path)
        }
        .map_err(|error| error.to_string())?;
        let tail = tail_query
            .unwrap_or(session::DEFAULT_TAIL)
            .clamp(1, session::MAX_TAIL);
        let defer_thinking = defer_thinking.as_deref().is_some_and(|value| value != "0");
        let defer_media = defer_media.as_deref().is_some_and(|value| value != "0");
        let branch_start = before
            .clone()
            .or_else(|| leaf_id.clone())
            .or_else(|| session.entries.last().and_then(entry_id));
        let context = if through.as_deref().is_some_and(|hit| {
            !session::branch_holds(&session.entries, branch_start.as_deref(), hit)
        }) {
            None
        } else {
            let mut context = match turns_query {
                Some(turns) => build_context_turns_with_through(
                    &build_id,
                    &session.entries,
                    leaf_id.as_deref(),
                    turns,
                    before.as_deref(),
                    through.as_deref(),
                    defer_thinking,
                    defer_media,
                ),
                None => build_context_with_through(
                    &build_id,
                    &session.entries,
                    leaf_id.as_deref(),
                    tail,
                    before.as_deref(),
                    through.as_deref(),
                    defer_thinking,
                    defer_media,
                ),
            };
            let leaf = leaf_id
                .clone()
                .or_else(|| session.entries.last().and_then(entry_id));
            attach_transcript_notices(
                &mut context,
                &session.entries,
                leaf.as_deref(),
                &notices_config,
                &session.header.cwd,
            );
            Some(context)
        };
        Ok((context, tail))
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let (context, tail) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => return internal(error),
    };
    no_store(json!({
        "context": context.map(|context| json!(context)).unwrap_or(Value::Null),
        "tail": tail,
        "before": query.before,
    }))
}

/// pi's transcript notices ride on the message they follow. A project's
/// `.pi/settings.json` overrides the global `notices.*` switches per kind, and
/// the branch walked is the one being read (`leaf`), so a branch's notices are
/// the ones its own messages carry.
fn attach_transcript_notices(
    context: &mut session::SessionContext,
    entries: &[Value],
    leaf: Option<&str>,
    config: &pi_star_core::Config,
    cwd: &str,
) {
    let notices = settings::effective_notices(config, Path::new(cwd));
    if !notices.any() {
        return;
    }
    let collected = transcript_notices::collect(entries, leaf, notices);
    transcript_notices::attach(context, &collected);
}

// ---------------------------------------------------------------------------
// Trace view: the raw entry log
// ---------------------------------------------------------------------------

/// Entries per `/entries` page. Big enough that a long session is a handful of
/// requests, small enough that the payload stays under a megabyte after
/// previews.
const DEFAULT_ENTRIES_LIMIT: usize = 400;
const MAX_ENTRIES_LIMIT: usize = 2000;
/// Characters kept per text block in a list page. The rows show one truncated
/// line each; 160 covers the widest column before the CSS clamps it anyway.
const DEFAULT_PREVIEW_CHARS: usize = 160;
const MAX_PREVIEW_CHARS: usize = 4000;

#[derive(Debug, Deserialize, Default)]
pub struct EntriesQuery {
    /// Exclusive cursor: return the entries appended after this entry id.
    after: Option<String>,
    limit: Option<usize>,
    /// Characters kept per text block. `0` sends entries untouched.
    #[serde(rename = "previewChars")]
    preview_chars: Option<usize>,
}

/// `GET /sessions/{id}/entries` — the session's entry log in append order.
///
/// `/context` projects entries into model-visible messages and drops everything
/// that is not one: model changes, thinking-level changes, labels, tool
/// selection, context edits, empty branch summaries. The trace view exists to
/// inspect exactly those events, so it reads the log itself — no projection, no
/// reordering, `parentId` intact.
///
/// `previewChars` caps every text block so a 20 MB tool result never crosses
/// the wire for a list row; the detail panel re-reads one entry uncapped.
pub async fn entries(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<EntriesQuery>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let Ok(Ok(session)) = blocking(move || read_session(&read_path)).await else {
        return not_found("Session not found");
    };
    let limit = query
        .limit
        .filter(|value| *value > 0)
        .unwrap_or(DEFAULT_ENTRIES_LIMIT)
        .clamp(1, MAX_ENTRIES_LIMIT);
    let preview = match query.preview_chars {
        Some(0) => None,
        Some(value) => Some(value.clamp(1, MAX_PREVIEW_CHARS)),
        None => Some(DEFAULT_PREVIEW_CHARS),
    };
    // The cursor is exclusive. An unknown one would silently restart at the
    // first entry and duplicate the whole list, so reject it instead.
    let start = match query.after.as_deref() {
        Some(after) => match session
            .entries
            .iter()
            .position(|entry| entry_id(entry).as_deref() == Some(after))
        {
            Some(index) => index + 1,
            None => return bad_request("Unknown entry cursor"),
        },
        None => 0,
    };
    let end = start.saturating_add(limit).min(session.entries.len());
    let page: Vec<Value> = session.entries[start..end]
        .iter()
        .map(|entry| match preview {
            Some(chars) => preview_entry(entry, chars),
            None => entry.clone(),
        })
        .collect();
    no_store(json!({
        "sessionId": id,
        "leafId": session.leaf_id(),
        "entries": page,
        "total": session.entries.len(),
        "hasMore": end < session.entries.len(),
        "nextAfter": page.last().and_then(entry_id),
    }))
}

/// `GET /sessions/{id}/reference` — one session's active branch as the bounded
/// transcript a `#` session reference quotes.
///
/// The chat writes that quote into the prompt it sends, so a refresh, a fork
/// and pi's own resume all read the same text. Tool calls and results stay out
/// (the quote is the conversation, not the work log); over the caps the
/// beginning and the recent end are kept in whole turns, with a note saying
/// how many messages are left out.
pub async fn reference(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let prepared = match blocking(move || -> Result<_, String> {
        let session = read_session(&read_path).map_err(|error| error.to_string())?;
        let leaf = session.leaf_id();
        let text =
            pi_star_core::session_reference::session_to_markdown(&session.entries, leaf.as_deref());
        let info = session.info();
        let modified = std::fs::metadata(&read_path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| {
                let seconds = elapsed.as_secs();
                // ISO 8601, UTC, second precision: what the chat's tooltip reads.
                let days = seconds / 86_400;
                let time = seconds % 86_400;
                let (year, month, day) = civil_from_days(days as i64);
                format!(
                    "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
                    time / 3600,
                    (time % 3600) / 60,
                    time % 60
                )
            });
        Ok((text, info, modified))
    })
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    let (text, info, modified) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => return internal(error),
    };
    no_store(json!({
        "id": id,
        "path": path.to_string_lossy(),
        "title": info.name,
        "cwd": info.cwd,
        "modified": modified,
        "markdown": text.markdown,
        "messageCount": text.message_count,
        "omittedMessages": text.omitted_messages,
    }))
}

/// Days since 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's
/// `civil_from_days`), so the reference needs no date library.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `GET /sessions/{id}/entries/{entry_id}` — one raw entry, no preview cap.
/// The trace detail panel asks for this when a block arrived truncated.
pub async fn entry(
    State(state): State<Arc<AppState>>,
    AxumPath((id, entry_id)): AxumPath<(String, String)>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let wanted = entry_id.clone();
    let Ok(Ok(entry)) = blocking(move || session::read_entry(&read_path, &wanted)).await else {
        return not_found("Session not found");
    };
    match entry {
        Some(entry) => no_store(json!({ "entry": entry })),
        None => not_found("Entry not found"),
    }
}

/// Shrink an entry for a list row. Only content is capped: every other field is
/// small metadata (ids, timestamps, model names, tool names) the row needs in
/// full. Both content shapes pi writes are handled — the `message.content` of a
/// message, and the flat `content` of a `custom_message`.
fn preview_entry(entry: &Value, chars: usize) -> Value {
    let mut entry = entry.clone();
    if !preview_content_at(&mut entry, "/message/content", chars) {
        preview_content_at(&mut entry, "/content", chars);
    }
    // Tool `details` keeps its own copies of output — a bash truncation record
    // holds the whole tail — so it is capped the same way. The client re-reads
    // the entry when it needs the original.
    if let Some(details) = entry.pointer_mut("/message/details")
        && truncate_strings(details, chars, 4)
        && let Some(object) = details.as_object_mut()
    {
        object.insert("previewTruncated".into(), Value::Bool(true));
    }
    entry
}

/// Cap every long string inside `value`, `depth` levels deep. Returns whether
/// anything was cut.
fn truncate_strings(value: &mut Value, chars: usize, depth: usize) -> bool {
    if depth == 0 {
        return false;
    }
    match value {
        Value::String(text) => {
            let total = text.chars().count();
            if total <= chars {
                return false;
            }
            *text = text.chars().take(chars).collect();
            true
        }
        // `any` short-circuits, which would stop capping after the first cut.
        Value::Array(items) => {
            let mut cut = false;
            for item in items.iter_mut() {
                cut |= truncate_strings(item, chars, depth - 1);
            }
            cut
        }
        Value::Object(map) => {
            let mut cut = false;
            for item in map.values_mut() {
                cut |= truncate_strings(item, chars, depth - 1);
            }
            cut
        }
        _ => false,
    }
}

/// Cap one content value: a bare string, or an array of blocks. Returns whether
/// there was anything to cap, so the caller can try the other location.
fn preview_content_at(entry: &mut Value, pointer: &str, chars: usize) -> bool {
    let Some(content) = entry.pointer_mut(pointer) else {
        return false;
    };
    if let Some(text) = content.as_str() {
        let total = text.chars().count();
        if total <= chars {
            return true;
        }
        // Keep the block-array shape the client already reads rather than
        // inventing a third one: a bare string becomes one capped text block.
        *content = json!([{
            "type": "text",
            "text": text.chars().take(chars).collect::<String>(),
            "truncated": true,
            "fullLength": total,
        }]);
        return true;
    }
    let Some(blocks) = content.as_array_mut() else {
        return false;
    };
    for block in blocks.iter_mut() {
        let Some(kind) = block.get("type").and_then(Value::as_str).map(str::to_owned) else {
            continue;
        };
        match kind.as_str() {
            "text" => truncate_string_field(block, "text", chars),
            "thinking" => {
                truncate_string_field(block, "thinking", chars);
                // The detail panel loads the rest through the existing
                // `/entries/{id}/thinking` route, the same contract `/context`
                // uses for deferred reasoning.
                block["deferred"] = Value::Bool(true);
            }
            "image" => {
                // Base64 never rides along with a list page; the image route
                // already serves it by block index. pi stores two shapes:
                // `{data, mimeType}` and `{source: {data, media_type}}`.
                if let Some(source) = block.get_mut("source").and_then(Value::as_object_mut) {
                    source.remove("data");
                }
                if let Some(object) = block.as_object_mut() {
                    if object.contains_key("data") {
                        object.remove("data");
                    }
                }
                block["deferred"] = Value::Bool(true);
            }
            _ => {}
        }
    }
    true
}

fn truncate_string_field(block: &mut Value, field: &str, chars: usize) {
    let Some(text) = block.get(field).and_then(Value::as_str).map(str::to_owned) else {
        return;
    };
    let total = text.chars().count();
    if total <= chars {
        return;
    }
    block[field] = Value::String(text.chars().take(chars).collect());
    block["truncated"] = Value::Bool(true);
    block["fullLength"] = Value::from(total);
}

pub async fn state(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> Response {
    let backend = state.route_backend_async(&id).await;
    if let Some(session) = state.pi_rpc.get(&id) {
        let mut state_json = session.state_json_async().await;
        if let Some(object) = state_json.as_object_mut() {
            object.insert("backend".into(), Value::String(backend.id().into()));
        }
        return no_store(json!({
            "running": true,
            "backend": backend.id(),
            "state": state_json,
        }));
    }
    if let Some(runtime) = state.agents.get(&id) {
        let runtime_for_state = runtime.clone();
        let mut state_json = match blocking(move || runtime_for_state.state_json(true)).await {
            Ok(state) => state,
            Err(response) => return response,
        };
        if let Some(object) = state_json.as_object_mut() {
            object.insert("backend".into(), Value::String(backend.id().into()));
        }
        return no_store(json!({
            "running": true,
            "backend": backend.id(),
            "state": state_json,
        }));
    }
    if session_path(state.config.clone(), id.clone())
        .await
        .is_none()
    {
        return not_found("Session not found");
    }
    no_store(json!({ "running": false, "backend": backend.id() }))
}

/// `dry=1` returns the title the model would write and stores nothing: the UI
/// shows it as a suggestion the reader accepts or discards.
#[derive(Debug, Deserialize, Default)]
pub struct AutoNameQuery {
    dry: Option<String>,
}

impl AutoNameQuery {
    fn dry(&self) -> bool {
        matches!(self.dry.as_deref(), Some("1") | Some("true"))
    }
}

pub async fn auto_name(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<AutoNameQuery>,
) -> Response {
    let dry = query.dry();
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let Ok(Ok(session)) = blocking(move || read_session(&read_path)).await else {
        return internal("could not read session");
    };
    let (_, session_model) = session::session_settings(&session.entries, None);
    let state_for_models = state.clone();
    let default_model = match blocking(move || state_for_models.models()).await {
        Ok(Ok(data)) => data.default_model,
        Ok(Err(_)) => None,
        Err(response) => return response,
    };
    let model_ref = session_model
        .map(|model| (model.provider, model.model_id))
        .or_else(|| default_model.map(|model| (model.provider, model.model_id)));
    if let Some((provider, model_id)) = model_ref {
        let config = state.config.clone();
        let defs = match blocking(move || models::model_defs(&config)).await {
            Ok(defs) => defs.unwrap_or_default(),
            Err(response) => return response,
        };
        if let Some(model) = defs.get(&format!("{provider}/{model_id}")).cloned() {
            let generated = tokio::time::timeout(
                std::time::Duration::from_secs(90),
                pi_star_core::session_title::generate_title(
                    state.agents.http_client(),
                    model,
                    &session.entries,
                ),
            )
            .await;
            match generated {
                Ok(Ok(generated)) => {
                    if !dry {
                        let append_path = path.clone();
                        let title = generated.title.clone();
                        let appended =
                            blocking(move || append_session_info(&append_path, &title)).await;
                        match appended {
                            Ok(Ok(())) => {}
                            Ok(Err(error)) => return internal(error),
                            Err(response) => return response,
                        }
                    }
                    return no_store(json!({
                        "title": generated.title,
                        "usage": generated.usage,
                    }));
                }
                Ok(Err(error)) => {
                    return crate::routes::json_error(
                        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                        error.to_string(),
                    );
                }
                Err(_) => {
                    return crate::routes::json_error(
                        axum::http::StatusCode::GATEWAY_TIMEOUT,
                        "Session title generation timed out",
                    );
                }
            }
        }
    }
    // No configured model: keep the local fallback rather than failing the
    // action outright. A configured model always goes through the model.
    let text = session.first_user_text();
    let title = text
        .split_whitespace()
        .take(12)
        .collect::<Vec<_>>()
        .join(" ");
    let title = if title.is_empty() {
        "New session".to_string()
    } else {
        title
    };
    if dry {
        return no_store(json!({ "title": title, "usage": null }));
    }
    if state.route_backend_async(&id).await == BackendKind::Rpc {
        if let Some(active) = state.pi_rpc.get(&id) {
            let active = match state
                .pi_rpc
                .fresh_for_write(active, "set_session_name")
                .await
            {
                Ok(active) => active,
                Err(error) => return internal(error),
            };
            if let Err(error) = active
                .send(&json!({"type": "set_session_name", "name": title}))
                .await
            {
                return internal(error);
            }
            return no_store(json!({ "title": title, "usage": null }));
        }
    }
    let title_for_append = title.clone();
    match blocking(move || append_session_info(&path, &title_for_append)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return internal(error),
        Err(response) => return response,
    }
    no_store(json!({ "title": title, "usage": null }))
}

#[derive(Debug, Deserialize)]
pub struct BlockQuery {
    #[serde(rename = "blockIndex")]
    block_index: Option<usize>,
}

pub async fn thinking(
    State(state): State<Arc<AppState>>,
    AxumPath((id, entry_id)): AxumPath<(String, String)>,
    Query(query): Query<BlockQuery>,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let wanted = entry_id.clone();
    let Ok(Ok(entry)) = blocking(move || session::read_entry(&read_path, &wanted)).await else {
        return not_found("Session not found");
    };
    let Some(entry) = entry else {
        return not_found("Assistant message not found");
    };
    if entry_type(&entry) != Some("message")
        || entry.pointer("/message/role").and_then(Value::as_str) != Some("assistant")
    {
        return not_found("Assistant message not found");
    }
    let index = query.block_index.unwrap_or(0);
    let Some(block) = entry
        .pointer("/message/content")
        .and_then(Value::as_array)
        .and_then(|blocks| blocks.get(index))
    else {
        return not_found("Thinking block not found");
    };
    if block.get("type").and_then(Value::as_str) != Some("thinking") {
        return not_found("Thinking block not found");
    }
    no_store(json!({ "thinking": block.get("thinking").cloned().unwrap_or(Value::Null) }))
}

pub async fn tool_result_image(
    State(state): State<Arc<AppState>>,
    AxumPath((id, entry_id)): AxumPath<(String, String)>,
    Query(query): Query<BlockQuery>,
) -> Response {
    session_image(state, id, entry_id, query, "toolResult", "Tool result").await
}

pub async fn user_image(
    State(state): State<Arc<AppState>>,
    AxumPath((id, entry_id)): AxumPath<(String, String)>,
    Query(query): Query<BlockQuery>,
) -> Response {
    session_image(state, id, entry_id, query, "user", "User").await
}

async fn session_image(
    state: Arc<AppState>,
    id: String,
    entry_id: String,
    query: BlockQuery,
    role: &'static str,
    label: &'static str,
) -> Response {
    let Some(path) = session_path(state.config.clone(), id.clone()).await else {
        return not_found("Session not found");
    };
    let read_path = path.clone();
    let wanted = entry_id.clone();
    let Ok(Ok(entry)) = blocking(move || session::read_entry(&read_path, &wanted)).await else {
        return not_found("Session not found");
    };
    let Some(entry) = entry else {
        return not_found(&format!("{label} not found"));
    };
    if entry_type(&entry) != Some("message")
        || entry.pointer("/message/role").and_then(Value::as_str) != Some(role)
    {
        return not_found(&format!("{label} not found"));
    }
    let index = query.block_index.unwrap_or(0);
    let Some(block) = entry
        .pointer("/message/content")
        .and_then(Value::as_array)
        .and_then(|blocks| blocks.get(index))
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("image"))
    else {
        return not_found(&format!("{label} image not found"));
    };
    let source = block.get("source").cloned().unwrap_or(Value::Null);
    let data = if source.get("type").and_then(Value::as_str) == Some("base64") {
        source.get("data").and_then(Value::as_str)
    } else {
        block.get("data").and_then(Value::as_str)
    };
    let mime = source
        .get("media_type")
        .or_else(|| block.get("mimeType"))
        .or_else(|| block.get("media_type"))
        .and_then(Value::as_str)
        .unwrap_or("image/png")
        .to_string();
    if !mime.starts_with("image/") || mime.contains(['\r', '\n']) {
        return bad_request("Invalid image type");
    }
    let Some(data) = data else {
        return not_found(&format!("{label} image not found"));
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
        return bad_request("Invalid image data");
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        bytes,
    )
        .into_response()
}

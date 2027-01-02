//! Session artifacts: the files an agent actually created or modified.
//!
//! Two sources are folded into one list per canonical file path:
//!
//! 1. Explicit file tools (`write`, `edit`, `apply_patch`) whose tool result
//!    arrived without an error. This keeps the existing rule for files opened
//!    with pi's own tools, including output written outside the session cwd.
//! 2. Turn checkpoints: each completed turn records the files fodelta saw
//!    change between the turn and its parent. This covers edits made through
//!    bash, python, sed, formatters and other scripts without parsing commands.
//!
//! Deletes never create a row. A previously recorded file that is gone from
//! disk stays listed and is marked `missing` instead.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::checkpoints::status::CheckpointFileChange;
use crate::checkpoints::store::{CheckpointStore, OpenStore};
use crate::checkpoints::turns::{self, CheckpointKind, CheckpointRecord};
use crate::config::display_path;
use crate::file_access::normalize_lexical;
use crate::session::{self, entry_type};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionArtifact {
    pub file_path: String,
    pub relative_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_write_at: Option<i64>,
    pub writes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
    pub sources: Vec<String>,
    pub missing: bool,
}

#[derive(Debug, Clone)]
struct ArtifactEvent {
    file_path: String,
    timestamp: Option<i64>,
    status: Option<String>,
    original_path: Option<String>,
    source: &'static str,
    writes: usize,
    key: String,
}

#[derive(Debug, Clone)]
pub struct SessionArtifacts {
    pub artifacts: Vec<SessionArtifact>,
    pub checkpoint_available: bool,
    pub incomplete: bool,
    pub entry_count: usize,
    pub leaf_id: Option<String>,
}

/// The active branch's entries, root first. `leaf` defaults to the file's last
/// entry, matching the transcript and context endpoints.
pub fn branch_entries(entries: &[Value], leaf: Option<&str>) -> Vec<Value> {
    let tail = entries.len().saturating_add(1);
    session::slice_active_branch(entries, leaf, tail, false)
}

struct LightEntry {
    id: Option<String>,
    parent: Option<String>,
    /// Compact message carrying only the write/edit/apply tool calls and their
    /// results; large text/tool bodies are dropped while streaming the file.
    message: Option<Value>,
}

fn is_relevant_tool_name(name: &str) -> bool {
    is_write_tool_name(name) || is_edit_tool_name(name) || is_apply_patch_tool_name(name)
}

/// Read a session's entries one line at a time, retaining parent links and the
/// few message fields artifacts needs instead of materializing the transcript.
fn read_light_entries(path: &Path) -> Result<(Vec<LightEntry>, Option<String>)> {
    session::read_header(path)?;
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let header = reader.read_until(b'\n', &mut line)?;
    if header == 0 {
        return Ok((Vec::new(), None));
    }
    let mut entries = Vec::new();
    let mut wanted_calls: HashSet<String> = HashSet::new();
    let mut last_id: Option<String> = None;
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        let trimmed = trim_ascii(&line);
        if trimmed.is_empty() {
            continue;
        }
        let value: Value = match serde_json::from_slice(trimmed) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if entry_type(&value) == Some("session") {
            continue;
        }
        let id = value.get("id").and_then(Value::as_str).map(str::to_owned);
        let parent = session::entry_parent_id(&value);
        let message = if entry_type(&value) == Some("message") {
            let message = value.get("message");
            match message.and_then(|m| m.get("role")).and_then(Value::as_str) {
                Some("assistant") => {
                    let relevant: Vec<Value> = message
                        .and_then(|m| m.get("content"))
                        .and_then(Value::as_array)
                        .map(|blocks| {
                            blocks
                                .iter()
                                .filter(|block| {
                                    block.get("type").and_then(Value::as_str) == Some("toolCall")
                                        && is_relevant_tool_name(&tool_name(block))
                                })
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default();
                    if relevant.is_empty() {
                        None
                    } else {
                        for block in &relevant {
                            let call_id = tool_call_id(block);
                            if !call_id.is_empty() {
                                wanted_calls.insert(call_id);
                            }
                        }
                        let mut compact = Map::new();
                        compact.insert("role".into(), Value::String("assistant".into()));
                        compact.insert("content".into(), Value::Array(relevant));
                        Some(Value::Object(compact))
                    }
                }
                Some("toolResult") => {
                    let call_id = message
                        .and_then(|m| m.get("toolCallId").or_else(|| m.get("tool_call_id")))
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    let result_tool_name = message
                        .and_then(|m| m.get("toolName"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let relevant = call_id.as_ref().is_some_and(|id| {
                        wanted_calls.contains(id) || is_relevant_tool_name(result_tool_name)
                    });
                    if !relevant {
                        None
                    } else {
                        let mut compact = Map::new();
                        compact.insert("role".into(), Value::String("toolResult".into()));
                        if let Some(id) = call_id {
                            compact.insert("toolCallId".into(), Value::String(id));
                        }
                        if let Some(m) = message {
                            for key in ["toolName", "isError", "details", "timestamp"] {
                                if let Some(value) = m.get(key) {
                                    compact.insert(key.into(), value.clone());
                                }
                            }
                        }
                        Some(Value::Object(compact))
                    }
                }
                _ => None,
            }
        } else {
            None
        };
        if let Some(id) = &id {
            last_id = Some(id.clone());
        }
        entries.push(LightEntry {
            id,
            parent,
            message,
        });
    }
    Ok((entries, last_id))
}

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[start..end]
}

/// Compute the session's artifact list from its transcript and checkpoints.
pub fn collect_session_artifacts(
    session_path: &Path,
    cwd: &Path,
    leaf: Option<&str>,
) -> Result<SessionArtifacts> {
    let (entries, last_id) = read_light_entries(session_path)?;
    let leaf_id = match leaf {
        Some(leaf) => Some(leaf.to_string()),
        None => last_id,
    };
    let id_to_index: HashMap<&str, usize> = entries
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| entry.id.as_deref().map(|id| (id, index)))
        .collect();
    let mut branch_indexes = Vec::new();
    let mut seen = HashSet::new();
    let mut current = leaf_id
        .as_deref()
        .and_then(|id| id_to_index.get(id).copied())
        .or_else(|| entries.len().checked_sub(1));
    while let Some(index) = current {
        if !seen.insert(index) {
            break;
        }
        branch_indexes.push(index);
        current = entries[index]
            .parent
            .as_deref()
            .and_then(|id| id_to_index.get(id).copied());
    }
    branch_indexes.reverse();
    let branch: Vec<Value> = branch_indexes
        .iter()
        .map(|&index| {
            let entry = &entries[index];
            let mut object = Map::new();
            if let Some(id) = &entry.id {
                object.insert("id".into(), Value::String(id.clone()));
            }
            if let Some(parent) = &entry.parent {
                object.insert("parentId".into(), Value::String(parent.clone()));
            }
            if let Some(message) = &entry.message {
                object.insert("type".into(), Value::String("message".into()));
                object.insert("message".into(), message.clone());
            }
            Value::Object(object)
        })
        .collect();
    let entry_count = entries.len();
    let cwd_text = display_path(cwd);
    let mut events = collect_tool_events(&branch, &cwd_text);

    let mut incomplete = false;
    let records = match turns::list(session_path) {
        Ok(records) => records,
        Err(_) => {
            incomplete = true;
            Vec::new()
        }
    };
    let store = match CheckpointStore::open(cwd) {
        Ok(OpenStore::Ready(store)) => Some(store),
        Ok(_) | Err(_) => None,
    };
    let has_embedded_files = records.iter().any(|record| record.files.is_some());
    let checkpoint_available = store.is_some() || has_embedded_files;
    let (checkpoint_events, checkpoint_incomplete) =
        collect_checkpoint_events(&records, &branch, store.as_ref(), &cwd_text);
    incomplete |= checkpoint_incomplete;
    events.extend(checkpoint_events);

    Ok(SessionArtifacts {
        artifacts: merge_artifact_events(events, &cwd_text),
        checkpoint_available,
        incomplete,
        entry_count,
        leaf_id,
    })
}

fn collect_tool_events(branch: &[Value], cwd: &str) -> Vec<ArtifactEvent> {
    let mut results: HashMap<String, ToolResultInfo> = HashMap::new();
    for entry in branch {
        if entry_type(entry) != Some("message") {
            continue;
        }
        let Some(message) = entry.get("message") else {
            continue;
        };
        if message.get("role").and_then(Value::as_str) != Some("toolResult") {
            continue;
        }
        let Some(id) = message
            .get("toolCallId")
            .or_else(|| message.get("tool_call_id"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        results.insert(
            id.to_string(),
            ToolResultInfo {
                is_error: message.get("isError").and_then(Value::as_bool) == Some(true),
                details: message.get("details").cloned(),
                timestamp: timestamp_ms(message.get("timestamp")),
            },
        );
    }

    let mut events = Vec::new();
    let mut seen = HashSet::new();
    for entry in branch {
        if entry_type(entry) != Some("message") {
            continue;
        }
        let Some(message) = entry.get("message") else {
            continue;
        };
        if message.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let Some(blocks) = message.get("content").and_then(Value::as_array) else {
            continue;
        };
        for block in blocks {
            if block.get("type").and_then(Value::as_str) != Some("toolCall") {
                continue;
            }
            let name = tool_name(block);
            let is_write = is_write_tool_name(&name);
            let is_edit = is_edit_tool_name(&name);
            let is_apply = is_apply_patch_tool_name(&name);
            if !(is_write || is_edit || is_apply) {
                continue;
            }
            let call_id = tool_call_id(block);
            let Some(result) = results.get(&call_id) else {
                continue;
            };
            if result.is_error {
                continue;
            }
            let input = call_input(block);
            let raw_paths = if is_apply {
                apply_patch_paths(input.as_ref(), result.details.as_ref())
            } else {
                read_tool_path(input.as_ref())
                    .into_iter()
                    .collect::<Vec<_>>()
            };
            for raw_path in raw_paths {
                let Some(file_path) = resolve_local_path(&raw_path, cwd) else {
                    continue;
                };
                let key = format!("{call_id}\0{file_path}");
                if !seen.insert(key.clone()) {
                    continue;
                }
                events.push(ArtifactEvent {
                    file_path,
                    timestamp: result.timestamp,
                    status: None,
                    original_path: None,
                    source: "tool",
                    writes: 1,
                    key,
                });
            }
        }
    }
    events
}

fn collect_checkpoint_events(
    records: &[CheckpointRecord],
    branch: &[Value],
    store: Option<&CheckpointStore>,
    cwd: &str,
) -> (Vec<ArtifactEvent>, bool) {
    let ancestor_ids: HashSet<&str> = branch
        .iter()
        .filter_map(|entry| entry.get("id").and_then(Value::as_str))
        .collect();
    let mut turns: Vec<&CheckpointRecord> = Vec::new();
    for record in records {
        if record.kind != CheckpointKind::Turn {
            continue;
        }
        if let Some(after) = record.after_entry_id.as_deref()
            && !ancestor_ids.contains(after)
        {
            continue;
        }
        turns.push(record);
    }

    let mut incomplete = false;
    let mut files_by_turn: Vec<Option<Vec<CheckpointFileChange>>> =
        turns.iter().map(|record| record.files.clone()).collect();
    let pending: Vec<(usize, &str, &str)> = turns
        .iter()
        .enumerate()
        .filter_map(|(index, record)| {
            if files_by_turn[index].is_some() {
                return None;
            }
            let parent = record.parent.as_deref()?;
            Some((index, parent, record.oid.as_str()))
        })
        .collect();
    let mut missing_parent = 0usize;
    for (index, record) in turns.iter().enumerate() {
        if files_by_turn[index].is_none() && record.parent.is_none() {
            missing_parent += 1;
        }
    }
    if missing_parent > 0 {
        incomplete = true;
    }
    match store {
        Some(store) if !pending.is_empty() => {
            // Old records did not carry their changed files; derive them from
            // the checkpoint repository together instead of one long serial
            // chain of fodelta processes.
            let computed: Vec<Result<Vec<CheckpointFileChange>, ()>> =
                std::thread::scope(|scope| {
                    let handles: Vec<_> = pending
                        .iter()
                        .map(|(_, parent, oid)| {
                            scope.spawn(move || {
                                store.changed_files(parent, Some(oid)).map_err(|_| ())
                            })
                        })
                        .collect();
                    handles
                        .into_iter()
                        .map(|handle| handle.join().unwrap_or(Err(())))
                        .collect()
                });
            for ((index, _, _), result) in pending.into_iter().zip(computed) {
                match result {
                    Ok(files) => files_by_turn[index] = Some(files),
                    Err(()) => incomplete = true,
                }
            }
        }
        _ if !pending.is_empty() => {
            incomplete = true;
        }
        _ => {}
    }

    let mut events = Vec::new();
    for (index, record) in turns.iter().enumerate() {
        let files = files_by_turn[index].clone().unwrap_or_default();
        let timestamp = parse_time_ms(&record.created_at);
        let mut seen = HashSet::new();
        for change in files {
            // Deletes are history, not artifacts: they never create a row.
            // A file recorded by an earlier write stays listed and becomes
            // `missing` if it is no longer on disk.
            if change.status == "deleted" {
                continue;
            }
            let Some(file_path) = resolve_local_path(&change.file_path, cwd) else {
                continue;
            };
            let key = format!("{}\0{file_path}", record.oid);
            if !seen.insert(key.clone()) {
                continue;
            }
            events.push(ArtifactEvent {
                file_path,
                timestamp,
                status: Some(change.status),
                original_path: change
                    .original_path
                    .as_deref()
                    .and_then(|path| resolve_local_path(path, cwd)),
                source: "checkpoint",
                writes: 0,
                key,
            });
        }
    }
    (events, incomplete)
}

fn merge_artifact_events(events: Vec<ArtifactEvent>, cwd: &str) -> Vec<SessionArtifact> {
    struct Builder {
        artifact: SessionArtifact,
        status_at: Option<i64>,
    }

    let mut by_path: HashMap<String, Builder> = HashMap::new();
    let mut seen = HashSet::new();
    for event in events {
        if !seen.insert(format!("{}\0{}", event.source, event.key)) {
            continue;
        }
        let builder = by_path
            .entry(event.file_path.clone())
            .or_insert_with(|| Builder {
                artifact: SessionArtifact {
                    file_path: event.file_path.clone(),
                    relative_path: String::new(),
                    last_write_at: None,
                    writes: 0,
                    status: None,
                    original_path: None,
                    sources: Vec::new(),
                    missing: false,
                },
                status_at: None,
            });
        let artifact = &mut builder.artifact;
        artifact.writes += event.writes;
        if !artifact.sources.iter().any(|source| source == event.source) {
            artifact.sources.push(event.source.to_string());
            artifact.sources.sort();
        }
        if let Some(timestamp) = event.timestamp
            && artifact
                .last_write_at
                .is_none_or(|current| timestamp > current)
        {
            artifact.last_write_at = Some(timestamp);
        }
        if let Some(status) = event.status {
            let at = event.timestamp.unwrap_or(i64::MIN);
            if builder.status_at.is_none_or(|current| at >= current) {
                artifact.status = Some(status);
                artifact.original_path = event.original_path;
                builder.status_at = Some(at);
            }
        }
    }

    let mut artifacts: Vec<SessionArtifact> = by_path
        .into_values()
        .map(|mut builder| {
            let artifact = &mut builder.artifact;
            artifact.relative_path = relative_display(&artifact.file_path, cwd);
            artifact.missing = !Path::new(&artifact.file_path).exists();
            builder.artifact
        })
        .collect();
    artifacts.sort_by(|left, right| {
        right
            .last_write_at
            .unwrap_or(i64::MIN)
            .cmp(&left.last_write_at.unwrap_or(i64::MIN))
            .then_with(|| left.relative_path.cmp(&right.relative_path))
    });
    artifacts
}

struct ToolResultInfo {
    is_error: bool,
    details: Option<Value>,
    timestamp: Option<i64>,
}

fn tool_name(block: &Value) -> String {
    block
        .get("toolName")
        .or_else(|| block.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn tool_call_id(block: &Value) -> String {
    block
        .get("toolCallId")
        .or_else(|| block.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn call_input(block: &Value) -> Option<Value> {
    let raw = block.get("input").or_else(|| block.get("arguments"))?;
    if let Some(text) = raw.as_str()
        && text.trim_start().starts_with('{')
        && let Ok(parsed) = serde_json::from_str::<Value>(text)
    {
        return Some(parsed);
    }
    Some(raw.clone())
}

fn is_write_tool_name(tool_name: &str) -> bool {
    let name = tool_name.to_lowercase();
    name == "write"
        || name.starts_with("write_")
        || name.ends_with(".write")
        || name.ends_with("_write")
}

fn is_edit_tool_name(tool_name: &str) -> bool {
    let name = tool_name.to_lowercase();
    name == "edit"
        || name.starts_with("edit_")
        || name.ends_with(".edit")
        || name.ends_with("_edit")
        || name.contains("str_replace")
        || name.contains("replace_editor")
}

fn is_apply_patch_tool_name(tool_name: &str) -> bool {
    let name = tool_name.to_lowercase();
    name == "apply_patch"
        || name.starts_with("apply_patch_")
        || name.ends_with(".apply_patch")
        || name.ends_with("_apply_patch")
}

fn read_tool_path(input: Option<&Value>) -> Option<String> {
    let object = input?.as_object()?;
    let value = object.get("file_path").or_else(|| object.get("path"))?;
    let text = value.as_str()?;
    (!text.is_empty()).then(|| text.to_string())
}

fn apply_patch_input_text(input: Option<&Value>) -> String {
    let Some(input) = input else {
        return String::new();
    };
    if let Some(object) = input.as_object() {
        if let Some(text) = object.get("input").and_then(Value::as_str)
            && !text.is_empty()
        {
            return text.to_string();
        }
        return String::new();
    }
    input.as_str().unwrap_or("").to_string()
}

fn apply_patch_paths(input: Option<&Value>, details: Option<&Value>) -> Vec<String> {
    let patch_text = apply_patch_input_text(input);

    let mut deleted = Vec::new();
    if let Some(files) = details
        .and_then(|details| details.get("preview"))
        .and_then(|preview| preview.get("files"))
        .and_then(Value::as_array)
    {
        for raw in files {
            let Some(entry) = raw.as_object() else {
                continue;
            };
            if entry.get("operation").and_then(Value::as_str) == Some("delete")
                && let Some(path) = entry.get("filePath").and_then(Value::as_str)
                && !path.is_empty()
            {
                deleted.push(path.to_string());
            }
        }
    }
    for line in patch_text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(path) = line.strip_prefix("*** Delete File: ") {
            let path = path.trim();
            if !path.is_empty() {
                deleted.push(path.to_string());
            }
        }
    }

    if let Some(applied) = details
        .and_then(|details| details.get("result"))
        .and_then(|result| result.get("appliedFiles"))
        .and_then(Value::as_array)
    {
        let applied: Vec<String> = applied
            .iter()
            .filter_map(Value::as_str)
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .collect();
        return applied
            .into_iter()
            .filter(|path| !is_deleted_path(path, &deleted))
            .collect();
    }

    let has_failures = details
        .and_then(|details| details.get("result"))
        .and_then(|result| result.get("failures"))
        .and_then(Value::as_array)
        .is_some_and(|failures| !failures.is_empty());
    if has_failures {
        return Vec::new();
    }

    if let Some(files) = details
        .and_then(|details| details.get("preview"))
        .and_then(|preview| preview.get("files"))
        .and_then(Value::as_array)
    {
        let mut from_preview = Vec::new();
        for raw in files {
            let Some(entry) = raw.as_object() else {
                continue;
            };
            let Some(file_path) = entry.get("filePath").and_then(Value::as_str) else {
                continue;
            };
            let Some(diff) = entry.get("diff").and_then(Value::as_str) else {
                continue;
            };
            if file_path.is_empty() || !preview_diff_has_rows(diff) {
                continue;
            }
            let operation = entry.get("operation").and_then(Value::as_str);
            if operation == Some("delete") {
                continue;
            }
            let move_path = entry
                .get("movePath")
                .and_then(Value::as_str)
                .filter(|path| !path.is_empty());
            from_preview.push(move_path.unwrap_or(file_path).to_string());
        }
        if !from_preview.is_empty() {
            return from_preview;
        }
    }

    parse_patch_document_paths(&patch_text)
}

fn is_deleted_path(file_path: &str, deleted: &[String]) -> bool {
    let normalized = file_path.replace('\\', "/");
    deleted.iter().any(|delete_path| {
        let candidate = delete_path.replace('\\', "/");
        normalized == candidate
            || normalized.ends_with(&format!("/{candidate}"))
            || candidate.ends_with(&format!("/{normalized}"))
    })
}

fn preview_diff_has_rows(diff: &str) -> bool {
    diff.split('\n').any(|line| {
        let bytes = line.as_bytes();
        let Some(first) = bytes.first() else {
            return false;
        };
        if !matches!(first, b'+' | b'-' | b' ') {
            return false;
        }
        let mut index = 1;
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        let digits_start = index;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            index += 1;
        }
        index > digits_start && index < bytes.len() && bytes[index] == b' '
    })
}

fn parse_patch_document_paths(patch_text: &str) -> Vec<String> {
    if !patch_text.contains("*** Begin Patch")
        && !patch_text.contains("*** Add File: ")
        && !patch_text.contains("*** Update File: ")
        && !patch_text.contains("*** Delete File: ")
    {
        return Vec::new();
    }
    let mut entries: Vec<Option<String>> = Vec::new();
    let mut current: Option<usize> = None;
    let mut current_update = false;
    for raw_line in patch_text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(path) = line.strip_prefix("*** Add File: ") {
            entries.push(Some(path.trim().to_string()));
            current = Some(entries.len() - 1);
            current_update = false;
        } else if let Some(path) = line.strip_prefix("*** Update File: ") {
            entries.push(Some(path.trim().to_string()));
            current = Some(entries.len() - 1);
            current_update = true;
        } else if line.starts_with("*** Delete File: ") {
            entries.push(None);
            current = None;
            current_update = false;
        } else if let Some(path) = line.strip_prefix("*** Move to: ") {
            if current_update && let Some(index) = current {
                entries[index] = Some(path.trim().to_string());
            }
        }
    }
    entries
        .into_iter()
        .flatten()
        .filter(|p| !p.is_empty())
        .collect()
}

fn timestamp_ms(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(number) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|number| number as i64)),
        Value::String(text) => parse_time_ms(text),
        _ => None,
    }
}

fn parse_time_ms(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|time| time.timestamp_millis())
}

fn resolve_local_path(raw_path: &str, cwd: &str) -> Option<String> {
    if raw_path.is_empty() {
        return None;
    }
    let path = Path::new(raw_path);
    let candidate: PathBuf = if path.is_absolute() {
        path.to_path_buf()
    } else {
        if cwd.is_empty() {
            return None;
        }
        Path::new(cwd).join(path)
    };
    Some(display_path(&normalize_lexical(&candidate)))
}

fn relative_display(file_path: &str, cwd: &str) -> String {
    if cwd.is_empty() {
        return file_path.to_string();
    }
    let cwd = cwd.trim_end_matches('/');
    if let Some(relative) = file_path
        .strip_prefix(cwd)
        .and_then(|rest| rest.strip_prefix('/'))
    {
        relative.to_string()
    } else {
        file_path.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checkpoints::status::CheckpointFileChange;

    const CWD: &str = "/work/app";

    fn message(entry_id: &str, parent_id: Option<&str>, message: Value) -> Value {
        serde_json::json!({
            "type": "message",
            "id": entry_id,
            "parentId": parent_id,
            "timestamp": "2026-01-01T00:00:00.000Z",
            "message": message,
        })
    }

    fn call(id: &str, name: &str, arguments: Value) -> Value {
        serde_json::json!({"type": "toolCall", "id": id, "name": name, "arguments": arguments})
    }

    fn result(id: &str, name: &str, is_error: bool, details: Value, timestamp: i64) -> Value {
        serde_json::json!({
            "role": "toolResult",
            "toolCallId": id,
            "toolName": name,
            "content": [],
            "isError": is_error,
            "details": details,
            "timestamp": timestamp,
        })
    }

    #[test]
    fn explicit_writes_and_patches_fold_into_one_row_per_file() {
        let branch = vec![
            message(
                "a1",
                None,
                serde_json::json!({
                    "role": "assistant",
                    "content": [
                        call("w1", "write", serde_json::json!({"path": "src/a.ts"})),
                        call("e1", "edit", serde_json::json!({"file_path": "src/b.ts"})),
                        call("p1", "apply_patch", serde_json::json!({
                            "input": "*** Begin Patch\n*** Update File: src/c.ts\n*** Move to: src/d.ts\n@@\n-a\n+b\n*** Delete File: src/gone.ts\n*** End Patch"
                        })),
                        call("p2", "apply_patch", serde_json::json!({
                            "input": "*** Begin Patch\n*** Delete File: src/only-delete.ts\n*** End Patch"
                        })),
                        call("f1", "write", serde_json::json!({"path": "src/broken.ts"})),
                        call("r1", "read", serde_json::json!({"path": "src/read.ts"})),
                        call("w2", "write", serde_json::json!({"path": "src/a.ts"})),
                    ],
                }),
            ),
            message(
                "t1",
                Some("a1"),
                result("w1", "write", false, Value::Null, 1_000),
            ),
            message(
                "t2",
                Some("t1"),
                result("e1", "edit", false, Value::Null, 3_000),
            ),
            message(
                "t3",
                Some("t2"),
                result(
                    "p1",
                    "apply_patch",
                    false,
                    serde_json::json!({"result": {"appliedFiles": ["/work/app/src/d.ts"]}}),
                    2_000,
                ),
            ),
            message(
                "t4",
                Some("t3"),
                result(
                    "p2",
                    "apply_patch",
                    false,
                    serde_json::json!({"result": {"appliedFiles": ["/work/app/src/only-delete.ts"]}}),
                    4_000,
                ),
            ),
            message(
                "t5",
                Some("t4"),
                result("f1", "write", true, Value::Null, 5_000),
            ),
            message(
                "t6",
                Some("t5"),
                result("r1", "read", false, Value::Null, 5_500),
            ),
            message(
                "t7",
                Some("t6"),
                result("w2", "write", false, Value::Null, 6_000),
            ),
        ];

        let events = collect_tool_events(&branch, CWD);
        let artifacts = merge_artifact_events(events, CWD);
        let summary: Vec<_> = artifacts
            .iter()
            .map(|artifact| {
                (
                    artifact.relative_path.as_str(),
                    artifact.writes,
                    artifact.last_write_at,
                    artifact.sources.clone(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                ("src/a.ts", 2, Some(6_000), vec!["tool".to_string()]),
                ("src/b.ts", 1, Some(3_000), vec!["tool".to_string()]),
                ("src/d.ts", 1, Some(2_000), vec!["tool".to_string()]),
            ]
        );
    }

    #[test]
    fn patch_preview_and_document_fallbacks_match_the_client_rules() {
        let input = serde_json::json!({"input": "*** Begin Patch\n*** Add File: src/new.ts\n+hi\n*** End Patch"});
        let details = serde_json::json!({
            "preview": {"files": [{"filePath": "src/new.ts", "operation": "add", "diff": "+1 hi"}]}
        });
        assert_eq!(
            apply_patch_paths(Some(&input), Some(&details)),
            vec!["src/new.ts".to_string()]
        );
        assert_eq!(
            apply_patch_paths(
                Some(&input),
                Some(&serde_json::json!({"preview": {"files": []}}))
            ),
            vec!["src/new.ts".to_string()]
        );
    }

    #[test]
    fn checkpoint_events_include_renames_and_keep_history_for_deletes() {
        let records = vec![
            CheckpointRecord {
                format: 1,
                cwd: CWD.to_string(),
                kind: CheckpointKind::Baseline,
                turn: 0,
                oid: "base".to_string(),
                parent: None,
                after_entry_id: Some("u1".to_string()),
                message: "pi-star: session start".to_string(),
                created_at: "2026-01-01T00:00:00.000Z".to_string(),
                files: None,
            },
            CheckpointRecord {
                format: 1,
                cwd: CWD.to_string(),
                kind: CheckpointKind::Turn,
                turn: 1,
                oid: "turn1".to_string(),
                parent: Some("base".to_string()),
                after_entry_id: Some("a1".to_string()),
                message: "pi-star: test turn 1".to_string(),
                created_at: "2026-01-01T00:00:01.000Z".to_string(),
                files: Some(vec![
                    CheckpointFileChange {
                        file_path: "/work/app/src/SystemSettings.jsx".to_string(),
                        status: "modified".to_string(),
                        original_path: None,
                    },
                    CheckpointFileChange {
                        file_path: "/work/app/src/new.ts".to_string(),
                        status: "renamed".to_string(),
                        original_path: Some("/work/app/src/old.ts".to_string()),
                    },
                    CheckpointFileChange {
                        file_path: "/work/app/src/deleted.ts".to_string(),
                        status: "deleted".to_string(),
                        original_path: None,
                    },
                ]),
            },
        ];
        let branch = vec![message(
            "a1",
            None,
            serde_json::json!({"role": "assistant", "content": []}),
        )];
        let (events, incomplete) = collect_checkpoint_events(&records, &branch, None, CWD);
        assert!(!incomplete);
        let artifacts = merge_artifact_events(events, CWD);
        let paths: Vec<_> = artifacts
            .iter()
            .map(|artifact| {
                (
                    artifact.relative_path.as_str(),
                    artifact.status.as_deref(),
                    artifact.original_path.as_deref(),
                    artifact.sources.clone(),
                )
            })
            .collect();
        assert_eq!(
            paths,
            vec![
                (
                    "src/SystemSettings.jsx",
                    Some("modified"),
                    None,
                    vec!["checkpoint".to_string()]
                ),
                (
                    "src/new.ts",
                    Some("renamed"),
                    Some("/work/app/src/old.ts"),
                    vec!["checkpoint".to_string()]
                ),
            ]
        );
    }

    #[test]
    fn a_branch_skips_another_leafs_turns() {
        let records = vec![CheckpointRecord {
            format: 1,
            cwd: CWD.to_string(),
            kind: CheckpointKind::Turn,
            turn: 1,
            oid: "turn1".to_string(),
            parent: Some("base".to_string()),
            after_entry_id: Some("other-branch".to_string()),
            message: "pi-star: test turn 1".to_string(),
            created_at: "2026-01-01T00:00:01.000Z".to_string(),
            files: Some(vec![CheckpointFileChange {
                file_path: "/work/app/src/other.ts".to_string(),
                status: "modified".to_string(),
                original_path: None,
            }]),
        }];
        let branch = vec![message(
            "a1",
            None,
            serde_json::json!({"role": "assistant", "content": []}),
        )];
        let (events, _) = collect_checkpoint_events(&records, &branch, None, CWD);
        assert!(events.is_empty());
    }

    #[test]
    fn tool_and_checkpoint_events_merge_by_path_and_keep_latest_time() {
        let events = vec![
            ArtifactEvent {
                file_path: "/work/app/src/a.ts".to_string(),
                timestamp: Some(1_000),
                status: None,
                original_path: None,
                source: "tool",
                writes: 1,
                key: "call\0/work/app/src/a.ts".to_string(),
            },
            ArtifactEvent {
                file_path: "/work/app/src/a.ts".to_string(),
                timestamp: Some(2_000),
                status: Some("modified".to_string()),
                original_path: None,
                source: "checkpoint",
                writes: 0,
                key: "turn\0/work/app/src/a.ts".to_string(),
            },
        ];
        let artifacts = merge_artifact_events(events, CWD);
        assert_eq!(artifacts.len(), 1);
        assert_eq!(artifacts[0].writes, 1);
        assert_eq!(artifacts[0].last_write_at, Some(2_000));
        assert_eq!(artifacts[0].status.as_deref(), Some("modified"));
        assert_eq!(
            artifacts[0].sources,
            vec!["checkpoint".to_string(), "tool".to_string()]
        );
    }
}

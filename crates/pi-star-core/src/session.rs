use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context, Result, anyhow};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::config::{Config, session_file_for_id};
use crate::project::{project_key, resolve_project};

pub const DEFAULT_TAIL: usize = 50;
pub const MAX_TAIL: usize = 1000;
pub const MAX_TURNS: usize = 50;
const MIN_RAW_WINDOW_ENTRIES: usize = 200;

/// A standard PI subagent child that is still running: its session id and the
/// parent that started it (when the marker names one).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubagentLock {
    pub id: String,
    pub parent_session_id: Option<String>,
}

fn subagent_lock_pid_alive(pid: Option<u64>) -> bool {
    let Some(pid) = pid else {
        return true;
    };
    if pid == 0 || pid > i32::MAX as u64 {
        return false;
    }
    #[cfg(unix)]
    {
        // Signal 0 only checks existence and permission; EPERM means it exists.
        let result = unsafe { libc::kill(pid as i32, 0) };
        result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        // Without a portable liveness probe the marker's existence is the signal.
        true
    }
}

fn read_subagent_lock(path: &Path) -> Option<(Option<u64>, Option<String>)> {
    let bytes = fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let pid = value.get("pid").and_then(Value::as_u64);
    let parent = value
        .get("parentSessionId")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty())
        .map(str::to_owned);
    Some((pid, parent))
}

/// The live standard PI subagent children, read from the extension's lock
/// markers. Lock files are created when a child spawns and removed when it
/// settles; QuickPI children are tracked in memory instead. A marker whose
/// recorded process is gone is stale (a crashed parent) and ignored.
pub fn subagent_locks(config: &Config) -> Vec<SubagentLock> {
    let Ok(entries) = fs::read_dir(config.subagent_locks_dir()) else {
        return Vec::new();
    };
    let mut locks = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
            continue;
        };
        let Some((pid, parent_session_id)) = read_subagent_lock(&entry.path()) else {
            continue;
        };
        if !subagent_lock_pid_alive(pid) {
            continue;
        }
        locks.push(SubagentLock {
            id: id.to_string(),
            parent_session_id,
        });
    }
    locks.sort_by(|a, b| a.id.cmp(&b.id));
    locks
}

/// Whether a standard PI subagent child currently holds a live lock marker.
pub fn has_subagent_lock(config: &Config, id: &str) -> bool {
    let path = config.subagent_locks_dir().join(format!("{id}.json"));
    read_subagent_lock(&path).is_some_and(|(pid, _)| subagent_lock_pid_alive(pid))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionHeader {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub version: Option<u32>,
    pub id: String,
    pub timestamp: String,
    pub cwd: String,
    #[serde(default)]
    pub parent_session: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub path: String,
    pub id: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub created: String,
    pub modified: String,
    pub message_count: usize,
    pub first_message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details_pending: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relation: Option<SessionRelation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_worktree: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transient: Option<bool>,
}

impl SessionInfo {
    /// Project identity is derived from the cwd and the filesystem, not from
    /// the session file. Drop it before a row is cached on disk, so a `git`
    /// change (a new repo, a new worktree) regroups the row on the next list.
    pub fn clear_project(&mut self) {
        self.project_root = None;
        self.project_key = None;
        self.branch = None;
        self.is_worktree = None;
    }

    /// Resolve the project identity of `cwd` onto this row (cached per cwd
    /// for a short TTL; see `project::resolve_project`).
    pub fn attach_project(&mut self, cwd: &str) {
        let project = resolve_project(Path::new(cwd));
        self.project_root = Some(project.project_root.clone());
        self.project_key = Some(project_key(Path::new(&project.project_root)));
        self.branch = project.branch;
        self.is_worktree = Some(project.is_worktree);
    }
}

/// The custom-entry types the session format shares with pi-web, the app this
/// one was ported from. pi-star writes only the `pi-star:` spelling; a session
/// pi-web wrote (including one pi's CLI wrote with pi-web's extension) is still
/// read, so every reader matches both spellings and only the writers are ours.
/// `subagent-notification` is also spelled without a prefix by
/// @tintinweb/pi-subagents and was already read that way.
pub fn is_subagent_meta_type(custom_type: Option<&str>) -> bool {
    matches!(custom_type, Some("pi-star:subagent" | "pi-web:subagent"))
}

pub fn is_subagent_status_type(custom_type: Option<&str>) -> bool {
    matches!(
        custom_type,
        Some("pi-star:subagent-status" | "pi-web:subagent-status")
    )
}

pub fn is_subagent_result_type(custom_type: Option<&str>) -> bool {
    matches!(
        custom_type,
        Some("pi-star:subagent-result" | "pi-web:subagent-result")
    )
}

pub fn is_subagent_notification_type(custom_type: Option<&str>) -> bool {
    matches!(
        custom_type,
        Some(
            "pi-star:subagent-notification"
                | "pi-web:subagent-notification"
                | "subagent-notification"
        )
    )
}

pub fn is_tool_selection_type(custom_type: Option<&str>) -> bool {
    matches!(
        custom_type,
        Some("pi-star:tool-selection" | "pi-web:tool-selection")
    )
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
// `rename_all` renames the variants; `rename_all_fields` is what makes the
// variants' fields camelCase on the wire, which is the shape the UI reads
// (`relation.parentSessionId`). Without it a subagent relation reaches the
// sidebar with `parent_session_id`, so the child resolves to no family and the
// Agents panel stays empty.
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionRelation {
    Fork {
        #[serde(skip_serializing_if = "Option::is_none")]
        origin_session_id: Option<String>,
    },
    Subagent {
        parent_session_id: String,
        profile: String,
        description: String,
        status: String,
    },
}

#[derive(Debug, Clone)]
pub struct SessionFile {
    pub path: PathBuf,
    pub header: SessionHeader,
    pub entries: Vec<Value>,
}

impl SessionFile {
    pub fn id(&self) -> &str {
        &self.header.id
    }

    pub fn cwd(&self) -> &str {
        &self.header.cwd
    }

    pub fn name(&self) -> Option<String> {
        self.entries
            .iter()
            .rev()
            .find(|entry| entry_type(entry) == Some("session_info"))
            .and_then(|entry| entry.get("name"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    }

    pub fn leaf_id(&self) -> Option<String> {
        self.entries.last().and_then(entry_id)
    }

    pub fn first_user_text(&self) -> String {
        self.entries
            .iter()
            .find(|entry| {
                entry_type(entry) == Some("message")
                    && entry.pointer("/message/role").and_then(Value::as_str) == Some("user")
                    && !entry_is_blank_user(entry)
            })
            .map(message_text)
            .unwrap_or_default()
    }

    /// True once the transcript holds a real user entry, even one without text
    /// (an image-only message). A blank prompt is not one; a file without one
    /// is a brand-new session whose title is still to come, not a settled
    /// "(no messages)" row.
    pub fn has_user_entry(&self) -> bool {
        self.entries.iter().any(|entry| {
            entry_type(entry) == Some("message")
                && entry.pointer("/message/role").and_then(Value::as_str) == Some("user")
                && !entry_is_blank_user(entry)
        })
    }

    pub fn message_count(&self) -> usize {
        self.entries
            .iter()
            .filter(|entry| entry_type(entry) == Some("message"))
            .count()
    }

    pub fn info(&self) -> SessionInfo {
        let modified = fs::metadata(&self.path)
            .and_then(|m| m.modified())
            .ok()
            .map(format_time)
            .unwrap_or_else(|| self.header.timestamp.clone());
        let parent_path = self.header.parent_session.clone();
        let parent_session_id = parent_path.as_deref().and_then(|path| {
            read_header(Path::new(path))
                .ok()
                .map(|header| header.id)
                .or_else(|| {
                    Path::new(path)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .map(|s| s.rsplit('_').next().unwrap_or(s).to_string())
                })
        });
        // A run's last word is its status entry (pi-star writes one as it
        // settles), but pi-web only wrote the in-flight statuses and recorded
        // the outcome in a result entry, so a terminal result counts too.
        let mut subagent_status: Option<String> = None;
        for entry in &self.entries {
            if entry_type(entry) != Some("custom") {
                continue;
            }
            let custom_type = entry.get("customType").and_then(Value::as_str);
            let status = entry.pointer("/data/status").and_then(Value::as_str);
            if is_subagent_status_type(custom_type) {
                if let Some(status) = status {
                    subagent_status = Some(status.to_owned());
                }
            } else if is_subagent_result_type(custom_type)
                && let Some(status) = status
                && matches!(status, "completed" | "failed" | "aborted")
            {
                subagent_status = Some(status.to_owned());
            }
        }
        // The session file can hold other custom entries before this one (the
        // backend choice is written at creation), so look for the type itself
        // rather than the first custom entry.
        let subagent = self
            .entries
            .iter()
            .filter(|entry| entry_type(entry) == Some("custom"))
            .find(|entry| is_subagent_meta_type(entry.get("customType").and_then(Value::as_str)))
            .and_then(|entry| {
                let data = entry.get("data")?;
                Some(SessionRelation::Subagent {
                    parent_session_id: data
                        .get("parentSessionId")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    profile: data
                        .get("profile")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    description: data
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    status: subagent_status
                        .clone()
                        .or_else(|| {
                            data.get("status")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                        })
                        .unwrap_or_else(|| "completed".to_string()),
                })
            });
        let relation = subagent.or_else(|| {
            self.header
                .parent_session
                .as_ref()
                .map(|_| SessionRelation::Fork {
                    origin_session_id: parent_session_id.clone(),
                })
        });
        let first = self.first_user_text();
        let has_user_entry = self.has_user_entry();
        let mut info = SessionInfo {
            path: self.path.to_string_lossy().into_owned(),
            id: self.header.id.clone(),
            cwd: self.header.cwd.clone(),
            name: self.name(),
            created: self.header.timestamp.clone(),
            modified,
            message_count: self.message_count(),
            first_message: if first.is_empty() {
                "(no messages)".to_string()
            } else {
                first_message_preview(&first)
            },
            details_pending: if has_user_entry { None } else { Some(true) },
            parent_session_id,
            relation,
            project_root: None,
            project_key: None,
            branch: None,
            is_worktree: None,
            transient: Some(false),
        };
        info.attach_project(&self.header.cwd);
        info
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub messages: Vec<Value>,
    pub entry_ids: Vec<String>,
    pub oldest_entry_id: Option<String>,
    /// The anchor entry that starts the turn containing the first loaded
    /// message, even when that anchor itself is older than this window.
    pub leading_turn_anchor_entry_id: Option<String>,
    pub has_more: bool,
    pub turns_before: usize,
    pub thinking_level: String,
    pub model: Option<ContextModel>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextModel {
    pub provider: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStats {
    pub user_messages: usize,
    pub assistant_messages: usize,
    pub tool_calls: usize,
    pub tool_results: usize,
    pub total_messages: usize,
    pub tokens: TokenStats,
    pub cost: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenStats {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub entry: Value,
    pub children: Vec<TreeNode>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub compressed_entry_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_preview: Option<BranchPreview>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BranchPreview {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    pub text: String,
}

pub fn read_header(path: &Path) -> Result<SessionHeader> {
    let file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let header: SessionHeader = serde_json::from_str(line.trim())
        .with_context(|| format!("parse session header {}", path.display()))?;
    if header.kind != "session" {
        return Err(anyhow!("{} is not a pi session", path.display()));
    }
    Ok(header)
}

const PARALLEL_SESSION_PARSE_MIN_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SESSION_PARSE_WORKERS: usize = 4;

fn parse_session_line(line: &[u8], path: &Path, entries: &mut Vec<Value>) {
    if line.iter().all(|byte| byte.is_ascii_whitespace()) {
        return;
    }
    match serde_json::from_slice::<Value>(line) {
        Ok(value) if value.get("type").and_then(Value::as_str) == Some("session") => {}
        Ok(value) => entries.push(value),
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
        }
    }
}

/// Parse a large transcript on a few cores. Session opening is dominated by
/// `serde_json` materializing tens of megabytes of entries; the sidebar already
/// parallelizes scans, and a long session's own read should not sit on one
/// worker while the rest of the machine waits. Order is preserved by chunk.
fn parse_session_entries_parallel(data: &[u8], path: &Path) -> Vec<Value> {
    let parallelism = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    let workers = parallelism.min(MAX_SESSION_PARSE_WORKERS).max(1);
    if workers == 1 || data.len() < PARALLEL_SESSION_PARSE_MIN_BYTES as usize {
        let mut entries = Vec::new();
        for line in data.split(|&byte| byte == b'\n') {
            parse_session_line(line, path, &mut entries);
        }
        return entries;
    }
    let chunk_size = data.len().div_ceil(workers);
    let mut ranges = Vec::with_capacity(workers);
    let mut start = 0usize;
    while start < data.len() {
        let end = if start + chunk_size >= data.len() {
            data.len()
        } else {
            let target = start + chunk_size;
            data[target..]
                .iter()
                .position(|&byte| byte == b'\n')
                .map(|offset| target + offset + 1)
                .unwrap_or(data.len())
        };
        ranges.push((start, end));
        start = end;
    }
    let parsed: Vec<Vec<Value>> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .iter()
            .map(|&(start, end)| {
                let chunk = &data[start..end];
                scope.spawn(move || {
                    let mut entries = Vec::new();
                    for line in chunk.split(|&byte| byte == b'\n') {
                        parse_session_line(line, path, &mut entries);
                    }
                    entries
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap_or_default())
            .collect()
    });
    parsed.into_iter().flatten().collect()
}

pub fn read_session(path: &Path) -> Result<SessionFile> {
    let header = read_header(path)?;
    if fs::metadata(path)
        .map(|meta| meta.len() >= PARALLEL_SESSION_PARSE_MIN_BYTES)
        .unwrap_or(false)
        && let Ok(data) = fs::read(path)
    {
        let entries = parse_session_entries_parallel(&data, path);
        return Ok(SessionFile {
            path: path.to_path_buf(),
            header,
            entries,
        });
    }
    let file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let reader = BufReader::new(file);
    let mut entries = Vec::new();
    for line in reader.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(&line) {
            Ok(value) if value.get("type").and_then(Value::as_str) == Some("session") => {}
            Ok(value) => entries.push(value),
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
            }
        }
    }
    Ok(SessionFile {
        path: path.to_path_buf(),
        header,
        entries,
    })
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

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[derive(Debug, Clone, Default)]
struct InfoBuilder {
    message_count: usize,
    first_message: Option<String>,
    name: Option<String>,
    subagent_status: Option<String>,
    subagent: Option<(String, String, String, Option<String>)>,
    subagent_seen: bool,
}

impl InfoBuilder {
    /// Consume one newline-terminated JSONL record. Most message lines are
    /// counted from their prefix without parsing the potentially huge line.
    fn consume_line(&mut self, line: &[u8], path: &Path) {
        let trimmed = trim_ascii(line);
        if trimmed.is_empty() {
            return;
        }
        if let Some(rest) = trimmed.strip_prefix(b"{\"type\":\"")
            && let Some(kind_end) = rest.iter().position(|&byte| byte == b'"')
        {
            let kind = &rest[..kind_end];
            match kind {
                b"message" => {
                    self.message_count += 1;
                    if self.first_message.is_none()
                        && contains_bytes(trimmed, b"\"role\":\"user\"")
                        && let Ok(value) = serde_json::from_slice::<Value>(trimmed)
                        && value.pointer("/message/role").and_then(Value::as_str) == Some("user")
                        && !entry_is_blank_user(&value)
                    {
                        self.first_message = Some(message_text(&value));
                    }
                    return;
                }
                b"session_info" | b"custom" => match serde_json::from_slice::<Value>(trimmed) {
                    Ok(value) => self.apply_value(&value),
                    Err(error) => {
                        tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
                    }
                },
                _ => return,
            }
            return;
        }
        match serde_json::from_slice::<Value>(trimmed) {
            Ok(value) => self.apply_value(&value),
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
            }
        }
    }

    fn apply_value(&mut self, value: &Value) {
        match entry_type(value) {
            Some("message") => {
                self.message_count += 1;
                if self.first_message.is_none()
                    && value.pointer("/message/role").and_then(Value::as_str) == Some("user")
                    && !entry_is_blank_user(value)
                {
                    self.first_message = Some(message_text(value));
                }
            }
            Some("session_info") => {
                self.name = value.get("name").and_then(Value::as_str).map(str::to_owned);
            }
            Some("custom") => match value.get("customType").and_then(Value::as_str) {
                Some(custom_type) if is_subagent_status_type(Some(custom_type)) => {
                    self.subagent_status = value
                        .pointer("/data/status")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                }
                Some(custom_type) if is_subagent_result_type(Some(custom_type)) => {
                    let status = value.pointer("/data/status").and_then(Value::as_str);
                    if matches!(status, Some("completed" | "failed" | "aborted")) {
                        self.subagent_status = status.map(str::to_owned);
                    }
                }
                Some(custom_type)
                    if is_subagent_meta_type(Some(custom_type)) && !self.subagent_seen =>
                {
                    self.subagent_seen = true;
                    if let Some(data) = value.get("data") {
                        self.subagent = Some((
                            data.get("parentSessionId")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string(),
                            data.get("profile")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string(),
                            data.get("description")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string(),
                            data.get("status")
                                .and_then(Value::as_str)
                                .map(str::to_owned),
                        ));
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

/// Incremental reader for the lightweight `SessionInfo` row of one JSONL
/// session file. Keeping the consumed offset lets a growing (append-only)
/// session update its count/title/status without materializing the transcript
/// or rescanning earlier lines.
#[derive(Debug, Clone)]
pub(crate) struct SessionInfoState {
    header: SessionHeader,
    offset: u64,
    builder: InfoBuilder,
}

impl SessionInfoState {
    pub(crate) fn load(path: &Path) -> Option<Self> {
        let file = fs::File::open(path).ok()?;
        let mut reader = BufReader::new(file);
        let mut header_line = Vec::new();
        let read = reader.read_until(b'\n', &mut header_line).ok()?;
        if read == 0 {
            return None;
        }
        let header: SessionHeader = serde_json::from_slice(trim_ascii(&header_line)).ok()?;
        if header.kind != "session" {
            return None;
        }
        let mut state = Self {
            header,
            offset: read as u64,
            builder: InfoBuilder::default(),
        };
        state.read_remaining(&mut reader, path).ok()?;
        Some(state)
    }

    fn read_remaining<R: BufRead>(&mut self, reader: &mut R, path: &Path) -> std::io::Result<()> {
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = reader.read_until(b'\n', &mut line)?;
            if read == 0 {
                break;
            }
            // A trailing partial line is left for the next scan: pi appends
            // complete JSONL records, and a writer may still be mid-line.
            if line.last() != Some(&b'\n') {
                break;
            }
            self.offset += read as u64;
            self.builder.consume_line(&line, path);
        }
        Ok(())
    }

    pub(crate) fn advance(&mut self, path: &Path) -> std::io::Result<()> {
        let mut file = fs::File::open(path)?;
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::new(file);
        self.read_remaining(&mut reader, path)
    }

    pub(crate) fn offset(&self) -> u64 {
        self.offset
    }

    pub(crate) fn info(&self, path: &Path) -> SessionInfo {
        let parent_session_id = self.header.parent_session.as_deref().and_then(|parent| {
            read_header(Path::new(parent))
                .ok()
                .map(|header| header.id)
                .or_else(|| {
                    Path::new(parent)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .map(|s| s.rsplit('_').next().unwrap_or(s).to_string())
                })
        });
        let relation = self
            .builder
            .subagent
            .clone()
            .map(|(parent_session_id, profile, description, inline_status)| {
                SessionRelation::Subagent {
                    parent_session_id,
                    profile,
                    description,
                    status: self
                        .builder
                        .subagent_status
                        .clone()
                        .or(inline_status)
                        .unwrap_or_else(|| "completed".to_string()),
                }
            })
            .or_else(|| {
                self.header
                    .parent_session
                    .as_ref()
                    .map(|_| SessionRelation::Fork {
                        origin_session_id: parent_session_id.clone(),
                    })
            });
        let modified = fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .map(format_time)
            .unwrap_or_else(|| self.header.timestamp.clone());
        let cwd = self.header.cwd.clone();
        let has_user_entry = self.builder.first_message.is_some();
        let first = self.builder.first_message.clone().unwrap_or_default();
        let mut info = SessionInfo {
            path: path.to_string_lossy().into_owned(),
            id: self.header.id.clone(),
            cwd: cwd.clone(),
            name: self.builder.name.clone(),
            created: self.header.timestamp.clone(),
            modified,
            message_count: self.builder.message_count,
            first_message: if first.is_empty() {
                "(no messages)".to_string()
            } else {
                first_message_preview(&first)
            },
            details_pending: if has_user_entry { None } else { Some(true) },
            parent_session_id,
            relation,
            project_root: None,
            project_key: None,
            branch: None,
            is_worktree: None,
            transient: Some(false),
        };
        info.attach_project(&cwd);
        info
    }
}

/// Read one session's list row without materializing its transcript.
///
/// `read_session(path)?.info()` parses every line into `serde_json::Value` and
/// keeps the whole vector, so a large transcript costs hundreds of megabytes
/// just to learn its message count and title. This scans bytes with a reusable
/// line buffer and keeps the same fields `SessionFile::info()` reports.
pub fn read_session_info(path: &Path) -> Option<SessionInfo> {
    SessionInfoState::load(path).map(|state| state.info(path))
}

/// Read one row and keep the scan state so an append can be applied
/// incrementally by the session index.
pub(crate) fn read_session_info_state(path: &Path) -> Option<(SessionInfo, SessionInfoState)> {
    let state = SessionInfoState::load(path)?;
    let info = state.info(path);
    Some((info, state))
}

/// Parse the last few complete JSONL records of a session without reading the
/// whole transcript. Used where a writer just appended a user message and the
/// caller only needs to find its entry id.
pub fn tail_entries(path: &Path, max_entries: usize) -> Result<Vec<Value>> {
    if max_entries == 0 {
        return Ok(Vec::new());
    }
    let file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let len = file.metadata()?.len();
    if len == 0 {
        return Ok(Vec::new());
    }
    drop(file);

    let mut budget = (64 * 1024u64).min(len);
    loop {
        let start = len.saturating_sub(budget);
        let mut file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
        let starts_on_boundary = if start == 0 {
            true
        } else {
            let mut previous = [0u8; 1];
            file.seek(SeekFrom::Start(start - 1))?;
            file.read_exact(&mut previous)?;
            previous[0] == b'\n'
        };
        file.seek(SeekFrom::Start(start))?;
        let mut data = vec![0u8; (len - start) as usize];
        file.read_exact(&mut data)?;
        let ends_with_newline = data.last() == Some(&b'\n');
        let effective_end = if ends_with_newline || start == 0 {
            data.len()
        } else {
            data.iter()
                .rposition(|&byte| byte == b'\n')
                .map_or(0, |index| index + 1)
        };
        if effective_end > 0 {
            let slice = &data[..effective_end];
            let mut segments: Vec<&[u8]> = slice.split(|&byte| byte == b'\n').collect();
            if !starts_on_boundary && !segments.is_empty() {
                // The first segment may begin in the middle of a line.
                segments.remove(0);
            }
            let mut entries = Vec::new();
            for segment in segments.into_iter().rev() {
                let segment = trim_ascii(segment);
                if segment.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_slice::<Value>(segment) else {
                    continue;
                };
                if value.get("type").and_then(Value::as_str) == Some("session") {
                    continue;
                }
                entries.push(value);
                if entries.len() >= max_entries {
                    break;
                }
            }
            if entries.len() >= max_entries || start == 0 || budget >= len {
                entries.reverse();
                return Ok(entries);
            }
        }
        if start == 0 || budget >= len {
            return Ok(Vec::new());
        }
        budget = (budget.saturating_mul(2)).min(len);
    }
}

pub fn resolve_session_path(config: &Config, id: &str) -> Option<PathBuf> {
    session_file_for_id(&config.sessions_dir, id).or_else(|| {
        let path = PathBuf::from(id);
        if path.is_file() { Some(path) } else { None }
    })
}

pub fn load_session(config: &Config, id: &str) -> Result<SessionFile> {
    let path = resolve_session_path(config, id).ok_or_else(|| anyhow!("Session not found"))?;
    read_session(&path)
}

pub fn scan_sessions(config: &Config, summary: bool) -> Vec<SessionInfo> {
    let mut files = Vec::new();
    let Ok(projects) = fs::read_dir(&config.sessions_dir) else {
        return Vec::new();
    };
    for project in projects.flatten() {
        if !project.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(entries) = fs::read_dir(project.path()) else {
            continue;
        };
        for file in entries.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                files.push(path);
            }
        }
    }
    // A large agent directory is mostly independent files; parsing them on one
    // thread makes the first sidebar paint wait for every transcript.
    let worker_count = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4)
        .min(8)
        .max(1);
    let next = std::sync::atomic::AtomicUsize::new(0);
    let collected = parking_lot::Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(path) = files.get(index) else { break };
                    let info = if summary {
                        read_header_only_info(path)
                    } else {
                        read_session(path).ok().map(|session| session.info())
                    };
                    if let Some(info) = info {
                        collected.lock().push(info);
                    }
                }
            });
        }
    });
    let mut sessions = collected.into_inner();
    sessions.sort_by(|a, b| b.modified.cmp(&a.modified));
    sessions
}

pub fn read_header_only_info(path: &Path) -> Option<SessionInfo> {
    let header = read_header(path).ok()?;
    let modified = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .map(format_time)
        .unwrap_or_else(|| header.timestamp.clone());
    let mut info = SessionInfo {
        path: path.to_string_lossy().into_owned(),
        id: header.id.clone(),
        cwd: header.cwd.clone(),
        name: None,
        created: header.timestamp.clone(),
        modified,
        message_count: 0,
        first_message: String::new(),
        details_pending: Some(true),
        parent_session_id: None,
        relation: header
            .parent_session
            .as_ref()
            .map(|_| SessionRelation::Fork {
                origin_session_id: None,
            }),
        project_root: None,
        project_key: None,
        branch: None,
        is_worktree: None,
        transient: Some(false),
    };
    info.attach_project(&header.cwd);
    Some(info)
}

pub fn append_lines(path: &Path, values: &[Value]) -> Result<()> {
    use std::io::Write;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .with_context(|| format!("open {}", path.display()))?;
    for value in values {
        serde_json::to_writer(&mut file, value)?;
        file.write_all(b"\n")?;
    }
    file.flush()?;
    Ok(())
}

pub fn new_entry(kind: &str, parent_id: Option<&str>, extra: Map<String, Value>) -> Value {
    let mut map = Map::new();
    map.insert("type".into(), Value::String(kind.to_string()));
    for (key, value) in extra {
        map.insert(key, value);
    }
    map.insert("id".into(), Value::String(short_id()));
    map.insert(
        "parentId".into(),
        parent_id.map_or(Value::Null, |id| Value::String(id.to_string())),
    );
    map.insert(
        "timestamp".into(),
        Value::String(Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
    );
    Value::Object(map)
}

/// The last assistant message in the file, which is the entry a completed
/// turn's checkpoint belongs to. A queued user message may already follow it.
pub fn last_assistant_entry_id(session: &SessionFile) -> Option<String> {
    session
        .entries
        .iter()
        .rev()
        .find(|entry| {
            entry_type(entry) == Some("message")
                && entry.pointer("/message/role").and_then(Value::as_str) == Some("assistant")
        })
        .and_then(entry_id)
}

/// Text attached to the synthetic tool result that stands in for RPC tool
/// calls cut off before their real result was written. Same intent as the
/// harness's interrupted-operation notice: the outcome is unknown, so neither
/// the user nor the model should assume the tool had no effect.
pub const INTERRUPTED_TOOL_RESULT_TEXT: &str = concat!(
    "Tool execution was interrupted before its result was recorded. ",
    "The external outcome is unknown: this tool may or may not have taken effect."
);

const INTERRUPTED_TOOL_RESULT_FIELD: &str = "piStarInterrupted";

/// Serializes repair passes across concurrent session reads.
static INTERRUPTED_REPAIR_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

fn active_branch(entries: &[Value]) -> Vec<&Value> {
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let mut current = entries.last();
    let mut chain = Vec::new();
    let mut seen = std::collections::HashSet::new();
    while let Some(entry) = current {
        chain.push(entry);
        let Some(parent) = entry_parent_id(entry) else {
            break;
        };
        if !seen.insert(parent.clone()) {
            break;
        }
        current = by_id.get(parent.as_str()).copied();
    }
    chain.reverse();
    chain
}

/// Trailing assistant tool calls on the active branch with no matching result.
/// RPC sessions leave these behind when the pi child dies mid-tool (server
/// restart, kill, crash): pi never gets to write its error tool results. Only
/// the final batch can be repaired by appending tool results at the leaf; an
/// older dangling batch followed by another turn is left untouched (appending
/// its results at the tail would put a tool result after later turns, which
/// providers reject). The UI still flags such historical calls as interrupted.
pub fn unresolved_tool_calls(entries: &[Value]) -> Vec<(String, String)> {
    let mut pending: Vec<(String, String)> = Vec::new();
    for entry in active_branch(entries) {
        match entry_type(entry) {
            Some("message") => {
                let Some(message) = entry.get("message") else {
                    continue;
                };
                match message.get("role").and_then(Value::as_str) {
                    Some("assistant") => {
                        // A newer assistant message means the previous batch may
                        // already be historical; only the newest batch can land
                        // at the current leaf.
                        pending.clear();
                        let Some(content) = message.get("content").and_then(Value::as_array) else {
                            continue;
                        };
                        for block in content {
                            if block.get("type").and_then(Value::as_str) != Some("toolCall") {
                                continue;
                            }
                            let id = block
                                .get("toolCallId")
                                .or_else(|| block.get("id"))
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            if id.is_empty() || pending.iter().any(|(existing, _)| existing == id) {
                                continue;
                            }
                            let name = block
                                .get("toolName")
                                .or_else(|| block.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            pending.push((id.to_string(), name.to_string()));
                        }
                    }
                    Some("toolResult") => {
                        if let Some(id) = message.get("toolCallId").and_then(Value::as_str) {
                            pending.retain(|(existing, _)| existing != id);
                        }
                    }
                    Some("user") => pending.clear(),
                    _ => {}
                }
            }
            Some("custom_message" | "compaction" | "branch_summary") => pending.clear(),
            _ => {}
        }
    }
    pending
}

/// Append one synthetic error toolResult per unresolved call at the current
/// leaf. Returns the number of entries appended.
pub fn repair_interrupted_tool_calls(path: &Path, entries: &mut Vec<Value>) -> Result<usize> {
    let unresolved = unresolved_tool_calls(entries);
    if unresolved.is_empty() {
        return Ok(0);
    }
    let mut parent = entries.last().and_then(entry_id);
    let mut appended = Vec::with_capacity(unresolved.len());
    for (tool_call_id, tool_name) in &unresolved {
        let timestamp = Utc::now().timestamp_millis();
        let mut message = Map::new();
        message.insert("role".into(), Value::String("toolResult".into()));
        message.insert("toolCallId".into(), Value::String(tool_call_id.clone()));
        if !tool_name.is_empty() {
            message.insert("toolName".into(), Value::String(tool_name.clone()));
        }
        message.insert(
            "content".into(),
            json!([{"type": "text", "text": INTERRUPTED_TOOL_RESULT_TEXT}]),
        );
        message.insert("isError".into(), Value::Bool(true));
        message.insert(INTERRUPTED_TOOL_RESULT_FIELD.into(), Value::Bool(true));
        message.insert("timestamp".into(), json!(timestamp));
        let mut extra = Map::new();
        extra.insert("message".into(), Value::Object(message));
        let entry = new_entry("message", parent.as_deref(), extra);
        parent = entry_id(&entry);
        appended.push(entry);
    }
    append_lines(path, &appended)?;
    let count = appended.len();
    entries.extend(appended);
    Ok(count)
}

/// Read a session and, when no live runtime owns it any more, repair tool
/// calls left without a result by a process that died mid-run. The repair is
/// persisted before the transcript is returned so the UI sees error results
/// and a later pi run gets a valid tool-result pairing.
pub fn read_session_repairing_interruptions(path: &Path) -> Result<SessionFile> {
    let session = read_session(path)?;
    if unresolved_tool_calls(&session.entries).is_empty() {
        return Ok(session);
    }
    let _guard = INTERRUPTED_REPAIR_LOCK.lock();
    let mut latest = read_session(path)?;
    if unresolved_tool_calls(&latest.entries).is_empty() {
        return Ok(latest);
    }
    repair_interrupted_tool_calls(path, &mut latest.entries)?;
    Ok(latest)
}

/// Append a custom entry after the current leaf. Custom entries are ignored
/// by the transcript builder unless their type is one it knows; checkpoints
/// use them as durable metadata, not as chat messages.
pub fn append_custom_entry(path: &Path, custom_type: &str, data: Value) -> Result<()> {
    let session = read_session(path)?;
    let parent = session.leaf_id();
    let entry = new_entry(
        "custom",
        parent.as_deref(),
        [
            (
                "customType".to_string(),
                Value::String(custom_type.to_string()),
            ),
            ("data".to_string(), data),
        ]
        .into_iter()
        .collect(),
    );
    append_lines(path, &[entry])
}

/// All custom entries of one type, oldest first.
/// Read one custom entry type without materializing the transcript.
///
/// The checkpoint records are read on every diff request, and a long session
/// carries megabytes of tool output: parsing each line into `Value` to keep a
/// handful of records cost hundreds of milliseconds on a session of a few
/// megabytes (the same reason [`read_session_info`] exists). A line that does
/// not name the type cannot be one of its entries, so it is skipped before the
/// parser sees it.
pub fn custom_entries(path: &Path, custom_type: &str) -> Result<Vec<Value>> {
    let file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut reader = BufReader::new(file);
    let needle = format!("\"{custom_type}\"");
    let needle = needle.as_bytes();
    let mut entries = Vec::new();
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        let trimmed = trim_ascii(&line);
        if !contains_bytes(trimmed, needle) {
            continue;
        }
        match serde_json::from_slice::<Value>(trimmed) {
            Ok(value)
                if value.get("type").and_then(Value::as_str) == Some("custom")
                    && value.get("customType").and_then(Value::as_str) == Some(custom_type) =>
            {
                entries.push(value);
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
            }
        }
    }
    Ok(entries)
}

pub fn append_session_info(path: &Path, name: &str) -> Result<()> {
    let session = read_session(path)?;
    let parent = session.leaf_id();
    let entry = new_entry(
        "session_info",
        parent.as_deref(),
        [("name".to_string(), Value::String(name.to_string()))]
            .into_iter()
            .collect(),
    );
    append_lines(path, &[entry])
}

pub fn session_dir_for_cwd(config: &Config, cwd: &Path) -> PathBuf {
    config.sessions_dir.join(crate::config::encode_cwd(cwd))
}

pub fn create_session_file(config: &Config, cwd: &Path) -> Result<PathBuf> {
    create_session_file_with_parent(config, cwd, None)
}

pub fn create_session_file_with_parent(
    config: &Config,
    cwd: &Path,
    parent_session: Option<&Path>,
) -> Result<PathBuf> {
    let dir = session_dir_for_cwd(config, cwd);
    fs::create_dir_all(&dir)
        .with_context(|| format!("create the session folder {}", dir.display()))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now();
    // pi's `sessionFileName`: ISO timestamp with `:` and `.` replaced by `-`.
    let stamp = now
        .format("%Y-%m-%dT%H-%M-%S%.3fZ")
        .to_string()
        .replace('.', "-");
    let file_name = format!("{stamp}_{id}.jsonl");
    let path = dir.join(file_name);
    let mut header = json!({
        "type": "session",
        "version": 3,
        "id": id,
        "timestamp": now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "cwd": cwd.to_string_lossy(),
    });
    if let Some(parent) = parent_session {
        header["parentSession"] = Value::String(parent.to_string_lossy().into_owned());
    }
    append_lines(&path, &[header])?;
    Ok(path)
}

pub fn entry_id(entry: &Value) -> Option<String> {
    entry.get("id").and_then(Value::as_str).map(str::to_owned)
}

/// One entry of a session file by id, without parsing the rest of it.
///
/// A session can be tens of megabytes and a deferred thinking block or tool
/// image re-reads one entry of it; `read_session` there would parse every line
/// and block the caller for the whole file. Lines whose text does not even
/// contain the id are skipped before parsing, and a line that fails to parse
/// is not this entry.
pub fn read_entry(path: &Path, wanted: &str) -> Result<Option<Value>> {
    let file = fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut reader = BufReader::new(file);
    let wanted_bytes = wanted.as_bytes();
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        let trimmed = trim_ascii(&line);
        if trimmed.is_empty() || !contains_bytes(trimmed, wanted_bytes) {
            continue;
        }
        let Ok(value) = serde_json::from_slice::<Value>(trimmed) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) == Some("session") {
            continue;
        }
        if entry_id(&value).as_deref() == Some(wanted) {
            return Ok(Some(value));
        }
    }
    Ok(None)
}

pub fn entry_parent_id(entry: &Value) -> Option<String> {
    match entry.get("parentId") {
        Some(Value::String(id)) => Some(id.clone()),
        _ => None,
    }
}

pub fn entry_type(entry: &Value) -> Option<&str> {
    entry.get("type").and_then(Value::as_str)
}

/// The longest first user message the sidebar rows carry. The UI only shows a
/// short title and a preview; an unbounded message (a pasted file, a long
/// prompt) bloated every list response by megabytes.
const FIRST_MESSAGE_PREVIEW_CHARS: usize = 200;

fn first_message_preview(text: &str) -> String {
    let Some((index, _)) = text.char_indices().nth(FIRST_MESSAGE_PREVIEW_CHARS) else {
        return text.to_string();
    };
    format!("{}…", &text[..index])
}

pub fn message_text(entry: &Value) -> String {
    let message = entry.get("message").unwrap_or(entry);
    let content = message.get("content");
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|block| {
                if block.get("type").and_then(Value::as_str) == Some("text") {
                    block.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// A user message with no text and no image, which pi's TUI draws nothing for
/// (an extension's `/context` probe starts such a run). An image-bearing or
/// other non-text block means it is not blank.
pub fn is_blank_user_message(message: &Value) -> bool {
    if message.get("role").and_then(Value::as_str) != Some("user") {
        return false;
    }
    match message.get("content") {
        Some(Value::String(text)) => text.trim().is_empty(),
        Some(Value::Array(blocks)) => blocks.iter().all(|block| {
            block.get("type").and_then(Value::as_str) == Some("text")
                && block
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .is_empty()
        }),
        _ => false,
    }
}

fn entry_is_blank_user(entry: &Value) -> bool {
    entry_type(entry) == Some("message")
        && is_blank_user_message(entry.get("message").unwrap_or(entry))
}

/// A reply that ended normally with nothing in it: the chat, like pi's TUI,
/// shows no line for it.
pub fn is_empty_reply(message: &Value) -> bool {
    message.get("role").and_then(Value::as_str) == Some("assistant")
        && message.get("stopReason").and_then(Value::as_str) == Some("stop")
        && message
            .get("content")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
}

fn entry_is_empty_reply(entry: &Value) -> bool {
    entry_type(entry) == Some("message") && is_empty_reply(entry.get("message").unwrap_or(entry))
}

/// Which messages are a blank user prompt and the empty reply right after it:
/// a run that said nothing on either side. The chat leaves both out, so they
/// take no turn and no minimap row. A blank prompt the model did answer stays:
/// it opens the answer's turn, hidden.
pub fn blank_exchanges(messages: &[Value]) -> Vec<bool> {
    let mut blank = vec![false; messages.len()];
    for index in 1..messages.len() {
        if is_empty_reply(&messages[index]) && is_blank_user_message(&messages[index - 1]) {
            blank[index - 1] = true;
            blank[index] = true;
        }
    }
    blank
}

/// Internal build node: the navigation-only fields of an entry. Keeping these
/// as strings instead of building a JSON `Value` per entry avoids allocating
/// five thousand maps just to throw most of them away in `project_tree`. The
/// public tree entry is materialized only for the projected nodes the branch
/// panel reads.
struct BuildNode {
    id: String,
    kind: Option<String>,
    parent_id: Option<String>,
    timestamp: Option<String>,
    role: Option<String>,
    branch_preview: Option<BranchPreview>,
    children: Vec<BuildNode>,
    compressed_entry_ids: Vec<String>,
}

impl BuildNode {
    fn into_tree_node(self) -> TreeNode {
        let mut entry = Map::new();
        entry.insert("id".into(), Value::String(self.id));
        if let Some(kind) = self.kind {
            entry.insert("type".into(), Value::String(kind));
        }
        if let Some(parent) = self.parent_id {
            entry.insert("parentId".into(), Value::String(parent));
        }
        if let Some(timestamp) = self.timestamp {
            entry.insert("timestamp".into(), Value::String(timestamp));
        }
        if let Some(role) = self.role {
            entry.insert("message".into(), json!({ "role": role }));
        }
        TreeNode {
            entry: Value::Object(entry),
            children: self
                .children
                .into_iter()
                .map(BuildNode::into_tree_node)
                .collect(),
            compressed_entry_ids: self.compressed_entry_ids,
            branch_preview: self.branch_preview,
        }
    }
}

pub fn build_tree(entries: &[Value]) -> Vec<TreeNode> {
    let mut nodes: HashMap<String, BuildNode> = HashMap::new();
    let mut order = Vec::new();
    for entry in entries {
        let Some(id) = entry_id(entry) else { continue };
        let role = if entry_type(entry) == Some("message") {
            entry
                .pointer("/message/role")
                .and_then(Value::as_str)
                .map(str::to_owned)
        } else {
            None
        };
        order.push(id.clone());
        nodes.insert(
            id.clone(),
            BuildNode {
                id,
                kind: entry_type(entry).map(str::to_owned),
                parent_id: entry_parent_id(entry),
                timestamp: entry
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                role,
                branch_preview: preview_for_entry(entry),
                children: Vec::new(),
                compressed_entry_ids: Vec::new(),
            },
        );
    }
    let mut roots = Vec::new();
    let mut attached: HashMap<String, Vec<String>> = HashMap::new();
    for entry in entries {
        let Some(id) = entry_id(entry) else { continue };
        match entry_parent_id(entry) {
            Some(parent) if nodes.contains_key(&parent) && parent != id => {
                attached.entry(parent).or_default().push(id);
            }
            _ => roots.push(id),
        }
    }
    // Build each root iteratively: a long linear session must not overflow the
    // stack (and a depth limit used to leave its tail behind as fake roots).
    fn take(
        id: &str,
        nodes: &mut HashMap<String, BuildNode>,
        attached: &HashMap<String, Vec<String>>,
    ) -> Option<BuildNode> {
        struct Frame {
            node: BuildNode,
            children: Vec<String>,
            next: usize,
        }
        let root = nodes.remove(id)?;
        let mut stack = vec![Frame {
            node: root,
            children: attached.get(id).cloned().unwrap_or_default(),
            next: 0,
        }];
        loop {
            let frame = stack.last_mut()?;
            if frame.next < frame.children.len() {
                let child_id = frame.children[frame.next].clone();
                frame.next += 1;
                if let Some(child) = nodes.remove(&child_id) {
                    let children = attached.get(&child_id).cloned().unwrap_or_default();
                    stack.push(Frame {
                        node: child,
                        children,
                        next: 0,
                    });
                }
                continue;
            }
            let finished = stack.pop()?;
            if let Some(parent) = stack.last_mut() {
                parent.node.children.push(finished.node);
            } else {
                return Some(finished.node);
            }
        }
    }
    let mut result = Vec::new();
    for root in roots {
        if let Some(node) = take(&root, &mut nodes, &attached) {
            result.push(node);
        }
    }
    // Orphans (missing parent) are still shown, in file order.
    for id in order {
        if nodes.contains_key(&id)
            && let Some(node) = take(&id, &mut nodes, &attached)
        {
            result.push(node);
        }
    }
    project_tree(result)
}

fn project_tree(nodes: Vec<BuildNode>) -> Vec<TreeNode> {
    fn keep(node: &BuildNode, root: bool) -> bool {
        root || node.children.len() != 1
    }
    fn project(node: BuildNode, root: bool, depth: usize) -> Option<BuildNode> {
        if depth > 200 {
            return Some(node);
        }
        if !keep(&node, root) {
            return project(node.children.into_iter().next()?, false, depth + 1);
        }
        let mut projected = BuildNode {
            id: node.id,
            kind: node.kind,
            parent_id: node.parent_id,
            timestamp: node.timestamp,
            role: node.role,
            branch_preview: node.branch_preview,
            children: Vec::new(),
            compressed_entry_ids: node.compressed_entry_ids,
        };
        for child in node.children {
            let mut compressed = Vec::new();
            let mut current = child;
            while !keep(&current, false) && current.children.len() == 1 {
                compressed.push(current.id);
                let preview = current.branch_preview;
                current = current.children.into_iter().next()?;
                if projected.branch_preview.is_none() {
                    projected.branch_preview = preview;
                }
            }
            if let Some(mut projected_child) = project(current, false, depth + 1) {
                projected_child.compressed_entry_ids = compressed;
                projected.children.push(projected_child);
            }
        }
        Some(projected)
    }
    nodes
        .into_iter()
        .filter_map(|node| project(node, true, 0))
        .map(BuildNode::into_tree_node)
        .collect()
}

/// At most `limit` non-leading characters of a message's text, with each
/// whitespace character turned into a space (matching `message_text` plus the
/// old whole-string replacement). Stops as soon as the limit is exceeded, so a
/// 100 KB tool result never gets copied just to take its first line.
fn bounded_message_text(entry: &Value, limit: usize) -> (String, bool) {
    let message = entry.get("message").unwrap_or(entry);
    let mut out = String::new();
    let mut chars = 0usize;
    let mut pending_spaces = 0usize;
    let mut started = false;
    let mut exceeded = false;
    let mut feed = |text: &str| {
        for ch in text.chars() {
            if ch.is_whitespace() {
                if started {
                    pending_spaces += 1;
                }
                continue;
            }
            if !started {
                started = true;
            } else if pending_spaces > 0 {
                let room = limit.saturating_sub(chars);
                let take = pending_spaces.min(room);
                for _ in 0..take {
                    out.push(' ');
                }
                chars += take;
                pending_spaces = 0;
                if take == 0 || chars >= limit {
                    exceeded = true;
                    return false;
                }
            }
            if chars >= limit {
                exceeded = true;
                return false;
            }
            out.push(ch);
            chars += 1;
        }
        true
    };
    match message.get("content") {
        Some(Value::String(text)) => {
            feed(text);
        }
        Some(Value::Array(blocks)) => {
            let mut first = true;
            for block in blocks {
                if block.get("type").and_then(Value::as_str) != Some("text") {
                    continue;
                }
                if !first && !feed(" ") {
                    break;
                }
                first = false;
                if let Some(text) = block.get("text").and_then(Value::as_str)
                    && !feed(text)
                {
                    break;
                }
            }
        }
        _ => {}
    }
    (out, exceeded)
}

fn preview_for_entry(entry: &Value) -> Option<BranchPreview> {
    if entry_type(entry) != Some("message") {
        return None;
    }
    let role = entry.pointer("/message/role").and_then(Value::as_str)?;
    if role == "system" {
        return None;
    }
    let (mut text, exceeded) = bounded_message_text(entry, 40);
    if exceeded {
        text.push('…');
    } else if text.is_empty() {
        text = if role == "assistant" {
            "[assistant]".to_string()
        } else {
            "message".to_string()
        };
    }
    Some(BranchPreview {
        role: matches!(role, "user" | "assistant").then(|| role.to_string()),
        text,
    })
}

fn slice_active_branch_refs<'a>(
    entries: &'a [Value],
    leaf_id: Option<&str>,
    tail: usize,
    exclude_leaf: bool,
    through: Option<&str>,
) -> Vec<&'a Value> {
    if tail == 0 && through.is_none() {
        return entries.iter().collect();
    }
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let mut leaf = leaf_id
        .and_then(|id| by_id.get(id).copied())
        .or_else(|| entries.last());
    if exclude_leaf {
        leaf = leaf
            .and_then(entry_parent_id)
            .and_then(|id| by_id.get(id.as_str()).copied());
    }
    let Some(mut current) = leaf else {
        return Vec::new();
    };
    let mut chain = Vec::new();
    let mut visible = 0usize;
    let raw_cap = MIN_RAW_WINDOW_ENTRIES.max(tail.saturating_mul(6));
    // With `through`, the page reaches that entry however far up it is, and
    // the tail counts from there so the hit and its turn arrive with context.
    let mut reached = through.is_none();
    let mut window_start = 0usize;
    loop {
        if through.is_some() && entry_id(current).as_deref() == through {
            reached = true;
            visible = 0;
            window_start = chain.len();
        }
        chain.push(current);
        if counts_toward_tail(current) {
            visible += 1;
        }
        // Never between an empty reply and what it answers: blank_exchanges()
        // reads the two together.
        let splits_exchange = entry_is_empty_reply(current);
        if reached && (visible >= tail || chain.len() - window_start >= raw_cap) && !splits_exchange
        {
            break;
        }
        let Some(parent) = entry_parent_id(current).and_then(|id| by_id.get(id.as_str()).copied())
        else {
            break;
        };
        current = parent;
    }
    chain.reverse();
    chain
}

pub fn slice_active_branch(
    entries: &[Value],
    leaf_id: Option<&str>,
    tail: usize,
    exclude_leaf: bool,
) -> Vec<Value> {
    slice_active_branch_refs(entries, leaf_id, tail, exclude_leaf, None)
        .into_iter()
        .cloned()
        .collect()
}

/// Whether `entry_id` is `from_id` or one of its ancestors on the session's
/// stored tree. A search hit outside this branch returns no context page.
pub fn branch_holds(entries: &[Value], from_id: Option<&str>, entry_id: &str) -> bool {
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let mut current = from_id.map(str::to_owned).or_else(|| {
        entries
            .last()
            .and_then(|entry| entry.get("id"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    while let Some(id) = current {
        if id == entry_id {
            return true;
        }
        current = by_id
            .get(id.as_str())
            .and_then(|entry| entry_parent_id(entry));
    }
    false
}

/// Walk the active branch back to the requested number of turn anchors,
/// returning complete turns (root first). Unlike a message-count tail this
/// never starts a page in the middle of a turn unless a single turn exceeds
/// the raw-entry safety cap.
fn slice_active_branch_turns_refs<'a>(
    entries: &'a [Value],
    leaf_id: Option<&str>,
    turns: usize,
    exclude_leaf: bool,
    through: Option<&str>,
) -> Vec<&'a Value> {
    let turns = turns.clamp(1, MAX_TURNS);
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let mut leaf = leaf_id
        .and_then(|id| by_id.get(id).copied())
        .or_else(|| entries.last());
    if exclude_leaf {
        leaf = leaf
            .and_then(entry_parent_id)
            .and_then(|id| by_id.get(id.as_str()).copied());
    }
    let Some(mut current) = leaf else {
        return Vec::new();
    };
    let mut chain = Vec::new();
    let mut anchors = 0usize;
    let raw_cap = MIN_RAW_WINDOW_ENTRIES
        .max(turns.saturating_mul(200))
        .min(MAX_TAIL.saturating_mul(6));
    let mut reached = through.is_none();
    let mut since_through = 0usize;
    loop {
        if through.is_some() && entry_id(current).as_deref() == through {
            reached = true;
            anchors = 0;
            since_through = 0;
        }
        chain.push(current);
        if reached {
            since_through += 1;
        }
        if is_turn_anchor_entry(current) {
            anchors += 1;
        }
        // Never between an empty reply and what it answers: blank_exchanges()
        // reads the two together.
        let splits_exchange = entry_is_empty_reply(current);
        if reached && (anchors >= turns || since_through >= raw_cap) && !splits_exchange {
            break;
        }
        let Some(parent) = entry_parent_id(current).and_then(|id| by_id.get(id.as_str()).copied())
        else {
            break;
        };
        current = parent;
    }
    chain.reverse();
    chain
}

fn counts_toward_tail(entry: &Value) -> bool {
    if entry_type(entry) == Some("compaction") {
        return true;
    }
    entry_type(entry) == Some("message")
        && matches!(
            entry.pointer("/message/role").and_then(Value::as_str),
            Some("user" | "assistant")
        )
}

/// Entry kinds `entry_to_ui_message` can project into the transcript.
fn is_context_entry(entry: &Value) -> bool {
    matches!(
        entry_type(entry),
        Some("message" | "compaction" | "branch_summary" | "custom_message")
    )
}

#[derive(Clone, Copy)]
enum ContextWindow {
    Messages(usize),
    Turns(usize),
}

fn slice_context_window<'a>(
    entries: &'a [Value],
    leaf: Option<&str>,
    window: ContextWindow,
    exclude_leaf: bool,
    through: Option<&str>,
) -> Vec<&'a Value> {
    match window {
        ContextWindow::Messages(tail) => slice_active_branch_refs(
            entries,
            leaf,
            tail.clamp(1, MAX_TAIL),
            exclude_leaf,
            through,
        ),
        ContextWindow::Turns(turns) => {
            slice_active_branch_turns_refs(entries, leaf, turns, exclude_leaf, through)
        }
    }
}

pub fn build_context(
    session_id: &str,
    entries: &[Value],
    leaf_id: Option<&str>,
    tail: usize,
    before: Option<&str>,
    defer_thinking: bool,
    defer_media: bool,
) -> SessionContext {
    build_context_window(
        session_id,
        entries,
        leaf_id,
        ContextWindow::Messages(tail),
        before,
        None,
        defer_thinking,
        defer_media,
    )
}

/// `build_context` reaching a search hit even when it is far above the loaded
/// page: everything from the page down through `through`, plus the tail.
pub fn build_context_with_through(
    session_id: &str,
    entries: &[Value],
    leaf_id: Option<&str>,
    tail: usize,
    before: Option<&str>,
    through: Option<&str>,
    defer_thinking: bool,
    defer_media: bool,
) -> SessionContext {
    build_context_window(
        session_id,
        entries,
        leaf_id,
        ContextWindow::Messages(tail),
        before,
        through,
        defer_thinking,
        defer_media,
    )
}

/// Like `build_context`, but pages the active branch by complete turns. Used
/// by the outline's earlier-turns control so a click adds whole turns instead
/// of an arbitrary number of messages.
pub fn build_context_turns(
    session_id: &str,
    entries: &[Value],
    leaf_id: Option<&str>,
    turns: usize,
    before: Option<&str>,
    defer_thinking: bool,
    defer_media: bool,
) -> SessionContext {
    build_context_window(
        session_id,
        entries,
        leaf_id,
        ContextWindow::Turns(turns),
        before,
        None,
        defer_thinking,
        defer_media,
    )
}

pub fn build_context_turns_with_through(
    session_id: &str,
    entries: &[Value],
    leaf_id: Option<&str>,
    turns: usize,
    before: Option<&str>,
    through: Option<&str>,
    defer_thinking: bool,
    defer_media: bool,
) -> SessionContext {
    build_context_window(
        session_id,
        entries,
        leaf_id,
        ContextWindow::Turns(turns),
        before,
        through,
        defer_thinking,
        defer_media,
    )
}

fn build_context_window(
    session_id: &str,
    entries: &[Value],
    leaf_id: Option<&str>,
    window: ContextWindow,
    before: Option<&str>,
    through: Option<&str>,
    defer_thinking: bool,
    defer_media: bool,
) -> SessionContext {
    let (leaf, exclude) = match before {
        Some(before) => (Some(before.to_string()), true),
        None => (
            leaf_id
                .map(str::to_owned)
                .or_else(|| entries.last().and_then(entry_id)),
            false,
        ),
    };
    let mut branch_leaf = leaf;
    let mut sliced =
        slice_context_window(entries, branch_leaf.as_deref(), window, exclude, through);
    // Older sub-agent files appended their status/result custom entries with a
    // null parentId. That made the last entry look like its own one-node branch:
    // the trace (raw entries) still showed the run while `/context` projected no
    // messages at all. When the chosen leaf contributes no transcript entries,
    // read back from the newest message-bearing entry on the file instead.
    if before.is_none() && !sliced.iter().any(|entry| is_context_entry(entry)) {
        let fallback = entries
            .iter()
            .rev()
            .find(|entry| is_context_entry(entry))
            .and_then(entry_id);
        if let Some(fallback) = fallback {
            branch_leaf = Some(fallback.clone());
            sliced = slice_context_window(entries, Some(&fallback), window, false, through);
        }
    }
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let has_more = sliced.first().copied().and_then(entry_parent_id).is_some();
    let turns_before = if has_more {
        sliced
            .first()
            .copied()
            .and_then(entry_parent_id)
            .map(|parent| count_turns_before(&by_id, &parent))
            .unwrap_or(0)
    } else {
        0
    };
    let mut converted: Vec<(Value, Option<String>, &Value)> = Vec::new();
    for entry in sliced.iter().copied() {
        if let Some(message) = entry_to_ui_message(entry, session_id, defer_thinking, defer_media) {
            converted.push((message, entry_id(entry), entry));
        }
    }
    let mut blank = vec![false; converted.len()];
    for index in 1..converted.len() {
        if is_empty_reply(&converted[index].0) && is_blank_user_message(&converted[index - 1].0) {
            blank[index - 1] = true;
            blank[index] = true;
        }
    }
    let mut messages = Vec::new();
    let mut entry_ids = Vec::new();
    let mut leading_message_entry = None;
    for ((message, id, entry), blank) in converted.into_iter().zip(blank) {
        if blank {
            continue;
        }
        if leading_message_entry.is_none() {
            leading_message_entry = Some(entry);
        }
        messages.push(message);
        if let Some(id) = id {
            entry_ids.push(id);
        }
    }
    let leading_turn_anchor_entry_id =
        leading_message_entry.and_then(|entry| turn_anchor_entry_id(&by_id, entry));
    let (thinking_level, model) = session_settings(entries, branch_leaf.as_deref());
    SessionContext {
        messages,
        entry_ids,
        oldest_entry_id: sliced.first().copied().and_then(entry_id),
        leading_turn_anchor_entry_id,
        has_more,
        turns_before,
        thinking_level,
        model,
    }
}

/// pi's entry labels (`pi.setLabel()`, Shift+L in `/tree`): the label by the
/// id of the entry it marks. A label entry sets its target, an empty one clears
/// it, and the newest entry in file order wins; labels on any branch count, as
/// pi's own SessionManager indexes the whole file.
pub fn entry_labels(entries: &[Value]) -> BTreeMap<String, String> {
    let mut labels = BTreeMap::new();
    for entry in entries {
        if entry_type(entry) != Some("label") {
            continue;
        }
        let Some(target) = entry.get("targetId").and_then(Value::as_str) else {
            continue;
        };
        match entry.get("label").and_then(Value::as_str) {
            Some(label) if !label.is_empty() => {
                labels.insert(target.to_string(), label.to_string());
            }
            _ => {
                labels.remove(target);
            }
        }
    }
    labels
}

fn entry_to_ui_message(
    entry: &Value,
    session_id: &str,
    defer_thinking: bool,
    defer_media: bool,
) -> Option<Value> {
    match entry_type(entry)? {
        "message" => {
            let message = entry.get("message")?.clone();
            if message.get("role").and_then(Value::as_str) == Some("system") {
                return None;
            }
            let mut message = normalize_message(message);
            crate::tool_result_display::strip_repeated_tool_details(&mut message);
            if defer_media {
                message = defer_images(message, session_id, entry_id(entry).as_deref());
            }
            if defer_thinking {
                if let Some(content) = message.get_mut("content").and_then(Value::as_array_mut) {
                    for block in content {
                        if block.get("type").and_then(Value::as_str) == Some("thinking") {
                            let thinking = block
                                .get("thinking")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim_start()
                                .chars()
                                .take(240)
                                .collect::<String>();
                            block["thinking"] = Value::String(thinking.trim_end().to_string());
                            // An empty thinking block is hidden by the chat, not
                            // made loadable: deferring it would show a button.
                            if thinking.trim().is_empty() {
                                block["deferred"] = Value::Bool(false);
                            } else {
                                block["deferred"] = Value::Bool(true);
                            }
                        }
                    }
                }
            }
            Some(message)
        }
        "compaction" => Some(json!({
            "role": "custom",
            "customType": "compaction",
            "content": entry.get("summary").cloned().unwrap_or(Value::String(String::new())),
            "display": true,
            "details": {
                "tokensBefore": entry.get("tokensBefore").cloned().unwrap_or(Value::Null),
                "firstKeptEntryId": entry.get("firstKeptEntryId").cloned().unwrap_or(Value::Null),
            },
            "timestamp": parse_timestamp(entry),
        })),
        "branch_summary" => {
            let summary = entry.get("summary").and_then(Value::as_str)?;
            if summary.is_empty() {
                return None;
            }
            Some(json!({
                "role": "user",
                "content": format!("*The conversation briefly explored another branch and returned with this summary:*\n\n{summary}"),
                "timestamp": parse_timestamp(entry),
            }))
        }
        "custom_message" => Some(json!({
            "role": "custom",
            "customType": entry.get("customType").cloned().unwrap_or(Value::Null),
            "content": entry.get("content").cloned().unwrap_or(Value::Null),
            "display": entry.get("display").cloned().unwrap_or(Value::Bool(true)),
            "details": entry.get("details").cloned().unwrap_or(Value::Null),
            "timestamp": parse_timestamp(entry),
        })),
        _ => None,
    }
}

fn normalize_message(mut message: Value) -> Value {
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return message;
    }
    if let Some(content) = message.get("content") {
        if let Some(text) = content.as_str() {
            message["content"] = json!([{ "type": "text", "text": text }]);
        }
    }
    if let Some(content) = message.get_mut("content").and_then(Value::as_array_mut) {
        for block in content {
            if block.get("type").and_then(Value::as_str) == Some("toolCall") {
                let id = block
                    .get("toolCallId")
                    .or_else(|| block.get("id"))
                    .cloned()
                    .unwrap_or(Value::String(String::new()));
                let name = block
                    .get("toolName")
                    .or_else(|| block.get("name"))
                    .cloned()
                    .unwrap_or(Value::String(String::new()));
                let input = block
                    .get("input")
                    .or_else(|| block.get("arguments"))
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                block["toolCallId"] = id;
                block["toolName"] = name;
                block["input"] = input;
            }
        }
    }
    message
}

/// Defer base64 images in history reads to authenticated, immutable routes:
/// user uploads to `/user-image`, tool results to `/tool-result-image`. The
/// browser loads only images near the viewport instead of every transcript read
/// carrying megabytes of base64; edit restores the originals before reusing a
/// message, and `userMessageKey()` matches by type + decoded size.
fn defer_images(mut message: Value, session_id: &str, entry_id: Option<&str>) -> Value {
    let role = message
        .get("role")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if role != "user" && role != "toolResult" {
        return message;
    }
    let Some(entry_id) = entry_id else {
        return message;
    };
    let route = if role == "user" {
        "user-image"
    } else {
        "tool-result-image"
    };
    let Some(content) = message.get_mut("content").and_then(Value::as_array_mut) else {
        return message;
    };
    for (index, block) in content.iter_mut().enumerate() {
        if block.get("type").and_then(Value::as_str) != Some("image") {
            continue;
        }
        let url = format!(
            "/api/sessions/{}/entries/{}/{}?blockIndex={index}",
            urlencoding(session_id),
            urlencoding(entry_id),
            route
        );
        if let Some(source) = block.get_mut("source") {
            let media_type = source
                .get("media_type")
                .or_else(|| source.get("mimeType"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let is_base64 = source.get("type").and_then(Value::as_str) == Some("base64");
            let Some(data) = source.get("data").and_then(Value::as_str) else {
                continue;
            };
            if is_base64 && is_deferable_image_mime(&media_type) {
                let upload_bytes = base64_decoded_byte_len(data);
                *source = json!({
                    "type": "url",
                    "media_type": media_type,
                    "url": url,
                    "uploadBytes": upload_bytes,
                });
            }
        } else if let Some(data) = block.get("data").and_then(Value::as_str) {
            // Older flat pi-ai entries carry `data`/`mimeType` directly.
            let media_type = block
                .get("mimeType")
                .or_else(|| block.get("media_type"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if is_deferable_image_mime(&media_type) {
                let upload_bytes = base64_decoded_byte_len(data);
                *block = json!({
                    "type": "image",
                    "source": {
                        "type": "url",
                        "media_type": media_type,
                        "url": url,
                        "uploadBytes": upload_bytes,
                    }
                });
            }
        }
    }
    message
}

fn is_deferable_image_mime(media_type: &str) -> bool {
    matches!(
        media_type,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

fn base64_decoded_byte_len(data: &str) -> usize {
    let len = data.len();
    let padding = if data.ends_with("==") {
        2
    } else if data.ends_with('=') {
        1
    } else {
        0
    };
    (len / 4 * 3).saturating_sub(padding)
}

fn urlencoding(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn is_turn_anchor_entry(entry: &Value) -> bool {
    // The anchors the chat groups turns by (pi-web's isMessageGroupAnchor):
    // a user message, a compaction, a displayed subagent notification, or a
    // branch summary. An assistant reply belongs to the same turn.
    match entry_type(entry) {
        Some("message") => entry.pointer("/message/role").and_then(Value::as_str) == Some("user"),
        Some("compaction") => true,
        Some("branch_summary") => entry
            .get("summary")
            .and_then(Value::as_str)
            .is_some_and(|summary| !summary.is_empty()),
        Some("custom_message") => {
            let display = entry.get("display").and_then(Value::as_bool) != Some(false);
            let custom_type = entry.get("customType").and_then(Value::as_str);
            display
                && (custom_type == Some("compaction") || is_subagent_notification_type(custom_type))
        }
        _ => false,
    }
}

fn count_turns_before(by_id: &HashMap<&str, &Value>, oldest_parent: &str) -> usize {
    // Collect the branch path root-first, keeping only entries that project to
    // a transcript row; blank probe exchanges are left out before counting.
    let mut path: Vec<&Value> = Vec::new();
    let mut current = by_id.get(oldest_parent).copied();
    while let Some(entry) = current {
        let role = entry.pointer("/message/role").and_then(Value::as_str);
        let projects = match entry_type(entry) {
            Some("message") => role != Some("system"),
            Some("compaction" | "custom_message") => true,
            Some("branch_summary") => entry
                .get("summary")
                .and_then(Value::as_str)
                .is_some_and(|summary| !summary.is_empty()),
            _ => false,
        };
        if projects {
            path.push(entry);
        }
        current = entry_parent_id(entry).and_then(|id| by_id.get(id.as_str()).copied());
    }
    path.reverse();
    let mut blank = vec![false; path.len()];
    for index in 1..path.len() {
        if entry_is_empty_reply(path[index]) && entry_is_blank_user(path[index - 1]) {
            blank[index - 1] = true;
            blank[index] = true;
        }
    }
    path.iter()
        .zip(blank)
        .filter(|(entry, blank)| !*blank && is_turn_anchor_entry(entry))
        .count()
}

/// The anchor entry of the turn `start` belongs to: itself when it is an anchor,
/// otherwise the nearest anchor on its parent chain.
fn turn_anchor_entry_id(by_id: &HashMap<&str, &Value>, start: &Value) -> Option<String> {
    let mut current = Some(start);
    while let Some(entry) = current {
        if is_turn_anchor_entry(entry) {
            return entry_id(entry);
        }
        current = entry_parent_id(entry).and_then(|id| by_id.get(id.as_str()).copied());
    }
    None
}

pub fn session_settings(
    entries: &[Value],
    leaf_id: Option<&str>,
) -> (String, Option<ContextModel>) {
    let by_id: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entry))
        })
        .collect();
    let mut current = leaf_id
        .and_then(|id| by_id.get(id).copied())
        .or_else(|| entries.last());
    let mut thinking = None;
    let mut response_model = None;
    let mut model_change = None;
    let mut saw_model_change = false;
    while let Some(entry) = current {
        if thinking.is_none() && entry_type(entry) == Some("thinking_level_change") {
            thinking = entry
                .get("thinkingLevel")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
        if response_model.is_none() && entry_type(entry) == Some("message") {
            if entry.pointer("/message/role").and_then(Value::as_str) == Some("assistant") {
                let provider = entry.pointer("/message/provider").and_then(Value::as_str);
                let model = entry.pointer("/message/model").and_then(Value::as_str);
                if let (Some(provider), Some(model)) = (provider, model) {
                    response_model = Some(ContextModel {
                        provider: provider.to_string(),
                        model_id: model.to_string(),
                    });
                }
            }
        }
        if !saw_model_change && entry_type(entry) == Some("model_change") {
            saw_model_change = true;
            model_change = entry
                .get("provider")
                .and_then(Value::as_str)
                .zip(entry.get("modelId").and_then(Value::as_str))
                .map(|(provider, model_id)| ContextModel {
                    provider: provider.to_string(),
                    model_id: model_id.to_string(),
                });
        }
        if thinking.is_some() && (saw_model_change || response_model.is_some()) {
            break;
        }
        current = entry_parent_id(entry).and_then(|id| by_id.get(id.as_str()).copied());
    }
    let model = model_change.or(response_model);
    (thinking.unwrap_or_else(|| "off".to_string()), model)
}

pub fn compute_stats(entries: &[Value]) -> SessionStats {
    let mut stats = SessionStats::default();
    for entry in entries {
        accumulate_stats(&mut stats, entry);
    }
    finalize_stats(&mut stats);
    stats
}

/// Add one entry's contribution to an in-progress summary. The caller finalizes
/// tokens.total once after all entries.
pub(crate) fn accumulate_stats(stats: &mut SessionStats, entry: &Value) {
    match entry_type(entry) {
        Some("compaction" | "branch_summary" | "usage") => {
            add_usage(stats, entry.get("usage"));
        }
        Some("message") => {
            stats.total_messages += 1;
            match entry.pointer("/message/role").and_then(Value::as_str) {
                Some("user") => stats.user_messages += 1,
                Some("toolResult") => {
                    stats.tool_results += 1;
                    add_usage(stats, entry.pointer("/message/usage"));
                }
                Some("assistant") => {
                    stats.assistant_messages += 1;
                    if let Some(content) =
                        entry.pointer("/message/content").and_then(Value::as_array)
                    {
                        stats.tool_calls += content
                            .iter()
                            .filter(|block| {
                                block.get("type").and_then(Value::as_str) == Some("toolCall")
                            })
                            .count();
                    }
                    add_usage(stats, entry.pointer("/message/usage"));
                }
                _ => {}
            }
        }
        _ => {}
    }
}

pub(crate) fn finalize_stats(stats: &mut SessionStats) {
    stats.tokens.total = stats.tokens.input
        + stats.tokens.output
        + stats.tokens.cache_read
        + stats.tokens.cache_write;
}

fn add_usage(stats: &mut SessionStats, usage: Option<&Value>) {
    let Some(usage) = usage else { return };
    stats.tokens.input += usage.get("input").and_then(Value::as_f64).unwrap_or(0.0);
    stats.tokens.output += usage.get("output").and_then(Value::as_f64).unwrap_or(0.0);
    stats.tokens.cache_read += usage
        .get("cacheRead")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    stats.tokens.cache_write += usage
        .get("cacheWrite")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    stats.cost += usage
        .pointer("/cost/total")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionActivity {
    pub active_spans: Vec<[i64; 2]>,
    pub active_ms: i64,
}

/// Merge overlapping or adjacent active spans, keeping the result sorted.
pub fn merge_active_spans(mut spans: Vec<[i64; 2]>) -> Vec<[i64; 2]> {
    spans.retain(|span| span[1] > span[0]);
    spans.sort_unstable_by_key(|span| (span[0], span[1]));
    let mut merged: Vec<[i64; 2]> = Vec::new();
    for span in spans {
        if let Some(last) = merged.last_mut()
            && span[0] <= last[1]
        {
            if span[1] > last[1] {
                last[1] = span[1];
            }
        } else {
            merged.push(span);
        }
    }
    merged
}

pub(crate) fn entry_timestamp_ms(entry: &Value) -> Option<i64> {
    entry
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.timestamp_millis())
}

pub(crate) fn entry_duration_ms(entry: &Value) -> Option<i64> {
    let duration = entry
        .pointer("/message/durationMs")
        .or_else(|| entry.get("durationMs"))
        .and_then(Value::as_f64)
        .filter(|duration| duration.is_finite() && *duration > 0.0)?;
    let ms = duration.round();
    (ms.is_finite() && ms > 0.0).then_some(ms as i64)
}

/// Estimate the session's active wall-clock time from its append-only log.
///
/// Assistant and tool-result entries record how long the request/tool actually
/// ran (`durationMs`), so their active intervals are exact and can be merged
/// across agents: a parent's `Agent` tool call overlaps the child's own
/// intervals and only counts once in a family union. Older logs without
/// `durationMs` fall back to timestamp gaps bounded by user/bash/background
/// notification entries so idle time is not counted as active.
pub fn session_active_spans(entries: &[Value]) -> SessionActivity {
    let mut spans: Vec<[i64; 2]> = Vec::new();
    let mut previous: Option<i64> = None;
    for entry in entries {
        let kind = entry_type(entry).unwrap_or("");
        if !matches!(
            kind,
            "message" | "compaction" | "branch_summary" | "custom_message"
        ) {
            continue;
        }
        let Some(timestamp) = entry_timestamp_ms(entry) else {
            continue;
        };
        let role = entry.pointer("/message/role").and_then(Value::as_str);
        if matches!(role, Some("user" | "bashExecution")) || kind == "custom_message" {
            // Human input and background reports begin a new activity boundary:
            // the gap before them is idle (or already covered by duration spans).
            previous = Some(timestamp);
            continue;
        }
        if let Some(duration) = entry_duration_ms(entry) {
            let start = timestamp.saturating_sub(duration);
            if timestamp > start {
                spans.push([start, timestamp]);
            }
            previous = Some(timestamp);
            continue;
        }
        if let Some(previous) = previous
            && timestamp > previous
        {
            spans.push([previous, timestamp]);
        }
        previous = Some(timestamp);
    }
    let active_spans = merge_active_spans(spans);
    let active_ms = active_spans
        .iter()
        .map(|span| span[1].saturating_sub(span[0]))
        .sum();
    SessionActivity {
        active_spans,
        active_ms,
    }
}

pub fn total_active_ms(entries: &[Value]) -> i64 {
    session_active_spans(entries).active_ms
}

pub fn parse_timestamp(entry: &Value) -> Option<i64> {
    entry
        .pointer("/message/timestamp")
        .and_then(Value::as_i64)
        .or_else(|| {
            entry
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
                .map(|t| t.timestamp_millis())
        })
}

pub fn format_time(time: SystemTime) -> String {
    let datetime: DateTime<Utc> = time.into();
    datetime.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn short_id() -> String {
    uuid::Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(8)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_one_entry_without_parsing_the_whole_file() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo"
        });
        let big = "x".repeat(200_000);
        let lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"user","content":"hi"}})
                .to_string(),
            // A line that only mentions another entry's id must not match it.
            json!({"type":"message","id":"e2","message":{"role":"user","content":"e3"}})
                .to_string(),
            json!({"type":"message","id":"e3","message":{"role":"assistant","content":big}})
                .to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();

        let entry = read_entry(&path, "e3").unwrap().expect("entry");
        assert_eq!(entry_id(&entry).as_deref(), Some("e3"));
        assert!(read_entry(&path, "nope").unwrap().is_none());
        // The session header is not an entry.
        assert!(read_entry(&path, "s1").unwrap().is_none());
    }

    #[test]
    fn subagent_locks_report_live_children_and_their_parents() {
        let temp = tempfile::tempdir().unwrap();
        let config = Config {
            agent_dir: temp.path().to_path_buf(),
            sessions_dir: temp.path().join("sessions"),
            data_dir: temp.path().join("data"),
            ui_dir: None,
        };
        assert!(subagent_locks(&config).is_empty());
        assert!(!has_subagent_lock(&config, "child"));
        let dir = config.subagent_locks_dir();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("child.json"),
            json!({"pid": std::process::id(), "startedAt": 1, "parentSessionId": "parent"})
                .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("stale.json"),
            json!({"pid": u32::MAX, "startedAt": 1, "parentSessionId": "parent"}).to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("note.txt"), "ignored").unwrap();

        assert!(has_subagent_lock(&config, "child"));
        assert!(!has_subagent_lock(&config, "stale"));
        assert_eq!(
            subagent_locks(&config),
            vec![SubagentLock {
                id: "child".to_string(),
                parent_session_id: Some("parent".to_string()),
            }]
        );
    }

    #[test]
    fn custom_entries_are_read_without_parsing_the_transcript() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo"
        });
        let big = "x".repeat(200_000);
        let lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"assistant","content":big}})
                .to_string(),
            // A transcript line that merely quotes the type is not an entry of
            // it: the filter reads the parsed type, not the text.
            json!({"type":"message","id":"e2","message":{"role":"toolResult","content":"pi-star:checkpoints"}})
                .to_string(),
            json!({"type":"custom","customType":"pi-star:checkpoints","data":{"oid":"a"}}).to_string(),
            json!({"type":"custom","customType":"other","data":{"oid":"x"}}).to_string(),
            json!({"type":"custom","customType":"pi-star:checkpoints","data":{"oid":"b"}}).to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();

        let entries = custom_entries(&path, "pi-star:checkpoints").unwrap();
        let oids: Vec<&str> = entries
            .iter()
            .filter_map(|entry| entry.get("data")?.get("oid")?.as_str())
            .collect();
        assert_eq!(oids, vec!["a", "b"]);
    }

    #[test]
    fn a_corrupt_line_is_skipped_rather_than_failing_the_read() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let text = [
            json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/repo"}).to_string(),
            "{\"type\":\"custom\",\"customType\":\"keep\",".to_string(),
            json!({"type":"custom","customType":"keep","data":{"oid":"a"}}).to_string(),
        ];
        std::fs::write(&path, text.join("\n") + "\n").unwrap();
        assert_eq!(custom_entries(&path, "keep").unwrap().len(), 1);
    }

    #[test]
    fn streaming_info_matches_full_read() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let parent = temp.path().join("parent_1234.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo",
            "parentSession": parent,
        });
        let lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"user","content":"hello"}})
                .to_string(),
            json!({"type":"message","id":"e2","message":{"role":"assistant","content":"hi"}})
                .to_string(),
            json!({"type":"session_info","id":"e3","name":"Named"}).to_string(),
            json!({
                "type":"custom",
                "id":"e4",
                "customType":"pi-star:subagent",
                "data":{"parentSessionId":"p1","profile":"explore","description":"look"},
            })
            .to_string(),
            json!({
                "type":"custom",
                "id":"e5",
                "customType":"pi-star:subagent-status",
                "data":{"status":"completed"},
            })
            .to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();

        let streamed =
            serde_json::to_value(read_session_info(&path).expect("streamed info")).unwrap();
        let full = serde_json::to_value(read_session(&path).unwrap().info()).unwrap();
        assert_eq!(streamed, full);
    }

    #[test]
    fn tail_entries_reads_the_newest_records_without_the_whole_file() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let header = json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/repo"});
        let big = "x".repeat(200_000);
        let lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"user","content":big}}).to_string(),
            json!({"type":"message","id":"e2","message":{"role":"user","content":"latest"}})
                .to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();
        let entries = tail_entries(&path, 1).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entry_id(&entries[0]).as_deref(), Some("e2"));
        assert_eq!(message_text(&entries[0]), "latest");
        // A partial trailing line is left for the next call rather than parsed.
        std::fs::write(&path, lines.join("\n") + "\n" + "{\"type\":\"message\"").unwrap();
        let entries = tail_entries(&path, 2).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entry_id(&entries[1]).as_deref(), Some("e2"));
    }

    #[test]
    fn a_transcript_without_a_user_entry_is_pending_not_settled() {
        let temp = tempfile::tempdir().unwrap();
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo",
        });
        // Brand new file: system entry only, no user entry yet.
        let empty_path = temp.path().join("empty.jsonl");
        let empty_lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"system","content":""}})
                .to_string(),
        ];
        std::fs::write(&empty_path, empty_lines.join("\n") + "\n").unwrap();
        let streamed = read_session_info(&empty_path).expect("streamed info");
        assert_eq!(streamed.first_message, "(no messages)");
        assert_eq!(streamed.details_pending, Some(true));
        let full = read_session(&empty_path).unwrap().info();
        assert_eq!(full.details_pending, Some(true));

        // A user entry with no text (e.g. image only) is settled.
        let image_path = temp.path().join("image.jsonl");
        let image_lines = vec![
            header.to_string(),
            json!({"type":"message","id":"e1","message":{"role":"user","content":[{"type":"image","data":"x"}]}}).to_string(),
        ];
        std::fs::write(&image_path, image_lines.join("\n") + "\n").unwrap();
        let streamed = read_session_info(&image_path).expect("streamed info");
        assert_eq!(streamed.first_message, "(no messages)");
        assert_eq!(streamed.details_pending, None);
        assert_eq!(
            read_session(&image_path).unwrap().info().details_pending,
            None
        );
    }

    #[test]
    fn a_session_pi_web_wrote_keeps_its_subagent_relation() {
        // Files written before the rename declare `pi-web:*`; the list must still
        // fold the child into its parent's family instead of showing a root row.
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo",
        });
        let lines = vec![
            header.to_string(),
            json!({
                "type":"custom",
                "id":"e1",
                "customType":"pi-web:subagent",
                "data":{"parentSessionId":"p1","profile":"explore","description":"look"},
            })
            .to_string(),
            json!({
                "type":"custom",
                "id":"e2",
                "customType":"pi-web:subagent-status",
                "data":{"status":"running"},
            })
            .to_string(),
            json!({
                "type":"custom",
                "id":"e3",
                "customType":"pi-web:subagent-result",
                "data":{"status":"completed","result":"done"},
            })
            .to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();

        let info = read_session(&path).unwrap().info();
        let Some(SessionRelation::Subagent {
            parent_session_id,
            profile,
            description,
            status,
        }) = info.relation.as_ref()
        else {
            panic!("expected a subagent relation, got {:?}", info.relation);
        };
        assert_eq!(parent_session_id, "p1");
        assert_eq!(profile, "explore");
        assert_eq!(description, "look");
        // pi-web wrote the in-flight status and put the outcome in the result.
        assert_eq!(status, "completed");
        // The wire shape the sidebar's family tree reads (lib/session-family.ts).
        let wire = serde_json::to_value(&info).unwrap();
        assert_eq!(wire["relation"]["kind"], "subagent");
        assert_eq!(wire["relation"]["parentSessionId"], "p1");

        // The streaming summary read must agree with the full read.
        let streamed =
            serde_json::to_value(read_session_info(&path).expect("streamed info")).unwrap();
        assert_eq!(streamed, serde_json::to_value(info).unwrap());
    }

    #[test]
    fn repairs_tool_calls_left_without_a_result_by_a_dead_rpc_run() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("broken.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo",
        });
        let lines = vec![
            header.to_string(),
            json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"run"}})
                .to_string(),
            json!({
                "type":"message",
                "id":"a1",
                "parentId":"u1",
                "message":{
                    "role":"assistant",
                    "content":[
                        {"type":"toolCall","id":"call-1","name":"read","arguments":{"path":"a"}},
                        {"type":"toolCall","id":"call-2","name":"bash","arguments":{"command":"sleep 9"}},
                    ],
                    "stopReason":"toolUse",
                },
            })
            .to_string(),
            json!({
                "type":"message",
                "id":"t1",
                "parentId":"a1",
                "message":{"role":"toolResult","toolCallId":"call-1","toolName":"read","content":[{"type":"text","text":"ok"}],"isError":false},
            })
            .to_string(),
        ];
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();

        let repaired = read_session_repairing_interruptions(&path).unwrap();
        assert_eq!(repaired.entries.len(), 4);
        let appended = &repaired.entries[3];
        assert_eq!(appended["parentId"], "t1");
        assert_eq!(appended["message"]["role"], "toolResult");
        assert_eq!(appended["message"]["toolCallId"], "call-2");
        assert_eq!(appended["message"]["toolName"], "bash");
        assert_eq!(appended["message"]["isError"], true);
        assert_eq!(appended["message"]["piStarInterrupted"], true);
        assert_eq!(
            appended["message"]["content"][0]["text"],
            INTERRUPTED_TOOL_RESULT_TEXT
        );
        assert!(unresolved_tool_calls(&repaired.entries).is_empty());
        // The resolved call is not given a second result.
        assert_eq!(
            repaired
                .entries
                .iter()
                .filter(
                    |entry| entry.pointer("/message/toolCallId").and_then(Value::as_str)
                        == Some("call-1")
                )
                .count(),
            1
        );

        // The file is durable, and a second read is a no-op.
        let reread = read_session_repairing_interruptions(&path).unwrap();
        assert_eq!(reread.entries.len(), 4);
        assert!(unresolved_tool_calls(&reread.entries).is_empty());
    }

    #[test]
    fn a_resolved_tool_call_needs_no_repair() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("complete.jsonl");
        let entries = vec![
            json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"run"}}),
            json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[
                {"type":"toolCall","id":"call-1","name":"bash","arguments":{}}
            ]}}),
            json!({"type":"message","id":"t1","parentId":"a1","message":{"role":"toolResult","toolCallId":"call-1","toolName":"bash","content":[],"isError":false}}),
        ];
        let header = json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/repo"});
        let body = std::iter::once(header.to_string())
            .chain(entries.iter().map(Value::to_string))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&path, body + "\n").unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        let session = read_session_repairing_interruptions(&path).unwrap();
        assert_eq!(session.entries.len(), 3);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
    }

    #[test]
    fn dangling_calls_on_an_inactive_branch_are_not_repaired() {
        let entries = vec![
            json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"run"}}),
            json!({"type":"message","id":"broken","parentId":"u1","message":{"role":"assistant","content":[
                {"type":"toolCall","id":"call-old","name":"bash","arguments":{}}
            ]}}),
            json!({"type":"message","id":"a2","parentId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}),
        ];
        assert!(unresolved_tool_calls(&entries).is_empty());
    }

    #[test]
    fn a_dangling_batch_before_a_later_turn_is_not_appended_at_the_leaf() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("history.jsonl");
        let header = json!({
            "type": "session",
            "id": "s1",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": "/tmp/repo",
        });
        let entries = vec![
            json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"run"}}),
            json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[
                {"type":"toolCall","id":"call-old","name":"bash","arguments":{}}
            ]}}),
            json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":"what happened?"}}),
            json!({"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"retrying"}]}}),
        ];
        let body = std::iter::once(header.to_string())
            .chain(entries.iter().map(Value::to_string))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&path, body + "\n").unwrap();
        assert!(
            unresolved_tool_calls(&entries).is_empty(),
            "the old call is before a later turn and cannot be appended at the leaf"
        );
        let before = std::fs::read_to_string(&path).unwrap();
        let session = read_session_repairing_interruptions(&path).unwrap();
        assert_eq!(session.entries.len(), 4);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
    }

    #[test]
    fn tree_entries_keep_navigation_fields_without_message_bodies() {
        let entries = vec![
            json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":"build a very long prompt ".repeat(100)}}),
            json!({"type":"message","id":"a1","parentId":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"text","text":"answer body"}]}}),
            json!({"type":"session_info","id":"s1","parentId":"u1","timestamp":"2026-01-01T00:00:02.000Z","name":"named"}),
        ];
        let tree = build_tree(&entries);
        let root = &tree[0];
        assert_eq!(root.entry["id"], "u1");
        assert_eq!(root.entry["type"], "message");
        assert_eq!(root.entry["message"]["role"], "user");
        assert!(root.entry.get("content").is_none());
        assert!(root.entry.pointer("/message/content").is_none());
        assert_eq!(
            root.branch_preview.as_ref().unwrap().role.as_deref(),
            Some("user")
        );
        assert!(root.branch_preview.as_ref().unwrap().text.ends_with('…'));
        assert_eq!(
            root.branch_preview.as_ref().unwrap().text.chars().count(),
            41
        );
        let leaf = root
            .children
            .iter()
            .find(|node| node.entry["id"] == "a1")
            .expect("assistant leaf");
        assert_eq!(leaf.entry["type"], "message");
        assert_eq!(leaf.entry["message"]["role"], "assistant");
        assert!(leaf.entry.pointer("/message/content").is_none());
    }

    #[test]
    fn bounded_preview_trims_trailing_whitespace_before_truncating() {
        let entry = json!({"type":"message","message":{"role":"user","content":format!("{}  ", "a".repeat(39))}});
        let (text, exceeded) = bounded_message_text(&entry, 40);
        assert!(!exceeded);
        assert_eq!(text, "a".repeat(39));
        let entry = json!({"type":"message","message":{"role":"user","content":format!("{}   b", "a".repeat(40))}});
        let (text, exceeded) = bounded_message_text(&entry, 40);
        assert!(exceeded);
        assert_eq!(text, "a".repeat(40));
    }

    #[test]
    fn parallel_session_parse_preserves_order_and_skips_bad_lines() {
        let mut data = String::new();
        data.push_str("{\"type\":\"session\",\"id\":\"s\"}\n");
        for index in 0..5000 {
            data.push_str(&format!(
                "{{\"type\":\"message\",\"id\":\"e{index}\",\"parentId\":\"p\",\"message\":{{\"role\":\"user\",\"content\":\"{}\"}}}}\n",
                "x".repeat(400)
            ));
            if index == 1234 {
                data.push_str("{\"type\":\"custom\",\"broken\":\n");
            }
        }
        let entries = parse_session_entries_parallel(data.as_bytes(), Path::new("s.jsonl"));
        let ids: Vec<&str> = entries
            .iter()
            .filter_map(|entry| entry.get("id").and_then(Value::as_str))
            .collect();
        assert_eq!(ids.len(), 5000);
        assert_eq!(ids[0], "e0");
        assert_eq!(ids[1234], "e1234");
        assert_eq!(ids[4999], "e4999");
    }

    #[test]
    fn session_settings_prefers_the_newest_model_switch_and_ignores_other_branches() {
        let entries = vec![
            json!({"type":"model_change","id":"m1","parentId":null,"provider":"a","modelId":"one"}),
            json!({"type":"message","id":"u1","parentId":"m1","message":{"role":"user","content":"hi"}}),
            json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","provider":"a","model":"one","content":[]}}),
            json!({"type":"message","id":"other","parentId":"u1","message":{"role":"assistant","provider":"b","model":"other","content":[]}}),
            json!({"type":"thinking_level_change","id":"t1","parentId":"a1","thinkingLevel":"high"}),
            json!({"type":"model_change","id":"m2","parentId":"t1","provider":"b","modelId":"two"}),
        ];
        let (thinking, model) = session_settings(&entries, Some("m2"));
        assert_eq!(thinking, "high");
        assert_eq!(model.unwrap().model_id, "two");
    }

    #[test]
    fn encodes_cwd_like_pi() {
        assert_eq!(encode_for_test("/home/me/repo"), "--home-me-repo--");
    }

    fn encode_for_test(cwd: &str) -> String {
        crate::config::encode_cwd(Path::new(cwd))
    }

    #[test]
    fn builds_a_long_linear_tree_without_fake_roots() {
        let entries: Vec<Value> = (0..600)
            .map(|index| {
                let id = format!("e{index}");
                let parent = if index == 0 {
                    Value::Null
                } else {
                    Value::String(format!("e{}", index - 1))
                };
                let role = if index % 2 == 0 { "user" } else { "assistant" };
                json!({
                    "type": "message",
                    "id": id,
                    "parentId": parent,
                    "message": { "role": role, "content": "x" }
                })
            })
            .collect();
        let tree = build_tree(&entries);
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].entry["id"], "e0");
        // The linear tail is compressed into one node, not repeated as roots.
        let mut nodes = 1;
        let mut current = &tree[0];
        while let Some(child) = current.children.first() {
            nodes += 1;
            current = child;
        }
        assert!(nodes <= 2, "expected a compressed chain, got {nodes} nodes");
    }

    #[test]
    fn turns_before_counts_user_turns_and_compactions_only() {
        let mut entries = Vec::new();
        for turn in 0..10 {
            let user = format!("u{turn}");
            let assistant = format!("a{turn}");
            entries.push(json!({
                "type": "message", "id": user,
                "parentId": if turn == 0 { Value::Null } else { Value::String(format!("a{}", turn - 1)) },
                "message": { "role": "user", "content": "x" }
            }));
            entries.push(json!({
                "type": "message", "id": assistant, "parentId": user,
                "message": { "role": "assistant", "content": "x" }
            }));
        }
        let context = build_context("s", &entries, Some("a9"), 2, None, false, false);
        assert_eq!(context.entry_ids, vec!["u9", "a9"]);
        assert_eq!(context.leading_turn_anchor_entry_id.as_deref(), Some("u9"));
        assert_eq!(context.turns_before, 9);
    }

    #[test]
    fn turn_pages_end_on_turn_boundaries_and_complete_a_mid_turn_start() {
        let mut entries = Vec::new();
        for turn in 0..5 {
            let user = format!("u{turn}");
            let a1 = format!("a{turn}1");
            let a2 = format!("a{turn}2");
            entries.push(json!({
                "type": "message", "id": user,
                "parentId": if turn == 0 { Value::Null } else { Value::String(format!("a{}2", turn - 1)) },
                "message": { "role": "user", "content": "x" }
            }));
            entries.push(json!({
                "type": "message", "id": a1, "parentId": user,
                "message": { "role": "assistant", "content": "x" }
            }));
            entries.push(json!({
                "type": "message", "id": a2, "parentId": a1,
                "message": { "role": "assistant", "content": "x" }
            }));
        }
        // The latest message page starts mid-turn: only a4's two assistants.
        let tail = build_context("s", &entries, Some("a42"), 2, None, false, false);
        assert_eq!(tail.entry_ids, vec!["a41", "a42"]);
        assert_eq!(
            tail.turns_before, 5,
            "the leading partial turn counts as earlier"
        );
        assert_eq!(tail.leading_turn_anchor_entry_id.as_deref(), Some("u4"));

        // One turn page from that cursor completes u4 and adds no older turn yet.
        let completed =
            build_context_turns("s", &entries, Some("a42"), 1, Some("a41"), false, false);
        assert_eq!(completed.entry_ids, vec!["u4"]);
        assert_eq!(completed.turns_before, 4);
        assert!(completed.has_more);

        // Two turn pages from an anchor boundary land on complete turns.
        let page = build_context_turns("s", &entries, Some("a42"), 2, Some("u4"), false, false);
        assert_eq!(page.entry_ids, vec!["u2", "a21", "a22", "u3", "a31", "a32"]);
        assert_eq!(page.turns_before, 2);
        assert_eq!(page.leading_turn_anchor_entry_id.as_deref(), Some("u2"));
        let rest = build_context_turns("s", &entries, Some("a42"), 2, Some("u2"), false, false);
        assert_eq!(rest.entry_ids, vec!["u0", "a01", "a02", "u1", "a11", "a12"]);
        assert_eq!(rest.turns_before, 0);
        assert!(!rest.has_more);
    }

    #[test]
    fn a_page_starting_mid_turn_reports_that_turn_anchor() {
        let entries = vec![
            json!({"type":"message","id":"u0","parentId":null,"message":{"role":"user","content":"first"}}),
            json!({"type":"message","id":"a1","parentId":"u0","message":{"role":"assistant","content":"one"}}),
            json!({"type":"message","id":"a2","parentId":"a1","message":{"role":"assistant","content":"two"}}),
            json!({"type":"message","id":"a3","parentId":"a2","message":{"role":"assistant","content":"three"}}),
            json!({"type":"message","id":"u1","parentId":"a3","message":{"role":"user","content":"second"}}),
            json!({"type":"message","id":"a4","parentId":"u1","message":{"role":"assistant","content":"four"}}),
        ];
        let tail = build_context("s", &entries, Some("a4"), 4, None, false, false);
        assert_eq!(tail.entry_ids, vec!["a2", "a3", "u1", "a4"]);
        assert_eq!(tail.leading_turn_anchor_entry_id.as_deref(), Some("u0"));

        // Paging upward within the same turn keeps the same anchor id even
        // though the anchor entry itself is not in either page.
        let older = build_context("s", &entries, Some("a4"), 4, Some("a2"), false, false);
        assert_eq!(older.entry_ids, vec!["u0", "a1"]);
        assert_eq!(older.leading_turn_anchor_entry_id.as_deref(), Some("u0"));

        let full = build_context("s", &entries, Some("a4"), 50, None, false, false);
        assert_eq!(full.leading_turn_anchor_entry_id.as_deref(), Some("u0"));
    }

    #[test]
    fn builds_active_branch() {
        let entries = vec![
            json!({"type":"message","id":"a","parentId":null,"message":{"role":"user","content":"hi"}}),
            json!({"type":"message","id":"b","parentId":"a","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}),
        ];
        let context = build_context("s", &entries, Some("b"), 50, None, false, false);
        assert_eq!(context.entry_ids, vec!["a", "b"]);
        assert!(!context.has_more);
    }

    #[test]
    fn an_orphan_trailing_subagent_entry_does_not_empty_the_transcript() {
        // Older sub-agent files appended status/result custom entries at the root
        // of the file. The last entry is not on the message branch, but its trace
        // still shows the run; the transcript must fall back to that branch.
        let entries = vec![
            json!({"type":"custom","id":"meta","parentId":null,"customType":"pi-star:subagent","data":{"parentSessionId":"p"}}),
            json!({"type":"message","id":"u1","parentId":"meta","message":{"role":"user","content":"task"}}),
            json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}),
            json!({"type":"custom","id":"s1","parentId":null,"customType":"pi-star:subagent-status","data":{"status":"completed"}}),
            json!({"type":"custom","id":"r1","parentId":null,"customType":"pi-star:subagent-result","data":{"status":"completed"}}),
        ];
        let leaf = entries.last().and_then(entry_id);
        let context = build_context("s", &entries, leaf.as_deref(), 50, None, false, false);
        assert_eq!(context.entry_ids, vec!["u1", "a1"]);
        assert_eq!(context.messages.len(), 2);
        // Paging above the branch still stops at the cursor as before.
        let older = build_context("s", &entries, leaf.as_deref(), 1, None, false, false);
        assert_eq!(older.entry_ids, vec!["a1"]);
    }

    #[test]
    fn active_spans_use_recorded_durations_and_merge_overlap() {
        let entries = vec![
            json!({"type":"message","id":"u","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":"go"}}),
            json!({"type":"message","id":"a","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","durationMs":1000,"content":"x"}}),
            json!({"type":"message","id":"t","timestamp":"2026-01-01T00:00:10.000Z","message":{"role":"toolResult","toolName":"Agent","durationMs":9000}}),
            json!({"type":"message","id":"a2","timestamp":"2026-01-01T00:00:12.000Z","message":{"role":"assistant","durationMs":3000,"content":"x"}}),
        ];
        let activity = session_active_spans(&entries);
        let base = DateTime::parse_from_rfc3339("2026-01-01T00:00:00.000Z")
            .unwrap()
            .timestamp_millis();
        // [0,1000] + [1000,10000] + [9000,12000] merge into one 12s span.
        assert_eq!(activity.active_spans, vec![[base, base + 12_000]]);
        assert_eq!(activity.active_ms, 12_000);

        let merged = merge_active_spans(vec![[0, 1000], [500, 2000], [3000, 4000]]);
        assert_eq!(merged, vec![[0, 2000], [3000, 4000]]);
    }

    #[test]
    fn active_spans_do_not_count_idle_before_a_background_report() {
        let entries = vec![
            json!({"type":"message","id":"u","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":"go"}}),
            json!({"type":"message","id":"a","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":"x"}}),
            json!({"type":"custom_message","id":"n","timestamp":"2026-01-01T01:00:00.000Z","customType":"pi-star:subagent-notification","content":"done"}),
            json!({"type":"message","id":"a2","timestamp":"2026-01-01T01:00:01.000Z","message":{"role":"assistant","content":"x"}}),
        ];
        let activity = session_active_spans(&entries);
        let base = DateTime::parse_from_rfc3339("2026-01-01T00:00:00.000Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(activity.active_ms, 2000);
        assert_eq!(
            activity.active_spans,
            vec![[base, base + 1000], [base + 3_600_000, base + 3_601_000]]
        );
    }

    #[test]
    fn defers_user_and_tool_images_to_routes_with_upload_bytes() {
        let entries = vec![
            json!({
                "type":"message","id":"u1","parentId":null,
                "message":{"role":"user","content":[
                    {"type":"text","text":"look"},
                    {"type":"image","source":{"type":"base64","media_type":"image/png","data":"AQID"}},
                    {"type":"image","data":"BAUG","mimeType":"image/jpeg"}
                ]}
            }),
            json!({
                "type":"message","id":"t1","parentId":"u1",
                "message":{"role":"toolResult","toolCallId":"c","toolName":"read","content":[
                    {"type":"image","source":{"type":"base64","media_type":"image/webp","data":"BwgJ"}}
                ],"isError":false}
            }),
        ];
        let deferred = build_context("s", &entries, None, 50, None, false, true);
        let user = &deferred.messages[0]["content"];
        assert_eq!(user[1]["source"]["type"], "url");
        assert_eq!(user[1]["source"]["media_type"], "image/png");
        assert_eq!(
            user[1]["source"]["url"],
            "/api/sessions/s/entries/u1/user-image?blockIndex=1"
        );
        assert_eq!(user[1]["source"]["uploadBytes"], 3);
        assert_eq!(user[2]["type"], "image");
        assert_eq!(user[2]["source"]["type"], "url");
        assert_eq!(user[2]["source"]["media_type"], "image/jpeg");
        assert_eq!(
            user[2]["source"]["url"],
            "/api/sessions/s/entries/u1/user-image?blockIndex=2"
        );
        assert_eq!(user[2]["source"]["uploadBytes"], 3);
        let tool = &deferred.messages[1]["content"][0];
        assert_eq!(
            tool["source"]["url"],
            "/api/sessions/s/entries/t1/tool-result-image?blockIndex=0"
        );
        assert_eq!(tool["source"]["uploadBytes"], 3);

        // Reads that do not ask for deferred media keep the stored base64.
        let inline = build_context("s", &entries, None, 50, None, false, false);
        assert_eq!(inline.messages[0]["content"][1]["source"]["type"], "base64");
    }
    #[test]
    fn entry_labels_newest_wins_and_empty_clears() {
        let entries = vec![
            json!({"type":"label","id":"l1","parentId":null,"targetId":"u1","label":"old"}),
            json!({"type":"label","id":"l2","parentId":"l1","targetId":"a1","label":"answer"}),
            json!({"type":"label","id":"l3","parentId":"l2","targetId":"u1","label":"new"}),
            json!({"type":"label","id":"l4","parentId":"l3","targetId":"a1","label":""}),
        ];
        let labels = entry_labels(&entries);
        assert_eq!(labels.get("u1").map(String::as_str), Some("new"));
        assert!(!labels.contains_key("a1"));
    }

    #[test]
    fn blank_probe_exchanges_leave_context_and_keep_a_real_answer() {
        let entries = vec![
            json!({"type":"message","id":"u0","parentId":null,"message":{"role":"user","content":"   "}}),
            json!({"type":"message","id":"a0","parentId":"u0","message":{"role":"assistant","content":[],"stopReason":"stop"}}),
            json!({"type":"message","id":"u1","parentId":"a0","message":{"role":"user","content":[{"type":"text","text":""}]}}),
            json!({"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"real"}],"stopReason":"stop"}}),
            json!({"type":"message","id":"u2","parentId":"a1","message":{"role":"user","content":""}}),
            json!({"type":"message","id":"a2","parentId":"u2","message":{"role":"assistant","content":[{"type":"text","text":"answered"}],"stopReason":"stop"}}),
        ];
        let context = build_context("s", &entries, Some("a2"), 50, None, false, false);
        assert_eq!(context.entry_ids, vec!["u1", "a1", "u2", "a2"]);
        // The blank prompt followed by an empty reply is gone; the blank prompt
        // the model really answered stays as the hidden opener of its turn.
        assert!(!context.entry_ids.contains(&"u0".to_string()));
        // turns above a later page are counted without the probe pair
        let page = build_context_turns("s", &entries, Some("a2"), 1, Some("a2"), false, false);
        assert!(!page.entry_ids.contains(&"u0".to_string()));
        assert!(!page.entry_ids.contains(&"a0".to_string()));
    }

    #[test]
    fn through_reaches_a_search_hit_far_above_the_current_page() {
        let mut entries = Vec::new();
        let mut parent: Option<String> = None;
        for index in 1..=12 {
            let u = format!("u{index}");
            let a = format!("a{index}");
            entries.push(json!({"type":"message","id":u,"parentId":parent,"message":{"role":"user","content":format!("q{index}")}}));
            entries.push(json!({"type":"message","id":a,"parentId":u,"message":{"role":"assistant","content":[{"type":"text","text":format!("r{index}")}],"stopReason":"stop"}}));
            parent = Some(a);
        }
        let context = build_context_turns_with_through(
            "s",
            &entries,
            Some("a12"),
            2,
            Some("u10"),
            Some("u2"),
            false,
            false,
        );
        assert!(context.entry_ids.contains(&"u2".to_string()));
        assert!(
            context.entry_ids.contains(&"a9".to_string()),
            "everything down to the page end is included"
        );
        assert!(
            !context.entry_ids.contains(&"u10".to_string()),
            "the excluded cursor is not repeated"
        );
        assert!(!context.entry_ids.contains(&"u12".to_string()));
        assert!(branch_holds(&entries, Some("a12"), "u2"));
        assert!(!branch_holds(&entries, Some("a12"), "missing"));
        // A different branch's entry is refused.
        let mut branched = entries.clone();
        branched.push(json!({"type":"message","id":"b1","parentId":"a11","message":{"role":"user","content":"other"}}));
        assert!(!branch_holds(&branched, Some("a12"), "b1"));
    }
}

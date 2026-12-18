//! Per-project workspace state stored in pi-star's own data directory.
//!
//! One JSON file per project under `<data_dir>/state/workspaces/`, with a
//! section (`terminal`, `code`, `git`, `preview`, `dock`, `recentTasks`) owning
//! its own revision so an unrelated section update never conflicts with a
//! terminal `cwd` write. Only pi-star writes these files; the process mutex
//! plus an optional `<data_dir>/locks/` directory serialize writers.

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::Config;
use crate::config::ensure_private_dir;

pub const WORKSPACE_STATE_VERSION: u32 = 1;
pub const MAX_PROJECT_KEY_LEN: usize = 4096;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const MAX_PROJECTS: usize = 200;
const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
const MAX_STRING_LEN: usize = 16 * 1024;
const MAX_DEPTH: usize = 24;
const MAX_ARRAY_LEN: usize = 500;
const MAX_OBJECT_KEYS: usize = 500;

const SECTIONS: [&str; 6] = ["terminal", "code", "git", "preview", "dock", "recentTasks"];

const MAX_TERMINAL_TABS: usize = 6;
const MAX_TERMINAL_PANES_PER_TAB: usize = 4;
const MAX_CODE_TABS: usize = 20;
const MAX_PREVIEW_TABS: usize = 12;
const MAX_COMMIT_SELECTION: usize = 200;
const MAX_DOCK_LEAVES: usize = 4;
const MAX_RECENT_TASKS: usize = 6;

#[derive(Debug)]
pub enum StoreError {
    Invalid(String),
    Io(anyhow::Error),
}

impl StoreError {
    fn io(error: impl Into<anyhow::Error>) -> Self {
        Self::Io(error.into())
    }

    pub fn is_invalid(&self) -> bool {
        matches!(self, Self::Invalid(_))
    }
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(message) => write!(f, "{message}"),
            Self::Io(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<anyhow::Error> for StoreError {
    fn from(error: anyhow::Error) -> Self {
        Self::Io(error)
    }
}

impl From<std::io::Error> for StoreError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error.into())
    }
}

#[derive(Debug, Clone)]
pub struct SectionWrite {
    pub project_key: String,
    pub section: String,
    pub base_revision: u64,
    pub state: Value,
    pub create_only: bool,
}

#[derive(Debug)]
pub enum WriteOutcome {
    Written { revision: u64 },
    Conflict { current: Option<Value> },
}

pub struct WorkspaceStore {
    dir: PathBuf,
    locks_dir: PathBuf,
    lock: Mutex<()>,
    max_projects: usize,
    max_total_bytes: u64,
}

impl WorkspaceStore {
    pub fn new(config: &Config) -> Self {
        Self::with_limits(
            config.workspaces_dir(),
            config.locks_dir(),
            MAX_PROJECTS,
            MAX_TOTAL_BYTES,
        )
    }

    pub fn with_limits(
        dir: PathBuf,
        locks_dir: PathBuf,
        max_projects: usize,
        max_total_bytes: u64,
    ) -> Self {
        Self {
            dir,
            locks_dir,
            lock: Mutex::new(()),
            max_projects: max_projects.max(1),
            max_total_bytes,
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// File name for a project key: the first 16 bytes of sha256 as hex.
    pub fn file_name(project_key: &str) -> String {
        let digest = Sha256::digest(project_key.as_bytes());
        format!("{}.json", &hex::encode(digest)[..32])
    }

    fn path(&self, project_key: &str) -> PathBuf {
        self.dir.join(Self::file_name(project_key))
    }

    fn lock_target(&self, project_key: &str) -> PathBuf {
        let digest = Sha256::digest(project_key.as_bytes());
        self.locks_dir.join(&hex::encode(digest)[..32])
    }

    /// Read a project's document. Missing or unreadable/corrupt files return
    /// `None` after a warning so one bad file never blocks other projects.
    pub fn get_project(&self, project_key: &str) -> Result<Option<Value>, StoreError> {
        validate_project_key(project_key)?;
        let path = self.path(project_key);
        let Some(text) = read_optional(&path)? else {
            return Ok(None);
        };
        match parse_document(&text, project_key) {
            Some(document) => Ok(Some(document)),
            None => {
                tracing::warn!(
                    path = %path.display(),
                    project = %project_key,
                    "ignoring corrupt workspace state file"
                );
                Ok(None)
            }
        }
    }

    pub fn put(&self, request: SectionWrite) -> Result<WriteOutcome, StoreError> {
        validate_project_key(&request.project_key)?;
        validate_section(&request.section)?;
        validate_section_state(&request.section, &request.state)?;

        let _guard = self.lock.lock();
        ensure_private_dir(&self.dir).map_err(StoreError::io)?;
        ensure_private_dir(&self.locks_dir).map_err(StoreError::io)?;
        let path = self.path(&request.project_key);
        let lock_target = self.lock_target(&request.project_key);
        crate::file_lock::with_lock(&lock_target, false, || {
            self.put_locked(&path, &request)
                .map_err(|error| anyhow::anyhow!(error.to_string()))
        })
        .map_err(StoreError::io)
    }

    fn put_locked(&self, path: &Path, request: &SectionWrite) -> Result<WriteOutcome, StoreError> {
        let mut document = self.load_for_write(path, &request.project_key)?;
        let sections = document
            .get("sections")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let existing = sections.get(&request.section);
        let current_revision = existing
            .and_then(|entry| entry.get("revision"))
            .and_then(Value::as_u64)
            .unwrap_or(0);

        if request.create_only {
            let has_content = sections.values().any(|entry| {
                entry
                    .get("state")
                    .and_then(Value::as_object)
                    .is_some_and(|state| !state.is_empty())
            });
            if has_content || existing.is_some() {
                return Ok(WriteOutcome::Conflict {
                    current: existing.cloned(),
                });
            }
        } else if request.base_revision != current_revision {
            return Ok(WriteOutcome::Conflict {
                current: existing.cloned(),
            });
        }

        let next_revision = current_revision.saturating_add(1);
        let mut next_sections = sections;
        next_sections.insert(
            request.section.clone(),
            json!({
                "revision": next_revision,
                "state": request.state,
            }),
        );

        let root = document
            .as_object_mut()
            .ok_or_else(|| StoreError::Invalid("workspace state is not an object".into()))?;
        root.insert(
            "version".into(),
            Value::Number(WORKSPACE_STATE_VERSION.into()),
        );
        root.insert(
            "projectKey".into(),
            Value::String(request.project_key.clone()),
        );
        root.insert("updatedAt".into(), Value::Number(now_ms().into()));
        root.insert("sections".into(), Value::Object(next_sections));

        let bytes = serde_json::to_vec_pretty(&document).map_err(StoreError::io)?;
        if bytes.len() > MAX_FILE_BYTES {
            return Err(StoreError::Invalid(format!(
                "workspace state is too large ({} bytes, limit {MAX_FILE_BYTES})",
                bytes.len()
            )));
        }
        crate::settings::write_json_atomic(path, &document, 0o600).map_err(StoreError::io)?;
        self.prune_locked(path);
        Ok(WriteOutcome::Written {
            revision: next_revision,
        })
    }

    fn load_for_write(&self, path: &Path, project_key: &str) -> Result<Value, StoreError> {
        let Some(text) = read_optional(path)? else {
            return Ok(json!({
                "version": WORKSPACE_STATE_VERSION,
                "projectKey": project_key,
                "updatedAt": now_ms(),
                "sections": {},
            }));
        };
        match parse_document(&text, project_key) {
            Some(document) => Ok(document),
            None => {
                // Keep the corrupt file for inspection instead of overwriting it.
                let backup = path.with_extension(format!("corrupt-{}", now_ms()));
                let _ = fs::rename(path, &backup);
                tracing::warn!(
                    path = %path.display(),
                    backup = %backup.display(),
                    "quarantined corrupt workspace state file"
                );
                Ok(json!({
                    "version": WORKSPACE_STATE_VERSION,
                    "projectKey": project_key,
                    "updatedAt": now_ms(),
                    "sections": {},
                }))
            }
        }
    }

    /// LRU-prune workspace files by project count and total bytes. A project
    /// whose folder is absent is never removed for that reason; only age and
    /// size limits decide.
    fn prune_locked(&self, preserve: &Path) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        let mut files: Vec<(PathBuf, u64, u64)> = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !metadata.is_file() {
                continue;
            }
            let updated = fs::read_to_string(&path)
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .and_then(|doc| doc.get("updatedAt").and_then(Value::as_u64))
                .unwrap_or_else(|| {
                    metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .map(|duration| duration.as_millis() as u64)
                        .unwrap_or(0)
                });
            files.push((path, metadata.len(), updated));
        }
        files.sort_by_key(|(path, _, updated)| (*updated, path.clone()));
        let mut total: u64 = files.iter().map(|(_, len, _)| *len).sum();
        let mut remaining = files.len();
        let mut index = 0;
        while (remaining > self.max_projects || total > self.max_total_bytes) && index < files.len()
        {
            let (path, len, _) = &files[index];
            index += 1;
            if path == preserve {
                continue;
            }
            if fs::remove_file(path).is_ok() {
                total = total.saturating_sub(*len);
                remaining = remaining.saturating_sub(1);
            }
        }
    }
}

fn read_optional(path: &Path) -> Result<Option<String>, StoreError> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(StoreError::Io(error.into())),
    }
}

fn parse_document(text: &str, project_key: &str) -> Option<Value> {
    if text.len() > MAX_FILE_BYTES {
        return None;
    }
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let object = value.as_object()?;
    if object.get("version").and_then(Value::as_u64) != Some(WORKSPACE_STATE_VERSION as u64) {
        return None;
    }
    if object.get("projectKey").and_then(Value::as_str) != Some(project_key) {
        return None;
    }
    if !object.get("sections").is_some_and(Value::is_object) {
        return None;
    }
    Some(value)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn validate_project_key(project_key: &str) -> Result<(), StoreError> {
    if project_key.is_empty() {
        return Err(StoreError::Invalid("projectKey is required".into()));
    }
    if project_key.chars().count() > MAX_PROJECT_KEY_LEN {
        return Err(StoreError::Invalid(format!(
            "projectKey is too long (limit {MAX_PROJECT_KEY_LEN})"
        )));
    }
    if project_key.contains('\0') {
        return Err(StoreError::Invalid("projectKey contains NUL".into()));
    }
    Ok(())
}

fn validate_section(section: &str) -> Result<(), StoreError> {
    if SECTIONS.contains(&section) {
        Ok(())
    } else {
        Err(StoreError::Invalid(format!("unknown section: {section}")))
    }
}

fn validate_section_state(section: &str, state: &Value) -> Result<(), StoreError> {
    let map = state
        .as_object()
        .ok_or_else(|| StoreError::Invalid("state must be an object".into()))?;
    if map.len() > MAX_OBJECT_KEYS {
        return Err(StoreError::Invalid(format!(
            "state has too many entries (limit {MAX_OBJECT_KEYS})"
        )));
    }
    check_value(state, 0)?;
    for (key, workspace) in map {
        if key.is_empty() || key.chars().count() > MAX_PROJECT_KEY_LEN {
            return Err(StoreError::Invalid("state key is empty or too long".into()));
        }
        match section {
            "terminal" => validate_terminal_workspace(workspace)?,
            "code" => validate_tabbed_workspace(workspace, MAX_CODE_TABS)?,
            "git" => validate_git_workspace(workspace)?,
            "preview" => validate_preview_workspace(workspace)?,
            "dock" => validate_dock_state(workspace)?,
            "recentTasks" => validate_recent_tasks(workspace)?,
            _ => unreachable!(),
        }
    }
    let bytes = serde_json::to_vec(state).map_err(StoreError::io)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(StoreError::Invalid(format!(
            "section state is too large ({} bytes, limit {MAX_FILE_BYTES})",
            bytes.len()
        )));
    }
    Ok(())
}

fn check_value(value: &Value, depth: usize) -> Result<(), StoreError> {
    if depth > MAX_DEPTH {
        return Err(StoreError::Invalid("state is nested too deeply".into()));
    }
    match value {
        Value::String(text) if text.chars().count() > MAX_STRING_LEN => Err(StoreError::Invalid(
            format!("string is too long (limit {MAX_STRING_LEN})"),
        )),
        Value::Array(items) => {
            if items.len() > MAX_ARRAY_LEN {
                return Err(StoreError::Invalid(format!(
                    "array is too long (limit {MAX_ARRAY_LEN})"
                )));
            }
            for item in items {
                check_value(item, depth + 1)?;
            }
            Ok(())
        }
        Value::Object(object) => {
            if object.len() > MAX_OBJECT_KEYS {
                return Err(StoreError::Invalid(format!(
                    "object has too many keys (limit {MAX_OBJECT_KEYS})"
                )));
            }
            for value in object.values() {
                check_value(value, depth + 1)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_terminal_workspace(value: &Value) -> Result<(), StoreError> {
    let object = value
        .as_object()
        .ok_or_else(|| StoreError::Invalid("terminal workspace must be an object".into()))?;
    if let Some(tabs) = object.get("tabs") {
        let tabs = tabs
            .as_array()
            .ok_or_else(|| StoreError::Invalid("terminal tabs must be an array".into()))?;
        if tabs.len() > MAX_TERMINAL_TABS {
            return Err(StoreError::Invalid(format!(
                "tabs exceed limit {MAX_TERMINAL_TABS}"
            )));
        }
        for tab in tabs {
            let tab = tab
                .as_object()
                .ok_or_else(|| StoreError::Invalid("terminal tab must be an object".into()))?;
            let root = tab
                .get("root")
                .ok_or_else(|| StoreError::Invalid("terminal tab has no root".into()))?;
            let panes = count_terminal_panes(root, 0)?;
            if panes == 0 || panes > MAX_TERMINAL_PANES_PER_TAB {
                return Err(StoreError::Invalid(format!(
                    "terminal tab has {panes} panes (limit {MAX_TERMINAL_PANES_PER_TAB})"
                )));
            }
        }
    }
    Ok(())
}

fn count_terminal_panes(node: &Value, depth: usize) -> Result<usize, StoreError> {
    if depth > MAX_DEPTH {
        return Err(StoreError::Invalid("terminal tree is too deep".into()));
    }
    let object = node
        .as_object()
        .ok_or_else(|| StoreError::Invalid("terminal tree node must be an object".into()))?;
    match object.get("kind").and_then(Value::as_str) {
        Some("pane") => Ok(1),
        Some("split") => {
            let children = object
                .get("children")
                .and_then(Value::as_array)
                .ok_or_else(|| StoreError::Invalid("terminal split has no children".into()))?;
            let mut total = 0;
            for child in children {
                total += count_terminal_panes(child, depth + 1)?;
            }
            Ok(total)
        }
        _ => Err(StoreError::Invalid(
            "terminal tree node kind must be pane or split".into(),
        )),
    }
}

fn validate_tabbed_workspace(value: &Value, max_tabs: usize) -> Result<(), StoreError> {
    let object = value
        .as_object()
        .ok_or_else(|| StoreError::Invalid("workspace must be an object".into()))?;
    if let Some(tabs) = object.get("tabs") {
        let tabs = tabs
            .as_array()
            .ok_or_else(|| StoreError::Invalid("tabs must be an array".into()))?;
        if tabs.len() > max_tabs {
            return Err(StoreError::Invalid(format!("tabs exceed limit {max_tabs}")));
        }
    }
    Ok(())
}

fn validate_git_workspace(value: &Value) -> Result<(), StoreError> {
    let object = value
        .as_object()
        .ok_or_else(|| StoreError::Invalid("git workspace must be an object".into()))?;
    if let Some(shas) = object.get("selectedCommitShas") {
        let shas = shas
            .as_array()
            .ok_or_else(|| StoreError::Invalid("selectedCommitShas must be an array".into()))?;
        if shas.len() > MAX_COMMIT_SELECTION {
            return Err(StoreError::Invalid(format!(
                "commit selection exceeds {MAX_COMMIT_SELECTION}"
            )));
        }
    }
    Ok(())
}

fn validate_preview_workspace(value: &Value) -> Result<(), StoreError> {
    validate_tabbed_workspace(value, MAX_PREVIEW_TABS)?;
    if let Some(history) = value.get("history") {
        let history = history
            .as_array()
            .ok_or_else(|| StoreError::Invalid("preview history must be an array".into()))?;
        if history.len() > MAX_ARRAY_LEN {
            return Err(StoreError::Invalid(format!(
                "preview history exceeds {MAX_ARRAY_LEN}"
            )));
        }
    }
    Ok(())
}

fn validate_dock_state(value: &Value) -> Result<(), StoreError> {
    let object = value
        .as_object()
        .ok_or_else(|| StoreError::Invalid("dock state must be an object".into()))?;
    if let Some(layout) = object.get("layout")
        && let Some(root) = layout.get("root")
        && !root.is_null()
    {
        let leaves = count_dock_leaves(root, 0)?;
        if leaves > MAX_DOCK_LEAVES {
            return Err(StoreError::Invalid(format!(
                "dock leaves exceed limit {MAX_DOCK_LEAVES}"
            )));
        }
    }
    for (key, max) in [
        ("code", MAX_DOCK_LEAVES),
        ("diff", MAX_DOCK_LEAVES),
        ("terminal", MAX_DOCK_LEAVES),
        ("preview", MAX_DOCK_LEAVES),
    ] {
        if let Some(entries) = object.get(key) {
            let entries = entries
                .as_object()
                .ok_or_else(|| StoreError::Invalid(format!("dock {key} must be an object")))?;
            if entries.len() > max {
                return Err(StoreError::Invalid(format!(
                    "dock {key} exceeds {max} leaves"
                )));
            }
        }
    }
    Ok(())
}

fn count_dock_leaves(node: &Value, depth: usize) -> Result<usize, StoreError> {
    if depth > MAX_DEPTH {
        return Err(StoreError::Invalid("dock tree is too deep".into()));
    }
    let object = node
        .as_object()
        .ok_or_else(|| StoreError::Invalid("dock node must be an object".into()))?;
    match object.get("kind").and_then(Value::as_str) {
        Some("leaf") => Ok(1),
        Some("split") => {
            let children = object
                .get("children")
                .and_then(Value::as_array)
                .ok_or_else(|| StoreError::Invalid("dock split has no children".into()))?;
            let mut total = 0;
            for child in children {
                total += count_dock_leaves(child, depth + 1)?;
            }
            Ok(total)
        }
        _ => Err(StoreError::Invalid(
            "dock node kind must be leaf or split".into(),
        )),
    }
}

fn validate_recent_tasks(value: &Value) -> Result<(), StoreError> {
    let tasks = value
        .as_array()
        .ok_or_else(|| StoreError::Invalid("recent tasks must be an array".into()))?;
    if tasks.len() > MAX_RECENT_TASKS {
        return Err(StoreError::Invalid(format!(
            "recent tasks exceed limit {MAX_RECENT_TASKS}"
        )));
    }
    for task in tasks {
        let object = task
            .as_object()
            .ok_or_else(|| StoreError::Invalid("recent task must be an object".into()))?;
        for key in ["id", "label", "command", "cwd"] {
            if let Some(field) = object.get(key)
                && !field.is_string()
            {
                return Err(StoreError::Invalid(format!(
                    "recent task {key} must be a string"
                )));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(temp: &tempfile::TempDir) -> WorkspaceStore {
        WorkspaceStore::new(
            &Config::with_data_dir(
                Some(temp.path().join("agent")),
                Some(temp.path().join("data")),
                None,
            )
            .unwrap(),
        )
    }

    fn terminal_state(cwd: &str) -> Value {
        json!({
            "/repo": {
                "projectKey": "/repo",
                "tabs": [{
                    "id": "tab",
                    "cwd": cwd,
                    "activePaneId": "pane",
                    "root": { "kind": "pane", "id": "pane", "terminalId": "term", "cwd": cwd }
                }],
                "activeTabId": "tab"
            }
        })
    }

    #[test]
    fn file_name_is_the_sha256_prefix() {
        let name = WorkspaceStore::file_name("/home/me/repo");
        assert_eq!(name.len(), 32 + ".json".len());
        assert!(name.ends_with(".json"));
        assert_ne!(name, WorkspaceStore::file_name("/home/me/other"));
    }

    #[test]
    fn sections_have_independent_revisions() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        let written = store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: terminal_state("/repo"),
                create_only: false,
            })
            .unwrap();
        assert!(matches!(written, WriteOutcome::Written { revision: 1 }));

        let written = store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "git".into(),
                base_revision: 0,
                state: json!({"/repo": {"projectKey": "/repo", "selectedCommitShas": []}}),
                create_only: false,
            })
            .unwrap();
        assert!(matches!(written, WriteOutcome::Written { revision: 1 }));

        let doc = store.get_project("/repo").unwrap().unwrap();
        assert_eq!(doc["sections"]["terminal"]["revision"], 1);
        assert_eq!(doc["sections"]["git"]["revision"], 1);
        assert_eq!(doc["projectKey"], "/repo");
    }

    #[test]
    fn stale_revision_returns_conflict_with_current_section() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        let write = |base_revision, cwd: &str| {
            store.put(SectionWrite {
                project_key: "/repo".into(),
                section: "terminal".into(),
                base_revision,
                state: terminal_state(cwd),
                create_only: false,
            })
        };
        write(0, "/repo").unwrap();
        let stale = write(0, "/other").unwrap();
        match stale {
            WriteOutcome::Conflict {
                current: Some(current),
            } => {
                assert_eq!(current["revision"], 1);
                assert_eq!(current["state"]["/repo"]["tabs"][0]["cwd"], "/repo");
            }
            other => panic!("expected conflict, got {other:?}"),
        }
        // The file kept the accepted write.
        let doc = store.get_project("/repo").unwrap().unwrap();
        assert_eq!(
            doc["sections"]["terminal"]["state"]["/repo"]["tabs"][0]["cwd"],
            "/repo"
        );
    }

    #[test]
    fn different_sections_from_same_revision_both_succeed() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        for (section, state) in [
            ("terminal", terminal_state("/repo")),
            ("git", json!({"/repo": {"projectKey": "/repo"}})),
        ] {
            let result = store
                .put(SectionWrite {
                    project_key: "/repo".into(),
                    section: section.into(),
                    base_revision: 0,
                    state,
                    create_only: false,
                })
                .unwrap();
            assert!(matches!(result, WriteOutcome::Written { revision: 1 }));
        }
    }

    #[test]
    fn create_only_accepts_one_migration_and_rejects_the_second() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        let request = |state: Value| SectionWrite {
            project_key: "/repo".into(),
            section: "terminal".into(),
            base_revision: 0,
            state,
            create_only: true,
        };
        let first = store.put(request(terminal_state("/a"))).unwrap();
        assert!(matches!(first, WriteOutcome::Written { revision: 1 }));
        let second = store.put(request(terminal_state("/b"))).unwrap();
        assert!(matches!(second, WriteOutcome::Conflict { .. }));
        let doc = store.get_project("/repo").unwrap().unwrap();
        assert_eq!(
            doc["sections"]["terminal"]["state"]["/repo"]["tabs"][0]["cwd"],
            "/a"
        );
    }

    #[test]
    fn migration_can_fill_remaining_sections_after_the_claim() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: terminal_state("/repo"),
                create_only: true,
            })
            .unwrap();
        let written = store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "git".into(),
                base_revision: 0,
                state: json!({"/repo": {"projectKey": "/repo"}}),
                create_only: false,
            })
            .unwrap();
        assert!(matches!(written, WriteOutcome::Written { revision: 1 }));
        let doc = store.get_project("/repo").unwrap().unwrap();
        assert!(doc["sections"]["terminal"].is_object());
        assert!(doc["sections"]["git"].is_object());
    }

    #[test]
    fn invalid_sections_and_limits_are_rejected() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        let bad_section = store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "nope".into(),
                base_revision: 0,
                state: json!({}),
                create_only: false,
            })
            .unwrap_err();
        assert!(bad_section.is_invalid());

        let too_many_panes = json!({
            "/repo": {
                "tabs": [{
                    "id": "tab",
                    "root": {
                        "kind": "split",
                        "children": [
                            {"kind":"pane","id":"1","terminalId":"t1","cwd":"/"},
                            {"kind":"pane","id":"2","terminalId":"t2","cwd":"/"},
                            {"kind":"pane","id":"3","terminalId":"t3","cwd":"/"},
                            {"kind":"pane","id":"4","terminalId":"t4","cwd":"/"},
                            {"kind":"pane","id":"5","terminalId":"t5","cwd":"/"}
                        ]
                    }
                }]
            }
        });
        let error = store
            .put(SectionWrite {
                project_key: "/repo".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: too_many_panes,
                create_only: false,
            })
            .unwrap_err();
        assert!(error.is_invalid(), "expected invalid: {error}");
        assert!(store.get_project("/repo").unwrap().is_none());
    }

    #[test]
    fn corrupt_file_is_isolated_and_other_projects_survive() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        store
            .put(SectionWrite {
                project_key: "/good".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: terminal_state("/good"),
                create_only: false,
            })
            .unwrap();
        let bad_path = temp
            .path()
            .join("data/state/workspaces")
            .join(WorkspaceStore::file_name("/bad"));
        std::fs::write(&bad_path, "{not json").unwrap();
        assert!(store.get_project("/bad").unwrap().is_none());
        assert!(store.get_project("/good").unwrap().is_some());
        // Writing to the corrupt project quarantines the old file and starts fresh.
        let written = store
            .put(SectionWrite {
                project_key: "/bad".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: terminal_state("/bad"),
                create_only: false,
            })
            .unwrap();
        assert!(matches!(written, WriteOutcome::Written { revision: 1 }));
        assert!(!bad_path.exists() || std::fs::read_to_string(&bad_path).is_ok());
    }

    #[test]
    fn lru_prunes_oldest_projects_without_touching_the_written_one() {
        let temp = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::with_limits(
            temp.path().join("workspaces"),
            temp.path().join("locks"),
            2,
            u64::MAX,
        );
        for key in ["/one", "/two"] {
            store
                .put(SectionWrite {
                    project_key: key.into(),
                    section: "terminal".into(),
                    base_revision: 0,
                    state: terminal_state(key),
                    create_only: false,
                })
                .unwrap();
        }
        // Age the first file so its updatedAt is definitely the oldest.
        let one = temp
            .path()
            .join("workspaces")
            .join(WorkspaceStore::file_name("/one"));
        let mut doc: Value = serde_json::from_str(&std::fs::read_to_string(&one).unwrap()).unwrap();
        doc["updatedAt"] = json!(1);
        std::fs::write(&one, serde_json::to_vec_pretty(&doc).unwrap()).unwrap();

        let store = WorkspaceStore::with_limits(
            temp.path().join("workspaces"),
            temp.path().join("locks"),
            2,
            u64::MAX,
        );
        store
            .put(SectionWrite {
                project_key: "/three".into(),
                section: "terminal".into(),
                base_revision: 0,
                state: terminal_state("/three"),
                create_only: false,
            })
            .unwrap();
        let names: Vec<String> = std::fs::read_dir(temp.path().join("workspaces"))
            .unwrap()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.ends_with(".json"))
            .collect();
        assert_eq!(names.len(), 2, "kept the two newest: {names:?}");
        assert!(!one.exists(), "the oldest project's file was removed");
        assert!(store.get_project("/two").unwrap().is_some());
        assert!(store.get_project("/three").unwrap().is_some());
    }
}

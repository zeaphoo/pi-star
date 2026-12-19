//! Per-project personalization stored in pi-star's own data directory.
//!
//! `<data_dir>/state/project-settings.json` holds each project's display name,
//! color and future per-user settings. It is separate from pi-star's sidebar
//! state (`session-state.json`), the LRU-pruned workspace files and pi's own
//! `.pi/` project config, so a color or name survives workspace eviction and
//! never pollutes a repository.

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde_json::{Map, Value, json};

use crate::Config;

pub const PROJECT_SETTINGS_VERSION: u32 = 1;
pub const MAX_PROJECT_KEY_LEN: usize = 4096;
pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_PROJECTS: usize = 1000;
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;

/// The categorical colors a project may use. Values are semantic tokens so
/// every theme maps them to its own readable color; `null` means the default.
pub const PROJECT_COLORS: [&str; 15] = [
    "red", "orange", "yellow", "lime", "green", "teal", "cyan", "blue",
    "indigo", "purple", "magenta", "pink", "brown", "gray", "stone",
];

#[derive(Debug)]
pub enum StoreError {
    Invalid(String),
    Io(anyhow::Error),
}

impl StoreError {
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

impl From<serde_json::Error> for StoreError {
    fn from(error: serde_json::Error) -> Self {
        Self::Io(error.into())
    }
}

#[derive(Debug)]
pub struct PatchOutcome {
    pub revision: u64,
    pub settings: Value,
}

pub struct ProjectSettingsStore {
    path: PathBuf,
    locks_dir: PathBuf,
    lock: Mutex<()>,
}

impl ProjectSettingsStore {
    pub fn new(config: &Config) -> Self {
        Self {
            path: config.project_settings_path(),
            locks_dir: config.locks_dir(),
            lock: Mutex::new(()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn lock_target(&self) -> PathBuf {
        self.locks_dir.join("project-settings")
    }

    /// Read the whole document. A missing or corrupt file answers the empty
    /// document (revision 0); one bad file never blocks the sidebar.
    pub fn read_document(&self) -> Result<Value, StoreError> {
        let Some(text) = read_optional(&self.path)? else {
            return Ok(default_document());
        };
        match parse_document(&text) {
            Some(document) => Ok(document),
            None => {
                tracing::warn!(
                    path = %self.path.display(),
                    "ignoring corrupt project settings file"
                );
                Ok(default_document())
            }
        }
    }

    /// Merge a PATCH for one project. Only `appearance.name` and
    /// `appearance.color` are writable today; unknown stored fields are kept.
    pub fn patch(&self, project_key: &str, patch: &Value) -> Result<PatchOutcome, StoreError> {
        validate_project_key(project_key)?;
        let updates = parse_patch(patch)?;

        let _guard = self.lock.lock();
        let lock_target = self.lock_target();
        crate::file_lock::with_lock(&lock_target, false, || {
            self.patch_locked(project_key, &updates)
                .map_err(|error| anyhow::anyhow!(error.to_string()))
        })
        .map_err(StoreError::Io)
    }

    fn patch_locked(
        &self,
        project_key: &str,
        updates: &PatchFields,
    ) -> Result<PatchOutcome, StoreError> {
        let mut document = self.load_for_write()?;
        let revision = document
            .get("revision")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let projects = document
            .get_mut("projects")
            .and_then(Value::as_object_mut)
            .ok_or_else(|| {
                StoreError::Invalid("project settings projects is not an object".into())
            })?;
        if !projects.contains_key(project_key) && projects.len() >= MAX_PROJECTS {
            return Err(StoreError::Invalid(format!(
                "too many projects in project settings (limit {MAX_PROJECTS})"
            )));
        }
        let entry = projects
            .entry(project_key.to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        let object = entry
            .as_object_mut()
            .ok_or_else(|| StoreError::Invalid("project settings entry is not an object".into()))?;
        let appearance = object
            .entry("appearance".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        let appearance_object = appearance
            .as_object_mut()
            .ok_or_else(|| StoreError::Invalid("project appearance is not an object".into()))?;

        if let Some(name) = &updates.name {
            match name {
                None => {
                    appearance_object.remove("name");
                }
                Some(name) => {
                    let name: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
                    if name.is_empty() {
                        appearance_object.remove("name");
                    } else {
                        appearance_object.insert("name".into(), Value::String(name));
                    }
                }
            }
        }
        if let Some(color) = &updates.color {
            match color {
                None => {
                    appearance_object.remove("color");
                }
                Some(color) => {
                    appearance_object.insert("color".into(), Value::String(color.clone()));
                }
            }
        }
        if appearance_object.is_empty() {
            object.remove("appearance");
        }
        object.insert("updatedAt".into(), Value::Number(now_ms().into()));
        let settings = Value::Object(object.clone());

        let next_revision = revision.saturating_add(1);
        let root = document
            .as_object_mut()
            .ok_or_else(|| StoreError::Invalid("project settings is not an object".into()))?;
        root.insert(
            "version".into(),
            Value::Number(PROJECT_SETTINGS_VERSION.into()),
        );
        root.insert("revision".into(), Value::Number(next_revision.into()));
        let bytes = serde_json::to_vec_pretty(&document).map_err(StoreError::from)?;
        if bytes.len() > MAX_FILE_BYTES {
            return Err(StoreError::Invalid(format!(
                "project settings is too large ({} bytes, limit {MAX_FILE_BYTES})",
                bytes.len()
            )));
        }
        crate::settings::write_json_atomic(&self.path, &document, 0o600)
            .map_err(StoreError::from)?;
        Ok(PatchOutcome {
            revision: next_revision,
            settings,
        })
    }

    fn load_for_write(&self) -> Result<Value, StoreError> {
        let Some(text) = read_optional(&self.path)? else {
            return Ok(default_document());
        };
        match parse_document(&text) {
            Some(document) => Ok(document),
            None => {
                let backup = self.path.with_extension(format!("corrupt-{}", now_ms()));
                let _ = fs::rename(&self.path, &backup);
                tracing::warn!(
                    path = %self.path.display(),
                    backup = %backup.display(),
                    "quarantined corrupt project settings file"
                );
                Ok(default_document())
            }
        }
    }

    /// Import names from the pre-project-settings `projectNames` map in the
    /// session UI state file, then remove that legacy map. Idempotent: names
    /// already present in `appearance.name` win.
    pub fn import_legacy_project_names(&self, ui_state_path: &Path) -> Result<bool, StoreError> {
        let Some(text) = read_optional(ui_state_path)? else {
            return Ok(false);
        };
        let Ok(mut ui_state) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'))
        else {
            return Ok(false);
        };
        let Some(object) = ui_state.as_object_mut() else {
            return Ok(false);
        };
        if !object.contains_key("projectNames") {
            return Ok(false);
        }
        let names = object.remove("projectNames").unwrap_or(Value::Null);
        let mut imported = Vec::new();
        if let Some(map) = names.as_object() {
            for (key, value) in map {
                let Some(name) = value.as_str() else { continue };
                let name: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
                if key.is_empty()
                    || key.chars().count() > MAX_PROJECT_KEY_LEN
                    || key.contains('\0')
                    || name.is_empty()
                {
                    continue;
                }
                imported.push((key.clone(), name));
            }
        }

        if !imported.is_empty() {
            let _guard = self.lock.lock();
            let lock_target = self.lock_target();
            crate::file_lock::with_lock(&lock_target, false, || {
                self.import_names_locked(&imported)
                    .map_err(|error| anyhow::anyhow!(error.to_string()))
            })
            .map_err(StoreError::Io)?;
        }
        crate::settings::write_json_atomic(ui_state_path, &ui_state, 0o600)
            .map_err(StoreError::from)?;
        Ok(true)
    }

    fn import_names_locked(&self, names: &[(String, String)]) -> Result<(), StoreError> {
        let mut document = self.load_for_write()?;
        let projects = document
            .get_mut("projects")
            .and_then(Value::as_object_mut)
            .ok_or_else(|| {
                StoreError::Invalid("project settings projects is not an object".into())
            })?;
        let mut changed = false;
        for (key, name) in names {
            if !projects.contains_key(key) && projects.len() >= MAX_PROJECTS {
                continue;
            }
            let entry = projects
                .entry(key.clone())
                .or_insert_with(|| Value::Object(Map::new()));
            let Some(object) = entry.as_object_mut() else {
                continue;
            };
            let appearance = object
                .entry("appearance".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            let Some(appearance_object) = appearance.as_object_mut() else {
                continue;
            };
            let has_name = appearance_object
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty());
            if !has_name {
                appearance_object.insert("name".into(), Value::String(name.clone()));
                object.insert("updatedAt".into(), Value::Number(now_ms().into()));
                changed = true;
            }
        }
        if !changed {
            return Ok(());
        }
        let revision = document
            .get("revision")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .saturating_add(1);
        let root = document
            .as_object_mut()
            .ok_or_else(|| StoreError::Invalid("project settings is not an object".into()))?;
        root.insert(
            "version".into(),
            Value::Number(PROJECT_SETTINGS_VERSION.into()),
        );
        root.insert("revision".into(), Value::Number(revision.into()));
        let bytes = serde_json::to_vec_pretty(&document).map_err(StoreError::from)?;
        if bytes.len() > MAX_FILE_BYTES {
            return Err(StoreError::Invalid("project settings is too large".into()));
        }
        crate::settings::write_json_atomic(&self.path, &document, 0o600).map_err(StoreError::from)
    }
}

struct PatchFields {
    name: Option<Option<String>>,
    color: Option<Option<String>>,
}

fn parse_patch(patch: &Value) -> Result<PatchFields, StoreError> {
    let Some(object) = patch.as_object() else {
        return Err(StoreError::Invalid("patch must be an object".into()));
    };
    for key in object.keys() {
        if key != "appearance" {
            return Err(StoreError::Invalid(format!(
                "unknown project setting: {key}"
            )));
        }
    }
    let appearance = object
        .get("appearance")
        .and_then(Value::as_object)
        .ok_or_else(|| StoreError::Invalid("patch.appearance must be an object".into()))?;
    for key in appearance.keys() {
        if key != "name" && key != "color" {
            return Err(StoreError::Invalid(format!(
                "unknown appearance setting: {key}"
            )));
        }
    }
    if appearance.is_empty() {
        return Err(StoreError::Invalid("patch.appearance is empty".into()));
    }
    let mut fields = PatchFields {
        name: None,
        color: None,
    };
    if let Some(value) = appearance.get("name") {
        fields.name = Some(match value {
            Value::Null => None,
            Value::String(name) => {
                if name.chars().count() > MAX_NAME_CHARS {
                    return Err(StoreError::Invalid(format!(
                        "project name exceeds {MAX_NAME_CHARS} characters"
                    )));
                }
                Some(name.clone())
            }
            _ => {
                return Err(StoreError::Invalid(
                    "appearance.name must be a string or null".into(),
                ));
            }
        });
    }
    if let Some(value) = appearance.get("color") {
        fields.color = Some(match value {
            Value::Null => None,
            Value::String(color) => {
                if !PROJECT_COLORS.contains(&color.as_str()) {
                    return Err(StoreError::Invalid(format!(
                        "unknown project color: {color}"
                    )));
                }
                Some(color.clone())
            }
            _ => {
                return Err(StoreError::Invalid(
                    "appearance.color must be a string or null".into(),
                ));
            }
        });
    }
    Ok(fields)
}

fn default_document() -> Value {
    json!({
        "version": PROJECT_SETTINGS_VERSION,
        "revision": 0,
        "projects": {},
    })
}

fn parse_document(text: &str) -> Option<Value> {
    if text.len() > MAX_FILE_BYTES {
        return None;
    }
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let object = value.as_object()?;
    if object.get("version").and_then(Value::as_u64) != Some(PROJECT_SETTINGS_VERSION as u64) {
        return None;
    }
    let projects = object.get("projects")?.as_object()?;
    for (key, entry) in projects {
        if key.is_empty() || key.chars().count() > MAX_PROJECT_KEY_LEN || !entry.is_object() {
            return None;
        }
        if let Some(appearance) = entry.get("appearance")
            && !appearance.is_object()
        {
            return None;
        }
    }
    Some(value)
}

fn read_optional(path: &Path) -> Result<Option<String>, StoreError> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(StoreError::Io(error.into())),
    }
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

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store(temp: &tempfile::TempDir) -> ProjectSettingsStore {
        ProjectSettingsStore::new(
            &Config::with_data_dir(
                Some(temp.path().join("agent")),
                Some(temp.path().join("data")),
                None,
            )
            .unwrap(),
        )
    }

    #[test]
    fn patch_merges_name_and_color_and_keeps_unknown_fields() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        let first = store
            .patch(
                "/repo",
                &json!({"appearance": {"name": "Frontend", "color": "blue"}}),
            )
            .unwrap();
        assert_eq!(first.revision, 1);
        assert_eq!(first.settings["appearance"]["name"], "Frontend");
        assert_eq!(first.settings["appearance"]["color"], "blue");

        let second = store
            .patch("/repo", &json!({"appearance": {"color": "green"}}))
            .unwrap();
        assert_eq!(second.revision, 2);
        assert_eq!(second.settings["appearance"]["name"], "Frontend");
        assert_eq!(second.settings["appearance"]["color"], "green");

        // Unknown stored fields survive a patch.
        let doc = store.read_document().unwrap();
        let mut raw: Value =
            serde_json::from_str(&std::fs::read_to_string(store.path()).unwrap()).unwrap();
        raw["projects"]["/repo"]["future"] = json!({"x": 1});
        std::fs::write(store.path(), serde_json::to_vec_pretty(&raw).unwrap()).unwrap();
        let third = store
            .patch("/repo", &json!({"appearance": {"name": "Web"}}))
            .unwrap();
        assert_eq!(third.settings["future"]["x"], 1);
        assert_eq!(doc["projects"]["/repo"]["appearance"]["color"], "green");
    }

    #[test]
    fn null_clears_a_field_and_empty_appearance_disappears() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        store
            .patch(
                "/repo",
                &json!({"appearance": {"name": "Frontend", "color": "blue"}}),
            )
            .unwrap();
        let cleared = store
            .patch(
                "/repo",
                &json!({"appearance": {"name": null, "color": null}}),
            )
            .unwrap();
        assert!(cleared.settings.get("appearance").is_none());
    }

    #[test]
    fn invalid_color_and_unknown_settings_are_rejected() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        assert!(
            store
                .patch("/repo", &json!({"appearance": {"color": "#ff0000"}}))
                .unwrap_err()
                .is_invalid()
        );
        assert!(
            store
                .patch("/repo", &json!({"appearance": {"unknown": 1}}))
                .unwrap_err()
                .is_invalid()
        );
        assert!(
            store
                .patch("/repo", &json!({"theme": "dark"}))
                .unwrap_err()
                .is_invalid()
        );
        assert!(
            store.read_document().unwrap()["projects"]
                .as_object()
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn corrupt_file_is_isolated_and_quarantined_on_write() {
        let temp = tempfile::tempdir().unwrap();
        let store = store(&temp);
        std::fs::create_dir_all(store.path().parent().unwrap()).unwrap();
        std::fs::write(store.path(), "{not json").unwrap();
        assert!(
            store.read_document().unwrap()["projects"]
                .as_object()
                .unwrap()
                .is_empty()
        );
        let written = store
            .patch("/repo", &json!({"appearance": {"color": "teal"}}))
            .unwrap();
        assert_eq!(written.revision, 1);
        assert_eq!(written.settings["appearance"]["color"], "teal");
    }

    #[test]
    fn legacy_project_names_move_to_project_settings() {
        let temp = tempfile::tempdir().unwrap();
        let config = Config::with_data_dir(
            Some(temp.path().join("agent")),
            Some(temp.path().join("data")),
            None,
        )
        .unwrap();
        config.ensure_data_dirs().unwrap();
        let store = ProjectSettingsStore::new(&config);
        let ui_state = config.ui_state_path();
        std::fs::write(
            &ui_state,
            json!({
                "version": 1,
                "revision": 4,
                "sessions": {},
                "projects": {},
                "projectOrder": ["/repo"],
                "projectNames": {"/repo": " Frontend ", "/empty": "   "}
            })
            .to_string(),
        )
        .unwrap();
        assert!(store.import_legacy_project_names(&ui_state).unwrap());
        assert!(!store.import_legacy_project_names(&ui_state).unwrap());
        let doc = store.read_document().unwrap();
        assert_eq!(doc["projects"]["/repo"]["appearance"]["name"], "Frontend");
        assert!(doc["projects"].get("/empty").is_none());
        let ui: Value = serde_json::from_str(&std::fs::read_to_string(&ui_state).unwrap()).unwrap();
        assert!(ui.get("projectNames").is_none());
        assert_eq!(ui["projectOrder"][0], "/repo");

        // An existing new name wins over a legacy duplicate.
        std::fs::write(
            &ui_state,
            json!({"version":1,"revision":5,"projects":{},"projectOrder":[],"projectNames":{"/repo":"Old"}}).to_string(),
        )
        .unwrap();
        assert!(store.import_legacy_project_names(&ui_state).unwrap());
        let doc = store.read_document().unwrap();
        assert_eq!(doc["projects"]["/repo"]["appearance"]["name"], "Frontend");
    }
}

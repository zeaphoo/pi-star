use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};

use crate::Config;
use crate::session::{self, SessionInfo};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedInfo {
    size: u64,
    mtime_ms: u64,
    info: SessionInfo,
    /// In-memory append cursor; never persisted.
    #[serde(skip)]
    scan: Option<Arc<session::SessionInfoState>>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct IndexFile {
    version: u32,
    entries: HashMap<String, CachedInfo>,
}

struct EntriesRef<'a>(&'a HashMap<PathBuf, Arc<CachedInfo>>);

impl Serialize for EntriesRef<'_> {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (path, entry) in self.0 {
            map.serialize_entry(path.to_string_lossy().as_ref(), entry.as_ref())?;
        }
        map.end()
    }
}

#[derive(Serialize)]
struct IndexFileRef<'a> {
    version: u32,
    entries: EntriesRef<'a>,
}

/// Delta produced by the sidebar's background discovery scan.
#[derive(Debug, Clone)]
pub struct SessionScanDelta {
    pub updated: Vec<SessionInfo>,
    pub removed: Vec<String>,
    pub version: u64,
    pub changed: bool,
}

struct RefreshResult {
    all: Vec<Arc<CachedInfo>>,
    updated: Vec<Arc<CachedInfo>>,
    removed: Vec<String>,
    version: u64,
    changed: bool,
}

/// pi-web's session index: unchanged JSONL files reuse their previous row so a
/// sidebar poll does not parse every transcript again. The index is a cache —
/// a missing, corrupt or stale file only costs a re-read.
pub struct SessionIndex {
    path: PathBuf,
    entries: Mutex<HashMap<PathBuf, Arc<CachedInfo>>>,
    dirty: AtomicBool,
    last_persist: Mutex<SystemTime>,
    /// Bumped whenever the listing's contents change. The sidebar's light poll
    /// reads it without scanning, so an unchanged catalogue costs no reload.
    version: AtomicU64,
}

impl SessionIndex {
    pub fn new(config: &Config) -> Self {
        // The old index beside pi's files is a derived cache: drop it and
        // rebuild under pi-star's own data directory.
        let _ = std::fs::remove_file(config.legacy_session_index_path());
        let path = config.session_index_path();
        let entries = load_index(&path);
        Self {
            path,
            entries: Mutex::new(entries),
            dirty: AtomicBool::new(false),
            last_persist: Mutex::new(UNIX_EPOCH),
            version: AtomicU64::new(0),
        }
    }

    /// The current listing generation. A list scan that changed something, a
    /// delete or a clear bumps it; an unchanged scan leaves it alone.
    pub fn version(&self) -> u64 {
        self.version.load(Ordering::Relaxed)
    }

    fn bump_version(&self) {
        self.version.fetch_add(1, Ordering::Relaxed);
    }

    fn refresh(&self, config: &Config, summary: bool, want_all: bool) -> RefreshResult {
        let files = session_files(&config.sessions_dir);
        let fingerprinted: Vec<(PathBuf, Option<(u64, u64)>)> = files
            .into_iter()
            .map(|path| {
                let stamp = fingerprint(&path);
                (path, stamp)
            })
            .collect();

        let mut next: HashMap<PathBuf, Arc<CachedInfo>> =
            HashMap::with_capacity(fingerprinted.len());
        let mut todo: Vec<(
            PathBuf,
            Option<(u64, u64)>,
            Option<(Arc<session::SessionInfoState>, u64)>,
        )> = Vec::new();

        // Phase 1: decide which files need parsing while copying only Arc
        // handles for unchanged rows.
        {
            let entries = self.entries.lock();
            for (path, stamp) in fingerprinted {
                if let (Some(cached), Some((size, mtime_ms))) = (entries.get(&path), stamp) {
                    let same_file = cached.size == size && cached.mtime_ms == mtime_ms;
                    let reusable =
                        same_file && (summary || cached.info.details_pending != Some(true));
                    if reusable {
                        next.insert(path, Arc::clone(cached));
                        continue;
                    }
                }
                let incremental = if summary {
                    None
                } else {
                    stamp.and_then(|(new_size, _)| {
                        entries.get(&path).and_then(|cached| {
                            if new_size > cached.size {
                                cached
                                    .scan
                                    .as_ref()
                                    .filter(|scan| scan.offset() <= cached.size)
                                    .map(|scan| (Arc::clone(scan), cached.size))
                            } else {
                                None
                            }
                        })
                    })
                };
                todo.push((path, stamp, incremental));
            }
        }

        let worker_count = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(4)
            .min(8)
            .max(1);
        let next_index = AtomicUsize::new(0);
        let parsed = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for _ in 0..worker_count {
                scope.spawn(|| {
                    loop {
                        let index = next_index.fetch_add(1, Ordering::Relaxed);
                        let Some((key, stamp, incremental)) = todo.get(index) else {
                            break;
                        };
                        let stamp = (*stamp).or_else(|| fingerprint(key));
                        let (info, scan) = if summary {
                            (session::read_header_only_info(key), None)
                        } else if let Some((old_scan, old_size)) = incremental
                            && let Some((new_size, _)) = stamp
                            && new_size > *old_size
                        {
                            let mut state = (**old_scan).clone();
                            if state.advance(key).is_ok() {
                                (Some(state.info(key)), Some(Arc::new(state)))
                            } else {
                                match session::read_session_info_state(key) {
                                    Some((info, state)) => (Some(info), Some(Arc::new(state))),
                                    None => (None, None),
                                }
                            }
                        } else {
                            match session::read_session_info_state(key) {
                                Some((info, state)) => (Some(info), Some(Arc::new(state))),
                                None => (None, None),
                            }
                        };
                        if let (Some(mut info), Some((size, mtime_ms))) = (info, stamp) {
                            // Project identity is derived from the cwd, not from
                            // this file: store rows cleared of it and attach it
                            // only when emitting a row.
                            info.clear_project();
                            parsed.lock().push((
                                key.clone(),
                                CachedInfo {
                                    size,
                                    mtime_ms,
                                    info,
                                    scan,
                                },
                            ));
                        }
                    }
                });
            }
        });

        let mut updated: Vec<Arc<CachedInfo>> = Vec::new();
        for (key, cached) in parsed.into_inner() {
            let cached = Arc::new(cached);
            next.insert(key, Arc::clone(&cached));
            updated.push(cached);
        }

        let all = if want_all {
            next.values().cloned().collect()
        } else {
            Vec::new()
        };

        let (removed, changed) = {
            let mut entries = self.entries.lock();
            let mut removed = Vec::new();
            for (path, cached) in entries.iter() {
                if !next.contains_key(path) {
                    removed.push(cached.info.id.clone());
                }
            }
            let changed = !updated.is_empty() || !removed.is_empty();
            *entries = next;
            (removed, changed)
        };

        if changed {
            self.dirty.store(true, Ordering::Relaxed);
            self.bump_version();
        }
        let version = self.version();
        self.maybe_persist();
        RefreshResult {
            all,
            updated,
            removed,
            version,
            changed,
        }
    }

    pub fn scan(&self, config: &Config, summary: bool) -> Vec<SessionInfo> {
        let result = self.refresh(config, summary, true);
        rows_to_infos(result.all)
    }

    /// Refresh the index and return only rows that changed or disappeared.
    /// Unchanged sessions incur a `stat` and no row serialization/cloning.
    pub fn scan_delta(&self, config: &Config) -> SessionScanDelta {
        let result = self.refresh(config, false, false);
        let updated = rows_to_infos(result.updated);
        SessionScanDelta {
            updated,
            removed: result.removed,
            version: result.version,
            changed: result.changed,
        }
    }

    pub fn invalidate(&self, path: &Path) {
        self.entries.lock().remove(path);
        self.dirty.store(true, Ordering::Relaxed);
        self.bump_version();
        self.maybe_persist();
    }

    pub fn clear(&self) {
        self.entries.lock().clear();
        self.dirty.store(true, Ordering::Relaxed);
        self.bump_version();
        self.maybe_persist();
    }

    fn maybe_persist(&self) {
        if !self.dirty.load(Ordering::Relaxed) {
            return;
        }
        let mut last = self.last_persist.lock();
        if last.elapsed().unwrap_or(Duration::MAX) < Duration::from_secs(5) {
            return;
        }
        *last = SystemTime::now();
        let bytes = {
            let entries = self.entries.lock();
            let file = IndexFileRef {
                // Bump when `SessionInfo` gains fields/relations the cache must not keep stale.
                // v3 stores rows without the derived project identity. v4 re-reads the
                // relation of files written before the `pi-star:` rename, which v3
                // cached as a fork. v5 also re-reads their settled status, which v4
                // took from the in-flight `pi-web:subagent-status` only. v6 writes the
                // relation's fields camelCase, as the UI reads them. v7 re-reads rows
                // cached while a session had no user message yet (the "(no messages)"
                // placeholder that later overwrote the live title). v8 re-reads rows
                // whose firstMessage was cached unbounded before the list preview was
                // capped.
                version: 8,
                entries: EntriesRef(&entries),
            };
            serde_json::to_vec(&file).ok()
        };
        if let Some(bytes) = bytes {
            let temp = self.path.with_file_name(format!(
                ".{}-{}.tmp",
                self.path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("index"),
                uuid::Uuid::new_v4()
            ));
            if std::fs::create_dir_all(self.path.parent().unwrap_or(Path::new("."))).is_ok()
                && std::fs::write(&temp, bytes).is_ok()
            {
                let _ = std::fs::rename(&temp, &self.path);
                self.dirty.store(false, Ordering::Relaxed);
            }
        }
    }
}

fn rows_to_infos(rows: Vec<Arc<CachedInfo>>) -> Vec<SessionInfo> {
    let mut sessions: Vec<SessionInfo> = rows
        .into_iter()
        .map(|entry| {
            let mut info = entry.info.clone();
            let cwd = info.cwd.clone();
            info.attach_project(&cwd);
            info
        })
        .collect();
    sessions.sort_by(|a, b| b.modified.cmp(&a.modified));
    sessions
}

fn load_index(path: &Path) -> HashMap<PathBuf, Arc<CachedInfo>> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    let Ok(file) = serde_json::from_str::<IndexFile>(&text) else {
        return HashMap::new();
    };
    if file.version != 8 {
        return HashMap::new();
    }
    file.entries
        .into_iter()
        .map(|(key, mut entry)| {
            entry.info.clear_project();
            (PathBuf::from(key), Arc::new(entry))
        })
        .collect()
}

fn session_files(sessions_dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(projects) = std::fs::read_dir(sessions_dir) else {
        return files;
    };
    for project in projects.flatten() {
        if !project.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(project.path()) else {
            continue;
        };
        for file in entries.flatten() {
            let path = file.path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("jsonl") {
                files.push(path);
            }
        }
    }
    files
}

fn fingerprint(path: &Path) -> Option<(u64, u64)> {
    let metadata = std::fs::metadata(path).ok()?;
    let mtime = metadata.modified().ok()?;
    let mtime_ms = mtime.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((metadata.len(), mtime_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_index_from_an_older_row_shape_is_dropped() {
        // A cached row keeps its file's relation until that file changes, so a
        // reader fix (the `pi-web:` subagent spellings) needs a new index version
        // or every unchanged session would keep the old row forever.
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("pi-star-session-index.json");
        let entry = json!({
            "version": 3,
            "entries": {
                "/tmp/s.jsonl": {
                    "size": 1,
                    "mtime_ms": 1,
                    "info": {"path": "/tmp/s.jsonl", "id": "s", "cwd": "/tmp",
                             "created": "2026-01-01T00:00:00.000Z",
                             "modified": "2026-01-01T00:00:00.000Z",
                             "messageCount": 1, "firstMessage": "x",
                             "relation": {"kind": "fork"}},
                },
            },
        });
        std::fs::write(&path, entry.to_string()).unwrap();
        assert!(load_index(&path).is_empty());

        let mut current = entry.clone();
        current["version"] = json!(8);
        std::fs::write(&path, current.to_string()).unwrap();
        assert_eq!(load_index(&path).len(), 1);
    }

    #[test]
    fn a_summary_scan_does_not_reuse_a_stale_row_after_the_file_grew() {
        // A details scan of a brand-new, header-only file caches "(no messages)".
        // Once the user message lands, a summary listing must not keep serving it.
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let config =
            Config::with_data_dir(Some(agent.clone()), Some(temp.path().join("data")), None)
                .unwrap();
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let dir = config.sessions_dir.join(crate::config::encode_cwd(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00.000Z_test.jsonl");
        let header = json!({"type":"session","version":3,"id":"test","timestamp":"2026-01-01T00:00:00.000Z","cwd":cwd.to_string_lossy()});
        std::fs::write(&path, format!("{}\n", header)).unwrap();

        let index = SessionIndex::new(&config);
        let sessions = index.scan(&config, false);
        assert_eq!(sessions[0].first_message, "(no messages)");
        assert_eq!(sessions[0].message_count, 0);
        assert_eq!(sessions[0].details_pending, Some(true));

        let first = json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"the real title"}});
        std::fs::write(&path, format!("{}\n{}\n", header, first)).unwrap();

        // Summary listing notices the change: header-only pending row, not the
        // stale complete "(no messages)" row.
        let sessions = index.scan(&config, true);
        assert_eq!(sessions[0].first_message, "");
        assert_eq!(sessions[0].details_pending, Some(true));

        let sessions = index.scan(&config, false);
        assert_eq!(sessions[0].first_message, "the real title");
        assert_eq!(sessions[0].message_count, 1);
        assert_eq!(sessions[0].details_pending, None);
    }

    #[test]
    fn a_long_first_message_is_capped_in_the_row() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let config =
            Config::with_data_dir(Some(agent.clone()), Some(temp.path().join("data")), None)
                .unwrap();
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let dir = config.sessions_dir.join(crate::config::encode_cwd(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00.000Z_test.jsonl");
        let header = json!({"type":"session","version":3,"id":"test","timestamp":"2026-01-01T00:00:00.000Z","cwd":cwd.to_string_lossy()});
        let long = "腾".repeat(500);
        let first = json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":long}});
        std::fs::write(&path, format!("{}\n{}\n", header, first)).unwrap();
        let index = SessionIndex::new(&config);
        let sessions = index.scan(&config, false);
        assert_eq!(sessions[0].first_message.chars().count(), 201);
        assert!(sessions[0].first_message.ends_with('…'));
    }

    #[test]
    fn rescans_only_changed_sessions() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let config =
            Config::with_data_dir(Some(agent.clone()), Some(temp.path().join("data")), None)
                .unwrap();
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let dir = config.sessions_dir.join(crate::config::encode_cwd(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00.000Z_test.jsonl");
        let header = json!({"type":"session","version":3,"id":"test","timestamp":"2026-01-01T00:00:00.000Z","cwd":cwd.to_string_lossy()});
        let first = json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":"first"}});
        std::fs::write(&path, format!("{}\n{}\n", header, first)).unwrap();
        let index = SessionIndex::new(&config);
        assert_eq!(index.version(), 0);
        let sessions = index.scan(&config, false);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].message_count, 1);
        assert_eq!(sessions[0].first_message, "first");
        let first_version = index.version();
        assert_eq!(first_version, 1, "the first scan changed the catalogue");

        // Nothing changed: the running poll must not think the list moved.
        let sessions = index.scan(&config, false);
        assert_eq!(sessions[0].message_count, 1);
        assert_eq!(index.version(), first_version);

        let second = json!({"type":"message","id":"a1","parentId":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":"second"}});
        std::fs::write(&path, format!("{}\n{}\n{}\n", header, first, second)).unwrap();
        let sessions = index.scan(&config, false);
        assert_eq!(sessions[0].message_count, 2);
        assert!(
            index.version() > first_version,
            "a changed file bumps the version"
        );
        assert!(config.session_index_path().exists());
    }

    #[test]
    fn a_delta_scan_reports_only_changed_and_removed_rows() {
        let temp = tempfile::tempdir().unwrap();
        let config = Config::with_data_dir(
            Some(temp.path().join("agent")),
            Some(temp.path().join("data")),
            None,
        )
        .unwrap();
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let dir = config.sessions_dir.join(crate::config::encode_cwd(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00.000Z_test.jsonl");
        let header = json!({"type":"session","version":3,"id":"test","timestamp":"2026-01-01T00:00:00.000Z","cwd":cwd.to_string_lossy()});
        let first = json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"first"}});
        std::fs::write(&path, format!("{}\n{}\n", header, first)).unwrap();

        let index = SessionIndex::new(&config);
        let delta = index.scan_delta(&config);
        assert!(delta.changed);
        assert_eq!(delta.updated.len(), 1);
        assert_eq!(delta.updated[0].message_count, 1);
        assert!(delta.removed.is_empty());

        let unchanged = index.scan_delta(&config);
        assert!(!unchanged.changed);
        assert!(unchanged.updated.is_empty());
        assert!(unchanged.removed.is_empty());
        assert_eq!(unchanged.version, delta.version);

        let second = json!({"type":"message","id":"a1","parentId":"u1","timestamp":"2026-01-01T00:00:02.000Z","message":{"role":"assistant","content":"second"}});
        std::fs::write(&path, format!("{}\n{}\n{}\n", header, first, second)).unwrap();
        let appended = index.scan_delta(&config);
        assert!(appended.changed);
        assert_eq!(appended.updated.len(), 1);
        assert_eq!(appended.updated[0].message_count, 2);

        std::fs::remove_file(&path).unwrap();
        let removed = index.scan_delta(&config);
        assert!(removed.changed);
        assert_eq!(removed.removed, vec!["test".to_string()]);
        assert!(removed.updated.is_empty());
    }
}

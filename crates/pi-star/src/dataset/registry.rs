//! In-memory dataset handles. A handle only holds file metadata and the
//! shallow root descriptor of a JSON document — never rows or file contents.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use parking_lot::{Mutex, MutexGuard};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::json::{self, JsonNode};
use super::table::{estimate_dataset_bytes, DatasetColumn, TableDataset};
use super::{DatasetFormat, DatasetKind};

pub const MAX_HANDLES: usize = 64;
pub const HANDLE_TTL: Duration = Duration::from_secs(600);
/// Files up to this size are materialized once per handle and reused for
/// windowed paging, sorting, filtering and search.
pub const MAX_CACHED_TABLE_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_CACHED_TABLES_PER_HANDLE: usize = 4;
const MAX_CACHED_TABLE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetInfo {
    pub id: String,
    pub path: String,
    pub format: DatasetFormat,
    pub kind: DatasetKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<DatasetColumn>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<JsonNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TableCacheKey {
    pub pointer: String,
    pub header: bool,
}

#[derive(Debug, Clone)]
struct CachedTable {
    data: Arc<TableDataset>,
    bytes: usize,
    last_used: Instant,
}

#[derive(Debug, Clone)]
struct Handle {
    info: DatasetInfo,
    cwd: String,
    last_used: Instant,
    tables: HashMap<TableCacheKey, CachedTable>,
}

pub struct DatasetRegistry {
    handles: Mutex<HashMap<String, Handle>>,
    table_loads: Mutex<()>,
}

impl Default for DatasetRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl DatasetRegistry {
    pub fn new() -> Self {
        Self {
            handles: Mutex::new(HashMap::new()),
            table_loads: Mutex::new(()),
        }
    }

    pub fn open(&self, cwd: &Path, resolved: &Path) -> Result<DatasetInfo> {
        let format = super::format_for_path(resolved)?;
        let kind = format.kind();
        let root = if format.is_json_document() {
            Some(json::root_node(resolved, format).map_err(|error| anyhow!("{error}"))?)
        } else {
            None
        };
        // Validate that a table file can be opened and is UTF-8 at least for its
        // first bytes; actual parsing happens on the page request so opening
        // never buffers a large file.
        if format.kind() == DatasetKind::Table {
            let mut file = std::fs::File::open(resolved)
                .map_err(|error| anyhow!("Could not open {}: {error}", resolved.display()))?;
            let mut probe = [0u8; 4096];
            let read = std::io::Read::read(&mut file, &mut probe)
                .map_err(|error| anyhow!("Could not read {}: {error}", resolved.display()))?;
            if let Err(error) = std::str::from_utf8(&probe[..read]) {
                // An incomplete multi-byte sequence at the probe boundary is
                // fine; invalid bytes anywhere earlier mean this is not text.
                if error.error_len().is_some() {
                    bail!("File is not valid UTF-8 text");
                }
            }
        }
        let id = handle_id(resolved);
        let info = DatasetInfo {
            id: id.clone(),
            path: resolved.to_string_lossy().to_string(),
            format,
            kind,
            columns: None,
            root,
        };
        let mut handles = self.handles.lock();
        evict(&mut handles, &id);
        handles.insert(
            id,
            Handle {
                info: info.clone(),
                cwd: cwd.to_string_lossy().to_string(),
                last_used: Instant::now(),
                tables: HashMap::new(),
            },
        );
        Ok(info)
    }

    pub fn get(&self, id: &str) -> Option<DatasetInfo> {
        let mut handles = self.handles.lock();
        handles.retain(|_, handle| handle.last_used.elapsed() < HANDLE_TTL);
        let handle = handles.get_mut(id)?;
        handle.last_used = Instant::now();
        Some(handle.info.clone())
    }

    pub fn remove(&self, id: &str) -> bool {
        self.handles.lock().remove(id).is_some()
    }

    pub fn cached_table(&self, id: &str, key: &TableCacheKey) -> Option<Arc<TableDataset>> {
        let mut handles = self.handles.lock();
        handles.retain(|_, handle| handle.last_used.elapsed() < HANDLE_TTL);
        let handle = handles.get_mut(id)?;
        handle.last_used = Instant::now();
        let cached = handle.tables.get_mut(key)?;
        cached.last_used = Instant::now();
        Some(cached.data.clone())
    }

    /// Serializes materializing a cache miss across concurrent window requests.
    pub fn lock_table_load(&self) -> MutexGuard<'_, ()> {
        self.table_loads.lock()
    }

    pub fn cache_table(&self, id: &str, key: TableCacheKey, data: Arc<TableDataset>) {
        let bytes = estimate_dataset_bytes(&data);
        if bytes > MAX_CACHED_TABLE_BYTES {
            return;
        }
        let mut handles = self.handles.lock();
        handles.retain(|_, handle| handle.last_used.elapsed() < HANDLE_TTL);
        if !handles.contains_key(id) {
            return;
        }
        // Replace an existing entry for the same query on this handle before budgeting.
        if let Some(handle) = handles.get_mut(id) {
            handle.tables.remove(&key);
        }
        while total_cached_bytes(&handles) + bytes > MAX_CACHED_TABLE_BYTES {
            let oldest = handles
                .iter()
                .flat_map(|(handle_id, handle)| {
                    handle
                        .tables
                        .iter()
                        .map(move |(key, entry)| (handle_id.clone(), key.clone(), entry.last_used))
                })
                .min_by_key(|(_, _, last_used)| *last_used)
                .map(|(handle_id, key, _)| (handle_id, key));
            let Some((handle_id, key)) = oldest else {
                break;
            };
            if let Some(handle) = handles.get_mut(&handle_id) {
                handle.tables.remove(&key);
            }
        }
        let total_after_eviction = total_cached_bytes(&handles);
        if total_after_eviction + bytes > MAX_CACHED_TABLE_BYTES {
            return;
        }
        let Some(handle) = handles.get_mut(id) else {
            return;
        };
        while handle.tables.len() >= MAX_CACHED_TABLES_PER_HANDLE {
            let oldest = handle
                .tables
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone());
            let Some(oldest) = oldest else {
                break;
            };
            handle.tables.remove(&oldest);
        }
        handle.tables.insert(
            key,
            CachedTable {
                data,
                bytes,
                last_used: Instant::now(),
            },
        );
    }

    #[allow(dead_code)]
    pub fn cwd(&self, id: &str) -> Option<String> {
        self.handles.lock().get(id).map(|handle| handle.cwd.clone())
    }

    #[allow(dead_code)]
    pub fn path(&self, id: &str) -> Option<PathBuf> {
        self.get(id).map(|info| PathBuf::from(info.path))
    }
}

fn total_cached_bytes(handles: &HashMap<String, Handle>) -> usize {
    handles
        .values()
        .flat_map(|handle| handle.tables.values())
        .map(|entry| entry.bytes)
        .sum()
}

fn handle_id(path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hex::encode(&hasher.finalize()[..8])
}

fn evict(handles: &mut HashMap<String, Handle>, incoming: &str) {
    handles.retain(|_, handle| handle.last_used.elapsed() < HANDLE_TTL);
    while handles.len() >= MAX_HANDLES {
        let oldest = handles
            .iter()
            .filter(|(id, _)| id.as_str() != incoming)
            .min_by_key(|(_, handle)| handle.last_used)
            .map(|(id, _)| id.clone());
        let Some(id) = oldest else {
            break;
        };
        handles.remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn opens_and_removes_a_dataset_handle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.csv");
        fs::write(&path, "id,name\n1,Ada\n").unwrap();
        let registry = DatasetRegistry::new();
        let info = registry.open(dir.path(), &path).unwrap();
        assert_eq!(info.format, DatasetFormat::Csv);
        assert_eq!(info.kind, DatasetKind::Table);
        assert!(registry.get(&info.id).is_some());
        assert!(registry.remove(&info.id));
        assert!(registry.get(&info.id).is_none());
    }

    #[test]
    fn json_document_open_returns_shallow_root() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.json5");
        fs::write(&path, "{ a: 1, b: [2, 3] }").unwrap();
        let registry = DatasetRegistry::new();
        let info = registry.open(dir.path(), &path).unwrap();
        assert_eq!(info.kind, DatasetKind::Json);
        let root = info.root.unwrap();
        assert_eq!(root.path, "");
        assert_eq!(root.kind, "object");
    }

    #[test]
    fn rejects_binary_table_files_on_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.csv");
        fs::write(&path, [0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]).unwrap();
        let registry = DatasetRegistry::new();
        let error = registry.open(dir.path(), &path).unwrap_err();
        assert!(error.to_string().contains("UTF-8"));
    }
}

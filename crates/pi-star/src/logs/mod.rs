//! Read-only log sources for the preview workspace: project `*.log` files and
//! the existing server-owned task output rings.
//!
//! File reads are bounded by lines, bytes and a 64 KiB per-line display cap.
//! Cursors are opaque server-issued tokens carrying the byte offset and file
//! identity so truncation or rotation is detected instead of concatenated.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine;
use serde::{Deserialize, Serialize};

pub const MAX_DISCOVERY_DEPTH: usize = 4;
pub const MAX_DISCOVERY_FILES: usize = 200;
pub const MAX_LINES: usize = 1000;
pub const MAX_BYTES: usize = 256 * 1024;
pub const MAX_LINE_BYTES: usize = 64 * 1024;
pub const DEFAULT_TAIL: usize = 256 * 1024;

const SKIPPED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "venv",
    ".venv",
    "__pycache__",
    "pods",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".gradle",
    ".fodelta",
];

#[derive(Debug)]
pub enum LogError {
    BadRequest(String),
    Forbidden(String),
    NotFound(String),
    Unsupported(String),
    Internal(String),
}

impl std::fmt::Display for LogError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadRequest(message)
            | Self::Forbidden(message)
            | Self::NotFound(message)
            | Self::Unsupported(message)
            | Self::Internal(message) => formatter.write_str(message),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogFile {
    /// Relative to the project root, with `/` separators.
    pub path: String,
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileLogRead {
    pub source: &'static str,
    pub path: String,
    pub lines: Vec<LogLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partial: Option<String>,
    pub cursor: String,
    pub eof: bool,
    pub has_more: bool,
    pub truncated: bool,
    pub reset: bool,
    pub file: FileMeta,
}

#[derive(Debug, Clone)]
struct FileStamp {
    size: u64,
    mtime_ns: u64,
    file_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FileCursor {
    v: u8,
    o: u64,
    s: u64,
    m: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
}

fn encode_cursor(cursor: &FileCursor) -> String {
    let bytes = serde_json::to_vec(cursor).unwrap_or_default();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn decode_cursor(raw: &str) -> Result<FileCursor, LogError> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| LogError::BadRequest("Invalid cursor".to_string()))?;
    let cursor: FileCursor = serde_json::from_slice(&bytes)
        .map_err(|_| LogError::BadRequest("Invalid cursor".to_string()))?;
    if cursor.v != 1 {
        return Err(LogError::BadRequest("Invalid cursor".to_string()));
    }
    Ok(cursor)
}

fn stamp_from_metadata(meta: &std::fs::Metadata) -> FileStamp {
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos().min(u64::MAX as u128) as u64)
        .unwrap_or(0);
    #[cfg(unix)]
    let file_id = {
        use std::os::unix::fs::MetadataExt;
        Some(format!("{}:{}", meta.dev(), meta.ino()))
    };
    #[cfg(not(unix))]
    let file_id = None;
    FileStamp {
        size: meta.len(),
        mtime_ns,
        file_id,
    }
}

fn modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn path_within(target: &Path, root: &Path) -> bool {
    if cfg!(windows) {
        let target = target.to_string_lossy().replace('\\', "/").to_lowercase();
        let root = root.to_string_lossy().replace('\\', "/").to_lowercase();
        target == root || target.starts_with(&format!("{root}/"))
    } else {
        target == root || target.starts_with(root)
    }
}

fn is_skipped_dir(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    SKIPPED_DIRS.contains(&name.to_ascii_lowercase().as_str())
}

/// Discover `*.log` files within a project root, bounded by depth and count.
pub fn discover(root: &Path) -> Vec<LogFile> {
    let canonical_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut out = Vec::new();
    walk(&canonical_root, &canonical_root, 0, &mut out);
    out.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    out.truncate(MAX_DISCOVERY_FILES);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<LogFile>) {
    if depth > MAX_DISCOVERY_DEPTH || out.len() >= MAX_DISCOVERY_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_DISCOVERY_FILES {
            return;
        }
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if !is_skipped_dir(name) && depth < MAX_DISCOVERY_DEPTH {
                walk(root, &path, depth + 1, out);
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("log"))
        {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        out.push(LogFile {
            path: relative,
            size: metadata.len(),
            modified_at: modified_ms(&metadata),
        });
    }
}

/// Resolve a user-supplied or discovered log path against a project root.
pub fn resolve_log_path(root: &Path, requested: &str) -> Result<(PathBuf, String), LogError> {
    let requested = requested.trim();
    if requested.is_empty() {
        return Err(LogError::BadRequest("A log path is required".to_string()));
    }
    let requested_path = Path::new(requested);
    for component in requested_path.components() {
        if matches!(component, Component::ParentDir) {
            return Err(LogError::Forbidden("Access denied".to_string()));
        }
    }
    let canonical_root = std::fs::canonicalize(root)
        .map_err(|_| LogError::NotFound("Project directory not found".to_string()))?;
    let candidate = if requested_path.is_absolute() {
        requested_path.to_path_buf()
    } else {
        canonical_root.join(requested_path)
    };
    // Absolute paths outside the root are refused before canonicalizing, so a
    // missing file outside cannot become a path oracle.
    if requested_path.is_absolute() && !path_within(&candidate, &canonical_root) {
        return Err(LogError::Forbidden("Access denied".to_string()));
    }
    let resolved = std::fs::canonicalize(&candidate)
        .map_err(|_| LogError::NotFound("Log file not found".to_string()))?;
    if !path_within(&resolved, &canonical_root) {
        return Err(LogError::Forbidden("Access denied".to_string()));
    }
    let metadata = std::fs::metadata(&resolved)
        .map_err(|_| LogError::NotFound("Log file not found".to_string()))?;
    if !metadata.is_file() {
        return Err(LogError::BadRequest("Not a regular file".to_string()));
    }
    let relative = resolved
        .strip_prefix(&canonical_root)
        .unwrap_or(&resolved)
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    Ok((resolved, relative))
}

/// Display a line's bytes after cutting at a valid UTF-8 boundary.
fn display_line(line: &str, cap: usize) -> (String, bool) {
    if line.len() <= cap {
        return (line.to_string(), false);
    }
    let mut end = cap.min(line.len());
    while end > 0 && !line.is_char_boundary(end) {
        end -= 1;
    }
    (line[..end].to_string(), true)
}

fn append_capped(target: &mut Vec<u8>, part: &str, cap: usize, truncated: &mut bool) {
    if target.len() >= cap {
        if !part.is_empty() {
            *truncated = true;
        }
        return;
    }
    let remaining = cap - target.len();
    if part.len() > remaining {
        *truncated = true;
    }
    let mut end = remaining.min(part.len());
    while end > 0 && !part.is_char_boundary(end) {
        end -= 1;
    }
    target.extend_from_slice(&part.as_bytes()[..end]);
}

#[derive(Debug)]
struct ChunkRead {
    lines: Vec<LogLine>,
    partial: Option<String>,
    cursor: u64,
    truncated: bool,
    eof: bool,
    has_more: bool,
}

fn read_tail_window(
    file: &mut File,
    size: u64,
    tail: usize,
    max_lines: usize,
    max_bytes: usize,
) -> Result<ChunkRead, LogError> {
    let start = size.saturating_sub(tail as u64);
    file.seek(SeekFrom::Start(start))
        .map_err(|_| LogError::Internal("Could not read log file".to_string()))?;
    let mut raw = Vec::new();
    file.take(size - start)
        .read_to_end(&mut raw)
        .map_err(|_| LogError::Internal("Could not read log file".to_string()))?;
    if raw.contains(&0) {
        return Err(LogError::Unsupported(
            "File is binary or not text".to_string(),
        ));
    }
    let mut skip = 0usize;
    if start > 0 {
        while skip < raw.len() && (0x80..=0xBF).contains(&raw[skip]) {
            skip += 1;
        }
    }
    let slice = &raw[skip..];
    let valid_end = match std::str::from_utf8(slice) {
        Ok(_) => slice.len(),
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => {
            return Err(LogError::Unsupported(
                "File is binary or not text".to_string(),
            ));
        }
    };
    let text = std::str::from_utf8(&slice[..valid_end])
        .map_err(|_| LogError::Unsupported("File is binary or not text".to_string()))?;
    if text.as_bytes().contains(&0) {
        return Err(LogError::Unsupported(
            "File is binary or not text".to_string(),
        ));
    }
    let mut effective_start = start + skip as u64;
    let mut body = text;
    // A tail window may begin mid-line: drop that partial first line.
    if start > 0 {
        if let Some(newline) = body.find('\n') {
            body = &body[newline + 1..];
            effective_start += newline as u64 + 1;
        }
    }
    let complete_end = body.rfind('\n').map(|index| index + 1).unwrap_or(0);
    let complete = if complete_end > 0 {
        body[..complete_end]
            .strip_suffix('\n')
            .unwrap_or(&body[..complete_end])
    } else {
        ""
    };
    let mut all = Vec::new();
    if complete_end > 0 {
        for raw_line in complete.split('\n') {
            let (line, truncated) = display_line(raw_line, MAX_LINE_BYTES);
            all.push(LogLine {
                text: line,
                truncated,
            });
        }
    }
    let total_lines = all.len();
    let mut chosen = Vec::new();
    let mut used = 0usize;
    for mut line in all.into_iter().rev() {
        if chosen.len() >= max_lines {
            break;
        }
        if !chosen.is_empty() && used + line.text.len() > max_bytes {
            break;
        }
        if chosen.is_empty() && line.text.len() > max_bytes {
            let (text, cut) = display_line(&line.text, max_bytes);
            line.text = text;
            line.truncated = line.truncated || cut;
        }
        used += line.text.len();
        chosen.push(line);
    }
    chosen.reverse();
    let partial_raw = &body[complete_end..];
    let partial = if partial_raw.is_empty() {
        None
    } else {
        let (text, _) = display_line(partial_raw, MAX_LINE_BYTES);
        Some(text)
    };
    let cursor = if partial.is_some() {
        effective_start + complete_end as u64
    } else {
        effective_start + body.len() as u64
    };
    let truncated =
        start > 0 || chosen.len() < total_lines || chosen.iter().any(|line| line.truncated);
    Ok(ChunkRead {
        lines: chosen,
        partial,
        cursor,
        truncated,
        eof: true,
        has_more: false,
    })
}

fn read_incremental(
    file: &mut File,
    offset: u64,
    end: u64,
    max_lines: usize,
    max_bytes: usize,
) -> Result<ChunkRead, LogError> {
    if offset >= end {
        return Ok(ChunkRead {
            lines: Vec::new(),
            partial: None,
            cursor: offset,
            truncated: false,
            eof: true,
            has_more: false,
        });
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| LogError::Internal("Could not read log file".to_string()))?;
    let mut remaining = end - offset;
    let mut buffer = [0u8; 8192];
    let mut carry: Vec<u8> = Vec::new();
    let mut lines: Vec<LogLine> = Vec::new();
    let mut used = 0usize;
    let mut line_display: Vec<u8> = Vec::new();
    let mut line_truncated = false;
    let mut line_raw_len: u64 = 0;
    let mut committed = offset;
    let mut stopped_early = false;
    let mut global_truncated = false;

    'read: while remaining > 0 {
        let want = remaining.min(buffer.len() as u64) as usize;
        let n = file
            .read(&mut buffer[..want])
            .map_err(|_| LogError::Internal("Could not read log file".to_string()))?;
        if n == 0 {
            break;
        }
        remaining -= n as u64;
        let mut combined = std::mem::take(&mut carry);
        combined.extend_from_slice(&buffer[..n]);
        if combined.contains(&0) {
            return Err(LogError::Unsupported(
                "File is binary or not text".to_string(),
            ));
        }
        let valid_end = match std::str::from_utf8(&combined) {
            Ok(_) => combined.len(),
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            Err(_) => {
                return Err(LogError::Unsupported(
                    "File is binary or not text".to_string(),
                ));
            }
        };
        if combined[valid_end..].contains(&0) {
            return Err(LogError::Unsupported(
                "File is binary or not text".to_string(),
            ));
        }
        carry.extend_from_slice(&combined[valid_end..]);
        let valid = std::str::from_utf8(&combined[..valid_end])
            .map_err(|_| LogError::Unsupported("File is binary or not text".to_string()))?;
        let mut rest = valid;
        while !rest.is_empty() {
            if let Some(newline) = rest.find('\n') {
                let part = &rest[..newline];
                append_capped(&mut line_display, part, MAX_LINE_BYTES, &mut line_truncated);
                line_raw_len += part.len() as u64;
                let text = String::from_utf8_lossy(&line_display).into_owned();
                let remaining_bytes = max_bytes.saturating_sub(used);
                let can_commit =
                    lines.len() < max_lines && (lines.is_empty() || text.len() <= remaining_bytes);
                if !can_commit {
                    stopped_early = true;
                    global_truncated = true;
                    break 'read;
                }
                used = used.saturating_add(text.len());
                global_truncated |= line_truncated || line_raw_len > MAX_LINE_BYTES as u64;
                lines.push(LogLine {
                    text,
                    truncated: line_truncated || line_raw_len > MAX_LINE_BYTES as u64,
                });
                committed += line_raw_len + 1;
                line_display.clear();
                line_truncated = false;
                line_raw_len = 0;
                rest = &rest[newline + 1..];
            } else {
                append_capped(&mut line_display, rest, MAX_LINE_BYTES, &mut line_truncated);
                line_raw_len += rest.len() as u64;
                rest = "";
            }
        }
    }

    if stopped_early {
        return Ok(ChunkRead {
            lines,
            partial: None,
            cursor: committed,
            truncated: global_truncated,
            eof: false,
            has_more: true,
        });
    }

    let partial = if line_raw_len > 0 || !line_display.is_empty() {
        let text = String::from_utf8_lossy(&line_display).into_owned();
        Some(text)
    } else {
        None
    };
    let cursor = if partial.is_some() {
        committed
    } else {
        committed
    };
    Ok(ChunkRead {
        lines,
        partial,
        cursor,
        truncated: global_truncated || line_truncated,
        eof: true,
        has_more: false,
    })
}

/// Read a bounded tail window or an incremental chunk of one project log file.
pub fn read_file(
    root: &Path,
    requested: &str,
    cursor: Option<&str>,
    tail: Option<usize>,
    max_lines: Option<usize>,
) -> Result<FileLogRead, LogError> {
    let (path, relative) = resolve_log_path(root, requested)?;
    let mut file =
        File::open(&path).map_err(|_| LogError::NotFound("Log file not found".to_string()))?;
    let metadata = file
        .metadata()
        .map_err(|_| LogError::Internal("Could not read log file".to_string()))?;
    if !metadata.is_file() {
        return Err(LogError::BadRequest("Not a regular file".to_string()));
    }
    let stamp = stamp_from_metadata(&metadata);
    let tail = tail.unwrap_or(DEFAULT_TAIL).clamp(1, MAX_BYTES);
    let max_lines = max_lines.unwrap_or(MAX_LINES).clamp(1, MAX_LINES);
    let max_bytes = MAX_BYTES;

    let mut reset = false;
    let chunk = if let Some(raw_cursor) = cursor {
        let cursor = decode_cursor(raw_cursor)?;
        let id_changed = cursor.id != stamp.file_id;
        let shrunk = stamp.size < cursor.s || stamp.size < cursor.o;
        let went_back = stamp.mtime_ns < cursor.m;
        if id_changed || shrunk || went_back {
            reset = true;
            read_tail_window(&mut file, stamp.size, tail, max_lines, max_bytes)?
        } else {
            read_incremental(&mut file, cursor.o, stamp.size, max_lines, max_bytes)?
        }
    } else {
        read_tail_window(&mut file, stamp.size, tail, max_lines, max_bytes)?
    };

    let new_cursor = encode_cursor(&FileCursor {
        v: 1,
        o: chunk.cursor,
        s: stamp.size,
        m: stamp.mtime_ns,
        id: stamp.file_id.clone(),
    });
    Ok(FileLogRead {
        source: "file",
        path: relative,
        lines: chunk.lines,
        partial: chunk.partial,
        cursor: new_cursor,
        eof: chunk.eof,
        has_more: chunk.has_more,
        truncated: chunk.truncated || reset,
        reset,
        file: FileMeta {
            size: stamp.size,
            modified_at: modified_ms(&metadata),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    fn write(dir: &Path, name: &str, text: &str) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn discovery_skips_dependencies_and_build_output() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "logs/app.log", "hello\n");
        write(root, "dist/build.log", "no\n");
        write(root, "node_modules/pkg/debug.log", "no\n");
        write(root, "notes.txt", "not a log\n");
        let files = discover(root);
        let paths = files
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>();
        assert_eq!(paths, vec!["logs/app.log"]);
    }

    #[test]
    fn discovery_limits_depth_and_count() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "a/b/c/d/deep.log", "deep\n");
        write(root, "a/b/c/d/e/too-deep.log", "no\n");
        let files = discover(root);
        assert!(files.iter().any(|file| file.path.ends_with("deep.log")));
        assert!(!files.iter().any(|file| file.path.contains("too-deep")));

        let many_dir = tempfile::tempdir().unwrap();
        let many_root = many_dir.path();
        for index in 0..(MAX_DISCOVERY_FILES + 10) {
            write(many_root, &format!("many/{index:04}.log"), "x\n");
        }
        let files = discover(many_root);
        assert_eq!(files.len(), MAX_DISCOVERY_FILES);
    }

    #[test]
    fn resolve_rejects_parent_escape_absolute_outside_and_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(&root).unwrap();
        let outside = write(dir.path(), "outside.log", "secret\n");
        write(&root, "logs/ok.log", "inside\n");
        assert!(resolve_log_path(&root, "logs/ok.log").is_ok());
        assert!(matches!(
            resolve_log_path(&root, "../outside.log"),
            Err(LogError::Forbidden(_))
        ));
        assert!(matches!(
            resolve_log_path(&root, outside.to_str().unwrap()),
            Err(LogError::Forbidden(_))
        ));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("escape.log")).unwrap();
            assert!(matches!(
                resolve_log_path(&root, "escape.log"),
                Err(LogError::Forbidden(_))
            ));
        }
        assert!(matches!(
            resolve_log_path(&root, "logs"),
            Err(LogError::BadRequest(_))
        ));
        assert!(matches!(
            resolve_log_path(&root, "missing.log"),
            Err(LogError::NotFound(_))
        ));
    }

    #[test]
    fn file_tail_and_incremental_follow_use_cursors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = write(
            root,
            "app.log",
            &(0..2500).map(|i| format!("line {i}\n")).collect::<String>(),
        );
        let first = read_file(root, "app.log", None, Some(4096), Some(1000)).unwrap();
        assert!(!first.lines.is_empty());
        assert!(first.truncated);
        assert!(first.eof);
        assert_eq!(first.path, "app.log");
        let last = first.lines.last().unwrap().text.clone();
        assert_eq!(last, "line 2499");

        // Append a new line; only it comes back from the cursor.
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "after").unwrap();
        let next = read_file(root, "app.log", Some(&first.cursor), None, Some(10)).unwrap();
        assert_eq!(
            next.lines
                .iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>(),
            vec!["after"]
        );
        assert!(!next.reset);
        assert!(!next.truncated);
        let empty = read_file(root, "app.log", Some(&next.cursor), None, Some(10)).unwrap();
        assert!(empty.lines.is_empty());
        assert!(empty.eof);
    }

    #[test]
    fn partial_line_waits_for_newline_without_duplicating() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = write(root, "app.log", "first\npart");
        let first = read_file(root, "app.log", None, None, Some(10)).unwrap();
        assert_eq!(first.lines[0].text, "first");
        assert_eq!(first.partial.as_deref(), Some("part"));
        let second = read_file(root, "app.log", Some(&first.cursor), None, Some(10)).unwrap();
        assert!(second.lines.is_empty());
        assert_eq!(second.partial.as_deref(), Some("part"));
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "ial").unwrap();
        let third = read_file(root, "app.log", Some(&second.cursor), None, Some(10)).unwrap();
        assert_eq!(third.lines[0].text, "partial");
        assert!(third.partial.is_none());
    }

    #[test]
    fn long_lines_truncate_on_character_boundary_and_advance() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let long = "界".repeat(MAX_LINE_BYTES / 3 + 100);
        write(root, "long.log", &format!("{long}\nnext\n"));
        let read = read_file(root, "long.log", None, None, Some(10)).unwrap();
        assert_eq!(read.lines.len(), 2);
        assert!(read.lines[0].truncated);
        assert!(read.lines[0].text.len() <= MAX_LINE_BYTES);
        assert!(read.lines[0].text.chars().all(|c| c == '界'));
        assert_eq!(read.lines[1].text, "next");
    }

    #[test]
    fn non_utf8_and_nul_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "nul.log", "ok\0bad\n");
        assert!(matches!(
            read_file(root, "nul.log", None, None, None),
            Err(LogError::Unsupported(_))
        ));
        std::fs::write(root.join("bad.log"), [0xff, 0xfe, b'\n']).unwrap();
        assert!(matches!(
            read_file(root, "bad.log", None, None, None),
            Err(LogError::Unsupported(_))
        ));
    }

    #[test]
    fn truncation_and_rotation_return_reset() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = write(root, "app.log", "one\ntwo\nthree\n");
        let first = read_file(root, "app.log", None, None, Some(10)).unwrap();
        assert_eq!(first.lines.len(), 3);
        // Append is not rotation.
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"four\n")
            .unwrap();
        let append = read_file(root, "app.log", Some(&first.cursor), None, Some(10)).unwrap();
        assert!(!append.reset);
        assert_eq!(append.lines[0].text, "four");
        // Truncation resets.
        fs::write(&path, "new\n").unwrap();
        let reset = read_file(root, "app.log", Some(&append.cursor), None, Some(10)).unwrap();
        assert!(reset.reset);
        assert!(reset.truncated);
        assert_eq!(reset.lines[0].text, "new");
        // Rename rotation resets through the file identity.
        let rotated = root.join("app.log.1");
        fs::rename(&path, &rotated).unwrap();
        fs::write(&path, "fresh\n").unwrap();
        let after_rotate = read_file(root, "app.log", Some(&reset.cursor), None, Some(10)).unwrap();
        assert!(after_rotate.reset);
        assert_eq!(after_rotate.lines[0].text, "fresh");
    }

    #[test]
    fn invalid_cursor_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "app.log", "x\n");
        assert!(matches!(
            read_file(root, "app.log", Some("not-a-cursor"), None, None),
            Err(LogError::BadRequest(_))
        ));
    }
}

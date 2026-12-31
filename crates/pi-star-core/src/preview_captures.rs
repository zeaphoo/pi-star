//! Temporary preview screenshots stored under `<data_dir>/tmp/preview-captures`.
//!
//! Captures are disposable: they are never the source of truth for sessions or
//! indexes, the directory may be deleted at any time, and every save recreates
//! it on demand.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Utc};

use crate::config::{Config, ensure_private_dir};

pub const MAX_CAPTURE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_DIMENSION: u32 = 8192;
pub const RETENTION: Duration = Duration::from_secs(24 * 60 * 60);
pub const MAX_FILES: usize = 50;
pub const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;

const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const IHDR_CHUNK_TYPE: &[u8; 4] = b"IHDR";
/// Minimum bytes needed for the signature plus a complete IHDR chunk.
const MIN_PNG_HEADER_BYTES: usize = 8 + 4 + 4 + 13 + 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PngInfo {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedCapture {
    pub path: PathBuf,
    pub name: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
}

/// Validate the PNG signature and IHDR dimensions without decoding pixels.
pub fn validate_png(bytes: &[u8]) -> Result<PngInfo> {
    if bytes.len() > MAX_CAPTURE_BYTES {
        bail!("PNG exceeds the 10 MiB limit");
    }
    if bytes.len() < MIN_PNG_HEADER_BYTES {
        bail!("PNG is truncated before IHDR");
    }
    if &bytes[..8] != PNG_SIGNATURE {
        bail!("invalid PNG signature");
    }
    let chunk_length = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if chunk_length != 13 || &bytes[12..16] != IHDR_CHUNK_TYPE {
        bail!("invalid PNG IHDR chunk");
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if !(1..=MAX_DIMENSION).contains(&width) || !(1..=MAX_DIMENSION).contains(&height) {
        bail!("PNG dimensions must be between 1 and {MAX_DIMENSION} pixels");
    }
    Ok(PngInfo { width, height })
}

/// Save a validated PNG atomically under the configured capture directory.
pub fn save_capture(config: &Config, png: &[u8]) -> Result<SavedCapture> {
    let info = validate_png(png)?;
    let data_dir = absolute_path(&config.data_dir);
    let tmp_dir = absolute_path(&config.tmp_dir());
    let dir = absolute_path(&config.preview_captures_dir());
    ensure_private_dir(&data_dir)?;
    ensure_private_dir(&tmp_dir)?;
    ensure_private_dir(&dir)?;

    if let Err(error) = cleanup_preview_captures(&dir) {
        tracing::warn!(%error, path = %dir.display(), "could not clean preview captures before save");
    }

    let mut name = None;
    for _ in 0..8 {
        let candidate = new_capture_name();
        if !dir.join(&candidate).exists() {
            name = Some(candidate);
            break;
        }
    }
    let name = name.context("could not allocate a unique preview capture name")?;
    write_capture_atomic(&dir, &name, png)?;

    if let Err(error) = cleanup_preview_captures(&dir) {
        tracing::warn!(%error, path = %dir.display(), "could not clean preview captures after save");
    }

    Ok(SavedCapture {
        path: dir.join(&name),
        name,
        bytes: png.len() as u64,
        width: info.width,
        height: info.height,
    })
}

/// Delete expired captures and enforce the file-count and total-size caps.
///
/// Missing directories are fine (captures are created on demand). Individual
/// deletion errors are collected and reported, but callers saving captures
/// treat cleanup as best-effort.
pub fn cleanup_preview_captures(dir: &Path) -> Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(error).with_context(|| format!("read directory {}", dir.display()));
        }
    };
    let now = SystemTime::now();
    let mut first_error: Option<anyhow::Error> = None;
    let mut record_error = |error: anyhow::Error| {
        if first_error.is_none() {
            first_error = Some(error);
        }
    };
    let mut kept: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                record_error(anyhow::Error::new(error).context("read preview capture entry"));
                continue;
            }
        };
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(error) => {
                record_error(
                    anyhow::Error::new(error)
                        .context(format!("metadata for {}", entry.path().display())),
                );
                continue;
            }
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(now);
        let expired = now
            .duration_since(modified)
            .is_ok_and(|age| age > RETENTION);
        if expired {
            if let Err(error) = fs::remove_file(entry.path()) {
                record_error(
                    anyhow::Error::new(error)
                        .context(format!("remove expired capture {}", entry.path().display())),
                );
            }
        } else {
            kept.push((entry.path(), metadata.len(), modified));
        }
    }

    kept.sort_by(|left, right| left.2.cmp(&right.2).then_with(|| left.0.cmp(&right.0)));
    let mut count = kept.len();
    let mut total = kept
        .iter()
        .fold(0u64, |sum, entry| sum.saturating_add(entry.1));
    for (path, bytes, _) in kept {
        if count <= MAX_FILES && total <= MAX_TOTAL_BYTES {
            break;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                count = count.saturating_sub(1);
                total = total.saturating_sub(bytes);
            }
            Err(error) => {
                record_error(
                    anyhow::Error::new(error)
                        .context(format!("remove old capture {}", path.display())),
                );
            }
        }
    }

    if let Some(error) = first_error {
        Err(error)
    } else {
        Ok(())
    }
}

fn write_capture_atomic(dir: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let target = dir.join(name);
    let temp = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<()> {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temp)
            .with_context(|| format!("create temporary capture {}", temp.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .with_context(|| format!("secure temporary capture {}", temp.display()))?;
        }
        file.write_all(bytes)
            .with_context(|| format!("write temporary capture {}", temp.display()))?;
        file.sync_all()
            .with_context(|| format!("sync temporary capture {}", temp.display()))?;
        drop(file);
        fs::rename(&temp, &target)
            .with_context(|| format!("finalize preview capture {}", target.display()))?;
        #[cfg(unix)]
        if let Ok(dir_handle) = File::open(dir) {
            let _ = dir_handle.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn new_capture_name() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    capture_filename(Utc::now(), &id[..8])
}

fn capture_filename(now: DateTime<Utc>, short_id: &str) -> String {
    format!(
        "preview-capture-{}-{short_id}.png",
        now.format("%Y%m%d-%H%M%S")
    )
}

fn absolute_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    use chrono::TimeZone;

    fn png_header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(MIN_PNG_HEADER_BYTES);
        bytes.extend_from_slice(PNG_SIGNATURE);
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(IHDR_CHUNK_TYPE);
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        bytes
    }

    fn test_config(temp: &tempfile::TempDir) -> Config {
        Config::with_data_dir(
            Some(temp.path().join("agent")),
            Some(temp.path().join("data")),
            None,
        )
        .unwrap()
    }

    fn set_mtime(path: &Path, when: SystemTime) {
        let file = OpenOptions::new().write(true).open(path).unwrap();
        file.set_times(fs::FileTimes::new().set_modified(when))
            .unwrap();
    }

    #[test]
    fn png_validation_checks_signature_ihdr_and_dimensions() {
        let info = validate_png(&png_header(2, 3)).unwrap();
        assert_eq!(
            info,
            PngInfo {
                width: 2,
                height: 3
            }
        );
        assert_eq!(
            validate_png(&png_header(1, MAX_DIMENSION)).unwrap(),
            PngInfo {
                width: 1,
                height: MAX_DIMENSION
            }
        );

        let mut wrong_signature = png_header(1, 1);
        wrong_signature[1] = b'X';
        assert!(validate_png(&wrong_signature).is_err());
        assert!(validate_png(&png_header(1, 1)[..24]).is_err());

        let mut wrong_chunk = png_header(1, 1);
        wrong_chunk[12..16].copy_from_slice(b"IDAT");
        assert!(validate_png(&wrong_chunk).is_err());

        let mut wrong_length = png_header(1, 1);
        wrong_length[8..12].copy_from_slice(&12u32.to_be_bytes());
        assert!(validate_png(&wrong_length).is_err());

        for (width, height) in [
            (0, 1),
            (1, 0),
            (MAX_DIMENSION + 1, 1),
            (1, MAX_DIMENSION + 1),
        ] {
            assert!(
                validate_png(&png_header(width, height)).is_err(),
                "{width}x{height} must be rejected"
            );
        }
    }

    #[test]
    fn capture_filenames_use_utc_timestamp_and_short_id() {
        let now = Utc.with_ymd_and_hms(2026, 1, 2, 3, 4, 5).unwrap();
        assert_eq!(
            capture_filename(now, "ab12cd34"),
            "preview-capture-20260102-030405-ab12cd34.png"
        );
        let generated = new_capture_name();
        assert!(generated.starts_with("preview-capture-"));
        assert!(generated.ends_with(".png"));
        let stem = generated
            .strip_prefix("preview-capture-")
            .and_then(|value| value.strip_suffix(".png"))
            .unwrap();
        assert_eq!(stem.len(), 15 + 1 + 8, "{generated}");
        let timestamp = &stem[..15];
        assert_eq!(&stem[15..16], "-", "{generated}");
        let id = &stem[16..];
        assert!(
            timestamp
                .chars()
                .enumerate()
                .all(|(index, ch)| if index == 8 {
                    ch == '-'
                } else {
                    ch.is_ascii_digit()
                }),
            "{generated}"
        );
        assert_eq!(id.len(), 8, "{generated}");
        assert!(id.chars().all(|ch| ch.is_ascii_hexdigit()), "{generated}");
    }

    #[test]
    fn save_capture_writes_private_file_and_reports_metadata() {
        let temp = tempfile::tempdir().unwrap();
        let config = test_config(&temp);
        let png = png_header(2, 3);
        let saved = save_capture(&config, &png).unwrap();
        assert_eq!(saved.bytes, png.len() as u64);
        assert_eq!(saved.width, 2);
        assert_eq!(saved.height, 3);
        assert_eq!(
            saved.name,
            saved.path.file_name().unwrap().to_string_lossy()
        );
        let dir = config.preview_captures_dir();
        assert_eq!(saved.path.parent(), Some(dir.as_path()));
        assert!(saved.path.is_absolute());
        assert!(saved.path.starts_with(&config.data_dir));
        assert_eq!(fs::read(&saved.path).unwrap(), png);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            let file_mode = fs::metadata(&saved.path).unwrap().permissions().mode() & 0o777;
            assert_eq!(file_mode, 0o600);
        }
    }

    #[test]
    fn save_capture_rejects_invalid_png_without_creating_files() {
        let temp = tempfile::tempdir().unwrap();
        let config = test_config(&temp);
        assert!(save_capture(&config, b"not a png").is_err());
        assert!(!config.preview_captures_dir().exists());
    }

    #[test]
    fn cleanup_removes_expired_files_and_keeps_fresh_ones() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("preview-captures");
        fs::create_dir_all(&dir).unwrap();
        let now = SystemTime::now();
        let stale = dir.join("stale.png");
        let fresh = dir.join("fresh.png");
        fs::write(&stale, b"old").unwrap();
        fs::write(&fresh, b"new").unwrap();
        set_mtime(&stale, now - Duration::from_secs(25 * 60 * 60));
        set_mtime(&fresh, now - Duration::from_secs(60));

        cleanup_preview_captures(&dir).unwrap();
        assert!(!stale.exists());
        assert!(fresh.exists());
    }

    #[test]
    fn cleanup_removes_oldest_files_over_count_limit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("preview-captures");
        fs::create_dir_all(&dir).unwrap();
        let now = SystemTime::now();
        for index in 0..(MAX_FILES + 5) {
            let path = dir.join(format!("capture-{index:02}.png"));
            fs::write(&path, b"x").unwrap();
            let when = now - Duration::from_secs(3600) + Duration::from_secs(index as u64);
            set_mtime(&path, when);
        }

        cleanup_preview_captures(&dir).unwrap();
        let remaining: BTreeSet<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(remaining.len(), MAX_FILES);
        for index in 0..5 {
            assert!(
                !remaining.contains(&format!("capture-{index:02}.png")),
                "oldest file {index} should be removed"
            );
        }
        for index in 5..(MAX_FILES + 5) {
            assert!(
                remaining.contains(&format!("capture-{index:02}.png")),
                "newer file {index} should remain"
            );
        }
    }

    #[test]
    fn cleanup_removes_oldest_files_over_size_limit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("preview-captures");
        fs::create_dir_all(&dir).unwrap();
        let now = SystemTime::now();
        let each = 12 * 1024 * 1024u64;
        for index in 0..5 {
            let path = dir.join(format!("capture-{index:02}.png"));
            let file = File::create(&path).unwrap();
            file.set_len(each).unwrap();
            drop(file);
            let when = now - Duration::from_secs(3000) + Duration::from_secs(index as u64);
            set_mtime(&path, when);
        }

        cleanup_preview_captures(&dir).unwrap();
        assert!(!dir.join("capture-00.png").exists());
        for index in 1..5 {
            assert!(dir.join(format!("capture-{index:02}.png")).exists());
        }
    }

    #[test]
    fn save_cleans_expired_and_overflowing_captures() {
        let temp = tempfile::tempdir().unwrap();
        let config = test_config(&temp);
        config.ensure_data_dirs().unwrap();
        let dir = config.preview_captures_dir();
        fs::create_dir_all(&dir).unwrap();
        let now = SystemTime::now();
        let stale = dir.join("stale.png");
        fs::write(&stale, b"old").unwrap();
        set_mtime(&stale, now - Duration::from_secs(25 * 60 * 60));

        for index in 0..MAX_FILES {
            let path = dir.join(format!("old-{index:02}.png"));
            fs::write(&path, b"x").unwrap();
            let when = now - Duration::from_secs(3600) + Duration::from_secs(index as u64);
            set_mtime(&path, when);
        }

        let saved = save_capture(&config, &png_header(1, 1)).unwrap();
        assert!(!stale.exists());
        assert!(!dir.join("old-00.png").exists());
        assert!(saved.path.is_file());
        let count = fs::read_dir(&dir).unwrap().count();
        assert_eq!(count, MAX_FILES);
    }

    #[test]
    fn atomic_write_failure_leaves_no_temporary_file() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("preview-captures");
        fs::create_dir_all(&dir).unwrap();
        // A directory at the target name makes rename fail after the temporary
        // file has been written and synced.
        fs::create_dir(dir.join("blocked.png")).unwrap();
        assert!(write_capture_atomic(&dir, "blocked.png", b"png").is_err());
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["blocked.png".to_string()]);
    }

    #[test]
    fn save_recreates_deleted_capture_and_tmp_directories() {
        let temp = tempfile::tempdir().unwrap();
        let config = test_config(&temp);
        let png = png_header(1, 1);
        let first = save_capture(&config, &png).unwrap();
        assert!(first.path.is_file());

        fs::remove_dir_all(config.preview_captures_dir()).unwrap();
        let second = save_capture(&config, &png).unwrap();
        assert!(second.path.is_file());

        fs::remove_dir_all(config.tmp_dir()).unwrap();
        let third = save_capture(&config, &png).unwrap();
        assert!(third.path.is_file());
        assert!(config.preview_captures_dir().is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(config.tmp_dir()).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
            let mode = fs::metadata(config.preview_captures_dir())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700);
        }
    }

    #[test]
    fn cleanup_tolerates_missing_and_invalid_paths() {
        let temp = tempfile::tempdir().unwrap();
        assert!(cleanup_preview_captures(&temp.path().join("missing")).is_ok());
        let file = temp.path().join("not-a-dir");
        fs::write(&file, b"x").unwrap();
        assert!(cleanup_preview_captures(&file).is_err());
    }
}

//! Read-only dataset browsing for the preview workspace.
//!
//! A dataset is a project data file (CSV/TSV or one of the JSON family) that is
//! read in bounded chunks instead of being loaded whole. This first layer owns
//! the format registry, discovery and the path checks every read goes through.

pub mod csv;
pub mod json;
pub mod registry;
pub mod table;

use std::path::{Component, Path, PathBuf};

use anyhow::{Result, anyhow, bail};
use serde::Serialize;

/// How deep discovery walks below the project root (directories, not files).
pub const MAX_DISCOVERY_DEPTH: usize = 4;
/// The most files discovery returns in one response.
pub const MAX_DISCOVERY_FILES: usize = 200;

/// Directories that hold dependencies or build output, never project data.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DatasetFormat {
    Csv,
    Tsv,
    Json,
    Jsonl,
    Ndjson,
    Jsonc,
    Json5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DatasetKind {
    Table,
    Json,
}

impl DatasetFormat {
    /// The format an extension (without the dot, any case) names, if any.
    pub fn from_extension(extension: &str) -> Option<Self> {
        match extension.to_ascii_lowercase().as_str() {
            "csv" => Some(Self::Csv),
            "tsv" => Some(Self::Tsv),
            "json" => Some(Self::Json),
            "jsonl" => Some(Self::Jsonl),
            "ndjson" => Some(Self::Ndjson),
            "jsonc" => Some(Self::Jsonc),
            "json5" => Some(Self::Json5),
            _ => None,
        }
    }

    pub fn from_path(path: &Path) -> Option<Self> {
        let extension = path.extension()?.to_str()?;
        Self::from_extension(extension)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Tsv => "tsv",
            Self::Json => "json",
            Self::Jsonl => "jsonl",
            Self::Ndjson => "ndjson",
            Self::Jsonc => "jsonc",
            Self::Json5 => "json5",
        }
    }

    /// Delimited and JSONL files are row tables; JSON-family documents are trees.
    pub fn kind(self) -> DatasetKind {
        match self {
            Self::Csv | Self::Tsv | Self::Jsonl | Self::Ndjson => DatasetKind::Table,
            Self::Json | Self::Jsonc | Self::Json5 => DatasetKind::Json,
        }
    }

    pub fn is_delimited(self) -> bool {
        matches!(self, Self::Csv | Self::Tsv)
    }

    pub fn is_json_document(self) -> bool {
        matches!(self, Self::Json | Self::Jsonc | Self::Json5)
    }

    pub fn is_json_lines(self) -> bool {
        matches!(self, Self::Jsonl | Self::Ndjson)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetFile {
    /// Relative to the project root, with `/` separators.
    pub path: String,
    pub format: DatasetFormat,
    pub size: u64,
    pub modified_at: i64,
}

/// The dataset format a path names; an unknown extension is an error rather
/// than something guessed from the file's contents.
pub fn format_for_path(path: &Path) -> Result<DatasetFormat> {
    DatasetFormat::from_path(path)
        .ok_or_else(|| anyhow!("Unsupported dataset format: {}", path.display()))
}

/// Resolve a requested dataset path against a project root.
///
/// The request may be relative to `cwd` or absolute, but every form is held to
/// the same rules: `..` is refused, the resolved symlinks must still land
/// inside `cwd`, and the file must have a supported extension.
pub fn resolve_dataset_path(cwd: &Path, requested: &Path) -> Result<PathBuf> {
    if requested.as_os_str().is_empty() {
        bail!("A dataset path is required");
    }
    for component in requested.components() {
        if matches!(component, Component::ParentDir) {
            bail!(
                "Dataset path must not contain '..': {}",
                requested.display()
            );
        }
    }
    format_for_path(requested)?;

    let root = std::fs::canonicalize(cwd)
        .map_err(|_| anyhow!("Project directory not found: {}", cwd.display()))?;
    if !root.is_dir() {
        bail!("Project root is not a directory: {}", cwd.display());
    }

    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        root.join(requested)
    };
    let resolved = std::fs::canonicalize(&candidate)
        .map_err(|_| anyhow!("Dataset file not found: {}", requested.display()))?;
    if !resolved.is_file() {
        bail!("Not a file: {}", requested.display());
    }
    if !path_within(&resolved, &root) {
        bail!(
            "Dataset path is outside the project root: {}",
            requested.display()
        );
    }
    Ok(resolved)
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

// ── Discovery ───────────────────────────────────────────────────────────────

/// The data files a project already has, relative to its root.
pub fn discover(root: &Path) -> Vec<DatasetFile> {
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out.truncate(MAX_DISCOVERY_FILES);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<DatasetFile>) {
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
        // Never follow a link out of the project while listing it.
        if file_type.is_symlink() {
            continue;
        }
        if name.starts_with('.') {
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
        let Some(format) = DatasetFormat::from_path(&path) else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        out.push(DatasetFile {
            path: relative,
            format,
            size: metadata.len(),
            modified_at: metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as i64)
                .unwrap_or_default(),
        });
    }
}

fn is_skipped_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SKIPPED_DIRS.iter().any(|skipped| lower == *skipped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn project() -> TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn recognizes_supported_extensions_case_insensitively() {
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.csv")),
            Some(DatasetFormat::Csv)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("A.TSV")),
            Some(DatasetFormat::Tsv)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.json")),
            Some(DatasetFormat::Json)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.jsonl")),
            Some(DatasetFormat::Jsonl)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.ndjson")),
            Some(DatasetFormat::Ndjson)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.jsonc")),
            Some(DatasetFormat::Jsonc)
        );
        assert_eq!(
            DatasetFormat::from_path(Path::new("a.json5")),
            Some(DatasetFormat::Json5)
        );
        assert_eq!(DatasetFormat::from_path(Path::new("csv")), None);
        assert_eq!(DatasetFormat::from_path(Path::new("a.txt")), None);
        assert_eq!(DatasetFormat::from_path(Path::new("a.xlsx")), None);
        assert_eq!(DatasetFormat::Csv.kind(), DatasetKind::Table);
        assert_eq!(DatasetFormat::Json5.kind(), DatasetKind::Json);
        assert_eq!(DatasetFormat::Json5.as_str(), "json5");
    }

    #[test]
    fn discovery_finds_data_files_and_skips_dependencies_and_build_output() {
        let dir = project();
        let root = dir.path();
        for (path, body) in [
            ("data/orders.csv", "id,total\n1,5\n"),
            ("data/events.jsonl", "{\"a\":1}\n"),
            ("config/app.json5", "{a: 1}\n"),
            ("notes.txt", "not data\n"),
            ("archive.xlsx", "zipped\n"),
            ("node_modules/pkg/data.csv", "a\n1\n"),
            ("dist/data.json", "{}\n"),
            ("build/data.tsv", "a\tb\n"),
            ("target/debug/data.jsonl", "{}\n"),
            (".git/data.csv", "a\n1\n"),
            (".cache/data.json", "{}\n"),
            (".hidden/data.csv", "a\n1\n"),
            ("a/b/c/d/deep.csv", "a\n1\n"),
            ("a/b/c/d/e/too-deep.csv", "a\n1\n"),
        ] {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, body).unwrap();
        }

        let files = discover(root);
        let paths: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "a/b/c/d/deep.csv",
                "config/app.json5",
                "data/events.jsonl",
                "data/orders.csv"
            ]
        );
        let orders = files
            .iter()
            .find(|file| file.path == "data/orders.csv")
            .unwrap();
        assert_eq!(orders.format, DatasetFormat::Csv);
        assert_eq!(orders.size, 13);
        assert!(orders.modified_at > 0);
        let events = files
            .iter()
            .find(|file| file.path == "data/events.jsonl")
            .unwrap();
        assert_eq!(events.format, DatasetFormat::Jsonl);
        let app = files
            .iter()
            .find(|file| file.path == "config/app.json5")
            .unwrap();
        assert_eq!(app.format, DatasetFormat::Json5);
    }

    #[test]
    fn discovery_caps_the_number_of_files() {
        let dir = project();
        let root = dir.path();
        for index in 0..(MAX_DISCOVERY_FILES + 5) {
            std::fs::write(root.join(format!("file-{index:03}.csv")), "a\n1\n").unwrap();
        }
        let files = discover(root);
        assert_eq!(files.len(), MAX_DISCOVERY_FILES);
    }

    #[test]
    fn unknown_extensions_are_rejected() {
        let dir = project();
        let root = dir.path();
        std::fs::write(root.join("notes.txt"), "hello\n").unwrap();
        std::fs::write(root.join("archive.xlsx"), "zip\n").unwrap();
        std::fs::write(root.join("table.csv"), "a\n1\n").unwrap();

        let error = resolve_dataset_path(root, Path::new("notes.txt")).unwrap_err();
        assert!(error.to_string().contains("Unsupported dataset format"));
        let error = resolve_dataset_path(root, Path::new("archive.xlsx")).unwrap_err();
        assert!(error.to_string().contains("Unsupported dataset format"));
        assert_eq!(
            resolve_dataset_path(root, Path::new("table.csv")).unwrap(),
            std::fs::canonicalize(root.join("table.csv")).unwrap()
        );
    }

    #[test]
    fn parent_traversal_is_rejected() {
        let dir = project();
        let outside_dir = project();
        let root = dir.path();
        let outside = outside_dir.path().join("outside.csv");
        std::fs::create_dir_all(root.join("data")).unwrap();
        std::fs::write(root.join("data/in.csv"), "a\n1\n").unwrap();
        std::fs::write(&outside, "a\n1\n").unwrap();
        let relative_outside = format!(
            "../{}/outside.csv",
            outside_dir.path().file_name().unwrap().to_string_lossy()
        );

        for requested in [
            relative_outside.as_str(),
            "data/../../outside.csv",
            "data/../in.csv",
        ] {
            let error = resolve_dataset_path(root, Path::new(requested)).unwrap_err();
            assert!(error.to_string().contains(".."), "{requested}: {error}");
        }
    }

    #[test]
    fn absolute_paths_outside_the_project_are_rejected() {
        let dir = project();
        let outside_dir = project();
        let root = dir.path();
        let outside = outside_dir.path().join("secret.csv");
        std::fs::write(&outside, "secret\n").unwrap();
        std::fs::write(root.join("inside.csv"), "a\n1\n").unwrap();

        let error = resolve_dataset_path(root, &outside).unwrap_err();
        assert!(
            error.to_string().contains("outside the project root"),
            "{error}"
        );
        assert_eq!(
            resolve_dataset_path(root, &root.join("inside.csv")).unwrap(),
            std::fs::canonicalize(root.join("inside.csv")).unwrap()
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escapes_are_rejected() {
        use std::os::unix::fs::symlink;

        let dir = project();
        let outside_dir = project();
        let root = dir.path();
        let outside = outside_dir.path().join("secret.csv");
        std::fs::write(&outside, "secret\n").unwrap();
        symlink(&outside, root.join("escape.csv")).unwrap();
        symlink(outside_dir.path(), root.join("escape-dir")).unwrap();

        let error = resolve_dataset_path(root, Path::new("escape.csv")).unwrap_err();
        assert!(
            error.to_string().contains("outside the project root"),
            "{error}"
        );
        let error = resolve_dataset_path(root, Path::new("escape-dir/secret.csv")).unwrap_err();
        assert!(
            error.to_string().contains("outside the project root"),
            "{error}"
        );
        assert!(discover(root).is_empty());
    }
}

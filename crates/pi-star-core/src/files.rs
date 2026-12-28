use std::cmp::Ordering;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use pi_star_tools::utils::process::output_with_timeout;
use std::time::Duration;
use std::time::SystemTime;

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const TEXT_PREVIEW_MAX_BYTES: u64 = 256 * 1024;
/// The largest file the in-place editor reads or writes (ADR-style limit).
pub const MAX_TEXT_EDIT_BYTES: u64 = 4 * 1024 * 1024;
pub const IMAGE_PREVIEW_MAX_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_UPLOAD_TOTAL_BYTES: usize = 100 * 1024 * 1024;
const MAX_INDEX_FILES: usize = 5000;
const MAX_INDEX_WALK: usize = 50_000;
const MAX_WALK_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outside_link_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outside_link_encloses: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    pub entries: Vec<FileEntry>,
    pub path: String,
    /// How many entries the directory has after the hidden filter, before paging.
    pub total: usize,
    /// Where this page starts in the sorted listing.
    pub offset: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextChunk {
    pub content: String,
    pub next_offset: u64,
    pub truncated: bool,
    pub binary: bool,
    pub language: String,
    pub size: u64,
    pub mtime: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub size: u64,
    pub mtime: String,
    pub language: String,
    pub mime: String,
    pub preview_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIndexEntry {
    pub path: String,
    pub is_dir: bool,
}

pub fn list_directory(dir: &Path, show_hidden: bool) -> Result<FileList> {
    list_directory_page(dir, show_hidden, 0, None)
}

/// One page of a directory listing, sorted before slicing so every page of a
/// stable directory agrees. `limit: None` keeps the whole listing for older
/// callers; the explorer asks for a page, so a directory with hundreds of
/// thousands of entries cannot build that many rows in the browser.
pub fn list_directory_page(
    dir: &Path,
    show_hidden: bool,
    offset: usize,
    limit: Option<usize>,
) -> Result<FileList> {
    let metadata = fs::metadata(dir).with_context(|| format!("stat {}", dir.display()))?;
    if !metadata.is_dir() {
        return Err(anyhow!("Not a directory"));
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == ".DS_Store" {
            continue;
        }
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        let is_symlink = metadata.file_type().is_symlink();
        let target_metadata = if is_symlink {
            fs::metadata(&path).ok()
        } else {
            Some(metadata.clone())
        };
        let Some(target_metadata) = target_metadata else {
            continue;
        };
        let is_dir = target_metadata.is_dir();
        let hidden = if !show_hidden && is_hidden_name(&name) {
            continue;
        } else {
            None
        };
        entries.push(FileEntry {
            name,
            is_dir,
            size: if is_dir { 0 } else { target_metadata.len() },
            modified: target_metadata
                .modified()
                .ok()
                .map(crate::session::format_time)
                .unwrap_or_default(),
            hidden,
            outside_link_target: None,
            outside_link_encloses: None,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| compare_file_names(&a.name, &b.name))
    });
    let total = entries.len();
    let entries = match limit {
        Some(limit) => entries.into_iter().skip(offset).take(limit).collect(),
        None if offset > 0 => entries.into_iter().skip(offset).collect(),
        None => entries,
    };
    Ok(FileList {
        entries,
        path: dir.to_string_lossy().into_owned(),
        total,
        offset,
    })
}

/// Natural, case-blind file name order, matching the browser's
/// `compareFileNames()`: digit runs compare by value (`step2` before `step10`),
/// other text ignores case, and names the comparison holds equal (`README` and
/// `readme`, `01` and `1`) fall back to their code units.
pub fn compare_file_names(a: &str, b: &str) -> Ordering {
    let mut left = 0;
    let mut right = 0;
    while left < a.len() && right < b.len() {
        let (left_digits, left_chunk) = next_name_chunk(a, &mut left);
        let (right_digits, right_chunk) = next_name_chunk(b, &mut right);
        let order = match (left_digits, right_digits) {
            (true, true) => {
                let left_num = left_chunk.trim_start_matches('0');
                let right_num = right_chunk.trim_start_matches('0');
                left_num
                    .len()
                    .cmp(&right_num.len())
                    .then_with(|| left_num.cmp(right_num))
            }
            (false, false) => left_chunk
                .chars()
                .flat_map(char::to_lowercase)
                .cmp(right_chunk.chars().flat_map(char::to_lowercase)),
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.cmp(b)
}

fn next_name_chunk<'a>(name: &'a str, index: &mut usize) -> (bool, &'a str) {
    let rest = &name[*index..];
    let digits = rest.chars().next().is_some_and(|ch| ch.is_ascii_digit());
    let mut end = 0;
    for ch in rest.chars() {
        if ch.is_ascii_digit() == digits {
            end += ch.len_utf8();
        } else {
            break;
        }
    }
    *index += end;
    (digits, &rest[..end])
}

fn is_hidden_name(name: &str) -> bool {
    matches!(
        name,
        "node_modules"
            | ".git"
            | ".next"
            | "dist"
            | "build"
            | "__pycache__"
            | ".turbo"
            | ".cache"
            | "coverage"
            | ".pytest_cache"
            | ".mypy_cache"
            | "target"
            | "vendor"
            | ".DS_Store"
    )
}

pub fn file_meta(path: &Path) -> Result<FileMeta> {
    let metadata = fs::metadata(path)?;
    let language = language_for(path).to_string();
    // Every text file reports text/plain, as pi-web does: a guessed type such
    // as `video/vnd.dlna.mpeg-tts` for `.ts` says nothing useful about source.
    let mime = media_mime_for(path).unwrap_or("text/plain").to_string();
    let preview_kind = match extension(path).as_deref() {
        Some("pdf") => Some("pdf".to_string()),
        Some("docx") => Some("docx".to_string()),
        _ => None,
    };
    Ok(FileMeta {
        size: metadata.len(),
        mtime: metadata
            .modified()
            .ok()
            .map(crate::session::format_time)
            .unwrap_or_default(),
        language,
        mime,
        preview_kind,
    })
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum TextEncoding {
    Utf8,
    Utf16Le,
    Utf16Be,
}

fn text_encoding(header: &[u8]) -> TextEncoding {
    match header {
        [0xff, 0xfe, ..] => TextEncoding::Utf16Le,
        [0xfe, 0xff, ..] => TextEncoding::Utf16Be,
        _ => TextEncoding::Utf8,
    }
}

/// The whole file the in-place editor may edit, or why it may not.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEditRead {
    pub editable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_ending: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mixed_line_endings: Option<bool>,
    pub bom: bool,
}

impl TextEditRead {
    fn blocked(reason: &str) -> Self {
        Self {
            editable: false,
            reason: Some(reason.to_string()),
            text: None,
            sha256: None,
            size: None,
            line_ending: None,
            mixed_line_endings: None,
            bom: false,
        }
    }
}

/// A save's answer: the bytes now on disk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEditWrite {
    pub sha256: String,
    pub size: u64,
}

/// A refused save, with the status and reason the route answers with.
#[derive(Debug)]
pub struct EditWriteError {
    pub status: u16,
    pub reason: &'static str,
    pub message: String,
    pub sha256: Option<String>,
}

impl EditWriteError {
    fn new(status: u16, reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            reason,
            message: message.into(),
            sha256: None,
        }
    }
}

impl std::fmt::Display for EditWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for EditWriteError {}

/// A file or any ancestor named `.git` is metadata, never an edit target.
pub fn refuse_git_path(path: &Path) -> Result<()> {
    for component in path.components() {
        if let std::path::Component::Normal(name) = component
            && let Some(name) = name.to_str()
            && is_git_name(name)
        {
            return Err(anyhow!("Refusing to touch .git"));
        }
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Count CRLF, LF and lone-CR line breaks in `bytes`.
fn line_break_counts(bytes: &[u8]) -> (usize, usize, usize) {
    let mut crlf = 0;
    let mut lf = 0;
    let mut cr = 0;
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'\r' if bytes.get(index + 1) == Some(&b'\n') => {
                crlf += 1;
                index += 2;
            }
            b'\r' => {
                cr += 1;
                index += 1;
            }
            b'\n' => {
                lf += 1;
                index += 1;
            }
            _ => index += 1,
        }
    }
    (crlf, lf, cr)
}

/// The file's majority line ending: CRLF only when it outnumbers every LF
/// (a lone CR counts as LF). Ties and files without a line break are LF.
fn dominant_line_ending(bytes: &[u8]) -> &'static str {
    let (crlf, lf, cr) = line_break_counts(bytes);
    if crlf > lf + cr { "crlf" } else { "lf" }
}

fn normalize_line_endings(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// Read one whole existing text file for the editor (up to 4 MiB).
pub fn read_text_for_edit(path: &Path) -> TextEditRead {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return TextEditRead::blocked("access");
    };
    if metadata.file_type().is_symlink() {
        return TextEditRead::blocked("symlink");
    }
    if !metadata.is_file() {
        return TextEditRead::blocked("access");
    }
    if refuse_git_path(path).is_err() {
        return TextEditRead::blocked("access");
    }
    if metadata.len() > MAX_TEXT_EDIT_BYTES {
        return TextEditRead::blocked("size");
    }
    let Ok(bytes) = fs::read(path) else {
        return TextEditRead::blocked("access");
    };
    if bytes.len() as u64 > MAX_TEXT_EDIT_BYTES {
        return TextEditRead::blocked("size");
    }
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        return TextEditRead::blocked("encoding");
    }
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let body = if bom { &bytes[3..] } else { &bytes[..] };
    let Ok(text) = std::str::from_utf8(body) else {
        return TextEditRead::blocked("encoding");
    };
    if text.as_bytes().contains(&0) {
        return TextEditRead::blocked("binary");
    }
    let (crlf, lf, cr) = line_break_counts(body);
    TextEditRead {
        editable: true,
        reason: None,
        text: Some(normalize_line_endings(text)),
        sha256: Some(sha256_hex(&bytes)),
        size: Some(bytes.len() as u64),
        line_ending: Some(dominant_line_ending(body).to_string()),
        mixed_line_endings: Some(crlf > 0 && lf + cr > 0),
        bom,
    }
}

/// Save `text` (LF only) over an existing text file, refusing a file that
/// changed since `base` was read. The original file's majority line ending and
/// BOM are written back.
pub fn write_text_edit(path: &Path, text: &str, base: &str) -> Result<TextEditWrite> {
    if text.contains('\r') {
        return Err(EditWriteError::new(400, "invalid", "Text must use LF line breaks").into());
    }
    if text.len() as u64 > MAX_TEXT_EDIT_BYTES {
        return Err(EditWriteError::new(413, "size", "Text is too large to save here").into());
    }
    crate::file_lock::with_lock(path, true, || {
        write_text_edit_locked(path, text, base).map_err(Into::into)
    })
}

fn write_text_edit_locked(
    path: &Path,
    text: &str,
    base: &str,
) -> Result<TextEditWrite, EditWriteError> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| EditWriteError::new(404, "missing", "The file no longer exists"))?;
    if metadata.file_type().is_symlink() {
        return Err(EditWriteError::new(
            400,
            "symlink",
            "Refusing to edit a symbolic link",
        ));
    }
    if !metadata.is_file() {
        return Err(EditWriteError::new(400, "access", "Not a regular file"));
    }
    if refuse_git_path(path).is_err() {
        return Err(EditWriteError::new(403, "access", "Refusing to edit .git"));
    }
    let current =
        fs::read(path).map_err(|error| EditWriteError::new(500, "access", error.to_string()))?;
    let current_hash = sha256_hex(&current);
    if !current_hash.eq_ignore_ascii_case(base) {
        let mut error = EditWriteError::new(409, "conflict", "The file changed on disk");
        error.sha256 = Some(current_hash);
        return Err(error);
    }
    if current.len() as u64 > MAX_TEXT_EDIT_BYTES {
        return Err(EditWriteError::new(
            413,
            "size",
            "The file is too large to edit here",
        ));
    }
    let bom = current.starts_with(&[0xef, 0xbb, 0xbf]);
    let body = if bom { &current[3..] } else { &current[..] };
    let line_ending = dominant_line_ending(body);
    let mut encoded = Vec::with_capacity(text.len() + 3);
    if bom {
        encoded.extend_from_slice(&[0xef, 0xbb, 0xbf]);
    }
    if line_ending == "crlf" {
        encoded.extend_from_slice(text.replace('\n', "\r\n").as_bytes());
    } else {
        encoded.extend_from_slice(text.as_bytes());
    }
    let parent = path
        .parent()
        .ok_or_else(|| EditWriteError::new(400, "access", "Invalid path"))?;
    let temp = parent.join(format!(".pi-edit-{}", uuid::Uuid::new_v4()));
    let write_temp = || -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        file.write_all(&encoded)?;
        file.sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                &temp,
                fs::Permissions::from_mode(metadata.permissions().mode()),
            )?;
        }
        Ok(())
    };
    if let Err(error) = write_temp() {
        let _ = fs::remove_file(&temp);
        return Err(EditWriteError::new(500, "access", error.to_string()));
    }
    // Agent tools, a shell command or an external editor do not take this
    // lock, by design: an online edit must never pause or fail an agent. Read
    // the file once more just before the rename, so a write that landed while
    // the temp file was staged is a conflict rather than a silent overwrite.
    let latest = match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.file_type().is_symlink() && metadata.is_file() => fs::read(path),
        _ => {
            let _ = fs::remove_file(&temp);
            return Err(EditWriteError::new(
                409,
                "conflict",
                "The file changed on disk",
            ));
        }
    };
    let latest = match latest {
        Ok(bytes) => bytes,
        Err(_) => {
            let _ = fs::remove_file(&temp);
            return Err(EditWriteError::new(
                409,
                "conflict",
                "The file changed on disk",
            ));
        }
    };
    let latest_hash = sha256_hex(&latest);
    if !latest_hash.eq_ignore_ascii_case(base) {
        let _ = fs::remove_file(&temp);
        let mut error = EditWriteError::new(409, "conflict", "The file changed on disk");
        error.sha256 = Some(latest_hash);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(EditWriteError::new(500, "access", error.to_string()));
    }
    Ok(TextEditWrite {
        sha256: sha256_hex(&encoded),
        size: encoded.len() as u64,
    })
}

pub fn read_text_chunk(path: &Path, offset: u64) -> Result<TextChunk> {
    let mut file = fs::File::open(path)?;
    let metadata = file.metadata()?;
    if offset > metadata.len() {
        return Err(anyhow!("Invalid text preview offset"));
    }
    let mut header = [0u8; 2];
    let _ = file.read(&mut header);
    file.seek(SeekFrom::Start(offset))?;
    let mut buffer =
        vec![0u8; TEXT_PREVIEW_MAX_BYTES.min(metadata.len().saturating_sub(offset)) as usize];
    let bytes_read = file.read(&mut buffer)?;
    buffer.truncate(bytes_read);
    let binary = offset == 0 && looks_binary(&buffer);
    if binary {
        return Ok(TextChunk {
            content: String::new(),
            next_offset: 0,
            truncated: false,
            binary: true,
            language: language_for(path).to_string(),
            size: metadata.len(),
            mtime: metadata
                .modified()
                .ok()
                .map(crate::session::format_time)
                .unwrap_or_default(),
        });
    }
    let encoding = text_encoding(&header);
    let at_end = offset + buffer.len() as u64 >= metadata.len();
    let mut end = buffer.len();
    if encoding != TextEncoding::Utf8 {
        // UTF-16 code units are two bytes. At a cut, consume whole units and
        // leave a high surrogate for the next chunk rather than splitting it.
        end -= end % 2;
        if !at_end && end >= 2 {
            let last = match encoding {
                TextEncoding::Utf16Le => u16::from_le_bytes([buffer[end - 2], buffer[end - 1]]),
                TextEncoding::Utf16Be => u16::from_be_bytes([buffer[end - 2], buffer[end - 1]]),
                TextEncoding::Utf8 => unreachable!(),
            };
            if (0xd800..=0xdbff).contains(&last) {
                end -= 2;
            }
        }
    } else if !at_end {
        while end > 0 && (buffer[end - 1] & 0xc0) == 0x80 {
            end -= 1;
        }
        if end > 0 {
            let lead = buffer[end - 1];
            let needed = if (lead & 0xf8) == 0xf0 {
                4
            } else if (lead & 0xf0) == 0xe0 {
                3
            } else if (lead & 0xe0) == 0xc0 {
                2
            } else {
                1
            };
            if needed > buffer.len() - (end - 1) {
                end -= 1;
            }
        }
    }
    let content = match encoding {
        TextEncoding::Utf8 => String::from_utf8_lossy(&buffer[..end]).into_owned(),
        TextEncoding::Utf16Le | TextEncoding::Utf16Be => {
            // The byte order mark is not text; skip it on the first chunk.
            let start = if offset == 0 && end >= 2 { 2 } else { 0 };
            let units = buffer[start..end]
                .chunks_exact(2)
                .map(|pair| match encoding {
                    TextEncoding::Utf16Le => u16::from_le_bytes([pair[0], pair[1]]),
                    TextEncoding::Utf16Be => u16::from_be_bytes([pair[0], pair[1]]),
                    TextEncoding::Utf8 => unreachable!(),
                })
                .collect::<Vec<u16>>();
            String::from_utf16_lossy(&units)
        }
    };
    let next_offset = if at_end {
        // A malformed final odd byte is consumed but not shown.
        metadata.len()
    } else {
        offset + end as u64
    };
    Ok(TextChunk {
        language: language_for_content(path, &content).to_string(),
        content,
        next_offset,
        truncated: next_offset < metadata.len(),
        binary: false,
        size: metadata.len(),
        mtime: metadata
            .modified()
            .ok()
            .map(crate::session::format_time)
            .unwrap_or_default(),
    })
}

fn looks_binary(buffer: &[u8]) -> bool {
    if buffer.starts_with(&[0xff, 0xfe]) || buffer.starts_with(&[0xfe, 0xff]) {
        return false;
    }
    buffer.iter().take(8000).any(|byte| *byte == 0)
}

pub fn language_for(path: &Path) -> &'static str {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name == "dockerfile" || name.starts_with("dockerfile.") {
        return "dockerfile";
    }
    if name == "containerfile" || name.starts_with("containerfile.") {
        return "dockerfile";
    }
    if name == ".env" || name.starts_with(".env.") {
        return "bash";
    }
    if name == "makefile" || name == "gnumakefile" {
        return "makefile";
    }
    // Files whose whole name matters. A dotfile has no extension, so the
    // extension match below can never see .gitignore, .editorconfig or a lock
    // file such as Cargo.lock.
    match name.as_str() {
        ".gitignore" | ".dockerignore" | ".npmignore" | ".eslintignore" | ".prettierignore"
        | ".bashrc" | ".bash_profile" | ".zshrc" | ".profile" => return "bash",
        ".vimrc" | ".gvimrc" => return "vim",
        ".editorconfig" | ".npmrc" | ".yarnrc" | ".gitattributes" | ".gitmodules" => {
            return "ini";
        }
        ".babelrc" | ".eslintrc" | ".prettierrc" | ".stylelintrc" => return "json",
        "cargo.lock" => return "toml",
        "cmakelists.txt" => return "cmake",
        "gemfile" | "rakefile" | "vagrantfile" | "podfile" | "brewfile" | "fastfile"
        | "guardfile" => return "ruby",
        "justfile" | "taskfile" => return "makefile",
        _ => {}
    }
    match extension(path).as_deref() {
        Some("ts" | "mts" | "cts") => "typescript",
        Some("tsx") => "tsx",
        Some("js" | "mjs" | "cjs") => "javascript",
        Some("jsx") => "jsx",
        Some("py") => "python",
        Some("rb") => "ruby",
        Some("php") => "php",
        Some("lua") => "lua",
        Some("pl") => "perl",
        Some("r") => "r",
        Some("go") => "go",
        Some("rs") => "rust",
        Some("java") => "java",
        Some("kt" | "kts") => "kotlin",
        Some("swift") => "swift",
        Some("scala") => "scala",
        Some("groovy" | "gradle") => "groovy",
        Some("dart") => "dart",
        Some("zig") => "zig",
        Some("c" | "h") => "c",
        Some("cpp" | "cxx" | "cc" | "hpp" | "hxx") => "cpp",
        Some("cs") => "csharp",
        Some("mm") => "objectivec",
        Some("ex" | "exs") => "elixir",
        Some("hs") => "haskell",
        Some("ml") => "ocaml",
        Some("clj") => "clojure",
        Some("nix") => "nix",
        Some("html" | "htm") => "html",
        Some("vue" | "svelte" | "astro") => "markup",
        Some("hbs" | "handlebars" | "mustache") => "handlebars",
        Some("css") => "css",
        Some("scss") => "scss",
        Some("less") => "less",
        Some("json" | "jsonl" | "jsonc" | "json5") => "json",
        Some("yaml" | "yml") => "yaml",
        Some("toml") => "toml",
        Some("ini" | "cfg" | "properties") => "ini",
        Some("xml" | "plist") => "xml",
        Some("md" | "mdx") => "markdown",
        Some("tex") => "latex",
        Some("sh" | "bash" | "zsh" | "fish" | "env" | "gitignore") => "bash",
        Some("ps1" | "psm1") => "powershell",
        Some("bat" | "cmd") => "batch",
        Some("sql") => "sql",
        Some("graphql" | "gql") => "graphql",
        Some("proto") => "protobuf",
        Some("tf" | "tfvars" | "hcl") => "hcl",
        Some("diff" | "patch") => "diff",
        Some("http") => "http",
        Some("pdf") => "pdf",
        Some("docx") => "word",
        _ => "text",
    }
}

/// Language for a text chunk. The path decides most files; for an extensionless
/// script or a config file with no useful extension, the first line/content is
/// the only clue (a shebang, an XML/HTML prolog, or a JSON document).
pub fn language_for_content(path: &Path, content: &str) -> &'static str {
    let by_path = language_for(path);
    if by_path != "text" {
        return by_path;
    }

    let first_line = content.lines().next().unwrap_or("").trim_start();
    if let Some(shebang) = first_line.strip_prefix("#!") {
        let shebang = shebang.to_ascii_lowercase();
        if shebang.contains("python") {
            return "python";
        }
        if shebang.contains("node") || shebang.contains("deno") || shebang.contains("bun") {
            return "javascript";
        }
        if shebang.contains("ruby") {
            return "ruby";
        }
        if shebang.contains("perl") {
            return "perl";
        }
        if shebang.contains("php") {
            return "php";
        }
        if shebang.contains("pwsh") || shebang.contains("powershell") {
            return "powershell";
        }
        if shebang.contains("lua") {
            return "lua";
        }
        if shebang.contains("rscript") {
            return "r";
        }
        if shebang.contains("bash")
            || shebang.contains("zsh")
            || shebang.contains("fish")
            || shebang.contains("/sh")
            || shebang.contains(" sh")
        {
            return "bash";
        }
    }

    let trimmed = content.trim_start();
    if trimmed.starts_with("<?xml") {
        return "xml";
    }
    let lower = trimmed.get(..14).unwrap_or(trimmed).to_ascii_lowercase();
    if lower.starts_with("<!doctype html") || lower.starts_with("<html") {
        return "html";
    }
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && serde_json::from_str::<Value>(trimmed).is_ok()
    {
        return "json";
    }
    "text"
}

/// The MIME type of a file the browser renders from raw bytes, or None for text.
/// The table matches the viewer's own `lib/file-types.ts`, so the API and the UI
/// agree on what is an image, a soundtrack or a document.
///
/// `mime_guess` cannot make this call: it maps `.ts` to `video/vnd.dlna.mpeg-tts`
/// (MPEG transport streams), so a TypeScript file would be served raw and the
/// viewer would try to parse its source as JSON.
pub fn media_mime_for(path: &Path) -> Option<&'static str> {
    match extension(path)?.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" | "oga" | "opus" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "flac" => Some("audio/flac"),
        "weba" => Some("audio/webm"),
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        "ogv" => Some("video/ogg"),
        "pdf" => Some("application/pdf"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        _ => None,
    }
}

/// The MIME type of a file fetched as a piece of a previewed web page: a
/// stylesheet, a module script, a font or an image. Unlike `media_mime_for` it
/// answers for text too, because a browser must not receive a `.css` or `.js`
/// as `text/plain`.
///
/// The explicit rows matter: `mime_guess` calls `.ts` an MPEG transport stream,
/// so the module URL of a TypeScript source would arrive as `video/…` and the
/// browser would refuse it as a module. A `.jsx`/`.tsx` file is served as
/// JavaScript as well; the preview cannot transform it, but the network answer
/// should still be the file's text rather than an opaque download.
pub fn preview_asset_mime_for(path: &Path) -> &'static str {
    match extension(path).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "mts" | "cts") => {
            "text/javascript; charset=utf-8"
        }
        Some("json" | "jsonl" | "map" | "webmanifest") => "application/json; charset=utf-8",
        Some("xml" | "xhtml") => "application/xml; charset=utf-8",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wasm") => "application/wasm",
        _ => media_mime_for(path).unwrap_or("application/octet-stream"),
    }
}

/// `Content-Type` for a download: the media type when the browser can render
/// it, `application/octet-stream` otherwise, as pi-web answers.
pub fn download_mime_for(path: &Path) -> String {
    media_mime_for(path)
        .unwrap_or("application/octet-stream")
        .to_string()
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
}

pub fn index_files(cwd: &Path, query: &str) -> Result<(Vec<String>, bool)> {
    let listing = list_index(cwd)?;
    if query.trim().is_empty() {
        let truncated = listing.len() > MAX_INDEX_FILES;
        return Ok((
            listing.into_iter().take(MAX_INDEX_FILES).collect(),
            truncated,
        ));
    }
    let query = query.to_lowercase();
    let mut matches: Vec<(i32, String)> = Vec::new();
    for path in listing {
        if let Some(score) = fuzzy_score(&path, &query) {
            matches.push((score, path));
        }
    }
    matches.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    Ok((
        matches.into_iter().take(50).map(|(_, path)| path).collect(),
        false,
    ))
}

fn fuzzy_score(path: &str, query: &str) -> Option<i32> {
    let lower = path.to_lowercase();
    if let Some(index) = lower.rfind(query) {
        return Some(1000 - index as i32);
    }
    let mut positions = Vec::new();
    let mut from = 0usize;
    for ch in query.chars() {
        let index = lower[from..].find(ch)?;
        positions.push(from + index);
        from += index + ch.len_utf8();
    }
    let span = positions.last().unwrap_or(&0) - positions.first().unwrap_or(&0);
    Some(500 - span as i32)
}

fn list_index(cwd: &Path) -> Result<Vec<String>> {
    if let Some(files) = list_with_git(cwd) {
        return Ok(files);
    }
    let mut files = Vec::new();
    let mut queue = vec![(cwd.to_path_buf(), String::new(), 0usize)];
    while let Some((dir, rel, depth)) = queue.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_hidden_name(&name) || name.starts_with('.') {
                continue;
            }
            let child_rel = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if metadata.is_dir() {
                if depth < MAX_WALK_DEPTH {
                    queue.push((entry.path(), child_rel, depth + 1));
                }
            } else if metadata.is_file() {
                if files.len() >= MAX_INDEX_WALK {
                    return Ok(files);
                }
                files.push(child_rel);
            }
        }
    }
    Ok(files)
}

fn list_with_git(cwd: &Path) -> Option<Vec<String>> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(cwd)
        .args([
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
        ])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, Duration::from_secs(12)).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    // `--cached` prints a path once per index stage, so a file in a merge
    // conflict arrives two or three times. Drop the repeats before the cap, or
    // they eat its room and the menu lists one file several times.
    let mut seen = std::collections::HashSet::new();
    Some(
        text.split('\0')
            .filter(|s| !s.is_empty())
            .filter(|s| *s != ".fodelta" && !s.starts_with(".fodelta/"))
            .filter(|s| seen.insert(*s))
            .take(MAX_INDEX_WALK)
            .map(str::to_owned)
            .collect(),
    )
}

pub fn validate_upload_name(name: &str) -> Result<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains('\0') {
        return Err(anyhow!(
            "Invalid file name: {}",
            if name.is_empty() { "(empty)" } else { name }
        ));
    }
    if name.contains('/')
        || name.contains('\\')
        || Path::new(name).file_name().and_then(|n| n.to_str()) != Some(name)
    {
        return Err(anyhow!("File names must not contain a path: {name}"));
    }
    Ok(())
}

/// Refuses an entry whose own name is `.git` (in any case a case-insensitive
/// disk or Windows' dropped trailing dots reads as it). Deleting, renaming or
/// moving a repository's metadata would break the checkout, and pi-web refuses
/// the same names in every file action.
pub fn refuse_git_entry(path: &Path) -> Result<()> {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return Ok(());
    };
    if is_git_name(name) {
        return Err(anyhow!("Refusing to touch .git"));
    }
    Ok(())
}

/// Refuses a folder that any git checkout is built on: the folder holds a
/// worktree (`.git/worktrees/*`) whose gitdir points at a path below it, so
/// moving the folder would leave every worktree pointing at nothing.
///
/// Only a folder is checked, only one level, and only when it has a `.git`
/// directory of its own: an ordinary folder is not walked.
pub fn refuse_worktree_holder(path: &Path) -> Result<()> {
    let git = path.join(".git");
    if !git.is_dir() {
        return Ok(());
    }
    let worktrees = git.join("worktrees");
    let Ok(entries) = fs::read_dir(&worktrees) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let gitdir = entry.path().join("gitdir");
        let Ok(text) = fs::read_to_string(&gitdir) else {
            continue;
        };
        let target = PathBuf::from(text.trim());
        let target = if target.is_absolute() {
            target
        } else {
            gitdir.parent().unwrap_or(&gitdir).join(target)
        };
        let target = target.canonicalize().unwrap_or(target);
        if target.starts_with(path.canonicalize().unwrap_or_else(|_| path.to_path_buf())) {
            return Err(anyhow!("Refusing a folder a worktree is checked out from"));
        }
    }
    Ok(())
}

/// Delete a file or a directory tree. Symlinks remove only the link.
pub fn delete_entry(path: &Path) -> Result<()> {
    refuse_git_entry(path)?;
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_dir() && !metadata.file_type().is_symlink() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// Rename an entry inside its current directory.
///
/// `new_name` is a single path component: no separators, no `.`/`..`, and no
/// existing destination. The caller has already checked the allowed roots.
pub fn rename_entry(path: &Path, new_name: &str) -> Result<PathBuf> {
    let name = validate_entry_name(new_name)?;
    if is_git_name(name) {
        return Err(anyhow!("Refusing to name an entry .git"));
    }
    refuse_git_entry(path)?;
    refuse_worktree_holder(path)?;
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("Cannot rename a filesystem root"))?;
    let destination = parent.join(name);
    if fs::symlink_metadata(&destination).is_ok() {
        return Err(anyhow!("An entry with that name already exists"));
    }
    fs::rename(path, &destination)?;
    Ok(destination)
}

/// A new directory inside `parent`.
///
/// `name` is a single path component: no separators, no `.`/`..`, and nothing
/// that already exists. The caller has already checked the allowed roots.
pub fn create_directory(parent: &Path, name: &str) -> Result<PathBuf> {
    let name = validate_entry_name(name)?;
    if is_git_name(name) {
        return Err(anyhow!("Refusing to name a folder .git"));
    }
    refuse_git_entry(parent)?;
    let destination = parent.join(name);
    if fs::symlink_metadata(&destination).is_ok() {
        return Err(anyhow!("An entry with that name already exists"));
    }
    fs::create_dir(&destination)?;
    Ok(destination)
}

/// Move an entry into `destination_dir`, keeping its name.
///
/// The entry is handled by name in its real parent, so a link is moved itself
/// rather than its target. A move never overwrites, refuses a folder into
/// itself or one of its own children, and says so when the two paths are on
/// different filesystems instead of returning the OS' own error.
pub fn move_entry(path: &Path, destination_dir: &Path) -> Result<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| anyhow!("Cannot move a filesystem root"))?;
    if !destination_dir.is_dir() {
        return Err(anyhow!("The destination is not a folder"));
    }
    refuse_git_entry(path)?;
    refuse_worktree_holder(path)?;
    // The folder it goes into, and every folder on the way to it, stays out of
    // a checkout's metadata: a move writes nothing inside `.git`.
    let mut ancestor = Some(destination_dir);
    while let Some(dir) = ancestor {
        refuse_git_entry(dir)?;
        ancestor = dir.parent();
    }
    // `rename` moves the link itself, never what it names.
    let metadata = fs::symlink_metadata(path)?;
    let destination = destination_dir.join(name);
    if fs::symlink_metadata(&destination).is_ok() {
        return Err(anyhow!(
            "An entry with that name already exists in that folder"
        ));
    }
    // A folder cannot be moved into itself: compare canonical paths, since the
    // destination may be reached through a link.
    if metadata.is_dir()
        && !metadata.file_type().is_symlink()
        && destination_dir
            .canonicalize()
            .map(|target| {
                target.starts_with(path.canonicalize().unwrap_or_else(|_| path.to_path_buf()))
            })
            .unwrap_or(false)
    {
        return Err(anyhow!("Cannot move a folder into itself"));
    }
    if let Err(error) = fs::rename(path, &destination) {
        if error.raw_os_error() == Some(18) {
            return Err(anyhow!("Cannot move across disks; copy the entry instead"));
        }
        return Err(error.into());
    }
    Ok(destination)
}

fn validate_entry_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err(anyhow!("Invalid file name"));
    }
    Ok(name)
}

/// `.DS_Store`, `.git`: dot entries an uploaded folder leaves out. `.git` is
/// compared the way a case-insensitive disk and Windows' trailing dots read it.
pub fn is_git_name(name: &str) -> bool {
    name.trim_end_matches(['.', ' '])
        .eq_ignore_ascii_case(".git")
}

/// Checks each file's path inside the upload folder: relative, `/`-separated,
/// no empty, `.` or `..` segment, no `.git`. A path that is also another one's
/// folder is refused, since one of the two could never be written.
pub fn validate_upload_paths(paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Err(anyhow!("No files selected"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut folders = std::collections::HashSet::new();
    for path in paths {
        if path.starts_with('/') || path.contains('\\') || Path::new(path).is_absolute() {
            return Err(anyhow!("Upload paths must be relative: {path}"));
        }
        let segments: Vec<&str> = path.split('/').collect();
        for segment in &segments {
            if segment.is_empty() || *segment == "." || *segment == ".." || segment.contains('\0') {
                return Err(anyhow!(
                    "Invalid file name: {} in {path}",
                    if segment.is_empty() {
                        "(empty)"
                    } else {
                        segment
                    }
                ));
            }
            if is_git_name(segment) {
                return Err(anyhow!("Cannot upload into .git: {path}"));
            }
        }
        if !seen.insert(path.clone()) {
            return Err(anyhow!("Duplicate file name in upload: {path}"));
        }
        for index in 1..segments.len() {
            folders.insert(segments[..index].join("/"));
        }
    }
    for path in paths {
        if folders.contains(path) {
            return Err(anyhow!("{path} is both a file and a folder in the upload"));
        }
    }
    Ok(())
}

fn lstat_or_null(target: &Path) -> Option<fs::Metadata> {
    match fs::symlink_metadata(target) {
        Ok(metadata) => Some(metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => None,
    }
}

/// Where a file of the upload goes, or `None` while a folder on the way does
/// not exist yet (nothing there to replace).
fn existing_upload_destination(dir: &Path, upload_path: &str) -> Option<PathBuf> {
    let mut current = dir.to_path_buf();
    let segments: Vec<&str> = upload_path.split('/').collect();
    for segment in &segments[..segments.len().saturating_sub(1)] {
        current.push(segment);
        let metadata = lstat_or_null(&current)?;
        // A file or a link on the way: not a folder this upload can write into.
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return None;
        }
    }
    current.push(segments[segments.len() - 1]);
    Some(current)
}

/// Which of `paths` already exist, and which of those cannot be replaced (a
/// folder or a link).
pub fn inspect_upload_targets(dir: &Path, paths: &[String]) -> (Vec<String>, Vec<String>) {
    let mut conflicts = Vec::new();
    let mut non_replaceable = Vec::new();
    for upload_path in paths {
        let Some(destination) = existing_upload_destination(dir, upload_path) else {
            continue;
        };
        let Some(metadata) = lstat_or_null(&destination) else {
            continue;
        };
        conflicts.push(upload_path.clone());
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            non_replaceable.push(upload_path.clone());
        }
    }
    (conflicts, non_replaceable)
}

/// Creates the folders of one uploaded file's path one segment at a time and
/// returns its destination. A segment that is a file or a link is refused
/// rather than followed, so a link inside the project cannot send the write
/// outside the allowed roots.
pub fn prepare_upload_destination(dir: &Path, upload_path: &str) -> Result<PathBuf> {
    let segments: Vec<&str> = upload_path.split('/').collect();
    let mut current = dir.to_path_buf();
    for (index, segment) in segments[..segments.len().saturating_sub(1)]
        .iter()
        .enumerate()
    {
        current.push(segment);
        let metadata = match lstat_or_null(&current) {
            Some(metadata) => metadata,
            None => {
                let _ = fs::create_dir(&current);
                fs::symlink_metadata(&current)?
            }
        };
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(anyhow!(
                "{} is not a folder",
                segments[..index + 1].join("/")
            ));
        }
    }
    current.push(segments[segments.len() - 1]);
    Ok(current)
}

/// A file's identity on this disk, for recognising one file written twice in
/// one upload (`a.txt` and `A.txt` on a case-insensitive disk). `None` when no
/// file sits there.
#[cfg(unix)]
pub fn file_identity(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::symlink_metadata(path).ok()?;
    metadata
        .is_file()
        .then(|| format!("{}:{}", metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
pub fn file_identity(path: &Path) -> Option<String> {
    // A case-insensitive disk collapses two spellings of a name onto one file,
    // and the lowercased name is exactly what it collapses them to.
    let metadata = fs::symlink_metadata(path).ok()?;
    metadata
        .is_file()
        .then(|| path.to_string_lossy().to_lowercase())
}

#[cfg(not(any(unix, windows)))]
pub fn file_identity(path: &Path) -> Option<String> {
    let _ = path;
    None
}

pub fn write_upload(
    dir: &Path,
    upload_path: &str,
    bytes: &[u8],
    overwrite: bool,
) -> Result<PathBuf> {
    validate_upload_paths(&[upload_path.to_string()])?;
    let destination = prepare_upload_destination(dir, upload_path)?;
    if !overwrite {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&destination)?;
        use std::io::Write;
        file.write_all(bytes)?;
        file.sync_all()?;
        return Ok(destination);
    }
    let metadata = fs::symlink_metadata(&destination)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(anyhow!("Cannot replace a directory or symbolic link"));
    }
    let staging_dir = destination
        .parent()
        .ok_or_else(|| anyhow!("Invalid upload path"))?;
    let staging = staging_dir.join(format!(".pi-upload-{}", uuid::Uuid::new_v4()));
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&staging)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&staging, &destination)?;
    Ok(destination)
}

pub fn modified_version(path: &Path) -> Option<(u64, String)> {
    let metadata = fs::metadata(path).ok()?;
    let mtime: SystemTime = metadata.modified().ok()?;
    Some((metadata.len(), crate::session::format_time(mtime)))
}

pub fn list_response_json(list: &FileList) -> Value {
    json!({
        "entries": list.entries,
        "path": list.path,
        "total": list.total,
        "offset": list.offset,
    })
}

/// Extract the text of a DOCX into a small, self-contained HTML document.
/// Images and Word-specific layout are intentionally skipped: the preview is a
/// safe reader, not an editor.
pub fn docx_preview(path: &Path) -> Result<String> {
    use quick_xml::Reader;
    use quick_xml::events::Event;
    use std::io::Read;

    const MAX_DOCX_BYTES: u64 = 10 * 1024 * 1024;
    let metadata = fs::metadata(path)?;
    if metadata.len() > MAX_DOCX_BYTES {
        return Err(anyhow!("DOCX too large for preview (>10MB)"));
    }
    let file = fs::File::open(path)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| anyhow!("invalid DOCX: {error}"))?;
    let mut document = archive
        .by_name("word/document.xml")
        .map_err(|_| anyhow!("DOCX has no word/document.xml"))?;
    let mut xml = String::new();
    document.read_to_string(&mut xml)?;

    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(false);
    let mut body = String::new();
    let mut in_text = false;
    let mut paragraph_open = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => match event.local_name().as_ref() {
                b"p" => {
                    if paragraph_open {
                        body.push_str("</p>");
                    }
                    body.push_str("<p>");
                    paragraph_open = true;
                }
                b"t" => in_text = true,
                b"br" => body.push_str("<br>"),
                b"tab" => body.push('\t'),
                _ => {}
            },
            Ok(Event::End(event)) => match event.local_name().as_ref() {
                b"p" => {
                    body.push_str("</p>");
                    paragraph_open = false;
                }
                b"t" => in_text = false,
                _ => {}
            },
            Ok(Event::Text(text)) => {
                if in_text {
                    let value = text.decode().unwrap_or_default();
                    body.push_str(&html_escape_text(&value));
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(anyhow!("invalid DOCX XML: {error}")),
            _ => {}
        }
    }
    if paragraph_open {
        body.push_str("</p>");
    }
    let title = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("document.docx");
    Ok(format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{}</title>\
         <style>body{{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1.25rem;line-height:1.6;color:#1a1a1a}}\
         p{{margin:0 0 .75rem}}h1{{font-size:1.1rem;color:#555}}</style></head>\
         <body><h1>{}</h1>{}</body></html>",
        html_escape_text(title),
        html_escape_text(title),
        body
    ))
}

fn html_escape_text(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn language(path: &str) -> &'static str {
        language_for(Path::new(path))
    }

    #[test]
    fn a_file_written_once_is_recognised_under_another_name() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::write(root.join("a.txt"), "x").unwrap();
        let first = file_identity(&root.join("a.txt"));
        assert!(first.is_some());
        // The same file under a second spelling, which is what a case-insensitive
        // disk makes of `a.txt` and `A.txt`. Unix needs a hard link to stand in
        // for it; Windows already is such a disk, and refuses the link because
        // the second spelling names the file that is there.
        #[cfg(unix)]
        {
            std::fs::hard_link(root.join("a.txt"), root.join("A.txt")).unwrap();
            assert_eq!(first, file_identity(&root.join("A.txt")));
        }
        #[cfg(windows)]
        {
            // A folder explicitly made case-sensitive has no second spelling to
            // compare; on the usual one `A.txt` reads the same file.
            if root.join("A.txt").exists() {
                assert_eq!(first, file_identity(&root.join("A.txt")));
            }
        }
        // Nothing there, or a folder, has no identity to collide with.
        assert!(file_identity(&root.join("missing.txt")).is_none());
        assert!(file_identity(root).is_none());
    }

    #[test]
    fn upload_paths_stay_relative_and_inside_the_project() {
        let path = |value: &str| vec![value.to_string()];
        assert!(validate_upload_paths(&path("a.txt")).is_ok());
        assert!(validate_upload_paths(&path("src/components/a.ts")).is_ok());
        // Absolute, Windows separators, empty/dot/dotdot segments, .git.
        assert!(validate_upload_paths(&path("/etc/passwd")).is_err());
        assert!(validate_upload_paths(&path("C:\\x")).is_err());
        assert!(validate_upload_paths(&path("a//b")).is_err());
        assert!(validate_upload_paths(&path("a/./b")).is_err());
        assert!(validate_upload_paths(&path("a/../b")).is_err());
        assert!(validate_upload_paths(&path(".GIT/config")).is_err());
        assert!(validate_upload_paths(&path(".git.")).is_err());
        // A repeated path, and a path that is also another one's folder.
        assert!(validate_upload_paths(&vec!["a".into(), "a".into()]).is_err());
        assert!(validate_upload_paths(&vec!["src".into(), "src/a.ts".into()]).is_err());
    }

    #[test]
    fn an_uploads_folders_are_created_one_segment_at_a_time() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        // Folders on the way are created; the file's own path is returned.
        let destination = prepare_upload_destination(root, "a/b/c.txt").unwrap();
        assert_eq!(destination, root.join("a/b/c.txt"));
        assert!(root.join("a/b").is_dir());

        // A link on the way is refused rather than followed, so a write cannot
        // leave the allowed roots.
        #[cfg(unix)]
        {
            std::fs::create_dir_all(root.join("real")).unwrap();
            std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();
            assert!(prepare_upload_destination(root, "link/x.txt").is_err());
        }

        // A file on the way is not a folder.
        std::fs::write(root.join("plain"), "x").unwrap();
        assert!(prepare_upload_destination(root, "plain/x.txt").is_err());

        // An existing path is reported as a conflict, and a folder there is not
        // replaceable.
        std::fs::write(root.join("a/b/c.txt"), "old").unwrap();
        let (conflicts, non_replaceable) = inspect_upload_targets(root, &["a/b/c.txt".to_string()]);
        assert_eq!(conflicts, vec!["a/b/c.txt".to_string()]);
        assert!(non_replaceable.is_empty());
        let (_, non_replaceable) = inspect_upload_targets(root, &["a/b".to_string()]);
        assert_eq!(non_replaceable, vec!["a/b".to_string()]);
        // Nothing on the way: "b.txt" inside a missing folder is no conflict.
        let (conflicts, _) = inspect_upload_targets(root, &["missing/b.txt".to_string()]);
        assert!(conflicts.is_empty());
    }

    #[test]
    fn no_file_action_touches_git_or_a_worktrees_checkout() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::create_dir_all(root.join(".git").join("objects")).unwrap();
        std::fs::write(root.join(".git/config"), "x").unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.ts"), "x").unwrap();

        // `.git` in any case, and with Windows' dropped trailing dots, is refused
        // by every action.
        for git_name in [".git", ".GIT", ".git."] {
            let path = root.join(git_name);
            std::fs::create_dir_all(&path).unwrap();
            assert!(delete_entry(&path).is_err(), "delete {git_name}");
            assert!(
                rename_entry(&path, "metadata").is_err(),
                "rename {git_name}"
            );
            assert!(
                move_entry(&path, &root.join("src")).is_err(),
                "move {git_name}"
            );
            assert!(
                create_directory(root, git_name).is_err(),
                "mkdir {git_name}"
            );
            std::fs::remove_dir_all(&path).unwrap();
        }
        // An entry cannot be renamed to `.git` either, and nothing moves into one.
        assert!(rename_entry(&root.join("src/a.ts"), ".git").is_err());
        let git = root.join(".git");
        assert!(move_entry(&root.join("src/a.ts"), &git).is_err());
        assert!(create_directory(&git, "nested").is_err());
        assert!(std::fs::read_to_string(root.join("src/a.ts")).is_ok());

        // A folder a worktree is checked out from is not moved or renamed.
        let project = root.join("project");
        let checkout = project.join("feature");
        std::fs::create_dir_all(project.join(".git").join("worktrees").join("feature")).unwrap();
        std::fs::create_dir_all(&checkout).unwrap();
        std::fs::write(
            project.join(".git/worktrees/feature/gitdir"),
            checkout.join(".git").to_string_lossy().as_bytes(),
        )
        .unwrap();
        std::fs::write(
            checkout.join(".git"),
            format!(
                "gitdir: {}\n",
                project.join(".git/worktrees/feature").display()
            ),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("elsewhere")).unwrap();
        assert!(move_entry(&project, &root.join("elsewhere")).is_err());
        assert!(rename_entry(&project, "moved-project").is_err());
        assert!(project.join("feature").is_dir());
    }

    #[test]
    fn creates_folders_and_moves_entries_without_overwriting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("a.ts"), "x").unwrap();

        // A new folder inside a folder.
        let created = create_directory(&root.join("src"), " components ").unwrap();
        assert!(created.is_dir());
        assert_eq!(created.file_name().unwrap(), "components");
        // The same name twice, a path separator and a dot name are refused.
        assert!(create_directory(&root.join("src"), "components").is_err());
        assert!(create_directory(&root.join("src"), "a/b").is_err());
        assert!(create_directory(&root.join("src"), "..").is_err());

        // A file moves into a folder, keeping its name.
        let moved = move_entry(&root.join("a.ts"), &created).unwrap();
        assert_eq!(moved, created.join("a.ts"));
        assert!(moved.exists());
        assert!(!root.join("a.ts").exists());

        // Never over an existing entry.
        std::fs::write(&created.join("b.ts"), "y").unwrap();
        std::fs::write(&root.join("b.ts"), "z").unwrap();
        assert!(move_entry(&root.join("b.ts"), &created).is_err());

        // A folder cannot move into itself, and the destination must be one.
        assert!(move_entry(&root.join("src"), &created).is_err());
        assert!(move_entry(&moved, &root.join("missing")).is_err());
    }

    #[test]
    fn a_symlink_is_moved_itself_not_its_target() {
        #[cfg(unix)]
        {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path();
            std::fs::create_dir_all(root.join("dest")).unwrap();
            std::fs::write(root.join("real.txt"), "content").unwrap();
            std::os::unix::fs::symlink(root.join("real.txt"), root.join("link.txt")).unwrap();

            let moved = move_entry(&root.join("link.txt"), &root.join("dest")).unwrap();
            assert!(
                std::fs::symlink_metadata(&moved)
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
            assert_eq!(
                std::fs::read_to_string(root.join("real.txt")).unwrap(),
                "content"
            );
        }
    }

    #[test]
    fn maps_extensions_and_special_names() {
        assert_eq!(language("src/main.rs"), "rust");
        assert_eq!(language("src/app.tsx"), "tsx");
        assert_eq!(language("Cargo.lock"), "toml");
        assert_eq!(language(".gitignore"), "bash");
        assert_eq!(language(".editorconfig"), "ini");
        assert_eq!(language("Info.plist"), "xml");
        assert_eq!(language("CMakeLists.txt"), "cmake");
        assert_eq!(language("Gemfile"), "ruby");
        assert_eq!(language("Dockerfile.dev"), "dockerfile");
        assert_eq!(language("styles/theme.scss"), "scss");
        assert_eq!(language("proto/service.proto"), "protobuf");
        assert_eq!(language("deploy/main.tfvars"), "hcl");
    }

    #[test]
    fn only_media_paths_are_served_as_raw_bytes() {
        // `mime_guess` calls `.ts` an MPEG transport stream; the viewer needs
        // TypeScript's source as the JSON text chunk.
        assert_eq!(media_mime_for(Path::new("src/app.ts")), None);
        assert_eq!(media_mime_for(Path::new("src/app.tsx")), None);
        assert_eq!(media_mime_for(Path::new("notes.md")), None);
        assert_eq!(media_mime_for(Path::new("app.png")), Some("image/png"));
        assert_eq!(media_mime_for(Path::new("logo.svg")), Some("image/svg+xml"));
        assert_eq!(media_mime_for(Path::new("song.MP3")), Some("audio/mpeg"));
        assert_eq!(media_mime_for(Path::new("clip.mp4")), Some("video/mp4"));
        assert_eq!(
            media_mime_for(Path::new("doc.pdf")),
            Some("application/pdf")
        );
        // A download of a text file is an octet stream, never a guessed type.
        assert_eq!(
            download_mime_for(Path::new("app.ts")),
            "application/octet-stream"
        );
    }

    #[test]
    fn preview_assets_get_the_type_a_browser_loads() {
        assert_eq!(
            preview_asset_mime_for(Path::new("index.html")),
            "text/html; charset=utf-8"
        );
        assert_eq!(
            preview_asset_mime_for(Path::new("assets/app.css")),
            "text/css; charset=utf-8"
        );
        // A module script needs a JavaScript type; `mime_guess` would answer
        // `video/vnd.dlna.mpeg-tts` for `.ts`.
        assert_eq!(
            preview_asset_mime_for(Path::new("src/main.ts")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            preview_asset_mime_for(Path::new("src/main.jsx")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            preview_asset_mime_for(Path::new("assets/font.woff2")),
            "font/woff2"
        );
        assert_eq!(
            preview_asset_mime_for(Path::new("assets/logo.png")),
            "image/png"
        );
        assert_eq!(
            preview_asset_mime_for(Path::new("assets/data.bin")),
            "application/octet-stream"
        );
    }

    #[test]
    fn detects_language_from_content_when_the_path_has_none() {
        assert_eq!(
            language_for_content(Path::new("script"), "#!/usr/bin/env python3\nprint(1)"),
            "python"
        );
        assert_eq!(
            language_for_content(Path::new("script"), "#!/bin/bash\necho hi"),
            "bash"
        );
        assert_eq!(
            language_for_content(Path::new("script"), "#!/usr/bin/env node\nconsole.log(1)"),
            "javascript"
        );
        assert_eq!(
            language_for_content(Path::new("config"), "<?xml version=\"1.0\"?>\n<root/>"),
            "xml"
        );
        assert_eq!(
            language_for_content(Path::new("page"), "<!doctype html>\n<html></html>"),
            "html"
        );
        assert_eq!(
            language_for_content(Path::new("data"), "{\"a\": 1}"),
            "json"
        );
        assert_eq!(
            language_for_content(Path::new("LICENSE"), "plain text"),
            "text"
        );
    }

    fn write_utf16(path: &Path, text: &str, little_endian: bool) {
        let mut bytes = if little_endian {
            vec![0xff, 0xfe]
        } else {
            vec![0xfe, 0xff]
        };
        for unit in text.encode_utf16() {
            bytes.extend(if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn decodes_bom_marked_utf16_text_previews() {
        let dir = tempfile::tempdir().unwrap();
        let little = dir.path().join("little.txt");
        write_utf16(&little, "héllo 世界", true);
        let chunk = read_text_chunk(&little, 0).unwrap();
        assert_eq!(chunk.content, "héllo 世界");
        assert!(!chunk.binary);
        assert_eq!(chunk.next_offset, fs::metadata(&little).unwrap().len());

        let big = dir.path().join("big.txt");
        write_utf16(&big, "héllo 世界", false);
        let chunk = read_text_chunk(&big, 0).unwrap();
        assert_eq!(chunk.content, "héllo 世界");
        assert!(!chunk.binary);
        assert_eq!(chunk.next_offset, fs::metadata(&big).unwrap().len());
    }

    #[test]
    fn utf16_chunks_never_split_a_surrogate_pair() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("boundary.txt");
        // BOM + 131070 'a' fills one chunk with the emoji's high surrogate last.
        write_utf16(&path, &format!("{}💡tail", "a".repeat(131_070)), true);

        let first = read_text_chunk(&path, 0).unwrap();
        assert_eq!(first.content, "a".repeat(131_070));
        assert!(first.truncated);
        assert_eq!(first.next_offset, 2 + 131_070 * 2);

        let second = read_text_chunk(&path, first.next_offset).unwrap();
        assert_eq!(second.content, "💡tail");
        assert!(!second.truncated);
    }

    #[test]
    fn edit_read_reports_dominant_line_endings_and_mixed_files() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, "one\ntwo\n").unwrap();
        let lf = read_text_for_edit(&path);
        assert!(lf.editable);
        assert_eq!(lf.line_ending.as_deref(), Some("lf"));
        assert_eq!(lf.mixed_line_endings, Some(false));
        assert_eq!(lf.text.as_deref(), Some("one\ntwo\n"));
        assert!(!lf.bom);

        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        let crlf = read_text_for_edit(&path);
        assert_eq!(crlf.line_ending.as_deref(), Some("crlf"));
        assert_eq!(crlf.mixed_line_endings, Some(false));
        assert_eq!(crlf.text.as_deref(), Some("one\ntwo\n"));

        // Mixed: the majority decides, and the text is LF in the editor.
        std::fs::write(&path, "one\r\ntwo\nthree\r\nfour\n").unwrap();
        let mixed = read_text_for_edit(&path);
        assert_eq!(mixed.line_ending.as_deref(), Some("lf"));
        assert_eq!(mixed.mixed_line_endings, Some(true));
        assert_eq!(mixed.text.as_deref(), Some("one\ntwo\nthree\nfour\n"));
    }

    #[test]
    fn edit_read_keeps_a_bom_and_refuses_what_it_cannot_round_trip() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, b"\xef\xbb\xbfhi\n").unwrap();
        let read = read_text_for_edit(&path);
        assert!(read.bom);
        assert_eq!(read.text.as_deref(), Some("hi\n"));

        std::fs::write(&path, b"a\0b").unwrap();
        assert_eq!(read_text_for_edit(&path).reason.as_deref(), Some("binary"));

        std::fs::write(&path, b"\xff\xfeh\0i\0").unwrap();
        assert_eq!(
            read_text_for_edit(&path).reason.as_deref(),
            Some("encoding")
        );

        std::fs::write(&path, b"\xffnot utf8").unwrap();
        assert_eq!(
            read_text_for_edit(&path).reason.as_deref(),
            Some("encoding")
        );

        let large = temp.path().join("large.txt");
        std::fs::write(&large, vec![b'a'; MAX_TEXT_EDIT_BYTES as usize + 1]).unwrap();
        assert_eq!(read_text_for_edit(&large).reason.as_deref(), Some("size"));
    }

    #[test]
    fn edit_read_and_write_refuse_symlinks_and_git_paths() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, "one\n").unwrap();

        #[cfg(unix)]
        {
            let link = temp.path().join("link.txt");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert_eq!(read_text_for_edit(&link).reason.as_deref(), Some("symlink"));
            let read = read_text_for_edit(&path);
            let error = write_text_edit(&link, "two\n", &read.sha256.unwrap()).unwrap_err();
            assert_eq!(error.downcast_ref::<EditWriteError>().unwrap().status, 400);
        }

        let git = temp.path().join(".git");
        std::fs::create_dir_all(&git).unwrap();
        let config = git.join("config");
        std::fs::write(&config, "x\n").unwrap();
        assert_eq!(
            read_text_for_edit(&config).reason.as_deref(),
            Some("access")
        );
        assert_eq!(
            read_text_for_edit(&temp.path().join("missing.txt"))
                .reason
                .as_deref(),
            Some("access")
        );
    }

    #[test]
    fn edit_write_keeps_the_original_style_and_detects_conflicts() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        let read = read_text_for_edit(&path);
        let saved = write_text_edit(&path, "one\ntwo\nthree\n", &read.sha256.unwrap()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"one\r\ntwo\r\nthree\r\n");
        assert_eq!(saved.size, 17);

        // Mixed majority CRLF stays CRLF.
        std::fs::write(&path, "one\r\ntwo\nthree\r\n").unwrap();
        let read = read_text_for_edit(&path);
        write_text_edit(&path, "x\n", &read.sha256.unwrap()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"x\r\n");

        // A stale base is a 409 and leaves the file alone.
        let read = read_text_for_edit(&path);
        std::fs::write(&path, "changed on disk\n").unwrap();
        let error = write_text_edit(&path, "mine\n", &read.sha256.unwrap()).unwrap_err();
        let edit = error.downcast_ref::<EditWriteError>().unwrap();
        assert_eq!(edit.status, 409);
        assert_eq!(edit.reason, "conflict");
        assert_eq!(std::fs::read(&path).unwrap(), b"changed on disk\n");
    }

    #[test]
    fn edit_write_keeps_a_bom_and_refuses_crlf_input() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, b"\xef\xbb\xbfhi\n").unwrap();
        let read = read_text_for_edit(&path);
        write_text_edit(&path, "bye\n", &read.sha256.unwrap()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"\xef\xbb\xbfbye\n");

        let read = read_text_for_edit(&path);
        let error = write_text_edit(&path, "bad\r\ntext\n", &read.sha256.unwrap()).unwrap_err();
        assert_eq!(error.downcast_ref::<EditWriteError>().unwrap().status, 400);
    }

    #[test]
    fn edit_write_does_not_make_an_agent_wait_for_the_editor_lock() {
        use std::sync::mpsc;
        use std::time::Duration;

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.txt");
        std::fs::write(&path, "one\n").unwrap();
        let base = read_text_for_edit(&path).sha256.unwrap();

        let (locked_tx, locked_rx) = mpsc::channel();
        let locked_path = path.clone();
        let holder = std::thread::spawn(move || {
            crate::file_lock::with_lock(&locked_path, true, || {
                locked_tx.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(80));
                Ok(())
            })
            .unwrap();
        });
        locked_rx.recv().unwrap();

        // An agent (or another process) does not take the editor's lock: its
        // write lands immediately, while the editor save is still waiting.
        std::fs::write(&path, "agent\n").unwrap();

        let error = write_text_edit(&path, "mine\n", &base).unwrap_err();
        let edit = error.downcast_ref::<EditWriteError>().unwrap();
        assert_eq!(edit.status, 409);
        assert_eq!(edit.reason, "conflict");
        assert_eq!(std::fs::read(&path).unwrap(), b"agent\n");
        holder.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn edit_write_keeps_the_files_mode() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("a.sh");
        std::fs::write(&path, "echo one\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o750)).unwrap();
        let read = read_text_for_edit(&path);
        write_text_edit(&path, "echo two\n", &read.sha256.unwrap()).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o750
        );
    }
    #[test]
    fn file_names_sort_naturally_and_case_blindly() {
        assert_eq!(compare_file_names("step2", "step10"), Ordering::Less);
        assert_eq!(compare_file_names("step10", "step2"), Ordering::Greater);
        assert_eq!(compare_file_names("README", "readme"), Ordering::Less);
        assert_eq!(compare_file_names("01", "1"), Ordering::Less);
        assert_eq!(compare_file_names("a2", "a10"), Ordering::Less);
        assert_eq!(compare_file_names("a10", "a2"), Ordering::Greater);
        assert_eq!(compare_file_names("same", "same"), Ordering::Equal);

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::write(root.join("step10.txt"), "x").unwrap();
        std::fs::write(root.join("step2.txt"), "x").unwrap();
        std::fs::create_dir(root.join("Folder10")).unwrap();
        std::fs::create_dir(root.join("folder2")).unwrap();
        let list = list_directory(root, false).unwrap();
        let names: Vec<&str> = list
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, ["folder2", "Folder10", "step2.txt", "step10.txt"]);
        assert_eq!(list.total, 4);
        assert_eq!(list.offset, 0);

        let page = list_directory_page(root, false, 1, Some(2)).unwrap();
        let names: Vec<&str> = page
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, ["Folder10", "step2.txt"]);
        assert_eq!(page.total, 4);
        assert_eq!(page.offset, 1);
        let tail = list_directory_page(root, false, 3, Some(2)).unwrap();
        let names: Vec<&str> = tail
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, ["step10.txt"]);
        assert!(
            list_directory_page(root, false, 9, Some(2))
                .unwrap()
                .entries
                .is_empty()
        );
    }
}

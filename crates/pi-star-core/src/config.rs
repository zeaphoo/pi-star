use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

/// Runtime configuration shared by the HTTP server and embedded callers.
#[derive(Debug, Clone)]
pub struct Config {
    /// pi's agent directory (`$PI_CODING_AGENT_DIR` or `~/.pi/agent`).
    pub agent_dir: PathBuf,
    /// pi's session files live here.
    pub sessions_dir: PathBuf,
    /// pi-star's own data directory, independent of pi's agent directory.
    pub data_dir: PathBuf,
    /// Directory containing the built UI (`index.html` + assets).
    ///
    /// `None` means "use the build default": embedded assets in release, the
    /// repository `ui/dist` in debug.
    pub ui_dir: Option<PathBuf>,
}

impl Config {
    pub fn new(agent_dir: Option<PathBuf>, ui_dir: Option<PathBuf>) -> Result<Self> {
        Self::with_data_dir(agent_dir, None, ui_dir)
    }

    /// Build a config with an explicit data directory. `None` resolves the
    /// platform default (or `PI_STAR_DATA_DIR`).
    pub fn with_data_dir(
        agent_dir: Option<PathBuf>,
        data_dir: Option<PathBuf>,
        ui_dir: Option<PathBuf>,
    ) -> Result<Self> {
        // The extended-length spelling names the same folder with a `?` in it,
        // and every path built from the agent directory inherits it.
        let agent_dir = match agent_dir {
            Some(path) => simplify_path(&path),
            None => default_agent_dir()?,
        };
        let sessions_dir = agent_dir.join("sessions");
        let data_dir = resolve_data_dir(data_dir)?;
        Ok(Self {
            agent_dir,
            sessions_dir,
            data_dir,
            ui_dir,
        })
    }

    /// pi-star's own state directory.
    pub fn state_dir(&self) -> PathBuf {
        self.data_dir.join("state")
    }

    /// `session-state.json` in pi-star's own data directory.
    pub fn ui_state_path(&self) -> PathBuf {
        self.state_dir().join("session-state.json")
    }

    /// The pre-independent-data location of the UI state file. Read once for
    /// migration, never written.
    pub fn legacy_ui_state_path(&self) -> PathBuf {
        self.agent_dir.join("pi-star-session-state.json")
    }

    /// Per-project personalization (name, color, future settings).
    pub fn project_settings_path(&self) -> PathBuf {
        self.state_dir().join("project-settings.json")
    }

    /// Per-project workspace files.
    pub fn workspaces_dir(&self) -> PathBuf {
        self.state_dir().join("workspaces")
    }

    /// Derived caches (safe to delete).
    pub fn cache_dir(&self) -> PathBuf {
        self.data_dir.join("cache")
    }

    /// Session index cache.
    pub fn session_index_path(&self) -> PathBuf {
        self.cache_dir().join("session-index.json")
    }

    /// The pre-independent-data location of the session index cache.
    pub fn legacy_session_index_path(&self) -> PathBuf {
        self.agent_dir.join("pi-star-session-index.json")
    }

    /// Cross-process locks for pi-star's own state files.
    pub fn locks_dir(&self) -> PathBuf {
        self.data_dir.join("locks")
    }

    /// Scratch files that may be deleted at any time.
    pub fn tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }

    /// Temporary preview screenshots (`<data_dir>/tmp/preview-captures`).
    pub fn preview_captures_dir(&self) -> PathBuf {
        self.tmp_dir().join("preview-captures")
    }

    /// Markers the standard PI subagent extension writes while a child process
    /// runs; one `<session-id>.json` per live child.
    pub fn subagent_locks_dir(&self) -> PathBuf {
        self.agent_dir.join("pi-star-subagent-locks")
    }

    /// Create pi-star's private data directories with owner-only permissions.
    pub fn ensure_data_dirs(&self) -> Result<()> {
        for dir in [
            &self.data_dir,
            &self.state_dir(),
            &self.workspaces_dir(),
            &self.cache_dir(),
            &self.tmp_dir(),
            &self.locks_dir(),
        ] {
            ensure_private_dir(dir)?;
        }
        Ok(())
    }

    pub fn settings_path(&self) -> PathBuf {
        self.agent_dir.join("settings.json")
    }

    pub fn models_path(&self) -> PathBuf {
        self.agent_dir.join("models.json")
    }
}

pub fn default_agent_dir() -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("PI_CODING_AGENT_DIR").filter(|dir| !dir.is_empty()) {
        // pi expands `~` and converts a shell's drive spelling here too.
        let expanded = expand_tilde(&dir.to_string_lossy());
        return Ok(simplify_path(&PathBuf::from(windows_shell_path(
            &expanded.to_string_lossy(),
        ))));
    }
    let home = home_dir().context("cannot determine the home directory")?;
    Ok(home.join(".pi").join("agent"))
}

/// Resolve pi-star's own data directory. Unlike `default_agent_dir`, this never
/// follows `PI_CODING_AGENT_DIR`: pi's config can be shared or read-only, while
/// pi-star's state belongs to the app.
pub fn resolve_data_dir(explicit: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(dir) = explicit.filter(|dir| !dir.as_os_str().is_empty()) {
        return Ok(simplify_path(&expand_data_dir(&dir)));
    }
    if let Some(dir) = std::env::var_os("PI_STAR_DATA_DIR").filter(|dir| !dir.is_empty()) {
        let expanded = expand_tilde(&dir.to_string_lossy());
        return Ok(simplify_path(&PathBuf::from(windows_shell_path(
            &expanded.to_string_lossy(),
        ))));
    }
    platform_data_dir().context("cannot determine the pi-star data directory")
}

fn expand_data_dir(dir: &Path) -> PathBuf {
    let text = dir.to_string_lossy();
    let expanded = expand_tilde(&text);
    PathBuf::from(windows_shell_path(&expanded.to_string_lossy()))
}

fn platform_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|value| !value.is_empty()) {
            return Some(PathBuf::from(xdg).join("pi-star"));
        }
        return home_dir().map(|home| home.join(".local").join("share").join("pi-star"));
    }
    #[cfg(target_os = "macos")]
    {
        return home_dir().map(|home| {
            home.join("Library")
                .join("Application Support")
                .join("pi-star")
        });
    }
    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|value| !value.is_empty()) {
            return Some(PathBuf::from(local).join("pi-star"));
        }
        return home_dir().map(|home| home.join("AppData").join("Local").join("pi-star"));
    }
    #[allow(unreachable_code)]
    home_dir().map(|home| home.join(".local").join("share").join("pi-star"))
}

/// Create a directory and keep it owner-only on Unix.
pub fn ensure_private_dir(dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir).with_context(|| format!("create directory {}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// pi's home: `HOME` on Unix; on Windows `USERPROFILE`, exactly as Node's
/// `os.homedir()` — `HOME` there is a shell variable that Git Bash may set to
/// `/c/Users/me`, which is not a Windows path.
pub fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let env = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
        if let Some(profile) = env("USERPROFILE") {
            return Some(PathBuf::from(profile));
        }
        if let (Some(drive), Some(path)) = (env("HOMEDRIVE"), env("HOMEPATH")) {
            let mut home = PathBuf::from(drive);
            home.push(path);
            return Some(home);
        }
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
}

/// `~`, `~/x` and (on Windows) `~\x` as pi's `normalizePath` expands them.
pub fn expand_tilde(path: &str) -> PathBuf {
    if path == "~" {
        return home_dir().unwrap_or_default();
    }
    // pi expands `~\` only on Windows, where a backslash is a separator too.
    let prefixes: &[&str] = if cfg!(windows) {
        &["~/", "~\\"]
    } else {
        &["~/"]
    };
    for prefix in prefixes {
        if let Some(rest) = path.strip_prefix(prefix) {
            return home_dir().unwrap_or_default().join(rest);
        }
    }
    PathBuf::from(path)
}

/// Git Bash, MSYS, Cygwin and WSL spell a drive as `/c/Users/me`, `/mnt/c/...`
/// or `/cygdrive/c/...`. pi converts those on Windows; the rest of the path is
/// untouched, and a `//server/share` UNC path never matches.
fn shell_drive_path(path: &str) -> Option<String> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') {
        return None;
    }
    let rest = path
        .strip_prefix("/mnt/")
        .or_else(|| path.strip_prefix("/cygdrive/"))
        .unwrap_or_else(|| path.trim_start_matches('/'));
    let mut chars = rest.chars();
    let drive = chars.next()?;
    if !drive.is_ascii_alphabetic() {
        return None;
    }
    let suffix = chars.as_str();
    let suffix = match suffix.strip_prefix('/') {
        Some(tail) => tail.replace('/', "\\"),
        None if suffix.is_empty() => String::new(),
        // `/cygdrive` alone or `/cx/...`: not a drive path.
        None => return None,
    };
    Some(format!("{}:\\{}", drive.to_ascii_uppercase(), suffix))
}

/// `shell_drive_path` where the platform wants it: Windows only.
pub fn windows_shell_path(path: &str) -> String {
    if cfg!(windows)
        && let Some(converted) = shell_drive_path(path)
    {
        return converted;
    }
    path.to_string()
}

/// `\\?\C:\repo` is Windows' extended-length spelling of `C:\repo`, and
/// `\\?\UNC\server\share` of `\\server\share`. `Path::canonicalize`
/// returns that form, but a path that also becomes a *name* cannot keep it:
/// `encode_cwd` would spell the session folder `--?-C:-repo--`, and NTFS
/// rejects `?` and `:` with "The filename, directory name, or volume label
/// syntax is incorrect".
fn without_verbatim_prefix(text: &str) -> Option<String> {
    if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
        return Some(format!("\\\\{rest}"));
    }
    text.strip_prefix("\\\\?\\").map(str::to_owned)
}

/// The plain spelling of a path whose filesystem form is extended-length.
/// Only Windows produces the prefix; elsewhere this is the path itself.
pub fn simplify_path(path: &Path) -> PathBuf {
    if cfg!(windows)
        && let Some(text) = without_verbatim_prefix(&path.to_string_lossy())
    {
        return PathBuf::from(text);
    }
    path.to_path_buf()
}

/// A path as the UI spells it: no Windows extended-length prefix and `/`
/// separators on Windows. Filesystem operations take a `Path`; strings that
/// cross the API or compare with UI paths go through this.
pub fn display_path(path: &Path) -> String {
    let text = simplify_path(path).to_string_lossy().into_owned();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text
    }
}

/// Encode a cwd the way pi names a session directory. pi's
/// `getDefaultSessionDirPath` is the reference — one leading separator dropped,
/// then `/`, `\` and `:` replaced by `-`:
///
/// `/home/me/repo`            -> `--home-me-repo--`
/// `C:\Users\me\repo`       -> `--C--Users-me-repo--`
///
/// The colon matters on Windows: kept, it names an alternate data stream
/// instead of a folder, and creating the session directory fails with "the
/// directory name is invalid".
pub fn encode_cwd(cwd: &Path) -> String {
    let text = simplify_path(cwd).to_string_lossy().into_owned();
    let rest = text
        .strip_prefix(['/', '\\'])
        .unwrap_or(text.as_str())
        .replace(['/', '\\', ':'], "-");
    format!("--{rest}--")
}

/// Find a session file by id without trusting the caller's path.
pub fn session_file_for_id(sessions_dir: &Path, id: &str) -> Option<PathBuf> {
    // pi ids are UUID-like, but older files may use another opaque id.
    if id.is_empty() || id.contains('/') || id.contains('\\') || id.contains("..") {
        return None;
    }
    let Ok(projects) = std::fs::read_dir(sessions_dir) else {
        return None;
    };
    for project in projects.flatten() {
        if !project.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(files) = std::fs::read_dir(project.path()) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if stem == id || stem.ends_with(&format!("_{id}")) {
                    return Some(path);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_data_dir_is_independent_of_agent_dir() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let data = temp.path().join("pi-star-data");
        let config = Config::with_data_dir(Some(agent.clone()), Some(data.clone()), None).unwrap();
        assert_eq!(config.agent_dir, agent);
        assert_eq!(config.data_dir, data);
        assert_eq!(
            config.ui_state_path(),
            data.join("state/session-state.json")
        );
        assert_eq!(
            config.legacy_ui_state_path(),
            agent.join("pi-star-session-state.json")
        );
        assert_eq!(config.workspaces_dir(), data.join("state/workspaces"));
        assert_eq!(
            config.session_index_path(),
            data.join("cache/session-index.json")
        );
        assert_eq!(config.tmp_dir(), data.join("tmp"));
        assert_eq!(
            config.preview_captures_dir(),
            data.join("tmp/preview-captures")
        );
        assert_eq!(config.locks_dir(), data.join("locks"));
        assert_eq!(
            resolve_data_dir(Some(data.clone())).unwrap(),
            data,
            "an explicit data dir wins over the platform default"
        );
    }

    #[test]
    fn ensure_data_dirs_creates_private_directories() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("data");
        let config =
            Config::with_data_dir(Some(temp.path().join("agent")), Some(data.clone()), None)
                .unwrap();
        config.ensure_data_dirs().unwrap();
        for dir in [
            data.clone(),
            data.join("state"),
            data.join("state/workspaces"),
            data.join("cache"),
            data.join("locks"),
            data.join("tmp"),
        ] {
            assert!(dir.is_dir(), "{} exists", dir.display());
        }
        assert!(
            !data.join("tmp/preview-captures").exists(),
            "temporary captures are created on demand"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for dir in [
                data.clone(),
                data.join("state"),
                data.join("state/workspaces"),
                data.join("cache"),
                data.join("locks"),
                data.join("tmp"),
            ] {
                let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o700, "{} is private", dir.display());
            }
        }
    }

    #[test]
    fn strips_windows_verbatim_prefix() {
        assert_eq!(
            without_verbatim_prefix("\\\\?\\C:\\Users\\me\\repo"),
            Some("C:\\Users\\me\\repo".to_string())
        );
        // A share is `\\server\share`, not `UNC\server\share`.
        assert_eq!(
            without_verbatim_prefix("\\\\?\\UNC\\server\\share"),
            Some("\\\\server\\share".to_string())
        );
    }

    #[test]
    fn leaves_every_other_path_alone() {
        assert_eq!(without_verbatim_prefix("C:\\Users\\me\\repo"), None);
        assert_eq!(without_verbatim_prefix("/home/me/repo"), None);
        assert_eq!(without_verbatim_prefix("\\\\server\\share"), None);
        assert_eq!(without_verbatim_prefix(""), None);
    }

    #[test]
    fn a_session_folder_name_never_holds_a_verbatim_prefix() {
        // What the folder picker used to hand over: `encode_cwd` spelled it
        // `--?-C:-Users-me-repo--`, which NTFS rejects with error 123.
        let name = encode_cwd(Path::new("/home/me/repo"));
        assert_eq!(name, "--home-me-repo--");
        assert!(!name.contains('?'));
    }

    #[test]
    fn shell_drive_paths_become_windows_paths() {
        assert_eq!(
            shell_drive_path("/c/Users/zeaphoo/repo").as_deref(),
            Some("C:\\Users\\zeaphoo\\repo")
        );
        assert_eq!(shell_drive_path("/mnt/d/work").as_deref(), Some("D:\\work"));
        assert_eq!(
            shell_drive_path("/cygdrive/e/repo/sub").as_deref(),
            Some("E:\\repo\\sub")
        );
        assert_eq!(shell_drive_path("/c").as_deref(), Some("C:\\"));
        // Not drive paths: a UNC path, a POSIX path, another drive-relative form.
        assert_eq!(shell_drive_path("//server/share"), None);
        assert_eq!(shell_drive_path("/home/me/repo"), None);
        assert_eq!(shell_drive_path("C:\\Users\\me"), None);
        assert_eq!(shell_drive_path("/cygdrive"), None);
    }

    #[test]
    fn tilde_expands_to_the_home_directory() {
        let home = home_dir().expect("a home directory");
        assert_eq!(expand_tilde("~"), home);
        assert_eq!(expand_tilde("~/repo"), home.join("repo"));
        assert_eq!(expand_tilde("/absolute"), PathBuf::from("/absolute"));
    }

    #[test]
    fn session_folder_names_match_pis_encoding_on_windows() {
        // pi's `getDefaultSessionDirPath`: drop one leading separator, then
        // replace `/`, `\` and `:` with `-`. A kept colon names an NTFS stream,
        // not a folder.
        assert_eq!(
            encode_cwd(Path::new("C:\\Users\\zeaphoo\\workspace\\pi-star")),
            "--C--Users-zeaphoo-workspace-pi-star--"
        );
        assert_eq!(encode_cwd(Path::new("D:\\")), "--D----");
        assert_eq!(
            encode_cwd(Path::new("\\\\server\\share\\repo")),
            "---server-share-repo--"
        );
        for name in [
            encode_cwd(Path::new("C:\\a:b")),
            encode_cwd(Path::new("\\\\server\\share")),
        ] {
            assert!(!name.contains(':'), "{name} must be a legal folder name");
            assert!(!name.contains('\\'), "{name} must be a legal folder name");
        }
    }

    #[test]
    fn simplify_path_is_the_identity_off_windows() {
        let path = Path::new("/home/me/repo");
        assert_eq!(simplify_path(path), path);
    }

    #[test]
    fn display_path_uses_forward_slashes() {
        assert_eq!(display_path(Path::new("/home/me/repo")), "/home/me/repo");
    }

    #[cfg(windows)]
    #[test]
    fn display_path_drops_the_verbatim_prefix_and_normalizes_separators() {
        assert_eq!(
            display_path(Path::new("\\\\?\\C:\\Users\\me\\repo")),
            "C:/Users/me/repo"
        );
    }
}

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

/// Runtime configuration shared by the HTTP server and embedded callers.
#[derive(Debug, Clone)]
pub struct Config {
    /// pi's agent directory (`$PI_CODING_AGENT_DIR` or `~/.pi/agent`).
    pub agent_dir: PathBuf,
    /// pi's session files live here.
    pub sessions_dir: PathBuf,
    /// Directory containing the built UI (`index.html` + assets).
    ///
    /// `None` means "use the build default": embedded assets in release, the
    /// repository `ui/dist` in debug.
    pub ui_dir: Option<PathBuf>,
    /// pi-ai's bundled model catalog (`.../pi-ai/dist/providers/data`), so the
    /// models panel lists a provider's models the moment it has a key, with no
    /// network call. `None` leaves only models.json and a refreshed store.
    pub builtin_catalog_dir: Option<PathBuf>,
}

impl Config {
    pub fn new(agent_dir: Option<PathBuf>, ui_dir: Option<PathBuf>) -> Result<Self> {
        let agent_dir = match agent_dir {
            Some(path) => path,
            None => default_agent_dir()?,
        };
        let sessions_dir = agent_dir.join("sessions");
        Ok(Self {
            agent_dir,
            sessions_dir,
            ui_dir,
            builtin_catalog_dir: None,
        })
    }

    /// The bundled catalog pi ships, when the caller found the runtime.
    pub fn with_builtin_catalog_dir(mut self, dir: Option<PathBuf>) -> Self {
        self.builtin_catalog_dir = dir.filter(|dir| dir.is_dir());
        self
    }

    /// `pi-star-session-state.json` beside pi's own files.
    pub fn ui_state_path(&self) -> PathBuf {
        self.agent_dir.join("pi-star-session-state.json")
    }

    pub fn settings_path(&self) -> PathBuf {
        self.agent_dir.join("settings.json")
    }

    pub fn models_path(&self) -> PathBuf {
        self.agent_dir.join("models.json")
    }
}

pub fn default_agent_dir() -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("PI_CODING_AGENT_DIR") {
        if !dir.is_empty() {
            return Ok(PathBuf::from(dir));
        }
    }
    let home = home_dir().context("cannot determine the home directory")?;
    Ok(home.join(".pi").join("agent"))
}

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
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

/// Encode a cwd the way pi names a session directory:
/// `/home/me/repo` -> `--home-me-repo--`.
pub fn encode_cwd(cwd: &Path) -> String {
    let text = simplify_path(cwd).to_string_lossy().replace('\\', "/");
    let trimmed = text.trim_matches('/');
    let mut encoded = String::from("--");
    encoded.push_str(&trimmed.replace('/', "-"));
    encoded.push_str("--");
    encoded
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
    fn simplify_path_is_the_identity_off_windows() {
        let path = Path::new("/home/me/repo");
        assert_eq!(simplify_path(path), path);
    }
}

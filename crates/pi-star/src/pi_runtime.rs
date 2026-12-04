//! Bundled `pi` runtime discovery.
//!
//! Desktop installers ship `pi-runtime/` beside the `pi-star` binary:
//!
//! ```text
//! pi-runtime/
//!   node(.exe)
//!   pi/                    @earendil-works/pi-coding-agent + node_modules
//!   agent-extension/       pi-star's host extension
//! ```
//!
//! `PI_STAR_PI_CLI` remains the explicit escape hatch for a user-installed
//! `pi`. Without it, `PI_STAR_PI_NODE` + `PI_STAR_PI_JS` (or auto-discovery)
//! runs the bundled CLI through the bundled Node runtime.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub const RUNTIME_DIR: &str = "pi-runtime";

#[derive(Debug, Clone)]
pub struct PiRuntime {
    pub dir: PathBuf,
    pub node: PathBuf,
    pub cli_js: PathBuf,
    pub package_dir: PathBuf,
    pub extension: Option<PathBuf>,
    /// Bundled PortableGit root (Windows only).
    pub git: Option<PathBuf>,
    /// `git/bin/bash.exe` or `git/usr/bin/bash.exe`.
    pub git_bash: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PiCommand {
    pub program: PathBuf,
    pub prefix: Vec<OsString>,
}

/// Locate the bundled runtime. Explicit env first, then beside the executable,
/// then (debug only) the repository staging directory.
pub fn resolve() -> Option<PiRuntime> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = std::env::var_os("PI_STAR_PI_RUNTIME") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(RUNTIME_DIR));
        }
    }
    #[cfg(debug_assertions)]
    {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        candidates.push(manifest.join("..").join("..").join("app").join(RUNTIME_DIR));
        candidates.push(
            manifest
                .join("..")
                .join("..")
                .join("dist")
                .join(RUNTIME_DIR),
        );
    }
    candidates.iter().find_map(|dir| from_dir(dir))
}

fn from_dir(dir: &Path) -> Option<PiRuntime> {
    let node = dir.join(node_name());
    if !node.is_file() {
        return None;
    }
    let package_dir = dir.join("pi");
    if !package_dir.join("package.json").is_file() {
        return None;
    }
    let cli_js = ["dist/bundle/cli.js", "dist/cli.js"]
        .iter()
        .map(|relative| package_dir.join(relative))
        .find(|path| path.is_file())?;
    let extension = ["agent-extension/index.js", "agent-extension/index.ts"]
        .iter()
        .map(|relative| dir.join(relative))
        .find(|path| path.is_file());
    let git_dir = dir.join("git");
    let git_bash = ["bin/bash.exe", "usr/bin/bash.exe"]
        .iter()
        .map(|relative| git_dir.join(relative))
        .find(|path| path.is_file());
    Some(PiRuntime {
        dir: dir.to_path_buf(),
        node,
        cli_js,
        package_dir,
        extension,
        git: git_bash.as_ref().map(|_| git_dir),
        git_bash,
    })
}

/// pi-ai's bundled model catalog, beside the runtime's `pi` package:
/// every provider's chat models, so the models panel needs no network call to
/// list a provider that has a key.
pub fn catalog_dir() -> Option<PathBuf> {
    let runtime = resolve()?;
    let dir = runtime
        .package_dir
        .join("node_modules")
        .join("@earendil-works")
        .join("pi-ai")
        .join("dist")
        .join("providers")
        .join("data");
    dir.is_dir().then_some(dir)
}

fn node_name() -> &'static str {
    if cfg!(windows) { "node.exe" } else { "node" }
}

/// The repository's own `agent-extension/`, used by debug builds.
///
/// A debug binary resolves the staged `app/pi-runtime`, whose copied extension
/// goes stale as soon as the source changes. Editing the extension then had no
/// effect until someone re-ran `scripts/prepare-pi-runtime.mjs`. Packaged builds
/// have no source tree, so they keep the bundled copy.
#[cfg(debug_assertions)]
fn source_extension() -> Option<PathBuf> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("agent-extension");
    ["index.js", "index.ts"]
        .iter()
        .map(|name| root.join(name))
        .find(|path| path.is_file())
}

#[cfg(not(debug_assertions))]
fn source_extension() -> Option<PathBuf> {
    None
}

/// Populate the environment consumed by `pi_rpc`, the prompt builder and the
/// export path. An explicit `PI_STAR_PI_CLI` wins and disables auto-detection.
pub fn apply_env() {
    if std::env::var_os("PI_STAR_PI_CLI").is_some() {
        return;
    }
    let Some(runtime) = resolve() else {
        return;
    };
    set_if_absent("PI_STAR_PI_RUNTIME", &runtime.dir);
    set_if_absent("PI_STAR_PI_NODE", &runtime.node);
    set_if_absent("PI_STAR_PI_JS", &runtime.cli_js);
    set_if_absent("PI_PACKAGE_DIR", &runtime.package_dir);
    let extension = source_extension().or_else(|| runtime.extension.clone());
    if let Some(extension) = &extension {
        set_if_absent("PI_STAR_AGENT_EXTENSION", extension);
    }
    if let Some(git) = &runtime.git {
        set_if_absent("PI_STAR_GIT_HOME", git);
        if let Some(bash) = &runtime.git_bash {
            set_if_absent("PI_STAR_BASH", bash);
        }
    }
    #[cfg(windows)]
    if let Some(git) = &runtime.git {
        prepend_git_path(git);
    }
    tracing::debug!(
        dir = %runtime.dir.display(),
        node = %runtime.node.display(),
        pi = %runtime.cli_js.display(),
        "using bundled pi runtime"
    );
}

/// The `pi` invocation used by RPC, export and other CLI helpers.
pub fn command() -> PiCommand {
    if let Some(cli) = std::env::var_os("PI_STAR_PI_CLI") {
        return PiCommand {
            program: PathBuf::from(cli),
            prefix: Vec::new(),
        };
    }
    if let (Some(node), Some(js)) = (
        std::env::var_os("PI_STAR_PI_NODE"),
        std::env::var_os("PI_STAR_PI_JS"),
    ) {
        return PiCommand {
            program: PathBuf::from(node),
            prefix: vec![OsString::from(js)],
        };
    }
    if let Some(runtime) = resolve() {
        return PiCommand {
            program: runtime.node,
            prefix: vec![runtime.cli_js.into_os_string()],
        };
    }
    PiCommand {
        program: PathBuf::from("pi"),
        prefix: Vec::new(),
    }
}

pub fn extension_path() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("PI_STAR_AGENT_EXTENSION") {
        let path = PathBuf::from(value);
        if path.is_file() {
            return Some(path);
        }
    }
    resolve().and_then(|runtime| runtime.extension)
}

/// Node used by small helpers that import pi's own modules (the OAuth bridge).
/// Explicit override first, then the bundled runtime, then `PATH`.
pub fn node_command() -> Option<PathBuf> {
    if let Some(node) = std::env::var_os("PI_STAR_PI_NODE") {
        return Some(PathBuf::from(node));
    }
    if let Some(runtime) = resolve() {
        return Some(runtime.node);
    }
    which(node_name())
}

/// The `@earendil-works/pi-coding-agent` package directory. The OAuth bridge
/// runs with this as its working directory so `@earendil-works/pi-ai` resolves
/// to the same install the standard pi backend uses.
pub fn package_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("PI_PACKAGE_DIR") {
        let dir = PathBuf::from(dir);
        if dir.join("package.json").is_file() {
            return Some(dir);
        }
    }
    if let Some(js) = std::env::var_os("PI_STAR_PI_JS")
        && let Some(dir) = package_dir_from_cli(Path::new(&js))
    {
        return Some(dir);
    }
    if let Some(runtime) = resolve() {
        return Some(runtime.package_dir);
    }
    let cli = which("pi")?;
    let resolved = std::fs::canonicalize(cli).ok()?;
    package_dir_from_cli(&resolved)
}

fn package_dir_from_cli(cli: &Path) -> Option<PathBuf> {
    let mut current = cli.parent();
    while let Some(dir) = current {
        if dir.join("package.json").is_file() {
            return Some(dir.to_path_buf());
        }
        current = dir.parent();
    }
    None
}

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let candidates = [
        name.to_string(),
        format!("{name}.cmd"),
        format!("{name}.exe"),
    ];
    std::env::split_paths(&path).find_map(|dir| {
        candidates
            .iter()
            .map(|candidate| dir.join(candidate))
            .find(|candidate| candidate.is_file())
    })
}

fn set_if_absent(name: &str, value: &Path) {
    if std::env::var_os(name).is_none() {
        // SAFETY: called once from `main` before any worker thread is started.
        unsafe { std::env::set_var(name, value) };
    }
}

#[cfg(windows)]
fn prepend_git_path(git: &Path) {
    let mut dirs = Vec::new();
    for relative in ["cmd", "ucrt64/bin", "mingw64/bin", "usr/bin", "bin"] {
        let dir = git.join(relative);
        if dir.is_dir() {
            dirs.push(dir);
        }
    }
    let Some(existing) = std::env::var_os("PATH") else {
        return;
    };
    for dir in std::env::split_paths(&existing) {
        if !dirs.iter().any(|candidate| candidate == &dir) {
            dirs.push(dir);
        }
    }
    if let Ok(path) = std::env::join_paths(dirs) {
        // SAFETY: called once from `main` before any worker thread is started.
        unsafe { std::env::set_var("PATH", path) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_layout_is_recognized() {
        let root = std::env::temp_dir().join(format!(
            "pistar-runtime-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("pi/dist/bundle")).unwrap();
        std::fs::create_dir_all(root.join("agent-extension")).unwrap();
        std::fs::write(root.join(node_name()), b"").unwrap();
        std::fs::write(root.join("pi/package.json"), "{}").unwrap();
        std::fs::write(root.join("pi/dist/bundle/cli.js"), "").unwrap();
        std::fs::write(root.join("agent-extension/index.js"), "").unwrap();
        std::fs::create_dir_all(root.join("git/bin")).unwrap();
        std::fs::write(root.join("git/bin/bash.exe"), b"").unwrap();

        let runtime = from_dir(&root).expect("runtime");
        assert_eq!(runtime.node, root.join(node_name()));
        assert_eq!(runtime.cli_js, root.join("pi/dist/bundle/cli.js"));
        assert!(runtime.extension.is_some());
        assert!(runtime.git.is_some());
        assert_eq!(runtime.git_bash.unwrap(), root.join("git/bin/bash.exe"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn incomplete_layout_is_rejected() {
        let root = std::env::temp_dir().join(format!(
            "pistar-runtime-missing-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(node_name()), b"").unwrap();
        assert!(from_dir(&root).is_none());
        let _ = std::fs::remove_dir_all(root);
    }
}

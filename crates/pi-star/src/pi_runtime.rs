//! Bundled `pi` runtime discovery.
//!
//! Desktop installers ship `pi-runtime/` beside the `pi-star` binary:
//!
//! ```text
//! pi-runtime/
//!   node(.exe)
//!   pi/                    @earendil-works/pi-coding-agent + node_modules
//!   agent-extension/       pi-star's host extension
//!   python/                CPython (python-build-standalone), for MCP servers
//!   bin/                   pi launcher, fd + rg (on PATH for pi-star)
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
    /// Bundled `fd`/`rg` binaries used by pi's `find`/`grep` tools.
    pub bin: Option<PathBuf>,
    /// The bundled CPython interpreter, for MCP servers and skills that run
    /// `python`/`python3` on a machine that has none.
    pub python: Option<PathBuf>,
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
    let bin_dir = dir.join("bin");
    let bin = bin_dir.is_dir().then_some(bin_dir);
    let python = [
        "python/bin/python3",
        "python/bin/python",
        "python/python.exe",
    ]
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
        bin,
        python,
        git: git_bash.as_ref().map(|_| git_dir),
        git_bash,
    })
}

/// The staged runtime's own pi version, read once from its `package.json`.
/// `None` when no runtime is staged (a system `pi` from `PI_STAR_PI_CLI` has a
/// version this process cannot know without running it).
pub fn version() -> Option<&'static str> {
    static VERSION: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    VERSION
        .get_or_init(|| {
            let runtime = resolve()?;
            package_version(&runtime.package_dir)
        })
        .as_deref()
}

/// The bundled Python's version, as the staging script recorded it.
pub fn python_version() -> Option<&'static str> {
    static VERSION: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    VERSION
        .get_or_init(|| {
            let interpreter = resolve()?.python?;
            let dir = interpreter.parent()?.parent()?;
            std::fs::read_to_string(dir.join("PYTHON-VERSION"))
                .ok()
                .map(|text| text.trim().to_string())
                .filter(|version| !version.is_empty())
        })
        .as_deref()
}

/// A pi package directory's `version`, as the CLI it holds reports it.
fn package_version(package_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(package_dir.join("package.json")).ok()?;
    let manifest: serde_json::Value = serde_json::from_str(&text).ok()?;
    manifest
        .get("version")
        .and_then(|version| version.as_str())
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .map(str::to_owned)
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
        // `cargo run` from a checkout has no staged runtime: say so once, on
        // stderr, instead of leaving the PATH fallback to fail unexplained.
        tracing::warn!(
            "no bundled pi runtime found; the standard backend will use the \
             system pi (prepare one with scripts/prepare-pi-runtime.mjs)"
        );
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
    // pi finds fd/rg on PATH before downloading them; prepending the bundled
    // directory keeps grep/find working without network access.
    if let Some(bin) = &runtime.bin {
        prepend_paths(std::slice::from_ref(bin));
    }
    // MCP servers and skills reach for `python`/`python3`, which a fresh
    // Windows or macOS has none of. Windows prepends: the Store's `python.exe`
    // app-execution alias sits earlier on PATH and opens the Store instead of
    // running. Elsewhere the system interpreter stays first, so a machine with
    // its own python keeps it and the bundle answers only when there is none.
    if let Some(python) = &runtime.python {
        set_if_absent("PI_STAR_PYTHON", python);
        if let Some((dir, front)) = python_path(&runtime) {
            set_path(std::slice::from_ref(&dir), front);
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
        return command_for_path(PathBuf::from(cli));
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
    // A global npm install: run the package's CLI with node. Its `pi` is a
    // shell script and its `pi.cmd` a batch file, and Windows starts neither
    // without a shell in between (os error 193 on the script).
    if let Some(cli) = which("pi") {
        if let (Some(node), Some(js)) = (node_command(), npm_package_cli(&cli)) {
            return PiCommand {
                program: node,
                prefix: vec![js.into_os_string()],
            };
        }
        return command_for_path(cli);
    }
    PiCommand {
        program: PathBuf::from("pi"),
        prefix: Vec::new(),
    }
}

/// `dist/.../cli.js` of the package a shim'd `pi` belongs to.
///
/// npm links the package under the prefix that holds the shim
/// (`<prefix>/node_modules/...`). Other installers (pnpm, yarn) keep it
/// elsewhere, so the shim itself is the second source: every one of them names
/// the CLI it starts.
fn npm_package_cli(shim: &Path) -> Option<PathBuf> {
    let package = shim.parent()?.join(package_node_modules_path());
    let from_prefix = ["dist/bundle/cli.js", "dist/cli.js"]
        .iter()
        .map(|relative| package.join(relative))
        .find(|path| path.is_file());
    from_prefix.or_else(|| cli_from_shim(shim))
}

/// The `cli.js` a launcher script starts, resolved against the script's own
/// directory. Both the POSIX and the batch form name it; `%~dp0` (the batch
/// equivalent of `$(dirname "$0")`) stands for that directory.
fn cli_from_shim(shim: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(shim).ok()?;
    let dir = shim.parent()?;
    for token in text.split(|ch: char| ch.is_whitespace() || ch == '"' || ch == '\'' || ch == '=') {
        // A shim wraps the path in quotes, `${...}/`, `$(dirname "$0")/` or
        // `%~dp0`: keep only the characters a path can be made of.
        let token =
            token.trim_matches(|ch: char| !ch.is_ascii_alphanumeric() && !"/\\._-@~%".contains(ch));
        if !token.ends_with("cli.js") {
            continue;
        }
        let relative = token
            .strip_prefix("%~dp0")
            .unwrap_or(token)
            .replace('\\', "/");
        let absolute = PathBuf::from(&relative);
        if absolute.is_file() {
            return Some(absolute);
        }
        // `$(dirname "$0")` leaves the separator that followed it: the rest is
        // relative to the shim, not a path from the root.
        let joined = dir.join(relative.trim_start_matches('/'));
        if joined.is_file() {
            return Some(joined);
        }
    }
    None
}

fn package_node_modules_path() -> PathBuf {
    Path::new("node_modules")
        .join("@earendil-works")
        .join("pi-coding-agent")
}

/// Run a resolved `pi` path the way a shell would.
///
/// Windows starts neither an extension-less npm shim nor a `.cmd`/`.bat` file on
/// its own: the batch file runs through `cmd.exe`, and a bare shim defers to the
/// `pi.cmd` beside it.
fn command_for_path(cli: PathBuf) -> PiCommand {
    #[cfg(windows)]
    if let Some(shim) = windows_shim(&cli) {
        let shell = std::env::var_os("ComSpec").unwrap_or_else(|| OsString::from("cmd.exe"));
        return PiCommand {
            program: PathBuf::from(shell),
            prefix: vec![OsString::from("/c"), shim.into_os_string()],
        };
    }
    PiCommand {
        program: cli,
        prefix: Vec::new(),
    }
}

/// The batch file Windows can start for `cli`: a `.cmd`/`.bat` path itself, or
/// the `pi.cmd` npm writes beside its extension-less shell script.
#[cfg(windows)]
fn windows_shim(cli: &Path) -> Option<PathBuf> {
    match cli.extension().and_then(|extension| extension.to_str()) {
        Some(extension)
            if extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat") =>
        {
            Some(cli.to_path_buf())
        }
        Some(_) => None,
        None => {
            let batch = cli.with_extension("cmd");
            batch.is_file().then_some(batch)
        }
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
    // A global npm install links the package under the prefix that holds the
    // shim; the shim itself is a script with no package above it.
    if let Some(dir) = cli
        .parent()
        .map(|prefix| prefix.join(package_node_modules_path()))
        && dir.join("package.json").is_file()
    {
        return Some(dir);
    }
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
    // Windows runs what PATHEXT names, and npm writes an extension-less shell
    // script next to its `.cmd`: the executable names come first so a lookup
    // never lands on the script. Unix has no such suffixes.
    #[cfg(windows)]
    let candidates = [
        format!("{name}.exe"),
        format!("{name}.cmd"),
        format!("{name}.bat"),
        format!("{name}.com"),
        name.to_string(),
    ];
    #[cfg(not(windows))]
    let candidates = [name.to_string()];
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

/// The bundled interpreter's PATH directory, and whether it goes in front:
/// Windows must beat the Store's `python.exe` alias, which opens the Store;
/// elsewhere a machine's own python keeps precedence and the bundle answers
/// only when there is none.
fn python_path(runtime: &PiRuntime) -> Option<(PathBuf, bool)> {
    let dir = runtime.python.as_ref()?.parent()?.to_path_buf();
    Some((dir, cfg!(windows)))
}

/// `dirs` placed before or after `existing`, one copy of each entry.
fn ordered_path(dirs: &[PathBuf], existing: &[PathBuf], front: bool) -> Vec<PathBuf> {
    fn push(all: &mut Vec<PathBuf>, dir: &PathBuf) {
        if !all.iter().any(|candidate| candidate == dir) {
            all.push(dir.clone());
        }
    }
    let mut all: Vec<PathBuf> = Vec::new();
    if front {
        for dir in dirs {
            push(&mut all, dir);
        }
        for dir in existing {
            push(&mut all, dir);
        }
    } else {
        for dir in existing {
            push(&mut all, dir);
        }
        for dir in dirs {
            push(&mut all, dir);
        }
    }
    all
}

fn set_path(dirs: &[PathBuf], front: bool) {
    let existing: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    if let Ok(path) = std::env::join_paths(ordered_path(dirs, &existing, front)) {
        // SAFETY: called once from `main` before any worker thread is started.
        unsafe { std::env::set_var("PATH", path) };
    }
}

/// Prepend `dirs` to PATH, preserving the existing entries and dropping
/// duplicates.
fn prepend_paths(dirs: &[PathBuf]) {
    set_path(dirs, true);
}

/// Append `dirs` to PATH, after every existing entry and without duplicates.
fn append_paths(dirs: &[PathBuf]) {
    set_path(dirs, false);
}

#[cfg(windows)]
fn prepend_git_path(git: &Path) {
    let dirs: Vec<PathBuf> = ["cmd", "ucrt64/bin", "mingw64/bin", "usr/bin", "bin"]
        .iter()
        .map(|relative| git.join(relative))
        .filter(|dir| dir.is_dir())
        .collect();
    prepend_paths(&dirs);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_runtime_version_comes_from_its_manifest() {
        let root = std::env::temp_dir().join(format!(
            "pistar-version-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"@earendil-works/pi-coding-agent","version":"1.9.1"}"#,
        )
        .unwrap();
        assert_eq!(package_version(&root).as_deref(), Some("1.9.1"));
        // An unreadable or versionless manifest has no version to report.
        std::fs::write(root.join("package.json"), r#"{"name":"pi"}"#).unwrap();
        assert_eq!(package_version(&root), None);
        std::fs::write(root.join("package.json"), "not json").unwrap();
        assert_eq!(package_version(&root), None);
        std::fs::remove_file(root.join("package.json")).unwrap();
        assert_eq!(package_version(&root), None);
        let _ = std::fs::remove_dir_all(&root);
    }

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
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let rg = if cfg!(windows) { "rg.exe" } else { "rg" };
        std::fs::write(root.join("bin").join(rg), b"").unwrap();

        let runtime = from_dir(&root).expect("runtime");
        assert_eq!(runtime.node, root.join(node_name()));
        assert_eq!(runtime.cli_js, root.join("pi/dist/bundle/cli.js"));
        assert!(runtime.extension.is_some());
        assert_eq!(runtime.bin, Some(root.join("bin")));
        assert!(runtime.git.is_some());
        assert_eq!(runtime.git_bash.unwrap(), root.join("git/bin/bash.exe"));
        // A runtime without a bundled python reports none; one with it does.
        assert_eq!(runtime.python, None);
        let python = if cfg!(windows) {
            root.join("python/python.exe")
        } else {
            root.join("python/bin/python3")
        };
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        std::fs::write(&python, b"").unwrap();
        std::fs::write(root.join("python/PYTHON-VERSION"), "3.13.18\n").unwrap();
        let runtime = from_dir(&root).expect("runtime");
        assert_eq!(runtime.python.as_deref(), Some(python.as_path()));
        assert_eq!(
            python_path(&runtime),
            Some((python.parent().unwrap().to_path_buf(), cfg!(windows)))
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_bundled_python_goes_where_the_system_one_cannot_shadow_it() {
        // Windows: the Store's python.exe app-execution alias comes first on
        // PATH and would open the Store, so the bundled one must precede it.
        // Elsewhere a machine's own python keeps precedence.
        let entries = ordered_path(
            &[PathBuf::from("/bundle/python/bin")],
            &[PathBuf::from("/usr/bin")],
            cfg!(windows),
        );
        assert_eq!(
            entries,
            if cfg!(windows) {
                vec![
                    PathBuf::from("/bundle/python/bin"),
                    PathBuf::from("/usr/bin"),
                ]
            } else {
                vec![
                    PathBuf::from("/usr/bin"),
                    PathBuf::from("/bundle/python/bin"),
                ]
            }
        );
        // An entry already present is not added twice.
        let entries = ordered_path(
            &[PathBuf::from("/bundle/bin")],
            &[PathBuf::from("/bundle/bin")],
            true,
        );
        assert_eq!(entries, vec![PathBuf::from("/bundle/bin")]);
    }

    #[test]
    fn a_launcher_script_names_the_cli_it_starts() {
        let root = std::env::temp_dir().join(format!(
            "pistar-shim-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let cli = root.join("lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli, "").unwrap();
        let shim = root.join("pi");
        std::fs::write(
            &shim,
            "#!/bin/sh\nexec node \"$(dirname \"$0\")/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js\" \"$@\"\n",
        )
        .unwrap();
        assert_eq!(cli_from_shim(&shim), Some(cli.clone()));

        // npm's batch shim spells the same path relative to `%~dp0`.
        let batch = root.join("pi.cmd");
        std::fs::write(
            &batch,
            "@echo off\r\nnode \"%~dp0lib\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js\" %*\r\n",
        )
        .unwrap();
        assert_eq!(cli_from_shim(&batch), Some(cli));

        // pnpm writes the real path: it is used as it stands.
        let store = root.join("store/5/node_modules/@earendil-works/pi-coding-agent/dist/bundle");
        std::fs::create_dir_all(&store).unwrap();
        let absolute = store.join("cli.js");
        std::fs::write(&absolute, "").unwrap();
        std::fs::write(
            &shim,
            format!("#!/bin/sh\nexec node \"{}\" \"$@\"\n", absolute.display()),
        )
        .unwrap();
        assert_eq!(cli_from_shim(&shim), Some(absolute));

        std::fs::write(&shim, "#!/bin/sh\nexec pi-real \"$@\"\n").unwrap();
        assert_eq!(cli_from_shim(&shim), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_plain_cli_path_runs_directly() {
        let command = command_for_path(PathBuf::from("/usr/local/bin/pi"));
        assert_eq!(command.program, PathBuf::from("/usr/local/bin/pi"));
        assert!(command.prefix.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn an_npm_shim_runs_through_the_command_shell() {
        let command = command_for_path(PathBuf::from(r"C:\Users\me\AppData\Roaming\npm\pi.cmd"));
        assert!(
            command
                .program
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe"))
        );
        assert_eq!(
            command.prefix,
            vec![
                OsString::from("/c"),
                OsString::from(r"C:\Users\me\AppData\Roaming\npm\pi.cmd")
            ]
        );
    }

    #[test]
    fn an_npm_prefix_resolves_the_package_cli() {
        let root = std::env::temp_dir().join(format!(
            "pistar-npm-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let cli = root
            .join(package_node_modules_path())
            .join("dist/bundle/cli.js");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli, "").unwrap();
        std::fs::write(root.join("pi"), "").unwrap();
        std::fs::write(root.join("pi.cmd"), "").unwrap();

        assert_eq!(npm_package_cli(&root.join("pi")), Some(cli.clone()));
        assert_eq!(npm_package_cli(&root.join("pi.cmd")), Some(cli));
        let _ = std::fs::remove_dir_all(&root);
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

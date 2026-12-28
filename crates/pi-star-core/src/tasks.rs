//! Project tasks: the commands a project declares, and the runs started from
//! them.
//!
//! A task is a label plus one command line, read from the manifests that
//! projects already keep — `package.json` scripts, Makefile targets, justfile
//! recipes, `.vscode/tasks.json`, Cargo, Deno and Taskfile — rather than from a
//! file of our own. The scan starts at the project root, follows the checkout
//! the project lives in, and walks a few directories down, because a workspace
//! may hold several repositories and a repository may hold several packages.
//! Every task keeps the directory of the manifest that declares it, and runs
//! there.
//!
//! Runs are server-owned: a task started by the agent keeps running while the
//! turn ends, its output is kept in a ring the caller can tail, and starting a
//! task that is already running restarts it — which is what a dev server needs.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt};

/// How far below the project root the scanner looks. Enough for
/// `repo/packages/app`, not a filesystem crawl.
pub const SCAN_DEPTH: usize = 3;
const MAX_DIRS: usize = 1500;
const MAX_MANIFESTS: usize = 48;
const MAX_TASKS: usize = 300;
/// How much of a run's output is kept. Enough for a stack trace or a dev
/// server's startup, small enough that a chatty watcher cannot grow the server.
const OUTPUT_LIMIT: usize = 256 * 1024;
const MAX_RUNS: usize = 32;
const STOP_GRACE: Duration = Duration::from_secs(3);

/// Directories that never hold a project's own manifests, and are big enough
/// that walking them would dominate the scan.
const SKIPPED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "venv",
    "__pycache__",
    "pods",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".gradle",
    ".idea",
    ".git",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskSource {
    Package,
    Make,
    Just,
    Vscode,
    Cargo,
    Deno,
    Taskfile,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectTask {
    pub id: String,
    pub label: String,
    /// The exact line written to the shell.
    pub command: String,
    /// The checkout this manifest belongs to; `None` outside any repository.
    /// This is what the project picker filters on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// The absolute directory the command starts in.
    pub cwd: String,
    /// The manifest's directory, relative to the scanned project root ("" is
    /// the root itself). Two tasks with the same label in different folders
    /// are told apart by this.
    pub dir: String,
    pub source: TaskSource,
    /// The script body, the Makefile/just comment, the Deno/Taskfile command.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// One checkout the scan found, for the project picker.
#[derive(Debug, Clone, Serialize)]
pub struct RepoSummary {
    pub root: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskScan {
    /// The project root the scan started from.
    pub root: String,
    /// Every checkout the scan walked, whether or not it produced tasks.
    pub repos: Vec<RepoSummary>,
    pub tasks: Vec<ProjectTask>,
    /// The git checkout the project root belongs to, when it belongs to one.
    /// The menu and the agent use it as the default scope.
    pub repo_root: Option<String>,
    /// The manifest files that produced tasks.
    pub manifests: Vec<String>,
    /// A scan limit was hit; the list is the first part of it.
    pub truncated: bool,
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum Manifest {
    Package,
    Make(&'static str),
    Just(&'static str),
    Vscode,
    Cargo,
    Deno(&'static str),
    Taskfile(&'static str),
}

fn first_file(dir: &Path, names: &[&'static str]) -> Option<&'static str> {
    names.iter().copied().find(|name| dir.join(name).is_file())
}

fn manifests_in(dir: &Path) -> Vec<Manifest> {
    let mut found = Vec::new();
    if dir.join("package.json").is_file() {
        found.push(Manifest::Package);
    }
    if let Some(name) = first_file(dir, &["Makefile", "makefile", "GNUmakefile"]) {
        found.push(Manifest::Make(name));
    }
    if let Some(name) = first_file(dir, &["justfile", "Justfile", ".justfile"]) {
        found.push(Manifest::Just(name));
    }
    if dir.join(".vscode").join("tasks.json").is_file() {
        found.push(Manifest::Vscode);
    }
    if dir.join("Cargo.toml").is_file() {
        found.push(Manifest::Cargo);
    }
    if let Some(name) = first_file(dir, &["deno.json", "deno.jsonc"]) {
        found.push(Manifest::Deno(name));
    }
    if let Some(name) = first_file(
        dir,
        &[
            "Taskfile.yml",
            "Taskfile.yaml",
            "taskfile.yml",
            "taskfile.yaml",
        ],
    ) {
        found.push(Manifest::Taskfile(name));
    }
    found
}

fn skip_dir(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return true;
    };
    if name.starts_with('.') {
        return true;
    }
    SKIPPED_DIRS.contains(&name.to_ascii_lowercase().as_str())
}

/// The path of `dir` relative to `base`, with `/` separators; `..` segments
/// when the directory is above the project root (a session started inside a
/// repository still sees the repository's own manifests).
/// A path as the app spells it: no Windows extended-length prefix, so it can
/// be compared with a session's own project root and shown in a tool result.
fn display(path: &Path) -> String {
    crate::config::simplify_path(path)
        .to_string_lossy()
        .into_owned()
}

fn relative_dir(base: &Path, dir: &Path) -> String {
    if let Ok(rest) = dir.strip_prefix(base) {
        return rest
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
    }
    let base_parts = base.components().collect::<Vec<_>>();
    let dir_parts = dir.components().collect::<Vec<_>>();
    let common = base_parts
        .iter()
        .zip(dir_parts.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_string(); base_parts.len() - common];
    parts.extend(
        dir_parts[common..]
            .iter()
            .map(|part| part.as_os_str().to_string_lossy().into_owned()),
    );
    parts.join("/")
}

/// Read the project's manifests. Missing files are not errors: a project with
/// no manifest simply has no tasks.
pub fn discover(base: &Path) -> TaskScan {
    discover_in(base, None)
}

/// Scan `base`, optionally keeping only the manifests of one checkout. The
/// filter is applied while collecting manifests, so one repository's tasks
/// cannot push another's past the task cap in a large workspace.
pub fn discover_in(base: &Path, repo_filter: Option<&Path>) -> TaskScan {
    let base = std::fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
    let repo_root = crate::project::git_toplevel(&base);
    let mut repo_roots = HashSet::new();
    if let Some(root) = repo_root.as_ref() {
        repo_roots.insert(crate::project::canonical(root));
    }
    let mut queue = VecDeque::from([(base.clone(), 0usize)]);
    // A session started in a subdirectory of a checkout still belongs to the
    // repository: scan from its root too, so `cargo test` at the top is there.
    if let Some(root) = repo_root.as_ref()
        && !crate::project::same_path(root, &base)
    {
        queue.push_back((root.clone(), 0));
    }

    let mut seen = HashSet::new();
    let mut visited = 0usize;
    let mut manifests = Vec::new();
    let mut truncated = false;
    while let Some((dir, depth)) = queue.pop_front() {
        if !seen.insert(dir.clone()) {
            continue;
        }
        visited += 1;
        if visited > MAX_DIRS {
            truncated = true;
            break;
        }
        if dir.join(".git").exists() {
            repo_roots.insert(crate::project::canonical(&dir));
        }
        // A directory's own checkout decides whether its manifests are in
        // scope; the nearest `.git` above it is that checkout.
        let checkout = enclosing_checkout(&dir, &base, repo_root.as_deref());
        let in_scope = match repo_filter {
            Some(filter) => {
                crate::project::same_path(&checkout, &crate::project::canonical(filter))
            }
            None => true,
        };
        if in_scope {
            for manifest in manifests_in(&dir) {
                if manifests.len() >= MAX_MANIFESTS {
                    truncated = true;
                    break;
                }
                manifests.push((dir.clone(), manifest));
            }
        }
        if depth >= SCAN_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut children = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.is_dir() && !skip_dir(path))
            .collect::<Vec<_>>();
        children.sort();
        for child in children {
            queue.push_back((child, depth + 1));
        }
    }

    // A checkout's ignored trees are generated or installed, not the project's
    // own manifests: the bundled runtime under `app/pi-runtime` is one.
    if let Some(root) = repo_root.as_ref() {
        let dirs = manifests
            .iter()
            .map(|(dir, _)| dir.clone())
            .collect::<Vec<_>>();
        let mut unique = dirs.clone();
        unique.sort();
        unique.dedup();
        let ignored = crate::project::git_ignored_paths(root, &unique);
        manifests.retain(|(dir, _)| !ignored.contains(&crate::project::canonical(dir)));
    }
    // Cargo's verbs are per workspace: the crates inside the root workspace are
    // covered by `cargo test` at the root, and listing six verbs for each of
    // them buries everything else. Keep the outermost Cargo.toml of each
    // checkout.
    manifests = keep_outermost_cargo(manifests, &base, repo_root.as_deref());

    let mut tasks = Vec::new();
    let mut manifest_paths = Vec::new();
    for (dir, manifest) in &manifests {
        manifest_paths.push(match manifest {
            Manifest::Package => dir.join("package.json"),
            Manifest::Make(name) => dir.join(name),
            Manifest::Just(name) => dir.join(name),
            Manifest::Vscode => dir.join(".vscode").join("tasks.json"),
            Manifest::Cargo => dir.join("Cargo.toml"),
            Manifest::Deno(name) => dir.join(name),
            Manifest::Taskfile(name) => dir.join(name),
        });
        let checkout = enclosing_checkout(dir, &base, repo_root.as_deref());
        let repo = repo_roots.contains(&checkout).then(|| display(&checkout));
        tasks.extend(tasks_from(dir, manifest, &base, repo));
        if tasks.len() >= MAX_TASKS {
            tasks.truncate(MAX_TASKS);
            truncated = true;
            break;
        }
    }

    // The same command in the same directory is one task, however many
    // manifests mention it; the first mention wins.
    let mut seen_tasks = HashSet::new();
    tasks.retain(|task| seen_tasks.insert((task.cwd.clone(), task.command.clone())));

    let mut repos = repo_roots
        .into_iter()
        .map(|root| RepoSummary {
            name: root
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| display(&root)),
            root: display(&root),
        })
        .collect::<Vec<_>>();
    repos.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.root.cmp(&b.root)));

    TaskScan {
        root: display(&base),
        repos,
        tasks,
        repo_root: repo_root.as_deref().map(display),
        manifests: manifest_paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
        truncated,
    }
}

/// Drop a Cargo.toml that lives under another Cargo.toml of the same checkout.
fn keep_outermost_cargo(
    manifests: Vec<(PathBuf, Manifest)>,
    base: &Path,
    repo_root: Option<&Path>,
) -> Vec<(PathBuf, Manifest)> {
    let mut groups: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    for (dir, manifest) in &manifests {
        if matches!(manifest, Manifest::Cargo) {
            groups
                .entry(enclosing_checkout(dir, base, repo_root))
                .or_default()
                .push(dir.clone());
        }
    }
    let mut keep = HashSet::new();
    for (root, dirs) in &groups {
        let shallowest = dirs
            .iter()
            .map(|dir| {
                dir.strip_prefix(root)
                    .map(|rest| rest.components().count())
                    .unwrap_or(0)
            })
            .min()
            .unwrap_or(0);
        for dir in dirs {
            let depth = dir
                .strip_prefix(root)
                .map(|rest| rest.components().count())
                .unwrap_or(0);
            if depth == shallowest {
                keep.insert(dir.clone());
            }
        }
    }
    manifests
        .into_iter()
        .filter(|(dir, manifest)| !matches!(manifest, Manifest::Cargo) || keep.contains(dir))
        .collect()
}

/// The checkout a directory belongs to: the nearest ancestor with a `.git`
/// (a nested repository is its own), else the project root's repository, else
/// the project root itself.
fn enclosing_checkout(dir: &Path, base: &Path, repo_root: Option<&Path>) -> PathBuf {
    let stop = repo_root.unwrap_or(base);
    let mut current = Some(dir);
    while let Some(path) = current {
        if path.join(".git").exists() {
            return path.to_path_buf();
        }
        if crate::project::same_path(path, stop) || crate::project::same_path(path, base) {
            break;
        }
        current = path.parent();
    }
    stop.to_path_buf()
}

fn tasks_from(
    dir: &Path,
    manifest: &Manifest,
    base: &Path,
    repo: Option<String>,
) -> Vec<ProjectTask> {
    let relative = relative_dir(base, dir);
    let cwd = display(dir);
    let read = |name: &str| std::fs::read_to_string(dir.join(name)).ok();
    let mut out = Vec::new();
    let mut push =
        |source: TaskSource, key: &str, label: &str, command: String, detail: Option<String>| {
            if out.len() >= MAX_TASKS {
                return;
            }
            out.push(ProjectTask {
                id: format!("{}:{}#{}", source_name(source), relative, key),
                label: label.to_string(),
                command,
                repo: repo.clone(),
                cwd: cwd.clone(),
                dir: relative.clone(),
                source,
                detail,
            });
        };
    match manifest {
        Manifest::Package => {
            if let Some(text) = read("package.json") {
                let manager = package_manager_for(dir, &text);
                for task in parse_package_scripts(&text, &manager) {
                    push(
                        TaskSource::Package,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
        Manifest::Make(name) => {
            if let Some(text) = read(name) {
                for task in parse_make_targets(&text) {
                    push(
                        TaskSource::Make,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
        Manifest::Just(name) => {
            if let Some(text) = read(name) {
                for task in parse_just_recipes(&text) {
                    push(
                        TaskSource::Just,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
        Manifest::Cargo => {
            for (key, label) in [
                ("build", "build"),
                ("check", "check"),
                ("run", "run"),
                ("test", "test"),
                ("clippy", "clippy"),
                ("fmt", "fmt"),
            ] {
                push(
                    TaskSource::Cargo,
                    key,
                    label,
                    format!("cargo {key}"),
                    Some(format!("cargo {key}")),
                );
            }
        }
        Manifest::Deno(name) => {
            if let Some(text) = read(name) {
                for task in parse_deno_tasks(&text) {
                    push(
                        TaskSource::Deno,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
        Manifest::Taskfile(name) => {
            if let Some(text) = read(name) {
                for task in parse_taskfile_tasks(&text) {
                    push(
                        TaskSource::Taskfile,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
        Manifest::Vscode => {
            if let Some(text) = read(".vscode/tasks.json") {
                for task in parse_vscode_tasks(&text, dir) {
                    push(
                        TaskSource::Vscode,
                        &task.key,
                        &task.label,
                        task.command,
                        task.detail,
                    );
                }
            }
        }
    }
    out
}

fn source_name(source: TaskSource) -> &'static str {
    match source {
        TaskSource::Package => "package",
        TaskSource::Make => "make",
        TaskSource::Just => "just",
        TaskSource::Vscode => "vscode",
        TaskSource::Cargo => "cargo",
        TaskSource::Deno => "deno",
        TaskSource::Taskfile => "taskfile",
    }
}

/// One parsed entry, before it is given a directory and an id.
pub struct Draft {
    key: String,
    label: String,
    command: String,
    detail: Option<String>,
}

pub fn package_manager_for(dir: &Path, text: &str) -> String {
    if let Some(value) = crate::models::parse_json_text(text)
        && let Some(name) = value.get("packageManager").and_then(|value| value.as_str())
        && let Some(name) = name.split('@').next().filter(|name| !name.is_empty())
    {
        return name.to_string();
    }
    for (lockfile, manager) in [
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lockb", "bun"),
        ("bun.lock", "bun"),
    ] {
        if dir.join(lockfile).is_file() {
            return manager.to_string();
        }
    }
    "npm".to_string()
}

pub fn parse_package_scripts(text: &str, manager: &str) -> Vec<Draft> {
    let Some(value) = crate::models::parse_json_text(text) else {
        return Vec::new();
    };
    let Some(scripts) = value.get("scripts").and_then(|value| value.as_object()) else {
        return Vec::new();
    };
    scripts
        .iter()
        .filter_map(|(name, script)| {
            let script = script.as_str()?;
            if name.trim().is_empty() {
                return None;
            }
            Some(Draft {
                key: name.clone(),
                label: name.clone(),
                command: format!("{manager} run {name}"),
                detail: Some(script.trim().to_string()).filter(|text| !text.is_empty()),
            })
        })
        .collect()
}

pub fn parse_make_targets(text: &str) -> Vec<Draft> {
    let rule =
        Regex::new(r"^([A-Za-z0-9_][A-Za-z0-9_.%\-]*(?:\s+[A-Za-z0-9_][A-Za-z0-9_.%\-]*)*)\s*:")
            .expect("make target pattern");
    let comment = Regex::new(r"##\s*(.+)$").expect("make comment pattern");
    let mut drafts = Vec::new();
    let mut seen = HashSet::new();
    for line in text.lines() {
        let Some(captures) = rule.captures(line) else {
            continue;
        };
        let whole = captures.get(0).expect("whole match");
        // `NAME := value` is an assignment, not a rule.
        if line[whole.end()..].starts_with('=') {
            continue;
        }
        let description = comment
            .captures(line)
            .and_then(|caps| caps.get(1).map(|value| value.as_str().trim().to_string()))
            .filter(|value| !value.is_empty());
        let names = captures
            .get(1)
            .map(|value| value.as_str())
            .unwrap_or_default();
        for name in names.split_whitespace() {
            if name.contains('%') || !seen.insert(name.to_string()) {
                continue;
            }
            drafts.push(Draft {
                key: name.to_string(),
                label: name.to_string(),
                command: format!("make {name}"),
                // No `## description`: the menu falls back to the command line.
                detail: description.clone(),
            });
        }
    }
    drafts
}

pub fn parse_just_recipes(text: &str) -> Vec<Draft> {
    let recipe = Regex::new(r"^@?([A-Za-z_][A-Za-z0-9_-]*)(?:\s+[^:#]*)?:\s*(?:#\s*(.*))?$")
        .expect("just recipe pattern");
    let mut drafts = Vec::new();
    let mut seen = HashSet::new();
    // `just` documents a recipe with the comment block directly above it; that
    // comment is what belongs on the menu's second line.
    let mut comment: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            comment = None;
            continue;
        }
        if let Some(text) = trimmed.strip_prefix('#')
            && !line.starts_with(char::is_whitespace)
        {
            comment = Some(text.trim().to_string());
            continue;
        }
        let Some(captures) = recipe.captures(line) else {
            comment = None;
            continue;
        };
        let name = captures
            .get(1)
            .map(|value| value.as_str())
            .unwrap_or_default();
        if name.is_empty() || !seen.insert(name.to_string()) {
            continue;
        }
        let description = captures
            .get(2)
            .map(|value| value.as_str().trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| comment.take().filter(|value| !value.is_empty()));
        comment = None;
        drafts.push(Draft {
            key: name.to_string(),
            label: name.to_string(),
            command: format!("just {name}"),
            detail: description,
        });
    }
    drafts
}

/// `deno.json` / `deno.jsonc` `tasks`: the value is a command or a list.
pub fn parse_deno_tasks(text: &str) -> Vec<Draft> {
    let Some(value) = crate::models::parse_json_text(text) else {
        return Vec::new();
    };
    let Some(tasks) = value.get("tasks").and_then(|value| value.as_object()) else {
        return Vec::new();
    };
    tasks
        .iter()
        .filter_map(|(name, entry)| {
            let command = match entry {
                serde_json::Value::String(command) => Some(command.clone()),
                serde_json::Value::Array(parts) => Some(
                    parts
                        .iter()
                        .filter_map(|part| part.as_str())
                        .collect::<Vec<_>>()
                        .join(" && "),
                ),
                _ => None,
            }?;
            if name.trim().is_empty() || command.trim().is_empty() {
                return None;
            }
            Some(Draft {
                key: name.clone(),
                label: name.clone(),
                command: format!("deno task {name}"),
                detail: Some(command.trim().to_string()),
            })
        })
        .collect()
}

/// `Taskfile.yml` `tasks`: `desc` becomes the second line, `cmds` the detail.
pub fn parse_taskfile_tasks(text: &str) -> Vec<Draft> {
    let Ok(value) = yaml_serde::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let Some(tasks) = value.get("tasks").and_then(|value| value.as_object()) else {
        return Vec::new();
    };
    tasks
        .iter()
        .filter_map(|(name, entry)| {
            if name.trim().is_empty() || name.starts_with(':') {
                return None;
            }
            let mut detail = None;
            if let Some(object) = entry.as_object() {
                detail = object
                    .get("desc")
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
                    .or_else(|| first_taskfile_command(object));
            }
            Some(Draft {
                key: name.clone(),
                label: name.clone(),
                command: format!("task {name}"),
                detail,
            })
        })
        .collect()
}

fn first_taskfile_command(object: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    let commands = object.get("cmds")?.as_array()?;
    let first = commands.first()?;
    if let Some(text) = first.as_str() {
        return Some(text.trim().to_string());
    }
    first
        .get("cmd")
        .and_then(|value| value.as_str())
        .map(|value| value.trim().to_string())
}

/// `.vscode/tasks.json`: the tasks the user already runs from VS Code. Only
/// plain shell/process commands are imported — a task that depends on others,
/// or runs npm through VS Code's own task type, is not one command line.
pub fn parse_vscode_tasks(text: &str, dir: &Path) -> Vec<Draft> {
    let Some(value) = crate::models::parse_json_text(text) else {
        return Vec::new();
    };
    let Some(tasks) = value.get("tasks").and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    let mut drafts = Vec::new();
    for (index, entry) in tasks.iter().enumerate() {
        let Some(object) = entry.as_object() else {
            continue;
        };
        if object.contains_key("dependsOn") || object.contains_key("dependsOrder") {
            continue;
        }
        let kind = object.get("type").and_then(|value| value.as_str());
        if !matches!(kind, None | Some("shell") | Some("process")) {
            continue;
        }
        let Some(command) = object.get("command").and_then(|value| value.as_str()) else {
            continue;
        };
        let args = object
            .get("args")
            .and_then(|value| value.as_array())
            .map(|args| args.iter().filter_map(vscode_arg).collect::<Vec<_>>())
            .unwrap_or_default();
        let mut line = command.trim().to_string();
        for arg in args {
            if arg.is_empty() {
                continue;
            }
            if arg.contains([' ', '\t', '"', '\'']) && !arg.starts_with('"') {
                line.push_str(&format!(" \"{}\"", arg.replace('"', "\\\"")));
            } else {
                line.push(' ');
                line.push_str(&arg);
            }
        }
        if line.trim().is_empty() {
            continue;
        }
        let label = object
            .get("label")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(&line)
            .to_string();
        if let Some(cwd) = object
            .get("options")
            .and_then(|value| value.get("cwd"))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            // VS Code's own variable; the manifest's folder is its value here.
            let resolved = cwd.replace("${workspaceFolder}", &dir.to_string_lossy());
            let path = Path::new(&resolved);
            let target = if path.is_absolute() {
                path.to_path_buf()
            } else {
                dir.join(path)
            };
            if !target.is_dir() {
                continue;
            }
        }
        drafts.push(Draft {
            key: index.to_string(),
            label,
            command: line,
            detail: None,
        });
    }
    drafts
}

fn vscode_arg(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => Some(text.clone()),
        serde_json::Value::Number(number) => Some(number.to_string()),
        serde_json::Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/// Find a task by id or by label (case-insensitive). An ambiguous label is an
/// error that names the candidates instead of a guess.
pub fn find_task(list: &[ProjectTask], needle: &str) -> Result<ProjectTask, String> {
    let needle = needle.trim();
    if needle.is_empty() {
        return Err("pass the task's label or id".to_string());
    }
    if let Some(task) = list.iter().find(|task| task.id == needle) {
        return Ok(task.clone());
    }
    let lower = needle.to_lowercase();
    // `dir/label` is how a person names one of two same-named tasks.
    if let Some((dir, label)) = needle.rsplit_once('/') {
        let dir = dir.trim_start_matches("./").replace('\\', "/");
        let label = label.to_lowercase();
        let matches = list
            .iter()
            .filter(|task| {
                task.dir.replace('\\', "/").to_lowercase() == dir.to_lowercase()
                    && task.label.to_lowercase() == label
            })
            .cloned()
            .collect::<Vec<_>>();
        if matches.len() == 1 {
            return Ok(matches[0].clone());
        }
    }
    let matches = list
        .iter()
        .filter(|task| task.label.to_lowercase() == lower)
        .cloned()
        .collect::<Vec<_>>();
    match matches.len() {
        1 => Ok(matches[0].clone()),
        0 => {
            let available = list
                .iter()
                .map(|task| {
                    if task.dir.is_empty() {
                        task.label.clone()
                    } else {
                        format!("{}/{}", task.dir, task.label)
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            Err(format!(
                "no task named `{needle}`. Available: {}",
                if available.is_empty() {
                    "(none)".to_string()
                } else {
                    available
                }
            ))
        }
        _ => {
            let mut candidates = matches
                .iter()
                .map(|task| task.id.clone())
                .collect::<Vec<_>>();
            // A label repeated in a folder is common; the qualified
            // `dir/label` form is the one a person would say.
            candidates.extend(matches.iter().map(|task| {
                if task.dir.is_empty() {
                    task.label.clone()
                } else {
                    format!("{}/{}", task.dir, task.label)
                }
            }));
            Err(format!(
                "`{needle}` matches more than one task ({}); use the id or `dir/label`",
                candidates.join(", ")
            ))
        }
    }
}

/// Resolve a project name (a checkout's folder name) or a path to one of the
/// scan's checkouts. Two checkouts with the same folder name need the path.
pub fn find_repo(scan: &TaskScan, needle: &str) -> Result<PathBuf, String> {
    let needle = needle.trim();
    if needle.is_empty() {
        return Err("pass a project name or path".to_string());
    }
    let normalized = needle.replace('\\', "/").to_lowercase();
    let exact = scan
        .repos
        .iter()
        .filter(|repo| {
            let root = repo.root.replace('\\', "/").to_lowercase();
            root == normalized || repo.name.to_lowercase() == normalized
        })
        .collect::<Vec<_>>();
    if exact.len() == 1 {
        return Ok(PathBuf::from(&exact[0].root));
    }
    if exact.len() > 1 {
        let roots = exact
            .iter()
            .map(|repo| repo.root.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "`{needle}` matches more than one project ({roots}); use the full path"
        ));
    }
    let suffix = scan
        .repos
        .iter()
        .filter(|repo| {
            repo.root
                .replace('\\', "/")
                .to_lowercase()
                .ends_with(&format!("/{normalized}"))
        })
        .collect::<Vec<_>>();
    match suffix.len() {
        1 => Ok(PathBuf::from(&suffix[0].root)),
        0 => {
            let names = scan
                .repos
                .iter()
                .map(|repo| repo.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            Err(format!(
                "no project `{needle}`. Available: {}",
                if names.is_empty() { "(none)" } else { &names }
            ))
        }
        _ => {
            let roots = suffix
                .iter()
                .map(|repo| repo.root.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            Err(format!(
                "`{needle}` matches more than one project ({roots}); use the full path"
            ))
        }
    }
}

/// The tasks inside the git checkout the project root belongs to; everything
/// when the project is not in one. This is the menu's and the agent's default
/// view, so a workspace of ten repositories is not one list of two hundred.
pub fn in_repo_scope(scan: &TaskScan, tasks: &[ProjectTask]) -> Vec<ProjectTask> {
    let Some(root) = scan.repo_root.as_ref() else {
        return tasks.to_vec();
    };
    tasks
        .iter()
        .filter(|task| match task.repo.as_deref() {
            Some(repo) => crate::project::same_path(Path::new(repo), Path::new(root)),
            None => task.cwd.starts_with(root),
        })
        .cloned()
        .collect()
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunView {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub command: String,
    pub cwd: String,
    pub dir: String,
    pub root: String,
    pub started_ms: u64,
    pub pid: u32,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub output: String,
}

/// One line of task output returned by the cursor reader. `truncated` means
/// the source line was longer than the per-line display cap.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOutputLine {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

/// A consistent snapshot of a task's output ring for one cursor request.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOutputRead {
    pub lines: Vec<TaskOutputLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partial: Option<String>,
    /// Logical byte offset of the next unread byte in the task's output stream.
    pub cursor: u64,
    /// Old output was dropped from the ring or skipped by the tail window.
    pub truncated: bool,
    pub eof: bool,
    pub has_more: bool,
}

#[derive(Debug, Default)]
struct OutputRing {
    text: String,
    /// Total bytes appended since the run started (after `\r` cleanup).
    total: u64,
}

/// The per-line display cap for task output and file logs.
pub const TASK_OUTPUT_LINE_LIMIT: usize = 64 * 1024;

/// A task run's metadata without its output, for log sources and cursors.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunSummary {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub command: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub started_ms: u64,
}

pub struct TaskRun {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub command: String,
    pub cwd: PathBuf,
    pub dir: String,
    pub root: PathBuf,
    pub started_ms: u64,
    pid: u32,
    output: Mutex<OutputRing>,
    exit_code: Mutex<Option<i32>>,
}

fn display_output_line(line: &str, cap: usize) -> (String, bool) {
    if line.len() <= cap {
        return (line.to_string(), false);
    }
    let mut end = cap;
    while end > 0 && !line.is_char_boundary(end) {
        end -= 1;
    }
    (line[..end].to_string(), true)
}

fn read_tail(
    text: &str,
    base: u64,
    total: u64,
    max_bytes: usize,
    max_lines: usize,
) -> TaskOutputRead {
    let complete_end = match text.rfind('\n') {
        Some(index) if !text.ends_with('\n') => index + 1,
        Some(index) => index + 1,
        None if text.is_empty() => 0,
        None => 0,
    };
    let partial = if complete_end < text.len() {
        let raw = &text[complete_end..];
        let (display, _) = display_output_line(raw, TASK_OUTPUT_LINE_LIMIT);
        Some(display)
    } else {
        None
    };
    let complete = if complete_end == 0 {
        ""
    } else {
        text[..complete_end]
            .strip_suffix('\n')
            .unwrap_or(&text[..complete_end])
    };
    let mut all = Vec::new();
    if !complete.is_empty() || (complete_end > 0 && text[..complete_end].ends_with('\n')) {
        for raw in complete.split('\n') {
            let (display, truncated) = display_output_line(raw, TASK_OUTPUT_LINE_LIMIT);
            all.push(TaskOutputLine {
                text: display,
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
            let (text, cut) = display_output_line(&line.text, max_bytes);
            line.text = text;
            line.truncated = line.truncated || cut;
        }
        used += line.text.len();
        chosen.push(line);
    }
    chosen.reverse();
    let cursor = base + complete_end as u64;
    let truncated = base > 0 || chosen.len() < total_lines;
    let eof = cursor >= total && partial.is_none();
    TaskOutputRead {
        lines: chosen,
        partial,
        cursor,
        truncated,
        eof,
        has_more: cursor < total,
    }
}

impl TaskRun {
    fn append(&self, chunk: &str) {
        let text = chunk.replace('\r', "");
        let mut output = self.output.lock();
        output.total = output.total.saturating_add(text.len() as u64);
        output.text.push_str(&text);
        if output.text.len() > OUTPUT_LIMIT {
            let excess = output.text.len() - OUTPUT_LIMIT;
            let cut = (excess..output.text.len())
                .find(|index| output.text.is_char_boundary(*index))
                .unwrap_or(output.text.len());
            output.text.drain(..cut);
        }
    }

    fn output_text(&self, tail_lines: usize) -> String {
        let output = self.output.lock();
        if tail_lines == 0 {
            return output.text.clone();
        }
        let lines = output.text.lines().count();
        if lines <= tail_lines {
            return output.text.clone();
        }
        output
            .text
            .lines()
            .skip(lines - tail_lines)
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Read a bounded snapshot of the output ring from a logical byte cursor.
    ///
    /// - `None` returns the current tail window (last `max_lines` complete
    ///   lines within `max_bytes`).
    /// - `Some(n)` returns complete lines strictly after byte `n`. A cursor
    ///   that fell behind the ring start reports `truncated` and continues
    ///   from the oldest retained byte. A cursor ahead of the stream is an
    ///   invalid cursor rather than a silent reset.
    /// - An unterminated trailing line is returned as `partial` and the cursor
    ///   stays at its start so a later append cannot duplicate or split it.
    pub fn read_from(
        &self,
        cursor: Option<u64>,
        max_bytes: usize,
        max_lines: usize,
    ) -> Result<TaskOutputRead, String> {
        let max_bytes = max_bytes.max(1);
        let max_lines = max_lines.max(1);
        let output = self.output.lock();
        let total = output.total;
        let base = total.saturating_sub(output.text.len() as u64);

        let Some(cursor) = cursor else {
            return Ok(read_tail(&output.text, base, total, max_bytes, max_lines));
        };
        if cursor > total {
            return Err("Invalid cursor".to_string());
        }
        let mut start = cursor;
        let mut truncated = false;
        if start < base {
            start = base;
            truncated = true;
        }
        let start_local = (start - base) as usize;
        let slice = &output.text[start_local..];
        let mut lines = Vec::new();
        let mut used = 0usize;
        let mut pos = 0usize;
        let mut partial = None;
        let mut partial_truncated = false;
        let mut has_more = false;
        while pos < slice.len() {
            if lines.len() >= max_lines {
                has_more = true;
                break;
            }
            let rest = &slice[pos..];
            let Some(nl) = rest.find('\n') else {
                let raw = rest;
                if raw.len() > TASK_OUTPUT_LINE_LIMIT {
                    partial_truncated = true;
                }
                let (text, _) = display_output_line(raw, TASK_OUTPUT_LINE_LIMIT.min(max_bytes));
                partial = Some(text);
                break;
            };
            let raw_line = &rest[..nl];
            let remaining = max_bytes.saturating_sub(used);
            let (full, line_truncated) = display_output_line(raw_line, TASK_OUTPUT_LINE_LIMIT);
            if !lines.is_empty() && full.len() > remaining {
                has_more = true;
                break;
            }
            let (text, extra_cut) = if lines.is_empty() && full.len() > max_bytes {
                display_output_line(&full, max_bytes)
            } else {
                (full, false)
            };
            used = used.saturating_add(text.len());
            lines.push(TaskOutputLine {
                text,
                truncated: line_truncated || extra_cut,
            });
            pos += nl + 1;
        }
        let new_cursor = start + pos as u64;
        let eof = new_cursor >= total && partial.is_none();
        let has_more = has_more || (!eof && !lines.is_empty() && new_cursor < total);
        Ok(TaskOutputRead {
            lines,
            partial,
            cursor: new_cursor,
            truncated: truncated || partial_truncated,
            eof,
            has_more,
        })
    }

    pub fn summary(&self) -> TaskRunSummary {
        let exit_code = *self.exit_code.lock();
        TaskRunSummary {
            id: self.id.clone(),
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            command: self.command.clone(),
            running: exit_code.is_none(),
            exit_code,
            started_ms: self.started_ms,
        }
    }

    pub fn finished(&self) -> bool {
        self.exit_code.lock().is_some()
    }

    pub fn view(&self, tail_lines: usize) -> TaskRunView {
        // Read once: a second `lock()` in the same expression deadlocks
        // (parking_lot is not reentrant, and the first guard lives to the end
        // of the statement).
        let exit_code = *self.exit_code.lock();
        TaskRunView {
            id: self.id.clone(),
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            command: self.command.clone(),
            cwd: display(&self.cwd),
            dir: self.dir.clone(),
            root: display(&self.root),
            started_ms: self.started_ms,
            pid: self.pid,
            running: exit_code.is_none(),
            exit_code,
            output: self.output_text(tail_lines),
        }
    }
}

pub struct TaskRunner {
    runs: Mutex<HashMap<String, Arc<TaskRun>>>,
}

static RUNNER: Lazy<TaskRunner> = Lazy::new(TaskRunner::new);

/// The process-wide runner: the terminal's Run button, the agent tool and the
/// HTTP API all name the same runs.
pub fn runner() -> &'static TaskRunner {
    &RUNNER
}

impl Default for TaskRunner {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskRunner {
    pub fn new() -> Self {
        Self {
            runs: Mutex::new(HashMap::new()),
        }
    }

    pub fn get(&self, id: &str) -> Option<Arc<TaskRun>> {
        self.runs.lock().get(id).cloned()
    }

    /// The live run of a task in a project, if there is one.
    pub fn live_run(&self, root: &Path, task_id: &str) -> Option<Arc<TaskRun>> {
        self.runs
            .lock()
            .values()
            .find(|run| {
                run.task_id == task_id
                    && run.exit_code.lock().is_none()
                    && crate::project::same_path(&run.root, root)
            })
            .cloned()
    }

    pub fn runs_for(&self, root: Option<&Path>, tail_lines: usize) -> Vec<TaskRunView> {
        let mut runs = self
            .runs
            .lock()
            .values()
            .filter(|run| root.is_none_or(|root| crate::project::same_path(&run.root, root)))
            .map(|run| run.view(tail_lines))
            .collect::<Vec<_>>();
        runs.sort_by_key(|run| run.started_ms);
        runs
    }

    /// Metadata for this project's runs, oldest first, without their output.
    pub fn summaries_for(&self, root: &Path) -> Vec<TaskRunSummary> {
        let mut runs = self
            .runs
            .lock()
            .values()
            .filter(|run| crate::project::same_path(&run.root, root))
            .map(|run| run.summary())
            .collect::<Vec<_>>();
        runs.sort_by_key(|run| run.started_ms);
        runs
    }

    /// Start a task. Starting one that is already running restarts it: a dev
    /// server has one instance per project, and that is what restarting means.
    pub async fn start(&self, root: &Path, task: &ProjectTask) -> Result<Arc<TaskRun>> {
        if let Some(live) = self.live_run(root, &task.id) {
            self.stop(&live.id);
            for _ in 0..30 {
                if live.finished() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }

        let shell = pi_star_tools::os_env::project_shell()
            .await
            .map_err(|error| anyhow!("{}", error.message))?;
        let cwd = PathBuf::from(&task.cwd);
        if !cwd.is_dir() {
            return Err(anyhow!("task directory does not exist: {}", task.cwd));
        }
        let mut command = tokio::process::Command::new(&shell.program);
        command.current_dir(&cwd);
        command.args(&shell.args);
        if !shell.via_stdin {
            command.arg(&task.command);
        }
        command.env_clear();
        for (name, value) in std::env::vars() {
            if pi_star_tools::os_env::is_host_private_env(&name)
                || pi_star_tools::os_env::is_project_command_env_private(&name)
            {
                continue;
            }
            command.env(name, value);
        }
        command.stdin(if shell.via_stdin {
            std::process::Stdio::piped()
        } else {
            std::process::Stdio::null()
        });
        command.stdout(std::process::Stdio::piped());
        command.stderr(std::process::Stdio::piped());
        #[cfg(unix)]
        command.process_group(0);
        pi_star_tools::os_env::sanitize_tokio_command(&mut command);

        let mut child = command
            .spawn()
            .map_err(|error| anyhow!("starting task `{}`: {error}", task.label))?;
        let pid = child.id().unwrap_or_default();
        if shell.via_stdin
            && let Some(mut stdin) = child.stdin.take()
        {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(task.command.as_bytes()).await;
            let _ = stdin.write_all(b"\n").await;
            let _ = stdin.flush().await;
        }
        let run = Arc::new(TaskRun {
            id: uuid::Uuid::new_v4().simple().to_string(),
            task_id: task.id.clone(),
            label: task.label.clone(),
            command: task.command.clone(),
            cwd,
            dir: task.dir.clone(),
            root: root.to_path_buf(),
            started_ms: now_ms(),
            pid,
            output: Mutex::new(OutputRing::default()),
            exit_code: Mutex::new(None),
        });
        {
            let mut runs = self.runs.lock();
            runs.insert(run.id.clone(), run.clone());
            prune(&mut runs);
        }

        if let Some(stdout) = child.stdout.take() {
            let run = run.clone();
            tokio::spawn(async move { pump(stdout, run).await });
        }
        if let Some(stderr) = child.stderr.take() {
            let run = run.clone();
            tokio::spawn(async move { pump(stderr, run).await });
        }
        let waiter = run.clone();
        tokio::spawn(async move {
            let status = child.wait().await;
            let code = match status {
                Ok(status) => status.code().unwrap_or(-1),
                Err(_) => -1,
            };
            *waiter.exit_code.lock() = Some(code);
        });
        Ok(run)
    }

    /// Wait for a run to finish, up to `timeout`. The returned view says
    /// whether it is still running when the wait gave up; the run keeps going.
    pub async fn wait(
        &self,
        id: &str,
        timeout: Duration,
        tail_lines: usize,
    ) -> Option<TaskRunView> {
        let run = self.get(id)?;
        let deadline = std::time::Instant::now() + timeout;
        loop {
            if run.finished() || std::time::Instant::now() >= deadline {
                return Some(run.view(tail_lines));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Stop a run and everything it started. Returns whether the run existed.
    pub fn stop(&self, id: &str) -> bool {
        let Some(run) = self.get(id) else {
            return false;
        };
        if run.finished() {
            return true;
        }
        signal(run.pid, false);
        let pending = run.clone();
        tokio::spawn(async move {
            tokio::time::sleep(STOP_GRACE).await;
            if !pending.finished() {
                signal(pending.pid, true);
            }
        });
        true
    }

    pub fn stop_task(&self, root: &Path, task_id: &str) -> bool {
        match self.live_run(root, task_id) {
            Some(run) => self.stop(&run.id),
            None => false,
        }
    }

    pub fn stop_all(&self) {
        for run in self.runs.lock().values() {
            if !run.finished() {
                signal(run.pid, true);
            }
        }
    }
}

fn prune(runs: &mut HashMap<String, Arc<TaskRun>>) {
    if runs.len() <= MAX_RUNS {
        return;
    }
    let mut finished = runs
        .values()
        .filter(|run| run.finished())
        .map(|run| (run.started_ms, run.id.clone()))
        .collect::<Vec<_>>();
    finished.sort();
    for (_, id) in finished.into_iter().take(runs.len() - MAX_RUNS) {
        runs.remove(&id);
    }
}

async fn pump<R: AsyncRead + Unpin>(mut reader: R, run: Arc<TaskRun>) {
    let mut buffer = vec![0u8; 8192];
    loop {
        match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(n) => run.append(&String::from_utf8_lossy(&buffer[..n])),
        }
    }
}

#[cfg(unix)]
fn signal(pid: u32, force: bool) {
    if pid == 0 {
        return;
    }
    // The shell is its own process-group leader (`process_group(0)`), so the
    // negative pid reaches the dev server the shell started, too.
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    unsafe {
        libc::kill(-(pid as i32), signal);
    }
}

#[cfg(windows)]
fn signal(pid: u32, _force: bool) {
    if pid == 0 {
        return;
    }
    let mut command = std::process::Command::new("taskkill");
    command.args(["/PID", &pid.to_string(), "/T", "/F"]);
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let _ = command.output();
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(dir: &Path, name: &str, text: &str) {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn task(id: &str, command: &str) -> ProjectTask {
        ProjectTask {
            id: id.to_string(),
            label: id.to_string(),
            command: command.to_string(),
            repo: None,
            cwd: "/repo".to_string(),
            dir: String::new(),
            source: TaskSource::Package,
            detail: None,
        }
    }

    #[test]
    fn a_workspace_is_scanned_by_directory_up_to_three_levels() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "justfile", "dev:\n    cargo run\n");
        write(
            root,
            "apps/web/package.json",
            r#"{"scripts": {"dev": "vite"}}"#,
        );
        write(
            root,
            "apps/web/.vscode/tasks.json",
            r#"{"tasks": [{"label": "Vite", "type": "shell", "command": "npx", "args": ["vite", "--port", "3010"]}]}"#,
        );
        write(
            root,
            "apps/api/deno.json",
            r#"{"tasks": {"serve": "deno run -A main.ts"}}"#,
        );
        write(root, "tools/cli/Cargo.toml", "[package]\nname = \"cli\"\n");
        write(
            root,
            "tools/cli/crates/inner/Cargo.toml",
            "[package]\nname = \"inner\"\n",
        );
        write(
            root,
            "scripts/Taskfile.yml",
            "version: '3'\ntasks:\n  release:\n    desc: cut a release\n    cmds:\n      - ./release.sh\n",
        );
        // Ignored: a dependency's manifest, and a manifest one level too deep.
        write(
            root,
            "apps/web/node_modules/dep/package.json",
            r#"{"scripts": {"evil": "true"}}"#,
        );
        write(
            root,
            "deep/a/b/c/package.json",
            r#"{"scripts": {"too-deep": "true"}}"#,
        );

        let scan = discover(root);
        let labels = scan
            .tasks
            .iter()
            .map(|task| format!("{}/{}", task.dir, task.label))
            .collect::<Vec<_>>();
        assert!(labels.contains(&"/dev".to_string()), "{labels:?}");
        assert!(labels.contains(&"apps/web/dev".to_string()), "{labels:?}");
        assert!(labels.contains(&"apps/api/serve".to_string()), "{labels:?}");
        assert!(labels.contains(&"tools/cli/test".to_string()), "{labels:?}");
        // `cargo test` at the workspace root covers its crates: six verbs per
        // crate would bury every other task.
        assert!(
            !labels
                .iter()
                .any(|label| label.contains("tools/cli/crates/inner")),
            "{labels:?}"
        );
        assert!(
            labels.contains(&"scripts/release".to_string()),
            "{labels:?}"
        );
        assert!(labels.contains(&"apps/web/Vite".to_string()), "{labels:?}");
        assert!(
            !labels.iter().any(|label| label.contains("evil")),
            "{labels:?}"
        );
        assert!(
            !labels.iter().any(|label| label.contains("too-deep")),
            "{labels:?}"
        );

        // The manifest's own directory is where its tasks run.
        let web = scan
            .tasks
            .iter()
            .find(|task| task.label == "dev" && task.dir == "apps/web")
            .unwrap();
        assert_eq!(web.id, "package:apps/web#dev");
        assert!(
            crate::project::same_path(Path::new(&web.cwd), &root.join("apps/web")),
            "{} is not apps/web",
            web.cwd
        );
        let api = scan
            .tasks
            .iter()
            .find(|task| task.label == "serve")
            .unwrap();
        assert_eq!(api.command, "deno task serve");
        assert_eq!(api.detail.as_deref(), Some("deno run -A main.ts"));
        let release = scan
            .tasks
            .iter()
            .find(|task| task.label == "release")
            .unwrap();
        assert_eq!(release.command, "task release");
        assert_eq!(release.detail.as_deref(), Some("cut a release"));
        let vite = scan.tasks.iter().find(|task| task.label == "Vite").unwrap();
        assert_eq!(vite.command, "npx vite --port 3010");
        // Cargo offers the conventional verbs in the manifest's folder.
        let cargo_run = scan
            .tasks
            .iter()
            .find(|task| task.label == "run" && task.dir == "tools/cli")
            .unwrap();
        assert_eq!(cargo_run.command, "cargo run");
        assert_eq!(cargo_run.source, TaskSource::Cargo);
    }

    #[test]
    fn the_same_command_twice_in_one_folder_is_one_task() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "package.json", r#"{"scripts": {"dev": "vite"}}"#);
        write(
            root,
            ".vscode/tasks.json",
            r#"{"tasks": [{"label": "Dev server", "type": "shell", "command": "npm", "args": ["run", "dev"]}]}"#,
        );
        let scan = discover(root);
        let dev = scan
            .tasks
            .iter()
            .filter(|task| task.command == "npm run dev")
            .count();
        assert_eq!(dev, 1);
    }

    #[test]
    fn make_targets_keep_their_description_and_skip_assignments() {
        let text = ".PHONY: build\nbuild: ## compile everything\ntest test-unit: build\n%.o: %.c\nVERSION := 3\nall: build test\n";
        let drafts = parse_make_targets(text);
        assert_eq!(
            drafts
                .iter()
                .map(|draft| draft.label.as_str())
                .collect::<Vec<_>>(),
            vec!["build", "test", "test-unit", "all"]
        );
        assert_eq!(drafts[0].detail.as_deref(), Some("compile everything"));
        assert_eq!(drafts[0].command, "make build");
    }

    #[test]
    fn just_recipes_are_read_and_aliases_are_not() {
        let text = "set dotenv-load\nalias b := build\nbuild: # build the binary\n    cargo build\ndev port=\"30151\":\n    cargo run\n";
        let drafts = parse_just_recipes(text);
        assert_eq!(
            drafts
                .iter()
                .map(|draft| draft.label.as_str())
                .collect::<Vec<_>>(),
            vec!["build", "dev"]
        );
        assert_eq!(drafts[0].detail.as_deref(), Some("build the binary"));
    }

    #[test]
    fn package_scripts_run_through_the_projects_own_manager() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "pnpm-lock.yaml", "");
        let drafts = parse_package_scripts(
            r#"{"scripts": {"dev": "vite"}}"#,
            &package_manager_for(dir.path(), "{}"),
        );
        assert_eq!(drafts[0].command, "pnpm run dev");
        assert_eq!(
            package_manager_for(dir.path(), r#"{"packageManager": "yarn@4.0.0"}"#),
            "yarn"
        );
    }

    #[test]
    fn vscode_tasks_that_are_composites_or_npm_typed_are_not_imported() {
        let text = r#"{"tasks": [
            {"label": "ok", "type": "process", "command": "make", "args": ["build"]},
            {"label": "composite", "command": "echo hi", "dependsOn": ["ok"]},
            {"label": "npm", "type": "npm", "script": "dev"}
        ]}"#;
        let drafts = parse_vscode_tasks(text, Path::new("/repo"));
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].label, "ok");
        assert_eq!(drafts[0].command, "make build");
    }

    #[test]
    fn a_task_is_found_by_id_or_by_label_but_an_ambiguous_label_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let first = ProjectTask {
            dir: "web".to_string(),
            label: "dev".to_string(),
            cwd: root.path().join("web").to_string_lossy().into_owned(),
            ..task("package:web#dev", "npm run dev")
        };
        let second = ProjectTask {
            dir: "api".to_string(),
            label: "dev".to_string(),
            cwd: root.path().join("api").to_string_lossy().into_owned(),
            ..task("package:api#dev", "npm run dev")
        };
        let list = vec![first, second];
        assert_eq!(find_task(&list, "package:api#dev").unwrap().dir, "api");
        let ambiguous = find_task(&list, "dev").unwrap_err();
        assert!(ambiguous.contains("api/dev"), "{ambiguous}");
        assert!(ambiguous.contains("web/dev"), "{ambiguous}");
        assert!(find_task(&list, "nope").unwrap_err().contains("Available"));
    }

    #[test]
    fn manifests_in_a_git_ignored_tree_are_not_scanned() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".gitignore", "generated/\nnode_modules/\n");
        write(
            root,
            "generated/package.json",
            r#"{"scripts": {"nope": "true"}}"#,
        );
        write(root, "package.json", r#"{"scripts": {"yes": "true"}}"#);
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(root)
            .args(["init", "-q"])
            .status()
            .expect("git init");
        if !status.success() {
            return; // No git on this machine: the rule is git's to apply.
        }
        let scan = discover(root);
        assert!(scan.tasks.iter().any(|task| task.label == "yes"));
        assert!(
            !scan.tasks.iter().any(|task| task.label == "nope"),
            "an ignored tree is not the project's own manifest"
        );
    }

    #[test]
    fn a_workspace_lists_its_checkouts_and_can_scan_one_of_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for repo in ["web", "api"] {
            write(
                root,
                &format!("{repo}/package.json"),
                r#"{"scripts": {"dev": "vite"}}"#,
            );
            let status = std::process::Command::new("git")
                .arg("-C")
                .arg(root.join(repo))
                .args(["init", "-q"])
                .status()
                .expect("git init");
            assert!(status.success());
        }
        let scan = discover(root);
        assert_eq!(
            scan.repos
                .iter()
                .map(|repo| repo.name.as_str())
                .collect::<Vec<_>>(),
            vec!["api", "web"]
        );
        assert!(
            scan.repo_root.is_none(),
            "the workspace root is not a checkout"
        );
        assert_eq!(scan.tasks.len(), 2);
        for task in &scan.tasks {
            assert!(task.repo.is_some(), "{} has no checkout", task.id);
        }

        let api = crate::project::canonical(&root.join("api"));
        let filtered = discover_in(root, Some(&api));
        assert_eq!(filtered.tasks.len(), 1);
        assert_eq!(filtered.tasks[0].dir, "api");
        assert!(
            filtered.tasks[0]
                .repo
                .as_deref()
                .is_some_and(|repo| crate::project::same_path(Path::new(repo), &api)),
            "{:?} is not {api:?}",
            filtered.tasks[0].repo
        );
        // The picker still knows about both checkouts.
        assert_eq!(filtered.repos.len(), 2);
    }

    #[test]
    fn a_comment_above_a_just_recipe_is_its_description() {
        let text = "# Vite dev server on 30152\nui-dev:\n    cd ui && npm run dev\n\n# Build\nbuild:\n    cargo build\n";
        let drafts = parse_just_recipes(text);
        assert_eq!(drafts[0].label, "ui-dev");
        assert_eq!(
            drafts[0].detail.as_deref(),
            Some("Vite dev server on 30152")
        );
        assert_eq!(drafts[1].detail.as_deref(), Some("Build"));
    }

    #[tokio::test]
    async fn a_foreground_task_reports_its_exit_code_and_output() {
        let dir = tempfile::tempdir().unwrap();
        let task = ProjectTask {
            id: "package:#speak".to_string(),
            label: "speak".to_string(),
            command: "echo task-said-this; exit 3".to_string(),
            repo: None,
            cwd: dir.path().to_string_lossy().into_owned(),
            dir: String::new(),
            source: TaskSource::Package,
            detail: None,
        };
        let runner = TaskRunner::new();
        let run = runner.start(dir.path(), &task).await.unwrap();
        let view = runner
            .wait(&run.id, Duration::from_secs(20), 100)
            .await
            .unwrap();
        assert_eq!(view.exit_code, Some(3));
        assert!(!view.running);
        assert!(view.output.contains("task-said-this"), "{}", view.output);
    }

    #[tokio::test]
    async fn a_background_task_keeps_running_and_stops_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let task = ProjectTask {
            id: "package:#server".to_string(),
            label: "server".to_string(),
            command: "echo started; sleep 60".to_string(),
            repo: None,
            cwd: dir.path().to_string_lossy().into_owned(),
            dir: String::new(),
            source: TaskSource::Package,
            detail: None,
        };
        let runner = TaskRunner::new();
        let run = runner.start(dir.path(), &task).await.unwrap();
        assert!(runner.live_run(dir.path(), "package:#server").is_some());
        let view = runner
            .wait(&run.id, Duration::from_secs(2), 100)
            .await
            .unwrap();
        assert!(view.running, "a background task must not block the turn");
        assert!(view.output.contains("started"), "{}", view.output);

        // Starting it again restarts it: one instance per project and task.
        let restarted = runner.start(dir.path(), &task).await.unwrap();
        assert_ne!(restarted.id, run.id);
        assert!(runner.get(&run.id).unwrap().finished());

        assert!(runner.stop(&restarted.id));
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !runner.get(&restarted.id).unwrap().finished() {
            assert!(
                std::time::Instant::now() < deadline,
                "stop did not end the task"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn output_run() -> TaskRun {
        TaskRun {
            id: "run".to_string(),
            task_id: "task".to_string(),
            label: "task".to_string(),
            command: "echo".to_string(),
            cwd: PathBuf::from("/repo"),
            dir: String::new(),
            root: PathBuf::from("/repo"),
            started_ms: 1,
            pid: 0,
            output: Mutex::new(OutputRing::default()),
            exit_code: Mutex::new(None),
        }
    }

    #[test]
    fn task_output_cursor_returns_tail_then_incremental_and_partial() {
        let run = output_run();
        run.append("alpha\nbeta\npart");
        let first = run.read_from(None, 256 * 1024, 100).unwrap();
        assert_eq!(
            first
                .lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "beta"]
        );
        assert_eq!(first.partial.as_deref(), Some("part"));
        assert!(!first.truncated);
        let cursor = first.cursor;

        run.append("ial\ngamma\n");
        let next = run.read_from(Some(cursor), 256 * 1024, 100).unwrap();
        assert_eq!(
            next.lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            vec!["partial", "gamma"]
        );
        assert!(next.partial.is_none());
        assert!(next.eof);

        let empty = run.read_from(Some(next.cursor), 256 * 1024, 100).unwrap();
        assert!(empty.lines.is_empty());
        assert!(empty.eof);
        assert!(
            run.read_from(Some(next.cursor + 1), 256 * 1024, 100)
                .is_err()
        );
    }

    #[test]
    fn task_output_cursor_reports_ring_truncation_and_long_lines() {
        let run = output_run();
        let long = "界".repeat(TASK_OUTPUT_LINE_LIMIT / 3 + 50);
        run.append(&format!("start\n{long}\nend\n"));
        let first = run.read_from(None, 256 * 1024, 100).unwrap();
        assert!(first.lines[1].truncated);
        assert!(first.lines[1].text.len() <= TASK_OUTPUT_LINE_LIMIT);
        assert!(first.lines[1].text.chars().all(|ch| ch == '界'));

        // Push the start of the ring past cursor 0.
        let filler = format!("{}\n", "x".repeat(1000));
        for _ in 0..300 {
            run.append(&filler);
        }
        let truncated = run.read_from(Some(0), 256 * 1024, 100).unwrap();
        assert!(
            truncated.truncated,
            "cursor before ring start reports truncation"
        );
        assert!(!truncated.lines.is_empty());
        let last = run.read_from(None, 256 * 1024, 100).unwrap();
        assert!(last.truncated);
    }

    #[test]
    fn task_output_cursor_snapshot_survives_concurrent_appends() {
        let run = Arc::new(output_run());
        let writer = run.clone();
        let handle = std::thread::spawn(move || {
            for index in 0..500 {
                writer.append(&format!("line-{index}\n"));
            }
        });
        let mut cursor = None;
        let mut lines = Vec::new();
        while lines.len() < 500 {
            let read = run.read_from(cursor, 256 * 1024, 1000).unwrap();
            lines.extend(read.lines.into_iter().map(|line| line.text));
            cursor = Some(read.cursor);
            std::thread::yield_now();
        }
        handle.join().unwrap();
        let final_read = run.read_from(cursor, 256 * 1024, 1000).unwrap();
        lines.extend(final_read.lines.into_iter().map(|line| line.text));
        assert_eq!(lines.len(), 500, "{lines:?}");
        assert_eq!(lines[0], "line-0");
        assert_eq!(lines[499], "line-499");
    }
}

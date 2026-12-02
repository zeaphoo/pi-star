//! Resource discovery shared by the settings panels and the QuickPI prompt.
//!
//! Mirrors the parts of pi's `DefaultPackageManager` / `DefaultResourceLoader`
//! that decide which extensions, skills, prompt templates and themes a session
//! sees: configured packages, settings entries, auto-discovered directories and
//! `.agents/skills` ancestors. The UI needs the same lists pi-web gets from the
//! TypeScript SDK, including source metadata for the settings badges.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use anyhow::{Result, anyhow};
use globset::Glob;
use serde_json::{Value, json};

use crate::config::Config;
use crate::settings;

pub const CONFIG_DIR_NAME: &str = ".pi";
const RESOURCE_TYPES: [&str; 4] = ["extensions", "skills", "prompts", "themes"];

#[derive(Debug, Clone)]
pub struct ParsedPackageSource {
    pub original: String,
    pub kind: PackageSourceKind,
}

#[derive(Debug, Clone)]
pub enum PackageSourceKind {
    Npm {
        name: String,
        spec: Option<String>,
    },
    Git {
        url: String,
        host: String,
        path: String,
    },
    Local(PathBuf),
}

#[derive(Debug, Clone)]
pub struct ResourceMetadata {
    pub source: String,
    pub scope: String,
    pub origin: String,
    pub base_dir: PathBuf,
    pub package_root: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct ResourcePath {
    pub path: PathBuf,
    pub metadata: ResourceMetadata,
    pub enabled: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ResolvedResources {
    pub extensions: Vec<ResourcePath>,
    pub skills: Vec<ResourcePath>,
    pub prompts: Vec<ResourcePath>,
    pub themes: Vec<ResourcePath>,
    pub diagnostics: Vec<Value>,
    pub project_resources_loaded: bool,
}

#[derive(Debug, Clone)]
pub struct PackageEntry {
    pub source: String,
    pub scope: String,
    pub filter: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct InstalledPackage {
    pub source: String,
    pub scope: String,
    pub filter: Option<Value>,
    pub installed_path: Option<PathBuf>,
    pub legacy_path: Option<PathBuf>,
}

fn is_pattern(value: &str) -> bool {
    value.starts_with('!')
        || value.starts_with('+')
        || value.starts_with('-')
        || value.contains('*')
        || value.contains('?')
}

fn glob_match(pattern: &str, candidate: &str) -> bool {
    let pattern = pattern.trim_start_matches("./");
    let candidate = candidate.replace('\\', "/");
    let pattern = pattern.replace('\\', "/");
    Glob::new(&pattern)
        .map(|glob| glob.compile_matcher().is_match(&candidate))
        .unwrap_or(false)
}

fn matches_any_pattern(path: &Path, patterns: &[String], base: &Path) -> bool {
    let rel = path
        .strip_prefix(base)
        .map(|value| value.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"));
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    let path_posix = path.to_string_lossy().replace('\\', "/");
    let parent_rel = path
        .parent()
        .and_then(|parent| parent.strip_prefix(base).ok())
        .map(|value| value.to_string_lossy().replace('\\', "/"));
    let parent_name = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str());
    patterns.iter().any(|pattern| {
        glob_match(pattern, &rel)
            || glob_match(pattern, name)
            || glob_match(pattern, &path_posix)
            || parent_rel
                .as_deref()
                .is_some_and(|parent| glob_match(pattern, parent))
            || parent_name.is_some_and(|parent| glob_match(pattern, parent))
    })
}

fn matches_exact_pattern(path: &Path, patterns: &[String], base: &Path) -> bool {
    if patterns.is_empty() {
        return false;
    }
    let rel = path
        .strip_prefix(base)
        .map(|value| value.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"));
    let path_posix = path.to_string_lossy().replace('\\', "/");
    let parent_rel = path
        .parent()
        .and_then(|parent| parent.strip_prefix(base).ok())
        .map(|value| value.to_string_lossy().replace('\\', "/"));
    patterns.iter().any(|pattern| {
        let normalized = pattern.trim_start_matches("./").replace('\\', "/");
        normalized == rel
            || normalized == path_posix
            || parent_rel.as_deref() == Some(normalized.as_str())
    })
}

fn apply_patterns(all: &[PathBuf], patterns: &[String], base: &Path) -> HashSet<PathBuf> {
    let mut includes = Vec::new();
    let mut excludes = Vec::new();
    let mut force_includes = Vec::new();
    let mut force_excludes = Vec::new();
    for pattern in patterns {
        if let Some(value) = pattern.strip_prefix('+') {
            force_includes.push(value.to_string());
        } else if let Some(value) = pattern.strip_prefix('-') {
            force_excludes.push(value.to_string());
        } else if let Some(value) = pattern.strip_prefix('!') {
            excludes.push(value.to_string());
        } else {
            includes.push(pattern.clone());
        }
    }
    let mut result: Vec<PathBuf> = if includes.is_empty() {
        all.to_vec()
    } else {
        all.iter()
            .filter(|path| matches_any_pattern(path, &includes, base))
            .cloned()
            .collect()
    };
    if !excludes.is_empty() {
        result.retain(|path| !matches_any_pattern(path, &excludes, base));
    }
    if !force_includes.is_empty() {
        for path in all {
            if !result.contains(path) && matches_exact_pattern(path, &force_includes, base) {
                result.push(path.clone());
            }
        }
    }
    if !force_excludes.is_empty() {
        result.retain(|path| !matches_exact_pattern(path, &force_excludes, base));
    }
    result.into_iter().collect()
}

fn enabled_by_overrides(path: &Path, patterns: &[String], base: &Path) -> bool {
    let excludes: Vec<String> = patterns
        .iter()
        .filter_map(|pattern| pattern.strip_prefix('!').map(str::to_owned))
        .collect();
    let force_includes: Vec<String> = patterns
        .iter()
        .filter_map(|pattern| pattern.strip_prefix('+').map(str::to_owned))
        .collect();
    let force_excludes: Vec<String> = patterns
        .iter()
        .filter_map(|pattern| pattern.strip_prefix('-').map(str::to_owned))
        .collect();
    let mut enabled = !(!excludes.is_empty() && matches_any_pattern(path, &excludes, base));
    if !force_includes.is_empty() && matches_exact_pattern(path, &force_includes, base) {
        enabled = true;
    }
    if !force_excludes.is_empty() && matches_exact_pattern(path, &force_excludes, base) {
        enabled = false;
    }
    enabled
}

fn canonical(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
}

fn precedence(metadata: &ResourceMetadata) -> u8 {
    if metadata.origin == "package" {
        return 4;
    }
    let base = if metadata.scope == "project" { 0 } else { 2 };
    base + u8::from(metadata.source != "local")
}

fn sort_and_dedupe(mut resources: Vec<ResourcePath>) -> Vec<ResourcePath> {
    resources.sort_by_key(|resource| precedence(&resource.metadata));
    let mut seen = HashSet::new();
    resources.retain(|resource| seen.insert(canonical(&resource.path)));
    resources
}

pub fn parse_package_source(source: &str) -> Result<ParsedPackageSource> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("source is required"));
    }
    if let Some(value) = trimmed.strip_prefix("npm:") {
        let (name, spec) = split_npm_spec(value);
        return Ok(ParsedPackageSource {
            original: format!("npm:{value}"),
            kind: PackageSourceKind::Npm { name, spec },
        });
    }
    if let Some(git) = parse_git_source(trimmed) {
        return Ok(ParsedPackageSource {
            original: trimmed.to_string(),
            kind: PackageSourceKind::Git {
                url: git.url,
                host: git.host,
                path: git.path,
            },
        });
    }
    if trimmed.starts_with("git:")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("ssh://")
        || trimmed.starts_with("git@")
    {
        return Err(anyhow!("invalid git source"));
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
        || trimmed.starts_with("~/")
    {
        let path = if let Some(rest) = trimmed.strip_prefix("~/") {
            settings::home_dir().unwrap_or_default().join(rest)
        } else {
            PathBuf::from(trimmed)
        };
        return Ok(ParsedPackageSource {
            original: trimmed.to_string(),
            kind: PackageSourceKind::Local(path),
        });
    }
    let (name, spec) = split_npm_spec(trimmed);
    Ok(ParsedPackageSource {
        original: format!("npm:{trimmed}"),
        kind: PackageSourceKind::Npm { name, spec },
    })
}

fn split_npm_spec(value: &str) -> (String, Option<String>) {
    let value = value.trim();
    if value.is_empty() {
        return (String::new(), None);
    }
    let name_end = if value.starts_with('@') {
        value.find('/').map(|slash| {
            value[slash + 1..]
                .find('@')
                .map(|at| slash + 1 + at)
                .unwrap_or(value.len())
        })
    } else {
        value.find('@').filter(|index| *index > 0)
    }
    .unwrap_or(value.len());
    let name = value[..name_end].to_string();
    let spec = value
        .get(name_end..)
        .and_then(|rest| rest.strip_prefix('@'))
        .filter(|spec| !spec.is_empty())
        .map(str::to_owned);
    (name, spec)
}

/// A git package source, normalized the way pi's `parseGitUrl` does
/// (`packages/coding-agent/src/utils/git.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedGitSource {
    /// A URL `git clone` accepts, without the `@ref` suffix.
    pub url: String,
    /// Install-path host segment, e.g. `github.com`.
    pub host: String,
    /// Install-path repo segment, e.g. `obra/superpowers` (no `.git`, no ref).
    pub path: String,
}

/// Parse a git source. `None` means "not a git source at all" (an `npm:` spec,
/// a bare name, a local path); a malformed git source is also `None`, and the
/// caller decides whether that is an error.
///
/// Accepts, like pi:
/// - explicit protocol URLs (`https://`, `http://`, `ssh://`, `git://`),
/// - scp-style `git@host:owner/repo`,
/// - everything behind the `git:` prefix, including the bare `host/owner/repo`
///   shorthand pi itself writes into `settings.json` when a git package is
///   installed (`git:github.com/obra/superpowers`),
/// - pi-star's historical `github:owner/repo` alias after `git:`,
/// - an optional `@ref` suffix, which is stripped from the install path.
///
/// The bare shorthand requires a dotted host (or `localhost`) and a two-segment
/// repo path, mirroring pi's `parseGenericGitUrl`/`buildGitSource` guards.
pub fn parse_git_source(source: &str) -> Option<ParsedGitSource> {
    let trimmed = source.trim();
    // `git://host/path` is a protocol URL, not the `git:` package prefix.
    let has_git_prefix = trimmed.starts_with("git:") && !trimmed.starts_with("git://");
    let raw = if has_git_prefix {
        trimmed.strip_prefix("git:")?.trim()
    } else {
        trimmed
    };
    if raw.is_empty() {
        return None;
    }

    let raw = raw.strip_prefix("git+").unwrap_or(raw);
    let alias = raw.strip_prefix("github:");
    let raw = match alias {
        Some(rest) => format!("https://github.com/{rest}"),
        None => raw.to_string(),
    };

    let has_protocol = ["https://", "http://", "ssh://", "git://"]
        .iter()
        .any(|scheme| raw.starts_with(scheme));
    if !has_git_prefix && !has_protocol && !raw.starts_with("git@") {
        return None;
    }

    let (repo, host, path) = if let Some(rest) = raw.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        if host.is_empty() {
            return None;
        }
        let path = strip_git_ref(path);
        (format!("git@{host}:{path}"), host.to_string(), path)
    } else if has_protocol {
        let mut parsed = reqwest::Url::parse(&raw).ok()?;
        let host = parsed.host_str()?.to_string();
        let path = strip_git_ref(parsed.path().trim_start_matches('/'));
        parsed.set_path(&format!("/{path}"));
        let repo = parsed.to_string().trim_end_matches('/').to_string();
        (repo, host, path)
    } else if has_git_prefix {
        // `git:host/owner/repo` — pi's settings shorthand.
        let (host, path) = raw.split_once('/')?;
        if !host.contains('.') && host != "localhost" {
            return None;
        }
        let path = strip_git_ref(path);
        (format!("https://{host}/{path}"), host.to_string(), path)
    } else {
        return None;
    };

    let path = path
        .trim_start_matches('/')
        .trim_end_matches('/')
        .to_string();
    let path = path.strip_suffix(".git").unwrap_or(&path).to_string();

    if !is_safe_git_part(&host, false) || !is_safe_git_part(&path, true) {
        return None;
    }
    if path.split('/').count() < 2 {
        return None;
    }

    Some(ParsedGitSource {
        url: repo,
        host,
        path,
    })
}

/// Drop a trailing `@ref` from a repo path. Mirrors pi's `splitRef`: the ref is
/// whatever follows the first `@` in the path segment.
fn strip_git_ref(path: &str) -> String {
    let Some((repo_path, git_ref)) = path.split_once('@') else {
        return path.to_string();
    };
    if repo_path.is_empty() || git_ref.is_empty() {
        return path.to_string();
    }
    repo_path.to_string()
}

/// Reject source parts that would escape the managed `git/` install root, the
/// way pi's `hasUnsafeGitInstallPart` does.
fn is_safe_git_part(value: &str, allow_slash: bool) -> bool {
    if value.is_empty()
        || value.starts_with('/')
        || value.contains('\\')
        || value.contains('\0')
        || (!allow_slash && value.contains('/'))
        || value.split('/').any(|segment| segment == "..")
    {
        return false;
    }
    true
}

fn base_dir_for(config: &Config, cwd: &Path, scope: &str) -> PathBuf {
    match scope {
        "project" => cwd.join(CONFIG_DIR_NAME),
        _ => config.agent_dir.clone(),
    }
}

pub fn install_path(config: &Config, cwd: &Path, scope: &str, source: &str) -> Option<PathBuf> {
    let parsed = parse_package_source(source).ok()?;
    let base = base_dir_for(config, cwd, scope);
    match parsed.kind {
        PackageSourceKind::Npm { name, .. } => {
            Some(base.join("npm").join("node_modules").join(name))
        }
        PackageSourceKind::Git { host, path, .. } => Some(base.join("git").join(host).join(path)),
        PackageSourceKind::Local(path) => Some(if path.is_absolute() {
            path
        } else {
            base.join(path)
        }),
    }
}

fn legacy_install_path(config: &Config, cwd: &Path, scope: &str, source: &str) -> Option<PathBuf> {
    let parsed = parse_package_source(source).ok()?;
    // Older pi-star builds installed both npm and git packages directly under
    // the project root, and copied local packages into `git/local/<name>`.
    let base = if scope == "project" {
        cwd.to_path_buf()
    } else {
        config.agent_dir.clone()
    };
    match parsed.kind {
        PackageSourceKind::Npm { name, .. } => {
            let path = base.join("npm").join("node_modules").join(name);
            path.exists().then_some(path)
        }
        PackageSourceKind::Git { host, path, .. } => {
            let path = base.join("git").join(host).join(path);
            path.exists().then_some(path)
        }
        PackageSourceKind::Local(path) => {
            let name = path.file_name()?;
            let copy = base.join("git").join("local").join(name);
            copy.exists().then_some(copy)
        }
    }
}

pub fn configured_packages(config: &Config, cwd: &Path) -> Vec<PackageEntry> {
    let mut packages = Vec::new();
    if settings::project_trust(config, cwd).trusted {
        let project = read_json_file(&cwd.join(CONFIG_DIR_NAME).join("settings.json"));
        append_package_entries(&mut packages, project.get("packages"), "project");
    }
    let global = settings::read_settings(config);
    append_package_entries(&mut packages, global.get("packages"), "user");
    packages
}

fn append_package_entries(packages: &mut Vec<PackageEntry>, value: Option<&Value>, scope: &str) {
    let Some(entries) = value.and_then(Value::as_array) else {
        return;
    };
    for entry in entries {
        match entry {
            Value::String(source) => packages.push(PackageEntry {
                source: source.clone(),
                scope: scope.to_string(),
                filter: None,
            }),
            Value::Object(object) => {
                let Some(source) = object.get("source").and_then(Value::as_str) else {
                    continue;
                };
                packages.push(PackageEntry {
                    source: source.to_string(),
                    scope: scope.to_string(),
                    filter: Some(entry.clone()),
                });
            }
            _ => {}
        }
    }
}

pub fn installed_packages(config: &Config, cwd: &Path) -> Vec<InstalledPackage> {
    configured_packages(config, cwd)
        .into_iter()
        .map(|entry| {
            let primary = install_path(config, cwd, &entry.scope, &entry.source);
            let legacy = legacy_install_path(config, cwd, &entry.scope, &entry.source);
            let installed_path = primary
                .as_ref()
                .filter(|path| path.exists())
                .cloned()
                .or_else(|| legacy.clone())
                .or(primary.clone());
            InstalledPackage {
                source: entry.source,
                scope: entry.scope,
                filter: entry.filter,
                installed_path,
                legacy_path: legacy,
            }
        })
        .collect()
}

fn read_json_file(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

fn is_project_trusted(config: &Config, cwd: &Path) -> bool {
    settings::project_trust(config, cwd).trusted
}

fn matches_kind(path: &Path, kind: &str) -> bool {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match kind {
        "extensions" => extension == "ts" || extension == "js",
        "skills" | "prompts" => extension == "md",
        "themes" => extension == "json",
        _ => false,
    }
}

fn walk_files(root: &Path, kind: &str, out: &mut Vec<PathBuf>) {
    if !root.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let file_type = entry.file_type().ok();
        let is_dir = file_type.is_some_and(|kind| kind.is_dir())
            || (file_type.is_some_and(|kind| kind.is_symlink()) && path.is_dir());
        let is_file = file_type.is_some_and(|kind| kind.is_file())
            || (file_type.is_some_and(|kind| kind.is_symlink()) && path.is_file());
        if is_dir {
            walk_files(&path, kind, out);
        } else if is_file && matches_kind(&path, kind) {
            out.push(path);
        }
    }
}

/// Collect skills the way pi does: a directory holding SKILL.md is a skill and
/// is not descended into; otherwise recurse, and direct-root `.md` files are
/// skills too.
/// Which pi discovery rule a skill root follows (`collectSkillEntries` mode).
///
/// `Pi` covers `.pi/skills`, `~/.pi/agent/skills`, settings entries and package
/// `skills/` folders: root markdown files are skills. `Agents` covers
/// `.agents/skills` and its ancestors: only nested markdown files are skills.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SkillDiscoveryMode {
    Pi,
    Agents,
}

/// Collect skill files under `root` the way pi's `collectSkillEntries` does:
/// a directory holding `SKILL.md` is one skill and is not descended into;
/// otherwise recurse, including markdown files according to `mode`, and honour
/// `.gitignore` / `.ignore` / `.fdignore` files found at or below `root`.
fn collect_skills(root: &Path, mode: SkillDiscoveryMode) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut ignore = SkillIgnore::new(root);
    collect_skill_entries(root, mode, &mut ignore, root, &mut out);
    out
}

fn collect_skill_entries(
    dir: &Path,
    mode: SkillDiscoveryMode,
    ignore: &mut SkillIgnore,
    root: &Path,
    out: &mut Vec<PathBuf>,
) {
    if !dir.is_dir() {
        return;
    }
    ignore.add_dir(dir);

    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());

    // A declared skill owns its directory: stop here (pi returns immediately).
    for entry in &entries {
        if entry.file_name().to_string_lossy() != "SKILL.md" {
            continue;
        }
        let path = entry.path();
        if path.is_file() && !ignore.is_ignored(&path, false) {
            out.push(path);
            return;
        }
    }

    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        let is_dir = path.is_dir();
        let is_file = path.is_file();
        if is_file && name.ends_with(".md") {
            // pi's mode split: `.pi` roots take root markdown, `.agents` roots
            // take markdown nested under a subdirectory.
            let includes_markdown = match mode {
                SkillDiscoveryMode::Pi => dir == root,
                SkillDiscoveryMode::Agents => dir != root,
            };
            if includes_markdown {
                if !ignore.is_ignored(&path, false) {
                    out.push(path);
                }
                continue;
            }
        }
        if !is_dir {
            continue;
        }
        if ignore.is_ignored(&path, true) {
            continue;
        }
        collect_skill_entries(&path, mode, ignore, root, out);
    }
}

/// Incremental `ignore` matcher over one skill root. pi loads every
/// `.gitignore` / `.ignore` / `.fdignore` below the root into a single matcher,
/// prefixing nested rules with their directory; this mirrors that.
struct SkillIgnore {
    root: PathBuf,
    builder: ignore::gitignore::GitignoreBuilder,
    matcher: Option<ignore::gitignore::Gitignore>,
    dirty: bool,
}

impl SkillIgnore {
    fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            builder: ignore::gitignore::GitignoreBuilder::new(root),
            matcher: None,
            dirty: false,
        }
    }

    fn add_dir(&mut self, dir: &Path) {
        let prefix = dir
            .strip_prefix(&self.root)
            .ok()
            .filter(|relative| !relative.as_os_str().is_empty())
            .map(|relative| format!("{}/", relative.to_string_lossy().replace('\\', "/")))
            .unwrap_or_default();
        for filename in [".gitignore", ".ignore", ".fdignore"] {
            let path = dir.join(filename);
            if !path.is_file() {
                continue;
            }
            let Ok(content) = std::fs::read_to_string(&path) else {
                continue;
            };
            for line in content.lines() {
                let Some(pattern) = prefix_ignore_pattern(line, &prefix) else {
                    continue;
                };
                if self.builder.add_line(None, &pattern).is_ok() {
                    self.dirty = true;
                }
            }
        }
    }

    fn is_ignored(&mut self, path: &Path, is_dir: bool) -> bool {
        if self.dirty {
            self.matcher = self.builder.build().ok();
            self.dirty = false;
        }
        self.matcher.as_ref().is_some_and(|matcher| {
            matcher
                .matched_path_or_any_parents(path, is_dir)
                .is_ignore()
        })
    }
}

/// Prefix one ignore-file line with its directory, the way pi's
/// `prefixIgnorePattern` does. Blank lines and comments yield `None`.
fn prefix_ignore_pattern(line: &str, prefix: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('#') && !trimmed.starts_with("\\#") {
        return None;
    }

    let mut pattern = line;
    let mut negated = false;
    if let Some(rest) = pattern.strip_prefix('!') {
        negated = true;
        pattern = rest;
    } else if let Some(rest) = pattern.strip_prefix("\\!") {
        pattern = rest;
    }
    if let Some(rest) = pattern.strip_prefix('/') {
        pattern = rest;
    }
    let prefixed = if prefix.is_empty() {
        pattern.to_string()
    } else {
        format!("{prefix}{pattern}")
    };
    if negated {
        Some(format!("!{prefixed}"))
    } else {
        Some(prefixed)
    }
}

fn collect_from_paths(paths: &[PathBuf], kind: &str) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for path in paths {
        // A manifest entry like `./skills` joins to `<pkg>/./skills`; pi
        // reports the normalized path, and children inherit it.
        let path = normalize_components(path);
        if path.is_file() && matches_kind(&path, kind) {
            files.push(path);
        } else if path.is_dir() {
            if kind == "skills" {
                files.extend(collect_skills(&path, SkillDiscoveryMode::Pi));
            } else if kind == "extensions" {
                collect_extension_entries(&path, &mut files);
            } else {
                walk_files(&path, kind, &mut files);
            }
        }
    }
    files
}

/// Drop `.` components from a path without touching its symlinks or `..`
/// segments (pi's `resolvePath` equivalent for resource roots).
fn normalize_components(path: &Path) -> PathBuf {
    path.components().collect()
}

fn collect_extension_entries(dir: &Path, out: &mut Vec<PathBuf>) {
    // A package.json `pi.extensions` manifest or an index entry turns a
    // directory into one extension instead of scanning its children.
    let manifest = read_json_file(&dir.join("package.json"));
    let declared = manifest
        .get("pi")
        .and_then(|pi| pi.get("extensions"))
        .and_then(Value::as_array);
    if let Some(entries) = declared {
        for entry in entries.iter().filter_map(Value::as_str) {
            let path = dir.join(entry);
            if path.is_file() {
                out.push(path);
            }
        }
        if !out.is_empty() {
            return;
        }
    }
    for name in ["index.ts", "index.js"] {
        let path = dir.join(name);
        if path.is_file() {
            out.push(path);
            return;
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_extension_entries(&path, out);
        } else if path.is_file() && matches_kind(&path, "extensions") {
            out.push(path);
        }
    }
}

fn package_files(package_root: &Path, kind: &str) -> Vec<PathBuf> {
    let manifest = read_json_file(&package_root.join("package.json"));
    let declared = manifest
        .get("pi")
        .and_then(|pi| pi.get(kind))
        .and_then(Value::as_array);
    if let Some(entries) = declared {
        let paths: Vec<PathBuf> = entries
            .iter()
            .filter_map(Value::as_str)
            .map(|entry| package_root.join(entry))
            .collect();
        return collect_from_paths(&paths, kind);
    }
    let dir = package_root.join(kind);
    if dir.is_dir() {
        return collect_from_paths(&[dir], kind);
    }
    Vec::new()
}

fn add_resource(
    list: &mut Vec<ResourcePath>,
    path: PathBuf,
    metadata: &ResourceMetadata,
    enabled: bool,
) {
    if path.as_os_str().is_empty() {
        return;
    }
    list.push(ResourcePath {
        path,
        metadata: metadata.clone(),
        enabled,
    });
}

fn local_entries(
    config: &Config,
    cwd: &Path,
    scope: &str,
    list: &mut Vec<ResourcePath>,
    kind: &str,
    value: Option<&Value>,
) {
    let Some(entries) = value.and_then(Value::as_array) else {
        return;
    };
    let base = base_dir_for(config, cwd, scope);
    let plain: Vec<String> = entries
        .iter()
        .filter_map(Value::as_str)
        .filter(|entry| !is_pattern(entry))
        .map(str::to_owned)
        .collect();
    let patterns: Vec<String> = entries
        .iter()
        .filter_map(Value::as_str)
        .filter(|entry| is_pattern(entry))
        .map(str::to_owned)
        .collect();
    let resolved: Vec<PathBuf> = plain
        .iter()
        .map(|entry| {
            let path = PathBuf::from(entry);
            if path.is_absolute() {
                path
            } else {
                base.join(path)
            }
        })
        .collect();
    let files = collect_from_paths(&resolved, kind);
    let enabled = apply_patterns(&files, &patterns, &base);
    for path in files {
        let metadata = ResourceMetadata {
            source: "local".to_string(),
            scope: scope.to_string(),
            origin: "top-level".to_string(),
            base_dir: base.clone(),
            package_root: None,
        };
        add_resource(list, path.clone(), &metadata, enabled.contains(&path));
    }
}

fn add_package_resources(
    list: &mut Vec<ResourcePath>,
    package_root: &Path,
    package: &InstalledPackage,
    kind: &str,
    diagnostics: &mut Vec<Value>,
) {
    let mut files = package_files(package_root, kind);
    let metadata = ResourceMetadata {
        source: package.source.clone(),
        scope: package.scope.clone(),
        origin: "package".to_string(),
        base_dir: package_root.to_path_buf(),
        package_root: Some(package_root.to_path_buf()),
    };
    if let Some(filter) = &package.filter {
        if let Some(patterns) = filter.get(kind).and_then(Value::as_array) {
            let patterns: Vec<String> = patterns
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            if patterns.is_empty() {
                // An empty array explicitly disables this resource type.
                return;
            }
            let enabled = apply_patterns(&files, &patterns, package_root);
            for path in files {
                add_resource(list, path.clone(), &metadata, enabled.contains(&path));
            }
            return;
        }
        if filter.get("autoload").and_then(Value::as_bool) == Some(false) {
            // The user-level entry supplies the resources; this entry only
            // changes how they autoload. Nothing to add here.
            return;
        }
    }
    if files.is_empty()
        && kind == "extensions"
        && package_root.is_dir()
        && matches!(
            parse_package_source(&package.source).map(|parsed| parsed.kind),
            Ok(PackageSourceKind::Local(_))
        )
    {
        // A local directory with no resource folders is itself an extension,
        // matching pi's local-source fallback.
        add_resource(list, package_root.to_path_buf(), &metadata, true);
        return;
    }
    files.retain(|path| path.exists());
    for path in files {
        add_resource(list, path, &metadata, true);
    }
    if package.installed_path.is_none() {
        diagnostics.push(json!({
            "type": "warning",
            "source": package.source,
            "message": "Configured package path was not found.",
        }));
    }
}

fn auto_resources(
    config: &Config,
    cwd: &Path,
    kind: &str,
    list: &mut Vec<ResourcePath>,
    trusted: bool,
    home: &Path,
) {
    let global_settings = settings::read_settings(config);
    let project_settings = if trusted {
        read_json_file(&cwd.join(CONFIG_DIR_NAME).join("settings.json"))
    } else {
        Value::Null
    };
    let global_overrides: Vec<String> = global_settings
        .get(kind)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    let project_overrides: Vec<String> = project_settings
        .get(kind)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();

    let mut add_auto = |dir: &Path,
                        scope: &str,
                        base: &Path,
                        overrides: &[String],
                        skill_mode: SkillDiscoveryMode| {
        if !dir.is_dir() {
            return;
        }
        let mut files = if kind == "skills" {
            collect_skills(dir, skill_mode)
        } else if kind == "extensions" {
            let mut found = Vec::new();
            collect_extension_entries(dir, &mut found);
            found
        } else {
            let mut found = Vec::new();
            walk_files(dir, kind, &mut found);
            found
        };
        files.sort();
        for path in files {
            let metadata = ResourceMetadata {
                source: "auto".to_string(),
                scope: scope.to_string(),
                origin: "top-level".to_string(),
                base_dir: base.to_path_buf(),
                package_root: None,
            };
            let enabled = enabled_by_overrides(&path, overrides, base);
            add_resource(list, path, &metadata, enabled);
        }
    };

    let agent_dir = config.agent_dir.clone();
    let project_pi = cwd.join(CONFIG_DIR_NAME);
    if trusted {
        add_auto(
            &project_pi.join(kind),
            "project",
            &project_pi,
            &project_overrides,
            SkillDiscoveryMode::Pi,
        );
    }
    if kind == "skills" {
        let user_agents_skills = home.join(".agents").join("skills");
        add_auto(
            &user_agents_skills,
            "user",
            &home.join(".agents"),
            &global_overrides,
            SkillDiscoveryMode::Agents,
        );
        if trusted {
            for dir in ancestor_agents_skills(cwd) {
                // pi drops the user's own skills directory from the ancestor
                // walk, so `~/.agents/skills` stays user-scoped instead of
                // being re-labelled project-scoped by precedence.
                if crate::project::same_path(&dir, &user_agents_skills) {
                    continue;
                }
                add_auto(
                    &dir,
                    "project",
                    dir.parent().unwrap_or(&dir),
                    &project_overrides,
                    SkillDiscoveryMode::Agents,
                );
            }
        }
    }
    add_auto(
        &agent_dir.join(kind),
        "user",
        &agent_dir,
        &global_overrides,
        SkillDiscoveryMode::Pi,
    );
}

fn ancestor_agents_skills(cwd: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let root = git_repo_root(cwd);
    let mut current = cwd.to_path_buf();
    loop {
        dirs.push(current.join(".agents").join("skills"));
        if root.as_ref().is_some_and(|root| current == *root) {
            break;
        }
        let Some(parent) = current.parent() else {
            break;
        };
        if parent == current {
            break;
        }
        current = parent.to_path_buf();
    }
    dirs
}

fn git_repo_root(start: &Path) -> Option<PathBuf> {
    let mut current = start.to_path_buf();
    loop {
        if current.join(".git").exists() {
            return Some(current);
        }
        let parent = current.parent()?;
        if parent == current {
            return None;
        }
        current = parent.to_path_buf();
    }
}

pub fn resolve_resources(config: &Config, cwd: &Path) -> ResolvedResources {
    let home = settings::home_dir().unwrap_or_default();
    resolve_resources_with_home(config, cwd, &home)
}

/// [`resolve_resources`] with an explicit home directory, so tests can pin the
/// `~/.agents/skills` rules without mutating the process environment.
fn resolve_resources_with_home(config: &Config, cwd: &Path, home: &Path) -> ResolvedResources {
    let trusted = is_project_trusted(config, cwd);
    let mut resolved = ResolvedResources {
        project_resources_loaded: trusted,
        ..Default::default()
    };
    let packages = installed_packages(config, cwd);
    for package in &packages {
        let Some(root) = package
            .installed_path
            .as_ref()
            .or(package.legacy_path.as_ref())
            .filter(|path| path.exists())
        else {
            resolved.diagnostics.push(json!({
                "type": "warning",
                "source": package.source,
                "message": "Package is configured but not installed yet.",
            }));
            continue;
        };
        for kind in RESOURCE_TYPES {
            let target = match kind {
                "extensions" => &mut resolved.extensions,
                "skills" => &mut resolved.skills,
                "prompts" => &mut resolved.prompts,
                _ => &mut resolved.themes,
            };
            add_package_resources(target, root, package, kind, &mut resolved.diagnostics);
        }
    }

    let global = settings::read_settings(config);
    let project = if trusted {
        read_json_file(&cwd.join(CONFIG_DIR_NAME).join("settings.json"))
    } else {
        Value::Null
    };
    for kind in RESOURCE_TYPES {
        let target = match kind {
            "extensions" => &mut resolved.extensions,
            "skills" => &mut resolved.skills,
            "prompts" => &mut resolved.prompts,
            _ => &mut resolved.themes,
        };
        if trusted {
            local_entries(config, cwd, "project", target, kind, project.get(kind));
        }
        local_entries(config, cwd, "user", target, kind, global.get(kind));
        auto_resources(config, cwd, kind, target, trusted, home);
    }

    resolved.extensions = sort_and_dedupe(resolved.extensions);
    resolved.skills = sort_and_dedupe(resolved.skills);
    resolved.prompts = sort_and_dedupe(resolved.prompts);
    resolved.themes = sort_and_dedupe(resolved.themes);
    resolved
}

#[derive(Debug, Clone)]
pub struct LoadedSkill {
    pub name: String,
    pub description: String,
    pub file_path: PathBuf,
    pub base_dir: PathBuf,
    pub disable_model_invocation: bool,
    pub source_info: Value,
}

pub fn load_skills(config: &Config, cwd: &Path) -> (Vec<LoadedSkill>, Vec<Value>, bool) {
    let resolved = resolve_resources(config, cwd);
    let mut skills = Vec::new();
    // Package-level warnings belong to the Plugins panel, not to the skill
    // loader's diagnostics (which pi reports separately).
    let mut diagnostics = Vec::new();
    let mut seen_names: HashMap<String, PathBuf> = HashMap::new();
    let mut seen_paths = HashSet::new();
    for resource in resolved.skills.iter().filter(|resource| resource.enabled) {
        let path = &resource.path;
        if !path.is_file() {
            continue;
        }
        let real = canonical(path);
        if !seen_paths.insert(real.clone()) {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(path) else {
            diagnostics.push(json!({
                "type": "warning",
                "message": "failed to read skill file",
                "path": path.to_string_lossy(),
            }));
            continue;
        };
        let parsed = pi_star_harness::frontmatter::parse_frontmatter(&content);
        let frontmatter = match parsed {
            Ok((frontmatter, _)) => frontmatter,
            Err(error) => {
                if path.file_name().and_then(|value| value.to_str()) == Some("SKILL.md") {
                    diagnostics.push(json!({
                        "type": "warning",
                        "message": error,
                        "path": path.to_string_lossy(),
                    }));
                }
                continue;
            }
        };
        let description = frontmatter
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string();
        let declared = path.file_name().and_then(|value| value.to_str()) == Some("SKILL.md");
        if !declared && description.is_empty() {
            continue;
        }
        if description.is_empty() {
            diagnostics.push(json!({
                "type": "warning",
                "message": "description is required",
                "path": path.to_string_lossy(),
            }));
            continue;
        }
        let parent_name = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str())
            .unwrap_or("skill");
        let name = frontmatter
            .get("name")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or(parent_name)
            .to_string();
        if let Some(existing) = seen_names.get(&name) {
            diagnostics.push(json!({
                "type": "collision",
                "message": format!("name \"{name}\" collision"),
                "path": path.to_string_lossy(),
                "collision": {
                    "resourceType": "skill",
                    "name": name,
                    "winnerPath": existing.to_string_lossy(),
                    "loserPath": path.to_string_lossy(),
                },
            }));
            continue;
        }
        seen_names.insert(name.clone(), path.clone());
        let metadata = &resource.metadata;
        let source_info = json!({
            "path": path.to_string_lossy(),
            "source": metadata.source,
            "scope": metadata.scope,
            "origin": metadata.origin,
            "baseDir": metadata.base_dir.to_string_lossy(),
        });
        skills.push(LoadedSkill {
            name,
            description,
            file_path: path.clone(),
            base_dir: path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| path.clone()),
            disable_model_invocation: frontmatter
                .get("disable-model-invocation")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            source_info,
        });
    }
    (skills, diagnostics, resolved.project_resources_loaded)
}

/// What pi's resource loader calls `sourceInfo` for one resource path.
pub fn source_info_for(resource: &ResourcePath) -> Value {
    json!({
        "path": resource.path.to_string_lossy(),
        "source": resource.metadata.source,
        "scope": resource.metadata.scope,
        "origin": resource.metadata.origin,
        "baseDir": resource.metadata.base_dir.to_string_lossy(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write_file(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn skill(name: &str) -> String {
        format!("---\nname: {name}\ndescription: {name} fixture\n---\n\nBody.\n")
    }

    fn relative_paths(root: &Path, paths: &[PathBuf]) -> Vec<String> {
        let mut rel: Vec<String> = paths
            .iter()
            .map(|path| {
                path.strip_prefix(root)
                    .unwrap_or(path)
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        rel.sort();
        rel
    }

    // --- package sources ---------------------------------------------------

    /// pi writes `git:github.com/owner/repo` into settings when a git package is
    /// installed, so that shorthand has to parse back to the same install path
    /// (`<agent>/git/github.com/owner/repo`) pi uses.
    #[test]
    fn git_shorthand_source_parses_to_pis_install_path() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let config = Config::new(Some(agent.clone()), None).unwrap();

        let parsed = parse_package_source("git:github.com/obra/superpowers").unwrap();
        match parsed.kind {
            PackageSourceKind::Git { url, host, path } => {
                assert_eq!(host, "github.com");
                assert_eq!(path, "obra/superpowers");
                assert_eq!(url, "https://github.com/obra/superpowers");
            }
            other => panic!("expected a git package, got {other:?}"),
        }

        assert_eq!(
            parsed.original, "git:github.com/obra/superpowers",
            "the settings entry must round-trip verbatim"
        );
        assert_eq!(
            install_path(
                &config,
                temp.path(),
                "user",
                "git:github.com/obra/superpowers"
            ),
            Some(
                agent
                    .join("git")
                    .join("github.com")
                    .join("obra")
                    .join("superpowers")
            )
        );
    }

    /// A pinned ref stays in the settings entry but not in the checkout path,
    /// matching pi's `getGitInstallPath`.
    #[test]
    fn git_ref_is_kept_out_of_the_install_path() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let config = Config::new(Some(agent.clone()), None).unwrap();

        let parsed = parse_package_source("git:github.com/obra/superpowers@v7.0.2").unwrap();
        match parsed.kind {
            PackageSourceKind::Git { url, host, path } => {
                assert_eq!(host, "github.com");
                assert_eq!(path, "obra/superpowers");
                assert_eq!(url, "https://github.com/obra/superpowers");
            }
            other => panic!("expected a git package, got {other:?}"),
        }
        assert_eq!(
            install_path(
                &config,
                temp.path(),
                "user",
                "git:github.com/obra/superpowers@v7.0.2"
            ),
            Some(
                agent
                    .join("git")
                    .join("github.com")
                    .join("obra")
                    .join("superpowers")
            )
        );
    }

    /// The other spellings pi accepts for the same repository.
    #[test]
    fn git_sources_normalize_to_host_and_path() {
        let cases = [
            (
                "git:github:obra/superpowers",
                "github.com",
                "obra/superpowers",
            ),
            (
                "git:github.com/obra/superpowers.git",
                "github.com",
                "obra/superpowers",
            ),
            (
                "https://github.com/obra/superpowers",
                "github.com",
                "obra/superpowers",
            ),
            (
                "https://github.com/obra/superpowers.git",
                "github.com",
                "obra/superpowers",
            ),
            (
                "ssh://git@github.com/obra/superpowers",
                "github.com",
                "obra/superpowers",
            ),
            (
                "git@github.com:obra/superpowers.git",
                "github.com",
                "obra/superpowers",
            ),
            (
                "git://github.com/obra/superpowers",
                "github.com",
                "obra/superpowers",
            ),
        ];
        for (source, host, path) in cases {
            let parsed =
                parse_package_source(source).unwrap_or_else(|error| panic!("{source}: {error}"));
            match parsed.kind {
                PackageSourceKind::Git {
                    host: actual_host,
                    path: actual_path,
                    ..
                } => {
                    assert_eq!(actual_host, host, "{source}");
                    assert_eq!(actual_path, path, "{source}");
                }
                other => panic!("{source}: expected a git package, got {other:?}"),
            }
        }
    }

    #[test]
    fn unsafe_git_paths_are_rejected() {
        for source in [
            "git:github.com/../etc",
            "git:github.com/obra/../../etc",
            "git:github.com",
            "git:/obra/superpowers",
            "git:github.com/obra\\superpowers",
        ] {
            assert!(
                parse_package_source(source).is_err(),
                "{source} must not resolve to a checkout outside the git root"
            );
        }
    }

    // --- skill discovery ---------------------------------------------------

    /// pi's `"pi"` discovery mode (`.pi/skills`, `~/.pi/agent/skills`, settings
    /// entries, packages): root markdown files are skills, nested markdown is
    /// not, and a directory with SKILL.md stops the recursion.
    #[test]
    fn pi_mode_skills_match_pis_rules() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("skills");
        write_file(&root.join("root-file.md"), &skill("root-file"));
        write_file(
            &root.join("dir-skill").join("SKILL.md"),
            &skill("dir-skill"),
        );
        write_file(&root.join("dir-skill").join("nested.md"), &skill("nested"));
        write_file(
            &root.join("group").join("nested.md"),
            &skill("group-nested"),
        );
        write_file(
            &root.join("group").join("deep").join("SKILL.md"),
            &skill("deep"),
        );

        let found = collect_skills(&root, SkillDiscoveryMode::Pi);
        assert_eq!(
            relative_paths(&root, &found),
            vec!["dir-skill/SKILL.md", "group/deep/SKILL.md", "root-file.md",]
        );
    }

    /// pi's `"agents"` mode (`.agents/skills` and its ancestors): root markdown
    /// files are NOT skills, nested markdown files are.
    #[test]
    fn agents_mode_skills_match_pis_rules() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("skills");
        write_file(&root.join("root-file.md"), &skill("root-file"));
        write_file(
            &root.join("nested-skill").join("SKILL.md"),
            &skill("nested-skill"),
        );
        write_file(
            &root.join("third-party").join("child-skill.md"),
            &skill("child-skill"),
        );
        write_file(
            &root
                .join("third-party")
                .join("vendor")
                .join("deep-skill.md"),
            &skill("deep-skill"),
        );

        let found = collect_skills(&root, SkillDiscoveryMode::Agents);
        assert_eq!(
            relative_paths(&root, &found),
            vec![
                "nested-skill/SKILL.md",
                "third-party/child-skill.md",
                "third-party/vendor/deep-skill.md",
            ]
        );
    }

    #[test]
    fn skill_discovery_honors_ignore_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("skills");
        write_file(
            &root.join(".gitignore"),
            "venv\ndraft/\n*.tmp.md\n!keep.tmp.md\n",
        );
        write_file(
            &root.join("venv").join("bad").join("SKILL.md"),
            &skill("bad"),
        );
        // gitignore cannot re-include a file under an excluded directory.
        write_file(
            &root.join("venv").join("keep").join("SKILL.md"),
            &skill("keep"),
        );
        write_file(&root.join("draft").join("SKILL.md"), &skill("draft"));
        write_file(&root.join("good").join("SKILL.md"), &skill("good"));
        write_file(&root.join("notes.tmp.md"), &skill("notes"));
        write_file(&root.join("keep.tmp.md"), &skill("keep-md"));

        let found = collect_skills(&root, SkillDiscoveryMode::Pi);
        assert_eq!(
            relative_paths(&root, &found),
            vec!["good/SKILL.md", "keep.tmp.md"]
        );

        write_file(&root.join("group").join(".ignore"), "*.md\n!keep.md\n");
        write_file(&root.join("group").join("skip.md"), &skill("skip"));
        write_file(&root.join("group").join("keep.md"), &skill("keep-group"));

        let found = collect_skills(&root, SkillDiscoveryMode::Agents);
        assert_eq!(
            relative_paths(&root, &found),
            vec!["good/SKILL.md", "group/keep.md"]
        );
    }

    /// Ignore files above the scanned root must not apply: pi starts the
    /// matcher at the skill directory itself (a `.gitignore` listing `.pi`
    /// must not hide `.pi/skills`).
    #[test]
    fn skill_discovery_ignores_parent_gitignore() {
        let temp = tempfile::tempdir().unwrap();
        write_file(&temp.path().join(".gitignore"), ".pi\nskills\n");
        let root = temp.path().join(".pi").join("skills");
        write_file(
            &root.join("auto-skill").join("SKILL.md"),
            &skill("auto-skill"),
        );

        let found = collect_skills(&root, SkillDiscoveryMode::Pi);
        assert_eq!(relative_paths(&root, &found), vec!["auto-skill/SKILL.md"]);
    }

    /// A package manifest entry like `"./skills"` must report the same paths pi
    /// does, not `.../superpowers/./skills/...`.
    #[test]
    fn package_skill_paths_are_normalized() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let package = agent
            .join("git")
            .join("github.com")
            .join("demo")
            .join("pack");
        let skill_path = package.join("skills").join("packaged").join("SKILL.md");
        write_file(&skill_path, &skill("packaged"));
        write_file(
            &package.join("package.json"),
            &json!({ "pi": { "skills": ["./skills"] } }).to_string(),
        );
        write_file(
            &agent.join("settings.json"),
            &json!({ "packages": ["git:github.com/demo/pack"] }).to_string(),
        );
        let config = Config::new(Some(agent), None).unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();

        let (skills, _, _) = load_skills(&config, &cwd);
        let packaged = skills
            .iter()
            .find(|loaded| loaded.name == "packaged")
            .unwrap_or_else(|| panic!("package skill missing: {skills:?}"));
        assert_eq!(packaged.file_path, skill_path);
        assert!(!packaged.file_path.to_string_lossy().contains("/./"));
    }

    /// The real-world regression: a git package configured in the shorthand pi
    /// writes must contribute its skills to the listing.
    #[test]
    fn git_shorthand_package_skills_are_loaded() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let package = agent
            .join("git")
            .join("github.com")
            .join("obra")
            .join("superpowers");
        write_file(
            &package
                .join("skills")
                .join("using-superpowers")
                .join("SKILL.md"),
            &skill("using-superpowers"),
        );
        write_file(
            &agent.join("settings.json"),
            &json!({ "packages": ["git:github.com/obra/superpowers"] }).to_string(),
        );
        let config = Config::new(Some(agent), None).unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();

        let (skills, diagnostics, _) = load_skills(&config, &cwd);
        assert!(
            skills
                .iter()
                .any(|loaded| loaded.name == "using-superpowers"),
            "package skills missing: {skills:?} / {diagnostics:?}"
        );
    }

    /// pi keeps the user's own `~/.agents/skills` user-scoped even when the cwd
    /// sits under home and the ancestor scan walks over it: the ancestor list
    /// drops the home skills directory (`package-manager.ts:2600-2603`).
    #[test]
    fn home_agents_skills_stays_user_scoped() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let cwd = home.join("scratch").join("nested");
        fs::create_dir_all(&cwd).unwrap();
        let agent = temp.path().join("agent");
        fs::create_dir_all(&agent).unwrap();

        let home_skill = home
            .join(".agents")
            .join("skills")
            .join("home-skill")
            .join("SKILL.md");
        write_file(&home_skill, &skill("home-skill"));
        // The ancestor scan only runs for a trusted project.
        write_file(
            &agent.join("trust.json"),
            &json!({ crate::project::canonical(&cwd).to_string_lossy(): true }).to_string(),
        );

        let config = Config::new(Some(agent), None).unwrap();
        let resolved = resolve_resources_with_home(&config, &cwd, &home);
        let matches: Vec<_> = resolved
            .skills
            .iter()
            .filter(|resource| resource.path == home_skill)
            .collect();
        assert_eq!(
            matches.len(),
            1,
            "one entry, not a project copy plus a user one"
        );
        assert_eq!(matches[0].metadata.scope, "user");
        assert_eq!(matches[0].metadata.source, "auto");
    }
}

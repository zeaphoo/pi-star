use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use pi_star_tools::utils::process::output_with_timeout;

/// Discovery must fail fast on a stalled volume instead of blocking a listing.
const GIT_TIMEOUT: Duration = Duration::from_secs(12);
/// How long a resolved project identity may be reused. The session list
/// resolves every row's cwd on every poll; uncached, that is several `git`
/// runs per project per poll.
const PROJECT_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub project_root: String,
    pub branch: Option<String>,
    pub is_worktree: bool,
    pub is_top_level: bool,
}

impl ProjectInfo {
    pub fn for_cwd(cwd: &Path) -> Self {
        let root = canonical(cwd);
        let show_toplevel = git_output(cwd, &["rev-parse", "--show-toplevel"]);
        let common_dir = git_output(
            cwd,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .or_else(|| git_output(cwd, &["rev-parse", "--git-common-dir"]));
        let git_dir = git_output(cwd, &["rev-parse", "--path-format=absolute", "--git-dir"])
            .or_else(|| git_output(cwd, &["rev-parse", "--git-dir"]));
        let branch = git_output(cwd, &["symbolic-ref", "--short", "HEAD"]);

        let Some(toplevel) = show_toplevel else {
            // Not a git checkout: the folder is its own project. Only a
            // checkout has a top level, so the worktree switcher stays hidden.
            return Self {
                project_root: plain(&root),
                branch,
                is_worktree: false,
                is_top_level: false,
            };
        };
        let toplevel = canonical(Path::new(&toplevel));
        let is_top_level = same_path(&root, &toplevel);
        let common_dir = common_dir.as_deref().map(|dir| git_path(cwd, dir));
        let git_dir = git_dir.as_deref().map(|dir| git_path(cwd, dir));

        // A linked worktree has its own git dir beside the repo's common git
        // dir, so only a worktree's *toplevel* collapses into the main
        // checkout. A session whose cwd is a plain subdirectory of a repo
        // keeps its own identity: a project may live inside another folder's
        // repository (`~/workspace/telesh` under a `~/workspace` repo), and
        // grouping it under that ancestor would file it in the wrong sidebar
        // project.
        let is_worktree = is_top_level
            && matches!(
                (&git_dir, &common_dir),
                (Some(git_dir), Some(common_dir)) if !same_path(git_dir, common_dir)
            );
        let project_root = if is_worktree {
            common_dir
                .as_deref()
                .map(repo_root_from_common_dir)
                .unwrap_or_else(|| root.clone())
        } else {
            root
        };

        Self {
            project_root: plain(&project_root),
            branch,
            is_worktree,
            is_top_level,
        }
    }
}

/// `for_cwd` behind a short TTL, for callers that resolve many cwds per
/// request or poll repeatedly (the session list).
pub fn resolve_project(cwd: &Path) -> ProjectInfo {
    let key = canonical(cwd);
    let now = Instant::now();
    {
        let cache = project_cache().lock();
        if let Some((resolved_at, info)) = cache.get(&key)
            && now.duration_since(*resolved_at) < PROJECT_CACHE_TTL
        {
            return info.clone();
        }
    }
    let info = ProjectInfo::for_cwd(&key);
    project_cache().lock().insert(key, (now, info.clone()));
    info
}

/// Drop cached identities after worktree add/remove changes the topology.
pub fn invalidate_project_cache() {
    project_cache().lock().clear();
}

fn project_cache() -> &'static Mutex<HashMap<PathBuf, (Instant, ProjectInfo)>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Instant, ProjectInfo)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn project_key(cwd: &Path) -> String {
    let text = plain(&canonical(cwd)).replace('\\', "/");
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}

pub fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// A path as the UI and the sidebar keys spell it: `canonicalize` returns
/// Windows' extended-length form (`\\?\C:\repo`), which is right for the
/// filesystem and wrong for anything a window shows or groups by.
fn plain(path: &Path) -> String {
    crate::config::simplify_path(path)
        .to_string_lossy()
        .into_owned()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    let a = canonical(a);
    let b = canonical(b);
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

/// A path printed by git, resolved against `cwd` when relative (older git
/// versions print `.git` for `--git-common-dir`).
fn git_path(cwd: &Path, dir: &str) -> PathBuf {
    let path = Path::new(dir);
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    canonical(&path)
}

/// The folder a repository's worktrees group under, from its common git dir.
fn repo_root_from_common_dir(common_dir: &Path) -> PathBuf {
    if common_dir.file_name().and_then(|name| name.to_str()) == Some(".git") {
        return common_dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| common_dir.to_path_buf());
    }
    // A submodule's git dir (`<super>/.git/modules/<name>`) names its checkout;
    // otherwise a bare repository has no working tree parent and is its own root.
    configured_checkout(common_dir).unwrap_or_else(|| common_dir.to_path_buf())
}

/// The checkout a git dir names as `core.worktree`, when the checkout points
/// back at that git dir.
///
/// A submodule's common dir is `<super>/.git/modules/<name>`, so its own name
/// says nothing about where the checkout is. Reading `core.worktree` alone
/// would move the project root (and with it a file root) wherever a config
/// says, so it counts only when the candidate's `.git` file names this git
/// dir.
fn configured_checkout(common_dir: &Path) -> Option<PathBuf> {
    // git.exe does not accept the extended-length spelling on Windows; the
    // config file is read through git, so hand it the plain path.
    let config = crate::config::simplify_path(&common_dir.join("config"));
    if !config.is_file() {
        return None;
    }
    let mut command = Command::new("git");
    command
        .arg("config")
        .arg("--file")
        .arg(&config)
        .args(["--get", "core.worktree"])
        .env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, GIT_TIMEOUT).ok()?;
    if !output.status.success() {
        return None;
    }
    let configured = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if configured.is_empty() {
        return None;
    }
    let candidate = canonical(&common_dir.join(configured));
    let pointer = std::fs::read_to_string(candidate.join(".git")).ok()?;
    let target = pointer
        .trim()
        .strip_prefix("gitdir:")
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let target = canonical(&candidate.join(target));
    same_path(&target, common_dir).then_some(candidate)
}

/// The repository root that contains `cwd`, if it is in a checkout. Used by
/// the task scanner, which reads the project's manifests from the checkout and
/// not only from the folder the session was started in.
pub fn git_toplevel(cwd: &Path) -> Option<PathBuf> {
    git_output(cwd, &["rev-parse", "--show-toplevel"]).map(|text| canonical(Path::new(&text)))
}

/// Which of `paths` git ignores, resolved from `root`.
///
/// A checkout distinguishes its own manifests from generated and installed
/// trees — the bundled runtime under `app/pi-runtime`, a `node_modules` a
/// scanner already skips — by exactly this rule, so the task scanner uses it
/// instead of growing a list of names.
pub fn git_ignored_paths(root: &Path, paths: &[PathBuf]) -> std::collections::HashSet<PathBuf> {
    use std::io::Write;
    use std::process::Stdio;

    let mut ignored = std::collections::HashSet::new();
    if paths.is_empty() {
        return ignored;
    }
    let Ok(mut child) = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["check-ignore", "--stdin", "-z"])
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return ignored;
    };
    if let Some(mut stdin) = child.stdin.take() {
        for path in paths {
            let _ = stdin.write_all(path.to_string_lossy().as_bytes());
            let _ = stdin.write_all(b"\0");
        }
    }
    let Ok(output) = child.wait_with_output() else {
        return ignored;
    };
    for entry in output.stdout.split(|byte| *byte == 0) {
        if entry.is_empty() {
            continue;
        }
        let path = PathBuf::from(String::from_utf8_lossy(entry).into_owned());
        ignored.insert(canonical(&path));
    }
    ignored
}

fn git_output(cwd: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(cwd).args(args).env("LC_ALL", "C");
    pi_star_tools::sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, GIT_TIMEOUT).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Roots are stored in the plain spelling while resolved targets come back
    /// as `\\?\C:\repo`: `same_path` has to see through the difference, or the
    /// "never delete a project root" guard stops matching on Windows.
    #[cfg(windows)]
    #[test]
    fn the_verbatim_spelling_names_the_same_path() {
        let dir = std::env::temp_dir().join("pistar-same-path");
        std::fs::create_dir_all(&dir).unwrap();
        let plain = crate::config::simplify_path(&dir);
        let verbatim = canonical(&dir);
        assert_eq!(same_path(&plain, &verbatim), true);
        assert_eq!(same_path(&verbatim, &dir), true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn git(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("LC_ALL", "C")
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(dir: &Path) {
        git(dir, &["init", "-q"]);
        git(dir, &["config", "user.name", "Pi Star Test"]);
        git(
            dir,
            &["config", "user.email", "pi-star-test@example.invalid"],
        );
    }

    #[test]
    fn non_git_directory_is_its_own_project() {
        let info = ProjectInfo::for_cwd(Path::new("/tmp"));
        assert!(!info.is_worktree);
        assert!(!info.is_top_level);
    }

    #[test]
    fn a_repo_subdirectory_keeps_its_own_project_identity() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init_repo(repo);
        let nested = repo.join("telesh");
        std::fs::create_dir_all(&nested).unwrap();

        let info = ProjectInfo::for_cwd(&nested);
        assert_eq!(info.project_root, plain(&canonical(&nested)));
        assert!(!info.is_top_level);
        assert!(!info.is_worktree);
    }

    #[test]
    fn a_worktree_toplevel_groups_under_the_main_checkout() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("main");
        std::fs::create_dir_all(&repo).unwrap();
        init_repo(&repo);
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        git(&repo, &["add", "README.md"]);
        git(&repo, &["commit", "-q", "-m", "initial"]);
        let worktree = temp.path().join("feature");
        git(
            &repo,
            &["worktree", "add", "-q", worktree.to_str().unwrap()],
        );

        let info = ProjectInfo::for_cwd(&worktree);
        assert_eq!(info.project_root, plain(&canonical(&repo)));
        assert!(info.is_top_level);
        assert!(info.is_worktree);
    }

    #[test]
    fn a_submodules_git_dir_names_its_checkout_only_when_the_checkout_points_back() {
        let temp = tempfile::tempdir().unwrap();
        let superproject = temp.path();
        let git_dir = superproject.join(".git").join("modules").join("sub");
        let checkout = superproject.join("sub");
        std::fs::create_dir_all(&git_dir).unwrap();
        std::fs::create_dir_all(&checkout).unwrap();
        // git config treats `\\` as an escape; Git itself writes forward
        // slashes, and a raw Windows path would be read as escapes.
        std::fs::write(
            git_dir.join("config"),
            format!(
                "[core]\n\tworktree = {}\n",
                checkout.to_string_lossy().replace('\\', "/")
            ),
        )
        .unwrap();
        std::fs::write(checkout.join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();

        assert_eq!(
            configured_checkout(&canonical(&git_dir)),
            Some(canonical(&checkout))
        );

        // A different folder named as core.worktree is refused: a bare clone's
        // config alone must never move the project root.
        let elsewhere = superproject.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join(".git"), "gitdir: ../.git/modules/other\n").unwrap();
        std::fs::write(
            git_dir.join("config"),
            format!(
                "[core]\n\tworktree = {}\n",
                elsewhere.to_string_lossy().replace('\\', "/")
            ),
        )
        .unwrap();
        assert_eq!(configured_checkout(&canonical(&git_dir)), None);
    }
}

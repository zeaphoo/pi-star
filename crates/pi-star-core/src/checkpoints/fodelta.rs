//! The fodelta CLI adapter.
//!
//! fodelta is a directory-scoped checkpoint store. This module deliberately
//! exposes only the read/commit commands pi-star needs: `init`, `commit`,
//! `diff`, `log`, `show` and `status`. It has no `restore`/`rollback` path and
//! never writes a worktree file; the only writes are fodelta's own `.fodelta/`
//! metadata and the Git-local `.git/info/exclude` written by `init`.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};

use pi_star_tools::utils::process::{output_with_timeout, output_with_timeout_capped};

use crate::sanitize_std_command;

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const INIT_TIMEOUT: Duration = Duration::from_secs(120);
const COMMIT_TIMEOUT: Duration = Duration::from_secs(120);
const READ_TIMEOUT: Duration = Duration::from_secs(15);

/// stdout kept from a status/diff/log call. A huge untracked tree or a giant
/// patch must not grow a blocking-pool thread's memory without bound.
const MAX_READ_BYTES: usize = 2 * 1024 * 1024;
const MAX_LOG_BYTES: usize = 1024 * 1024;
const MAX_BLOB_BYTES: usize = 24 * 1024 * 1024;
/// stderr is diagnostic only; the manager logs only its tail.
const MAX_STDERR_BYTES: usize = 8 * 1024;

const ALLOWED_SUBCOMMANDS: &[&str] = &["init", "commit", "diff", "log", "show", "status"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fodelta {
    bin: PathBuf,
    cwd: PathBuf,
    version: String,
}

#[derive(Debug)]
pub struct FodeltaOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    /// UTF-8 lossy, tail-limited diagnostics.
    pub stderr: String,
    /// stdout was cut at the configured cap and the child was killed.
    pub truncated: bool,
}

impl FodeltaOutput {
    pub fn success(&self) -> bool {
        self.status.success()
    }

    pub fn ensure_success(&self, action: &str) -> Result<()> {
        if self.success() {
            return Ok(());
        }
        let detail = if self.stderr.is_empty() {
            format!("exit status {}", self.status)
        } else {
            self.stderr.clone()
        };
        bail!("fodelta {action} failed ({detail})")
    }
}

impl Fodelta {
    /// Find the bundled binary and verify its version.
    ///
    /// Resolution order is `FODELTA_BIN`, the sibling `pi-runtime/bin`, the
    /// debug staging directory, then `PATH`. The published app must hit the
    /// sibling so a user-installed fodelta cannot silently change the contract.
    pub fn discover(cwd: &Path) -> Result<Self> {
        let bin = discover_bin()?;
        let version = probe_version(&bin)?;
        Ok(Self {
            bin,
            cwd: cwd.to_path_buf(),
            version,
        })
    }

    pub fn from_bin(cwd: &Path, bin: PathBuf) -> Result<Self> {
        let version = probe_version(&bin)?;
        Ok(Self {
            bin,
            cwd: cwd.to_path_buf(),
            version,
        })
    }

    pub fn bin(&self) -> &Path {
        &self.bin
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    /// The complete command surface. A future command must be added here and
    /// in the adapter explicitly.
    pub fn allowed_subcommands() -> &'static [&'static str] {
        ALLOWED_SUBCOMMANDS
    }

    pub fn init(&self) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.arg("init");
        self.run(command, INIT_TIMEOUT, MAX_READ_BYTES)
    }

    pub fn commit(&self, message: &str, allow_empty: bool) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.args(["commit", "-m", message]);
        if allow_empty {
            command.arg("--allow-empty");
        }
        self.run(command, COMMIT_TIMEOUT, MAX_READ_BYTES)
    }

    /// `diff <base> [<target>] --name-status -z`.
    ///
    /// One revision compares it with the worktree; two compare the trees. The
    /// caller only passes oids it already recorded (never `HEAD~1`).
    pub fn diff_name_status(&self, base: &str, target: Option<&str>) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.arg("diff");
        command.arg(base);
        if let Some(target) = target {
            command.arg(target);
        }
        command.args(["--name-status", "-z", "--max-bytes"]);
        command.arg(MAX_READ_BYTES.to_string());
        self.run(command, READ_TIMEOUT, MAX_READ_BYTES)
    }

    /// A single file's Git-compatible patch. `paths` may carry both sides of a
    /// rename so fodelta emits the rename header; the caller resolves them.
    pub fn diff_patch(
        &self,
        base: &str,
        target: Option<&str>,
        paths: &[&Path],
        context: u32,
        whitespace: Option<&str>,
    ) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.arg("diff");
        command.arg(base);
        if let Some(target) = target {
            command.arg(target);
        }
        command.arg("-U").arg(context.min(500).to_string());
        match whitespace {
            Some("ignore") => {
                command.arg("-w");
            }
            Some("ignore-space-change") => {
                command.arg("-b");
            }
            Some("ignore-space-at-eol") => {
                command.arg("--ignore-space-at-eol");
            }
            _ => {}
        }
        command.args(["--max-bytes"]);
        command.arg(MAX_READ_BYTES.to_string());
        if !paths.is_empty() {
            command.arg("--");
            for path in paths {
                command.arg(path);
            }
        }
        self.run(command, READ_TIMEOUT, MAX_READ_BYTES)
    }

    pub fn log_oneline(&self) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.args(["log", "--oneline"]);
        self.run(command, READ_TIMEOUT, MAX_LOG_BYTES)
    }

    /// The current `refs/heads/main` oid, or `None` on an unborn branch.
    pub fn head_oid(&self) -> Result<Option<String>> {
        let output = self.log_oneline()?;
        if output.success() {
            let first = String::from_utf8_lossy(&output.stdout)
                .split_whitespace()
                .next()
                .map(str::to_owned);
            return Ok(first.filter(|oid| !oid.is_empty()));
        }
        if output.stderr.contains("no commits yet") {
            return Ok(None);
        }
        output.ensure_success("log")?;
        Ok(None)
    }

    /// Whether the worktree differs from HEAD. The caller must have a HEAD.
    pub fn has_worktree_changes(&self) -> Result<bool> {
        let output = self.diff_name_status("HEAD", None)?;
        output.ensure_success("diff HEAD")?;
        Ok(!output.stdout.is_empty())
    }

    /// `show <rev>:<path>`; path is repo-relative and is never a shell string.
    pub fn show(&self, rev: &str, path: &Path) -> Result<FodeltaOutput> {
        let spec = format!("{rev}:{}", path.to_string_lossy().replace('\\', "/"));
        let mut command = self.command();
        command.args(["show", &spec]);
        self.run(command, READ_TIMEOUT, MAX_BLOB_BYTES)
    }

    pub fn status(&self) -> Result<FodeltaOutput> {
        let mut command = self.command();
        command.arg("status");
        self.run(command, READ_TIMEOUT, MAX_READ_BYTES)
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.bin);
        command
            .arg("-C")
            .arg(&self.cwd)
            .args(["--color", "never", "--jobs", "2"]);
        // fodelta 0.4.0 added the strict snapshot view. Keep older bundled
        // binaries working instead of turning the flag into a hard failure.
        if supports_filter_ignored(&self.version) {
            command.arg("--filter-ignored");
        }
        // A user's FODELTA_* (including a future external data dir) must not
        // redirect this repository. The adapter owns its identity.
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("FODELTA_") {
                command.env_remove(key);
            }
        }
        command
            .env("FODELTA_AUTHOR_NAME", "pi-star")
            .env("FODELTA_AUTHOR_EMAIL", "pi-star@localhost");
        sanitize_std_command(&mut command);
        command
    }

    fn run(
        &self,
        mut command: Command,
        timeout: Duration,
        max_stdout: usize,
    ) -> Result<FodeltaOutput> {
        let output = output_with_timeout_capped(&mut command, timeout, max_stdout)
            .with_context(|| format!("run {}", self.bin.display()))?;
        Ok(FodeltaOutput {
            status: output.status,
            stdout: output.stdout,
            stderr: stderr_tail(&output.stderr),
            truncated: output.truncated,
        })
    }
}

fn discover_bin() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("FODELTA_BIN").filter(|value| !value.is_empty()) {
        let path = PathBuf::from(path);
        if !path.is_file() {
            bail!("FODELTA_BIN does not name a file: {}", path.display());
        }
        return Ok(path);
    }

    let name = bin_name();
    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        let candidate = parent.join("pi-runtime").join("bin").join(name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    #[cfg(debug_assertions)]
    {
        let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("app")
            .join("pi-runtime")
            .join("bin")
            .join(name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    bail!("fodelta was not found (expected pi-runtime/bin/{name} or PATH)")
}

fn probe_version(bin: &Path) -> Result<String> {
    if !bin.is_file() {
        bail!("fodelta not found: {}", bin.display());
    }
    let mut command = Command::new(bin);
    command.arg("--version");
    sanitize_std_command(&mut command);
    let output = output_with_timeout(&mut command, VERSION_TIMEOUT)
        .with_context(|| format!("run {} --version", bin.display()))?;
    if !output.status.success() {
        bail!(
            "fodelta --version failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let version = text
        .split_whitespace()
        .find(|part| part.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .ok_or_else(|| anyhow!("fodelta --version did not print a version: {text}"))?;
    Ok(version.trim_start_matches('v').to_string())
}

/// Whether this fodelta understands `--filter-ignored` (added in 0.4.0).
fn supports_filter_ignored(version: &str) -> bool {
    let mut parts = version.split('.');
    let major = parts.next().and_then(|part| part.parse::<u64>().ok());
    let minor = parts.next().and_then(|part| part.parse::<u64>().ok());
    let patch = parts
        .next()
        .and_then(|part| part.split(|c: char| !c.is_ascii_digit()).next())
        .and_then(|part| part.parse::<u64>().ok());
    matches!((major, minor, patch), (Some(major), Some(minor), Some(patch))
        if (major, minor, patch) >= (0, 4, 0))
}

fn bin_name() -> &'static str {
    if cfg!(windows) {
        "fodelta.exe"
    } else {
        "fodelta"
    }
}

fn stderr_tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let tail: String = text.chars().rev().take(MAX_STDERR_BYTES).collect();
    tail.chars().rev().collect::<String>().trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_adapter_has_no_restore_or_rollback_command() {
        // A command is added as `.args([...])`/`.arg(...)`; keep this guard
        // close to the adapter so a future edit cannot quietly add a worktree
        // write. The source is the allowlist's only caller.
        let source = include_str!("fodelta.rs");
        assert!(!source.contains(".arg(\"restore\")"));
        assert!(!source.contains(".args([\"restore\""));
        assert!(!source.contains(".arg(\"rollback\")"));
        assert!(!source.contains(".args([\"rollback\""));
        assert_eq!(
            Fodelta::allowed_subcommands(),
            &["init", "commit", "diff", "log", "show", "status"]
        );
    }

    #[test]
    fn stderr_is_trimmed_to_a_unicode_safe_tail() {
        let mut bytes = "é".repeat(MAX_STDERR_BYTES).into_bytes();
        bytes.extend_from_slice(b"\nlast line\n");
        let tail = stderr_tail(&bytes);
        assert!(tail.ends_with("last line"));
        assert!(tail.chars().count() <= MAX_STDERR_BYTES + 4);
    }

    #[test]
    fn init_commit_and_diff_round_trip_when_a_binary_is_available() {
        // CI does not download fodelta for unit tests; a developer can point
        // this at a release binary to exercise the real CLI contract.
        let Ok(bin) = std::env::var("FODELTA_BIN") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "one\n").unwrap();
        let fodelta = Fodelta::from_bin(dir.path(), PathBuf::from(bin)).unwrap();
        fodelta.init().unwrap().ensure_success("init").unwrap();
        fodelta
            .commit("pi-star: session start", true)
            .unwrap()
            .ensure_success("commit")
            .unwrap();
        let baseline = fodelta.head_oid().unwrap().unwrap();

        std::fs::write(&file, "one\ntwo\n").unwrap();
        let before = std::fs::read(&file).unwrap();
        let status = fodelta.diff_name_status("HEAD", None).unwrap();
        assert!(status.success());
        assert!(status.stdout.starts_with(b"M\0a.txt\0"));

        let patch = fodelta
            .diff_patch("HEAD", None, &[Path::new("a.txt")], 3, None)
            .unwrap();
        assert!(patch.success());
        let text = String::from_utf8_lossy(&patch.stdout);
        assert!(text.contains("diff --git a/a.txt b/a.txt"), "{text}");
        assert!(text.contains("+two"), "{text}");
        // Two revisions are ordered old → new, not new → old.
        fodelta
            .commit("pi-star: test turn 1", false)
            .unwrap()
            .ensure_success("commit")
            .unwrap();
        let turn = fodelta.head_oid().unwrap().unwrap();
        let forward = fodelta
            .diff_patch(&baseline, Some(&turn), &[Path::new("a.txt")], 3, None)
            .unwrap();
        assert!(String::from_utf8_lossy(&forward.stdout).contains("+two"));
        let reverse = fodelta
            .diff_patch(&turn, Some(&baseline), &[Path::new("a.txt")], 3, None)
            .unwrap();
        assert!(String::from_utf8_lossy(&reverse.stdout).contains("-two"));
        // Reading a diff must not write the file back.
        assert_eq!(std::fs::read(&file).unwrap(), before);
    }

    #[test]
    fn filter_flag_requires_fodelta_0_4() {
        assert!(!supports_filter_ignored("0.3.2"));
        assert!(supports_filter_ignored("0.4.0"));
        assert!(supports_filter_ignored("0.4.1"));
        assert!(supports_filter_ignored("0.10.0"));
        assert!(supports_filter_ignored("1.0.0"));
        assert!(!supports_filter_ignored("not-a-version"));
    }

    #[test]
    fn filtered_view_hides_tracked_ignored_changes() {
        let Ok(bin) = std::env::var("FODELTA_BIN") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let fodelta = Fodelta::from_bin(dir.path(), PathBuf::from(bin)).unwrap();
        if !supports_filter_ignored(fodelta.version()) {
            return;
        }
        let rlib = dir.path().join("target/debug/liba.rlib");
        std::fs::create_dir_all(rlib.parent().unwrap()).unwrap();
        std::fs::write(&rlib, "old").unwrap();
        let source = dir.path().join("src/a.rs");
        std::fs::create_dir_all(source.parent().unwrap()).unwrap();
        std::fs::write(&source, "one\n").unwrap();

        fodelta.init().unwrap().ensure_success("init").unwrap();
        fodelta
            .commit("baseline", true)
            .unwrap()
            .ensure_success("baseline")
            .unwrap();
        let baseline = fodelta.head_oid().unwrap().unwrap();

        std::fs::write(dir.path().join(".gitignore"), "*.rlib\n/target/\n").unwrap();
        std::fs::write(&rlib, "rebuilt").unwrap();
        std::fs::write(&source, "two\n").unwrap();
        let status = fodelta.diff_name_status("HEAD", None).unwrap();
        assert!(status.success());
        let text = String::from_utf8_lossy(&status.stdout);
        assert!(!text.contains("rlib"), "{text}");
        assert!(text.contains("src/a.rs"), "{text}");

        fodelta
            .commit("turn 1", false)
            .unwrap()
            .ensure_success("turn")
            .unwrap();
        let turn = fodelta.head_oid().unwrap().unwrap();
        let diff = fodelta.diff_name_status(&baseline, Some(&turn)).unwrap();
        assert!(diff.success());
        let diff = String::from_utf8_lossy(&diff.stdout);
        assert!(!diff.contains("rlib"), "{diff}");
        assert!(diff.contains("src/a.rs"), "{diff}");
        // The filtered commit drops the accidentally tracked artifact from HEAD
        // without touching the worktree file.
        assert_eq!(std::fs::read(&rlib).unwrap(), b"rebuilt");
    }

    #[cfg(unix)]
    fn fake_binary(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        let mut permissions = std::fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(&path, permissions).unwrap();
        path
    }

    #[cfg(unix)]
    fn fake_fodelta(bin: PathBuf, cwd: &Path, version: &str) -> Fodelta {
        Fodelta {
            bin,
            cwd: cwd.to_path_buf(),
            version: version.to_string(),
        }
    }

    #[test]
    fn version_probe_reads_the_cli_token_and_rejects_a_failed_probe() {
        #[cfg(unix)]
        {
            let dir = tempfile::tempdir().unwrap();
            let old = fake_binary(
                dir.path(),
                "fodelta",
                "if [ \"$1\" = \"--version\" ]; then echo 'fodelta 0.3.2'; else echo ok; fi",
            );
            let parsed = Fodelta::from_bin(dir.path(), old).unwrap();
            assert_eq!(parsed.version(), "0.3.2");
            assert!(!supports_filter_ignored(parsed.version()));
            let broken = fake_binary(dir.path(), "fodelta-broke", "echo 'boom' >&2; exit 3");
            let error = Fodelta::from_bin(dir.path(), broken).unwrap_err();
            assert!(error.to_string().contains("--version failed"), "{error}");
        }
    }

    #[test]
    fn filter_flag_follows_the_probed_version() {
        let dir = tempfile::tempdir().unwrap();
        let old = fake_fodelta(PathBuf::from("fodelta"), dir.path(), "0.3.2");
        let old_args: Vec<String> = old
            .command()
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(
            !old_args.iter().any(|arg| arg == "--filter-ignored"),
            "{old_args:?}"
        );
        let new = fake_fodelta(PathBuf::from("fodelta"), dir.path(), "0.4.0");
        let new_args: Vec<String> = new
            .command()
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(
            new_args.iter().any(|arg| arg == "--filter-ignored"),
            "{new_args:?}"
        );
        assert!(new_args.iter().any(|arg| arg == "--color"));
        assert!(new_args.iter().any(|arg| arg == "never"));
        assert!(new_args.iter().any(|arg| arg == "--jobs"));
    }

    #[cfg(unix)]
    #[test]
    fn capped_runner_times_out_and_reports_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_binary(dir.path(), "fodelta", "exec sleep 5");
        let fodelta = fake_fodelta(bin, dir.path(), "0.4.0");
        let mut command = fodelta.command();
        command.arg("status");
        let started = std::time::Instant::now();
        let error = fodelta
            .run(command, Duration::from_millis(80), 1024)
            .unwrap_err();
        assert!(format!("{error:#}").contains("timed out"), "{error:#}");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn capped_runner_truncates_stdout_and_marks_it() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_binary(dir.path(), "fodelta", "head -c 100000 /dev/zero");
        let fodelta = fake_fodelta(bin, dir.path(), "0.4.0");
        let mut command = fodelta.command();
        command.arg("status");
        let output = fodelta.run(command, Duration::from_secs(5), 256).unwrap();
        assert!(output.truncated);
        assert_eq!(output.stdout.len(), 256);
        assert!(output.stdout.iter().all(|byte| *byte == 0));
    }

    #[cfg(unix)]
    #[test]
    fn runner_reports_nonzero_and_keeps_a_stderr_tail() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_binary(
            dir.path(),
            "fodelta",
            "printf 'first\\nlast line\\n' >&2; exit 7",
        );
        let fodelta = fake_fodelta(bin, dir.path(), "0.4.0");
        let mut command = fodelta.command();
        command.arg("diff");
        let output = fodelta.run(command, Duration::from_secs(5), 1024).unwrap();
        assert!(!output.success());
        assert_eq!(output.status.code(), Some(7));
        assert!(output.stderr.contains("last line"), "{}", output.stderr);
        let error = output.ensure_success("diff").unwrap_err();
        assert!(error.to_string().contains("last line"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn runner_keeps_binary_stdout_and_survives_invalid_utf8_stderr() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_binary(
            dir.path(),
            "fodelta",
            "printf 'A\\000B\\377'; printf '\\377\\376oops' >&2",
        );
        let fodelta = fake_fodelta(bin, dir.path(), "0.4.0");
        let mut command = fodelta.command();
        command.arg("show");
        let output = fodelta.run(command, Duration::from_secs(5), 1024).unwrap();
        assert!(output.success());
        assert_eq!(output.stdout, b"A\0B\xff");
        assert!(output.stderr.contains("oops"), "{:?}", output.stderr);
    }

    #[cfg(unix)]
    #[test]
    fn old_fodelta_without_the_filter_flag_still_works_on_a_real_store() {
        let Some(bin) = [
            "app/pi-runtime/bin/fodelta",
            "target/pi-runtime/bin/fodelta",
        ]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_file()) else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        // Simulate an older version by probing the real binary but hiding the
        // filter capability; init/commit still use the normal command path.
        let fodelta = fake_fodelta(bin, dir.path(), "0.3.2");
        fodelta.init().unwrap().ensure_success("init").unwrap();
        fodelta
            .commit("baseline", true)
            .unwrap()
            .ensure_success("commit")
            .unwrap();
        assert!(fodelta.head_oid().unwrap().is_some());
    }

    #[test]
    fn version_parser_accepts_the_cli_line() {
        // The parser is exercised through the real probe in integration tests;
        // this only pins the shape `fodelta X.Y.Z` uses.
        let text = "fodelta 0.3.2";
        let version = text
            .split_whitespace()
            .find(|part| part.chars().next().is_some_and(|c| c.is_ascii_digit()))
            .unwrap();
        assert_eq!(version, "0.3.2");
    }
}

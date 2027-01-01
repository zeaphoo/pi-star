use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
#[cfg(target_os = "linux")]
use std::time::Duration;

use anyhow::{Result, anyhow};
use parking_lot::Mutex;
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tokio::sync::broadcast;

const BACKLOG_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TerminalEvent {
    Output {
        data: String,
        offset: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        reset: Option<bool>,
    },
    Cwd {
        cwd: String,
    },
    Exit {
        #[serde(rename = "exitCode")]
        exit_code: i32,
    },
    Closed,
}

struct TerminalRecord {
    pid: Option<u32>,
    /// Linux `/proc/<pid>/stat` start time, used to avoid signalling a recycled PID.
    pid_start_time: Option<u64>,
    initial_cwd: String,
    current_cwd: Mutex<String>,
    cwd_tracking: bool,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send>>,
    backlog: Mutex<String>,
    offset: Mutex<usize>,
    exit_code: Mutex<Option<i32>>,
    sender: broadcast::Sender<TerminalEvent>,
    exited: Mutex<bool>,
}

/// Read-only process metadata used by preview port discovery. Never exposes
/// the terminal's input/output or lets callers signal the child.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalProcessInfo {
    pub id: String,
    pub pid: Option<u32>,
    pub initial_cwd: String,
    pub current_cwd: String,
    pub exited: bool,
}

pub struct TerminalSubscription {
    pub output: TerminalEvent,
    /// Present when the server can follow the live shell's directory.
    pub cwd: Option<String>,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub receiver: broadcast::Receiver<TerminalEvent>,
}

pub struct TerminalManager {
    terminals: Mutex<HashMap<String, Arc<TerminalRecord>>>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            terminals: Mutex::new(HashMap::new()),
        }
    }

    pub fn create(&self, cwd: &Path, cols: u16, rows: u16, id: Option<String>) -> Result<String> {
        let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        // Creating an id that is already live is a reattach, not a second shell.
        if self.terminals.lock().contains_key(&id) {
            return Ok(id);
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| anyhow!("open pty: {error}"))?;
        let shell = terminal_shell();
        let mut command = CommandBuilder::new(&shell);
        for arg in shell_arguments(&shell) {
            command.arg(arg);
        }
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env(
            "LANG",
            std::env::var("LANG").unwrap_or_else(|_| "C.UTF-8".into()),
        );
        // A cmd or PowerShell panel still gets Git Bash's tools by name.
        if let Some(path) = terminal_path() {
            command.env("PATH", path);
        }
        // The login environment is free to rewrite PATH; this is how the bash
        // snippet below finds the bundled tools again if it did.
        if let Some(bin) = runtime_bin_dir() {
            command.env(PANEL_BIN_ENV, bin);
        }
        let child = pair.slave.spawn_command(command).map_err(|error| {
            // Which shell in which folder is the whole diagnosis on Windows.
            anyhow!("spawn shell ({shell}, cwd {}): {error}", cwd.display())
        })?;
        let pid = child.process_id();
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| anyhow!("pty reader: {error}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| anyhow!("pty writer: {error}"))?;
        let (sender, _) = broadcast::channel(256);
        let initial_cwd = cwd.to_string_lossy().into_owned();
        let pid_start_time = pid.and_then(proc_start_time);
        let record = Arc::new(TerminalRecord {
            pid,
            pid_start_time,
            initial_cwd: initial_cwd.clone(),
            current_cwd: Mutex::new(initial_cwd),
            cwd_tracking: cfg!(target_os = "linux") && pid.is_some(),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            backlog: Mutex::new(String::new()),
            offset: Mutex::new(0),
            exit_code: Mutex::new(None),
            sender: sender.clone(),
            exited: Mutex::new(false),
        });
        {
            let record = record.clone();
            std::thread::spawn(move || {
                let mut buffer = [0u8; 8192];
                loop {
                    match reader.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(n) => {
                            let data = String::from_utf8_lossy(&buffer[..n]).into_owned();
                            let end = {
                                let mut offset = record.offset.lock();
                                *offset += data.len();
                                *offset
                            };
                            {
                                let mut backlog = record.backlog.lock();
                                backlog.push_str(&data);
                                if backlog.len() > BACKLOG_LIMIT {
                                    let excess = backlog.len() - BACKLOG_LIMIT;
                                    let cut = backlog
                                        .char_indices()
                                        .find(|(index, _)| *index >= excess)
                                        .map(|(index, _)| index)
                                        .unwrap_or(backlog.len());
                                    backlog.drain(..cut);
                                }
                            }
                            let _ = sender.send(TerminalEvent::Output {
                                data,
                                offset: end,
                                reset: None,
                            });
                        }
                        Err(_) => break,
                    }
                }
                // The exit watcher owns the end of a shell: it sends Exit with
                // the code. Sending Closed here would race it, and a stream
                // that saw Closed first reported "Terminal closed" instead.
            });
        }
        {
            let record = record.clone();
            std::thread::spawn(move || {
                // Poll instead of holding the child lock through `wait()`:
                // `kill()` needs that lock, and a shell can outlive its
                // stream by hours.
                let code = loop {
                    let status = {
                        let mut child = record.child.lock();
                        child.try_wait()
                    };
                    match status {
                        Ok(Some(status)) => break status.exit_code() as i32,
                        Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
                        Err(_) => break -1,
                    }
                };
                *record.exit_code.lock() = Some(code);
                *record.exited.lock() = true;
                let _ = record.sender.send(TerminalEvent::Exit { exit_code: code });
            });
        }
        #[cfg(target_os = "linux")]
        if let Some(pid) = pid {
            let record = record.clone();
            std::thread::spawn(move || {
                loop {
                    if *record.exited.lock() {
                        break;
                    }
                    if let Ok(path) = std::fs::read_link(format!("/proc/{pid}/cwd")) {
                        let cwd = path.to_string_lossy().into_owned();
                        let changed = {
                            let mut current = record.current_cwd.lock();
                            if *current == cwd {
                                false
                            } else {
                                *current = cwd.clone();
                                true
                            }
                        };
                        if changed {
                            let _ = record.sender.send(TerminalEvent::Cwd { cwd });
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
            });
        }
        self.terminals.lock().insert(id.clone(), record);
        Ok(id)
    }

    pub fn cwd(&self, id: &str) -> Option<String> {
        self.terminals
            .lock()
            .get(id)
            .map(|record| record.current_cwd.lock().clone())
    }

    pub fn has(&self, id: &str) -> bool {
        self.terminals.lock().contains_key(id)
    }

    /// Metadata for live and exited PTYs; callers must not treat an exited
    /// record's pid as still belonging to its shell.
    pub fn processes(&self) -> Vec<TerminalProcessInfo> {
        self.terminals
            .lock()
            .iter()
            .map(|(id, record)| TerminalProcessInfo {
                id: id.clone(),
                pid: record.pid,
                initial_cwd: record.initial_cwd.clone(),
                current_cwd: record.current_cwd.lock().clone(),
                exited: *record.exited.lock(),
            })
            .collect()
    }

    pub fn write(&self, id: &str, data: &str) -> bool {
        let Some(record) = self.terminals.lock().get(id).cloned() else {
            return false;
        };
        let mut writer = record.writer.lock();
        writer.write_all(data.as_bytes()).is_ok() && writer.flush().is_ok()
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> bool {
        let Some(record) = self.terminals.lock().get(id).cloned() else {
            return false;
        };
        record
            .master
            .lock()
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .is_ok()
    }

    pub fn subscribe(&self, id: &str) -> Option<TerminalSubscription> {
        let record = self.terminals.lock().get(id).cloned()?;
        let backlog = record.backlog.lock().clone();
        let offset = *record.offset.lock();
        let receiver = record.sender.subscribe();
        let exited = *record.exited.lock();
        let exit_code = *record.exit_code.lock();
        Some(TerminalSubscription {
            output: TerminalEvent::Output {
                data: backlog,
                offset,
                reset: None,
            },
            cwd: if record.cwd_tracking {
                Some(record.current_cwd.lock().clone())
            } else {
                None
            },
            exited,
            exit_code,
            receiver,
        })
    }

    pub fn kill(&self, id: &str) -> bool {
        let Some(record) = self.terminals.lock().remove(id) else {
            return false;
        };
        #[cfg(target_os = "linux")]
        let linux_targets = record
            .pid
            .map(|pid| linux_terminal_targets(pid, record.pid_start_time))
            .unwrap_or_default();
        #[cfg(target_os = "linux")]
        {
            let tracked: HashMap<u32, u64> = linux_targets.iter().copied().collect();
            signal_tracked(&tracked, libc::SIGHUP);
        }
        let _ = record.child.lock().kill();
        #[cfg(target_os = "linux")]
        if let Some(pid) = record.pid {
            let start_time = record.pid_start_time;
            std::thread::spawn(move || escalate_terminal(pid, start_time, linux_targets));
        }
        let _ = record.sender.send(TerminalEvent::Closed);
        true
    }

    pub fn kill_all(&self) {
        let ids: Vec<String> = self.terminals.lock().keys().cloned().collect();
        for id in ids {
            self.kill(&id);
        }
    }

    pub fn count(&self) -> usize {
        self.terminals.lock().len()
    }

    /// Shells whose process has exited but whose backlog can still be read.
    pub fn exited_count(&self) -> usize {
        self.terminals
            .lock()
            .values()
            .filter(|record| *record.exited.lock())
            .count()
    }
}

/// Linux only: the shell is a session leader (portable-pty calls `setsid`), so
/// jobs it starts can live in other process groups of the same session, or be
/// reparented after the shell exits. Collect the whole session plus its
/// descendants so closing a terminal does not leave dev servers behind.
#[cfg(target_os = "linux")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ProcEntry {
    pid: u32,
    ppid: u32,
    session: u32,
    start_time: u64,
}

#[cfg(target_os = "linux")]
fn parse_proc_stat(pid: u32, line: &str) -> Option<ProcEntry> {
    // `/proc/<pid>/stat` starts with `pid (comm) state ...`; comm may contain
    // spaces and parentheses, so split after the last `)`.
    let close = line.rfind(')')?;
    let mut fields = line[close + 1..].split_whitespace();
    let _state = fields.next()?;
    let ppid = fields.next()?.parse().ok()?;
    let _pgrp = fields.next()?;
    let session = fields.next()?.parse().ok()?;
    let start_time = fields.nth(15)?.parse().ok()?;
    Some(ProcEntry {
        pid,
        ppid,
        session,
        start_time,
    })
}

fn proc_start_time(pid: u32) -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        parse_proc_stat(pid, &text).map(|entry| entry.start_time)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        None
    }
}

#[cfg(target_os = "linux")]
fn proc_entries() -> Vec<ProcEntry> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let pid = entry.file_name().to_str()?.parse::<u32>().ok()?;
            let text = std::fs::read_to_string(entry.path().join("stat")).ok()?;
            parse_proc_stat(pid, &text)
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn linux_terminal_targets(root_pid: u32, root_start_time: Option<u64>) -> Vec<(u32, u64)> {
    let entries = proc_entries();
    if let Some(root) = entries.iter().find(|entry| entry.pid == root_pid)
        && root_start_time.is_some_and(|expected| root.start_time != expected)
    {
        // The shell PID was recycled; never touch the new process.
        return Vec::new();
    }
    let mut tracked: HashMap<u32, u64> = entries
        .iter()
        .filter(|entry| entry.session == root_pid || entry.pid == root_pid)
        .map(|entry| (entry.pid, entry.start_time))
        .collect();
    // Also follow descendants that started a new session.
    loop {
        let mut added = false;
        for entry in &entries {
            if !tracked.contains_key(&entry.pid) && tracked.contains_key(&entry.ppid) {
                tracked.insert(entry.pid, entry.start_time);
                added = true;
            }
        }
        if !added {
            break;
        }
    }
    tracked.remove(&std::process::id());
    tracked.remove(&1);
    tracked.into_iter().collect()
}

#[cfg(target_os = "linux")]
fn signal_tracked(tracked: &HashMap<u32, u64>, signal: libc::c_int) {
    for (&pid, &expected_start) in tracked {
        if proc_start_time(pid) == Some(expected_start) {
            unsafe {
                libc::kill(pid as i32, signal);
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn escalate_terminal(root_pid: u32, root_start_time: Option<u64>, initial: Vec<(u32, u64)>) {
    let mut tracked: HashMap<u32, u64> = initial.into_iter().collect();
    std::thread::sleep(Duration::from_millis(400));
    for (pid, start_time) in linux_terminal_targets(root_pid, root_start_time) {
        tracked.entry(pid).or_insert(start_time);
    }
    signal_tracked(&tracked, libc::SIGTERM);
    std::thread::sleep(Duration::from_millis(800));
    for (pid, start_time) in linux_terminal_targets(root_pid, root_start_time) {
        tracked.entry(pid).or_insert(start_time);
    }
    signal_tracked(&tracked, libc::SIGKILL);
}

/// The bundled tool directory, published to the panel shell as
/// [`PANEL_BIN_ENV`].
const PANEL_BIN_ENV: &str = "PI_STAR_TERMINAL_BIN";

/// The bash command a panel starts with, after `-l`.
///
/// Load the login environment, make sure `pi-runtime/bin` survived it, then
/// hand over to an interactive non-login bash so `.bashrc` runs too.
///
/// The second step is not paranoia: `/etc/profile` and macOS `path_helper`
/// reorder PATH, and distributions that build PATH from scratch (NixOS, some
/// immutable images) drop entries they never wrote. Losing that directory would
/// take `rg`, `fd`, `fodelta`, `just` and `pi` out of a panel the app itself
/// needs them in. Appended, not prepended: the user's own tools keep the order
/// they chose, and the bundled ones only answer when nothing else does.
const BASH_LOGIN: &str = concat!(
    r#"if [ -n "${PI_STAR_TERMINAL_BIN:-}" ]; then "#,
    r#"case ":${PATH}:" in *":${PI_STAR_TERMINAL_BIN}:"*) ;; "#,
    r#"*) PATH="${PATH}:${PI_STAR_TERMINAL_BIN}"; export PATH ;; esac; "#,
    r#"fi; exec "${BASH:-bash}" -i"#,
);

/// Arguments for the shell started in a new PTY.
///
/// Bash is the one common shell whose login mode skips `.bashrc`: `bash -l`
/// reads `.bash_profile` / `.profile`, so aliases such as `ls --color=auto`
/// never arrive. Load the login environment first, then `exec` an interactive
/// non-login bash so `.bashrc` is read too. Zsh and fish read their interactive
/// rc in login mode already, so they keep the plain `-l`.
///
/// PowerShell prints its banner before the first prompt, which a terminal panel
/// has no room for; `-NoLogo` drops it. `cmd.exe` takes no arguments at all.
fn shell_arguments(shell: &str) -> Vec<&'static str> {
    match shell_name(shell).as_str() {
        "pwsh" | "powershell" => vec!["-NoLogo"],
        "bash" => vec!["-l", "-c", BASH_LOGIN],
        _ if cfg!(windows) => Vec::new(),
        _ => vec!["-l"],
    }
}

/// A shell path's program name, without directory or `.exe`, lowercased. Both
/// separators are stripped so the Windows list is testable off Windows.
fn shell_name(shell: &str) -> String {
    let file = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    stem.to_ascii_lowercase()
}

/// A new terminal's shell.
///
/// `PI_STAR_TERMINAL_SHELL` wins on every platform. Windows: `ComSpec`, i.e.
/// `cmd.exe` — it reaches a prompt in milliseconds and prints nothing first,
/// which is what a panel wants. PowerShell 7 and Windows PowerShell stay as
/// fallbacks (with `-NoLogo`). Git Bash is not a default there: MSYS programs
/// allocate their own consoles under the ConPTY a GUI server creates, and the
/// visible `conhost` processes pile up until the panel stops opening. Its tools
/// are still on the panel's PATH instead (see [`terminal_path`]).
/// Elsewhere: the login shell, or `/bin/sh`.
fn terminal_shell() -> String {
    if let Some(shell) = std::env::var("PI_STAR_TERMINAL_SHELL")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        return shell;
    }
    if !cfg!(windows) {
        return std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    }
    if let Some(command) = std::env::var_os("ComSpec") {
        let command = std::path::PathBuf::from(command);
        if command.is_file() {
            return command.to_string_lossy().into_owned();
        }
    }
    for name in ["pwsh.exe", "powershell.exe"] {
        if let Some(found) = find_in_path(name) {
            return found.to_string_lossy().into_owned();
        }
    }
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let legacy = std::path::Path::new(&system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    if legacy.is_file() {
        return legacy.to_string_lossy().into_owned();
    }
    "cmd.exe".to_string()
}

/// `pi-runtime/bin`, when this build carries a runtime.
fn runtime_bin_dir() -> Option<std::path::PathBuf> {
    let root = std::env::var_os("PI_STAR_PI_RUNTIME")?;
    let bin = std::path::PathBuf::from(root).join("bin");
    bin.is_dir().then_some(bin)
}

/// The panel's PATH: Git's own directories in front of the inherited one, so
/// `git`, `bash`, `ls`, `grep`, `sed`, `rg` and `fd` work by name inside a `cmd`
/// session. Git comes from the runtime pi-star ships (`pi_runtime::apply_env`
/// publishes `PI_STAR_GIT_HOME`), else from an installed Git for Windows, the
/// same places pi's `bash` tool looks.
fn terminal_path() -> Option<std::ffi::OsString> {
    let dirs = git_tool_dirs();
    if dirs.is_empty() {
        return None;
    }
    prepend_to_path(&dirs, std::env::var_os("PATH"))
}

/// Git's directories inside `root`, in the order a shell would want them.
fn git_tool_dirs_for(root: &Path) -> Vec<std::path::PathBuf> {
    ["cmd", "bin", "usr/bin", "mingw64/bin", "ucrt64/bin"]
        .iter()
        .map(|relative| root.join(relative))
        .filter(|dir| dir.is_dir())
        .collect()
}

/// The Git installation behind a `bash.exe` or `git.exe`: the first ancestor
/// that holds either. `usr/bin/bash.exe` sits two levels below the root.
fn git_root_of(exe: &Path) -> Option<std::path::PathBuf> {
    exe.ancestors()
        .take(4)
        .find(|candidate| {
            candidate.join("bin").join("bash.exe").is_file()
                || candidate.join("cmd").join("git.exe").is_file()
        })
        .map(Path::to_path_buf)
}

fn git_tool_dirs() -> Vec<std::path::PathBuf> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("PI_STAR_GIT_HOME") {
        roots.push(std::path::PathBuf::from(home));
    }
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(key) {
            roots.push(std::path::PathBuf::from(root).join("Git"));
        }
    }
    for name in ["bash.exe", "git.exe"] {
        if let Some(found) = find_in_path(name)
            && let Some(root) = git_root_of(&found)
        {
            roots.push(root);
        }
    }
    for root in roots {
        let dirs = git_tool_dirs_for(&root);
        if !dirs.is_empty() {
            return dirs;
        }
    }
    Vec::new()
}

/// `dirs` ahead of `inherited`, duplicates dropped. `None` when the result
/// cannot be spelled as a PATH.
fn prepend_to_path(
    dirs: &[std::path::PathBuf],
    inherited: Option<std::ffi::OsString>,
) -> Option<std::ffi::OsString> {
    let mut all = dirs.to_vec();
    for dir in inherited
        .iter()
        .flat_map(|value| std::env::split_paths(value))
    {
        if !all.iter().any(|existing| existing == &dir) {
            all.push(dir);
        }
    }
    std::env::join_paths(all).ok()
}

fn find_in_path(name: &str) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|directory| directory.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::{shell_arguments, shell_name};

    #[test]
    fn bash_loads_login_environment_then_bashrc() {
        assert_eq!(
            shell_arguments("/bin/bash"),
            vec!["-l", "-c", super::BASH_LOGIN]
        );
        // The Windows spelling reaches the same branch.
        assert_eq!(
            shell_arguments("C:\\Program Files\\Git\\bin\\bash.exe"),
            vec!["-l", "-c", super::BASH_LOGIN]
        );
    }

    /// A login shell may rewrite PATH; the bundled tools have to come back.
    #[cfg(unix)]
    #[test]
    fn the_login_snippet_appends_the_bundled_bin_only_when_missing() {
        // `sh` understands the snippet; swap the interactive hand-off for a
        // print so the script ends instead of waiting for a prompt.
        let script = super::BASH_LOGIN.replace("exec \"${BASH:-bash}\" -i", r#"printf %s "$PATH""#);
        let run = |path: &str| {
            let output = std::process::Command::new("/bin/sh")
                .args(["-c", &script])
                .env("PATH", path)
                .env("PI_STAR_TERMINAL_BIN", "/opt/bundle/bin")
                .output()
                .expect("run the snippet");
            assert!(output.status.success(), "{:?}", output);
            String::from_utf8_lossy(&output.stdout).into_owned()
        };

        assert_eq!(run("/usr/bin:/bin"), "/usr/bin:/bin:/opt/bundle/bin");
        assert_eq!(
            run("/opt/bundle/bin:/usr/bin"),
            "/opt/bundle/bin:/usr/bin",
            "a login shell that kept it keeps its own order"
        );
    }

    /// A terminal panel has no room for the banner PowerShell prints first.
    #[test]
    fn powershell_starts_without_its_banner() {
        assert_eq!(
            shell_arguments("C:\\Program Files\\PowerShell\\7\\pwsh.exe"),
            vec!["-NoLogo"]
        );
        assert_eq!(
            shell_arguments("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
            vec!["-NoLogo"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn other_shells_keep_their_login_shell() {
        assert_eq!(shell_arguments("/usr/bin/zsh"), vec!["-l"]);
        assert_eq!(shell_arguments("/usr/bin/fish"), vec!["-l"]);
        assert_eq!(shell_arguments("/bin/sh"), vec!["-l"]);
    }

    #[cfg(windows)]
    #[test]
    fn cmd_takes_no_arguments() {
        assert!(shell_arguments("C:\\Windows\\System32\\cmd.exe").is_empty());
    }

    /// A `cmd` panel still has to reach Git Bash's tools by name.
    #[test]
    fn the_panel_path_carries_gits_directories() {
        let root = std::env::temp_dir().join(format!(
            "pistar-terminal-git-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        for dir in ["cmd", "bin", "usr/bin"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        std::fs::create_dir_all(root.join("mingw64/bin")).unwrap();
        std::fs::write(root.join("bin/bash.exe"), "").unwrap();
        std::fs::write(root.join("cmd/git.exe"), "").unwrap();

        let mut dirs = super::git_tool_dirs_for(&root);
        dirs.retain(|dir| !dir.to_string_lossy().contains("mingw64"));
        assert_eq!(
            dirs,
            vec![root.join("cmd"), root.join("bin"), root.join("usr/bin")]
        );

        let inherited =
            std::env::join_paths([root.join("cmd"), std::path::PathBuf::from("/elsewhere")])
                .unwrap();
        let path = super::prepend_to_path(&dirs, Some(inherited)).unwrap();
        let entries: Vec<std::path::PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(
            entries,
            vec![
                root.join("cmd"),
                root.join("bin"),
                root.join("usr/bin"),
                std::path::PathBuf::from("/elsewhere"),
            ],
            "Git first, the inherited PATH after it, no duplicate of cmd"
        );

        // `usr/bin/bash.exe` is two levels below the root: walking up finds it.
        assert_eq!(
            super::git_root_of(&root.join("usr/bin/bash.exe")),
            Some(root.clone())
        );
        assert_eq!(
            super::git_root_of(&root.join("cmd/git.exe")),
            Some(root.clone())
        );
        assert_eq!(
            super::git_root_of(std::path::Path::new("/nowhere/bash.exe")),
            None
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn parses_proc_stat_with_parentheses_in_comm() {
        let line = "4242 (my ) shell) S 100 4242 4242 0 -1 4194304 123 0 0 0 1 2 0 0 20 0 1 0 98765 1000 200";
        let entry = super::parse_proc_stat(4242, line).expect("parse");
        assert_eq!(entry.ppid, 100);
        assert_eq!(entry.session, 4242);
        assert_eq!(entry.start_time, 98765);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn current_process_has_a_start_time() {
        assert!(super::proc_start_time(std::process::id()).is_some());
    }

    #[test]
    fn a_program_name_ignores_directories_extension_and_case() {
        assert_eq!(shell_name("/opt/homebrew/bin/pwsh"), "pwsh");
        assert_eq!(shell_name("C:\\Windows\\System32\\CMD.EXE"), "cmd");
        assert_eq!(shell_name("powershell.exe"), "powershell");
        assert_eq!(shell_name("bash"), "bash");
    }
}

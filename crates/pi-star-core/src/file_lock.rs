//! Cross-process locking for the files pi-star shares with pi.
//!
//! pi locks `settings.json`, `trust.json`, `auth.json` and `models-store.json`
//! with [proper-lockfile](https://github.com/moxystudio/node-proper-lockfile):
//! it creates a `<file>.lock` **directory** with `mkdir`, decides staleness from
//! that directory's mtime, and holds the lock across read, edit and write. So
//! the file only ever holds one process's edit.
//!
//! This module takes that same lock — same directory name, same staleness rule
//! — instead of inventing a pi-star-only lock file the other side ignores. The
//! in-process mutexes stay: they make our own requests line up without a
//! syscall per write.
//!
//! Scope: the four files pi also writes. pi-star's own files (the session
//! index, UI state, the skills lock, `mcp.json`) are only written by pi-star;
//! `write_json_atomic` already makes those writes atomic.
//!
//! The in-place file editor also takes this lock, but only to line its own
//! saves up against each other. Agent tools keep their own in-process queue
//! and never wait on this lock: an online edit must not pause an agent. The
//! editor's pre-rename hash check, not this lock, catches an agent's write.

use std::cell::RefCell;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{Result, anyhow};

/// proper-lockfile's default, and what pi passes for `settings.json` and
/// `trust.json`. A lock whose directory is older than this belongs to a writer
/// that died.
const STALE: Duration = Duration::from_secs(10);
/// Writers hold the lock for microseconds; this only bounds a stuck peer.
const WAIT: Duration = Duration::from_secs(2);
const BACKOFF_START: Duration = Duration::from_millis(2);
const BACKOFF_MAX: Duration = Duration::from_millis(40);

thread_local! {
    /// Locks this thread already holds. A nested `with_lock` on the same path
    /// runs its edit directly instead of waiting on its own lock.
    static HELD: RefCell<Vec<PathBuf>> = const { RefCell::new(Vec::new()) };
}

/// The lock pi would use for `target`.
///
/// `resolved` mirrors proper-lockfile's `realpath` option, so the two sides
/// agree on the name: pi locks `auth.json` and `models-store.json` at their
/// resolved path (it creates the file first) and the settings and trust files
/// as given.
pub fn lock_path(target: &Path, resolved: bool) -> PathBuf {
    let target = if resolved {
        resolve_target(target)
    } else {
        target.to_path_buf()
    };
    let mut lock = target.into_os_string();
    lock.push(".lock");
    PathBuf::from(lock)
}

/// `realpath` when the file exists, else its directory's, kept absolute.
fn resolve_target(target: &Path) -> PathBuf {
    if let Ok(real) = fs::canonicalize(target) {
        return real;
    }
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) => fs::canonicalize(parent)
            .map(|dir| dir.join(name))
            .unwrap_or_else(|_| target.to_path_buf()),
        _ => target.to_path_buf(),
    }
}

/// Run `edit` with the file locked. The lock is released when it returns, panics
/// included.
pub fn with_lock<T>(target: &Path, resolved: bool, edit: impl FnOnce() -> Result<T>) -> Result<T> {
    with_lock_waiting(target, resolved, WAIT, edit)
}

fn with_lock_waiting<T>(
    target: &Path,
    resolved: bool,
    wait: Duration,
    edit: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let path = lock_path(target, resolved);
    if HELD.with(|held| held.borrow().iter().any(|held| held == &path)) {
        return edit();
    }
    let lock = FileLock::acquire(path, target, wait)?;
    let result = edit();
    drop(lock);
    result
}

struct FileLock {
    path: PathBuf,
}

impl FileLock {
    fn acquire(path: PathBuf, target: &Path, wait: Duration) -> Result<Self> {
        // A first write has no agent directory yet; pi creates it before locking
        // its files for the same reason.
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let started = Instant::now();
        let mut backoff = BACKOFF_START;
        loop {
            match fs::create_dir(&path) {
                Ok(()) => {
                    HELD.with(|held| held.borrow_mut().push(path.clone()));
                    return Ok(Self { path });
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                    // A writer that died leaves its lock behind; proper-lockfile
                    // breaks it once the directory is older than `stale`.
                    if is_stale(&path) {
                        let _ = fs::remove_dir(&path);
                        continue;
                    }
                    if started.elapsed() >= wait {
                        return Err(anyhow!(
                            "{} is locked by another process (pi is writing it); try again",
                            target.display()
                        ));
                    }
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(BACKOFF_MAX);
                }
                // Windows reports a lock directory that vanishes mid-check as
                // access denied; the next attempt finds the truth.
                Err(error) if error.kind() == ErrorKind::PermissionDenied => {
                    if started.elapsed() >= wait {
                        return Err(error).map_err(|error: std::io::Error| {
                            anyhow!("lock {}: {error}", path.display())
                        });
                    }
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(BACKOFF_MAX);
                }
                Err(error) => {
                    return Err(anyhow!("lock {}: {error}", path.display()));
                }
            }
        }
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        HELD.with(|held| held.borrow_mut().retain(|held| held != &self.path));
        let _ = fs::remove_dir(&self.path);
    }
}

fn is_stale(path: &Path) -> bool {
    let Ok(modified) = fs::metadata(path).and_then(|metadata| metadata.modified()) else {
        // Gone: the next `create_dir` either succeeds or reports the real state.
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .is_ok_and(|age| age > STALE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pistar-lock-{name}-{}-{:?}",
            std::process::id(),
            thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn age(path: &Path, seconds: u64) {
        let file = fs::File::open(path).unwrap();
        let when = SystemTime::now() - Duration::from_secs(seconds);
        file.set_times(fs::FileTimes::new().set_modified(when))
            .unwrap();
    }

    #[test]
    fn the_lock_is_pis_own_directory_and_it_goes_away() {
        let dir = scratch("basic");
        let target = dir.join("settings.json");
        let seen = with_lock(&target, false, || {
            assert!(lock_path(&target, false).is_dir(), "mkdir lock");
            assert_eq!(lock_path(&target, false), dir.join("settings.json.lock"));
            Ok(())
        });
        assert!(seen.is_ok());
        assert!(!lock_path(&target, false).exists(), "released");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_foreign_holder_makes_us_wait_for_it() {
        let dir = scratch("wait");
        let target = dir.join("auth.json");
        fs::write(&target, "{}").unwrap();
        let lock = lock_path(&target, false);
        fs::create_dir(&lock).unwrap();

        let release = {
            let lock = lock.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(60));
                fs::remove_dir(&lock).unwrap();
            })
        };
        let started = Instant::now();
        with_lock(&target, false, || Ok(())).unwrap();
        assert!(started.elapsed() >= Duration::from_millis(40), "waited");
        release.join().unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Ageing a directory needs a `File` handle, which Windows only gives with
    /// backup semantics; the staleness rule itself is platform-independent.
    #[cfg(unix)]
    #[test]
    fn a_lock_left_by_a_dead_writer_is_broken() {
        let dir = scratch("stale");
        let target = dir.join("trust.json");
        let lock = lock_path(&target, false);
        fs::create_dir(&lock).unwrap();
        age(&lock, 60);
        with_lock(&target, false, || Ok(())).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_fresh_lock_we_cannot_have_is_reported() {
        let dir = scratch("timeout");
        let target = dir.join("settings.json");
        fs::create_dir(lock_path(&target, false)).unwrap();
        let error = with_lock_waiting(&target, false, Duration::from_millis(50), || Ok(()))
            .expect_err("must not steal a fresh lock");
        assert!(error.to_string().contains("locked by another process"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_nested_lock_does_not_wait_on_itself() {
        let dir = scratch("nested");
        let target = dir.join("settings.json");
        with_lock(&target, false, || {
            with_lock(&target, false, || Ok(())).expect("nested");
            Ok(())
        })
        .unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_lock_is_released_when_the_edit_fails() {
        let dir = scratch("failing");
        let target = dir.join("settings.json");
        let error = with_lock(&target, false, || Err::<(), _>(anyhow!("nope")));
        assert!(error.is_err());
        assert!(!lock_path(&target, false).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_resolved_lock_follows_a_symlinked_directory() {
        let dir = scratch("symlink");
        let real = dir.join("real");
        fs::create_dir(&real).unwrap();
        let link = dir.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        fs::write(real.join("auth.json"), "{}").unwrap();

        let resolved = lock_path(&link.join("auth.json"), true);
        assert_eq!(resolved, real.join("auth.json.lock"));
        let literal = lock_path(&link.join("auth.json"), false);
        assert_eq!(literal, link.join("auth.json.lock"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The lock has to exist before the write for pi to see it, and the write
    /// has to happen inside it: the edit's side effect proves the ordering.
    #[test]
    fn the_edit_runs_while_the_lock_is_held() {
        let dir = scratch("ordering");
        let target = dir.join("models-store.json");
        let lock = lock_path(&target, false);
        let (tx, rx) = mpsc::channel();
        with_lock(&target, false, || {
            let _ = tx.send(lock.is_dir());
            Ok(())
        })
        .unwrap();
        assert!(rx.recv().unwrap());
        let _ = fs::remove_dir_all(&dir);
    }
}

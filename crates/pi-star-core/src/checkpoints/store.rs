//! The directory-scoped fodelta repository used by a session.
//!
//! A store is `<cwd>/.fodelta/`. `init` may also append `.fodelta/` to the
//! Git-local `.git/info/exclude`; that is metadata, not a worktree change.
//! Only repositories carrying our `pi-star.json` marker are touched.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use super::fodelta::{Fodelta, FodeltaOutput};

pub const DOT_DIR: &str = ".fodelta";
pub const MARKER_FILE: &str = "pi-star.json";
const MARKER_FORMAT: u32 = 1;
const MANAGED_BY: &str = "pi-star";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoreMarker {
    pub format: u32,
    pub managed_by: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenStore {
    Ready(CheckpointStore),
    /// No `.fodelta/` yet; `ensure` may create one.
    NotInitialized,
    /// A `.fodelta/` exists but is not ours.
    ForeignRepository,
    /// An ancestor directory owns a `.fodelta/`; fodelta would widen the root.
    AncestorRepository,
    /// The fodelta binary is missing or unusable.
    Unsupported(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckpointStore {
    cwd: PathBuf,
    fodelta: Fodelta,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnCommit {
    pub oid: String,
    pub parent: String,
}

impl CheckpointStore {
    /// Inspect a directory without creating anything.
    pub fn open(cwd: &Path) -> Result<OpenStore> {
        let cwd = canonical(cwd);
        let dot = cwd.join(DOT_DIR);
        if dot.exists() {
            if !dot.is_dir() {
                return Ok(OpenStore::ForeignRepository);
            }
            if read_marker(&dot).is_none() {
                return Ok(OpenStore::ForeignRepository);
            }
            return match Fodelta::discover(&cwd) {
                Ok(fodelta) => Ok(OpenStore::Ready(Self { cwd, fodelta })),
                Err(error) => Ok(OpenStore::Unsupported(error.to_string())),
            };
        }
        if ancestor_repository(&cwd).is_some() {
            return Ok(OpenStore::AncestorRepository);
        }
        Ok(OpenStore::NotInitialized)
    }

    /// Open the store, creating it when the directory has no `.fodelta/` yet.
    ///
    /// `init` is fodelta's default (it may append to `.git/info/exclude`); it
    /// never writes a worktree file.
    pub fn ensure(cwd: &Path) -> Result<OpenStore> {
        match Self::open(cwd)? {
            OpenStore::Ready(store) => return Ok(OpenStore::Ready(store)),
            OpenStore::ForeignRepository => return Ok(OpenStore::ForeignRepository),
            OpenStore::AncestorRepository => return Ok(OpenStore::AncestorRepository),
            OpenStore::Unsupported(error) => return Ok(OpenStore::Unsupported(error)),
            OpenStore::NotInitialized => {}
        }

        let cwd = canonical(cwd);
        let fodelta = match Fodelta::discover(&cwd) {
            Ok(fodelta) => fodelta,
            Err(error) => return Ok(OpenStore::Unsupported(error.to_string())),
        };
        let result = fodelta
            .init()
            .and_then(|output| output.ensure_success("init"));
        if let Err(error) = result {
            // Two sessions can race the first init. If the winner left a
            // marker, adopt that repository instead of reporting a spurious
            // failure.
            if let Ok(OpenStore::Ready(store)) = Self::open(&cwd) {
                return Ok(OpenStore::Ready(store));
            }
            return Err(error);
        }
        write_marker(&cwd.join(DOT_DIR))?;
        Ok(OpenStore::Ready(Self { cwd, fodelta }))
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub fn fodelta(&self) -> &Fodelta {
        &self.fodelta
    }

    /// Fix the state before a session's first turn and return its baseline
    /// commit. If the worktree already had uncommitted changes, they become the
    /// baseline commit so the first turn's diff starts at the session start.
    pub fn ensure_baseline(&self) -> Result<String> {
        match self.fodelta.head_oid()? {
            Some(head) => {
                if self.fodelta.has_worktree_changes()? {
                    self.fodelta
                        .commit("pi-star: session start", false)?
                        .ensure_success("commit baseline")?;
                    self.require_head()
                } else {
                    Ok(head)
                }
            }
            None => {
                self.fodelta
                    .commit("pi-star: session start", true)?
                    .ensure_success("commit empty baseline")?;
                self.require_head()
            }
        }
    }

    /// Commit one completed Agent turn. `None` means the tree did not change
    /// and no empty commit was made.
    pub fn commit_turn(&self, message: &str) -> Result<Option<TurnCommit>> {
        let parent = self.require_head()?;
        if !self.fodelta.has_worktree_changes()? {
            return Ok(None);
        }
        self.fodelta
            .commit(message, false)?
            .ensure_success("commit turn")?;
        let oid = self.require_head()?;
        Ok(Some(TurnCommit { oid, parent }))
    }

    pub fn head_oid(&self) -> Result<Option<String>> {
        self.fodelta.head_oid()
    }

    pub fn require_head(&self) -> Result<String> {
        self.head_oid()?
            .ok_or_else(|| anyhow::anyhow!("the checkpoint repository has no commits"))
    }

    pub fn diff_name_status(&self, base: &str, target: Option<&str>) -> Result<FodeltaOutput> {
        self.fodelta.diff_name_status(base, target)
    }

    pub fn changed_files(
        &self,
        base: &str,
        target: Option<&str>,
    ) -> Result<Vec<super::status::CheckpointFileChange>> {
        super::status::changes(self, base, target)
    }

    pub fn diff_patch(
        &self,
        base: &str,
        target: Option<&str>,
        paths: &[&Path],
        context: u32,
        whitespace: Option<&str>,
    ) -> Result<FodeltaOutput> {
        self.fodelta
            .diff_patch(base, target, paths, context, whitespace)
    }

    pub fn show(&self, rev: &str, path: &Path) -> Result<FodeltaOutput> {
        self.fodelta.show(rev, path)
    }

    pub fn log_oneline(&self) -> Result<FodeltaOutput> {
        self.fodelta.log_oneline()
    }
}

pub fn marker_path(cwd: &Path) -> PathBuf {
    cwd.join(DOT_DIR).join(MARKER_FILE)
}

pub fn read_marker(dot: &Path) -> Option<StoreMarker> {
    let text = fs::read_to_string(dot.join(MARKER_FILE)).ok()?;
    let marker: StoreMarker = serde_json::from_str(&text).ok()?;
    (marker.format == MARKER_FORMAT && marker.managed_by == MANAGED_BY).then_some(marker)
}

fn write_marker(dot: &Path) -> Result<()> {
    let marker = StoreMarker {
        format: MARKER_FORMAT,
        managed_by: MANAGED_BY.to_string(),
    };
    let bytes = serde_json::to_vec_pretty(&marker)?;
    let target = dot.join(MARKER_FILE);
    let temporary = dot.join(format!("{MARKER_FILE}.tmp"));
    fs::write(&temporary, bytes).with_context(|| format!("write {}", temporary.display()))?;
    fs::rename(&temporary, &target).with_context(|| format!("rename {}", target.display()))?;
    Ok(())
}

fn ancestor_repository(cwd: &Path) -> Option<PathBuf> {
    cwd.ancestors()
        .skip(1)
        .find(|ancestor| ancestor.join(DOT_DIR).is_dir())
        .map(Path::to_path_buf)
}

fn canonical(cwd: &Path) -> PathBuf {
    cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf())
}

/// A failure here is a caller error, not a state to expose to the UI.
pub fn require_ready(store: OpenStore) -> Result<CheckpointStore> {
    match store {
        OpenStore::Ready(store) => Ok(store),
        OpenStore::NotInitialized => bail!("the checkpoint repository is not initialized"),
        OpenStore::ForeignRepository => bail!("the .fodelta directory is not managed by pi-star"),
        OpenStore::AncestorRepository => bail!("an ancestor directory owns a .fodelta repository"),
        OpenStore::Unsupported(error) => bail!("{error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn an_empty_directory_is_not_initialized() {
        let dir = tempdir();
        assert_eq!(
            CheckpointStore::open(dir.path()).unwrap(),
            OpenStore::NotInitialized
        );
    }

    #[test]
    fn a_dot_fodelta_without_a_marker_is_foreign() {
        let dir = tempdir();
        fs::create_dir(dir.path().join(DOT_DIR)).unwrap();
        assert_eq!(
            CheckpointStore::open(dir.path()).unwrap(),
            OpenStore::ForeignRepository
        );
    }

    #[test]
    fn an_ancestor_repository_is_not_widened() {
        let dir = tempdir();
        fs::create_dir(dir.path().join(DOT_DIR)).unwrap();
        let nested = dir.path().join("src");
        fs::create_dir(&nested).unwrap();
        assert_eq!(
            CheckpointStore::open(&nested).unwrap(),
            OpenStore::AncestorRepository
        );
    }

    #[test]
    fn the_marker_is_written_and_read_idempotently() {
        let dir = tempdir();
        let dot = dir.path().join(DOT_DIR);
        fs::create_dir(&dot).unwrap();
        write_marker(&dot).unwrap();
        let first = fs::read(dot.join(MARKER_FILE)).unwrap();
        write_marker(&dot).unwrap();
        assert_eq!(fs::read(dot.join(MARKER_FILE)).unwrap(), first);
        assert_eq!(
            read_marker(&dot),
            Some(StoreMarker {
                format: MARKER_FORMAT,
                managed_by: MANAGED_BY.to_string(),
            })
        );
    }

    #[test]
    fn ensure_baseline_and_commit_turn_when_a_binary_is_available() {
        if std::env::var_os("FODELTA_BIN").is_none() {
            return;
        }
        let dir = tempdir();
        let file = dir.path().join("a.txt");
        fs::write(&file, "one\n").unwrap();
        let store = require_ready(CheckpointStore::ensure(dir.path()).unwrap()).unwrap();
        let baseline = store.ensure_baseline().unwrap();
        assert_eq!(baseline, store.require_head().unwrap());
        assert!(marker_path(dir.path()).is_file());

        fs::write(&file, "one\ntwo\n").unwrap();
        let commit = store
            .commit_turn("pi-star: test turn 1")
            .unwrap()
            .expect("the changed worktree must produce a turn commit");
        assert_eq!(commit.parent, baseline);
        let changed = store
            .diff_name_status(&commit.parent, Some(&commit.oid))
            .unwrap();
        assert!(changed.success());
        assert!(changed.stdout.starts_with(b"M\0a.txt\0"));
        assert_eq!(fs::read(&file).unwrap(), b"one\ntwo\n");
    }

    #[test]
    fn worktree_files_survive_status_diff_and_commit() {
        let dir = tempdir();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.path().join("stable.txt"), "keep me\n").unwrap();
        let Ok(OpenStore::Ready(store)) = CheckpointStore::ensure(dir.path()) else {
            return;
        };
        let baseline = store.ensure_baseline().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\ntwo\n").unwrap();
        let stable_before = std::fs::read(dir.path().join("stable.txt")).unwrap();
        let a_before = std::fs::read(dir.path().join("a.txt")).unwrap();

        let status = store.diff_name_status("HEAD", None).unwrap();
        assert!(status.success());
        let patch = store
            .diff_patch("HEAD", None, &[Path::new("a.txt")], 3, None)
            .unwrap();
        assert!(patch.success());
        let commit = store
            .commit_turn("pi-star: test turn")
            .unwrap()
            .expect("changed worktree must commit");
        assert_eq!(commit.parent, baseline);
        // `status`/`diff`/`commit` never rewrite worktree files.
        assert_eq!(
            std::fs::read(dir.path().join("stable.txt")).unwrap(),
            stable_before
        );
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), a_before);
    }

    #[test]
    fn init_adds_the_git_exclude_once_and_survives_exclude_failure() {
        let dir = tempdir();
        std::fs::create_dir_all(dir.path().join(".git/info")).unwrap();
        std::fs::write(dir.path().join(".git/info/exclude"), "# local exclusions\n").unwrap();
        let Ok(OpenStore::Ready(store)) = CheckpointStore::ensure(dir.path()) else {
            return;
        };
        let _ = store.fodelta().init().unwrap();
        let exclude = std::fs::read_to_string(dir.path().join(".git/info/exclude")).unwrap();
        assert_eq!(
            exclude
                .lines()
                .filter(|line| line.trim() == ".fodelta/")
                .count(),
            1,
            "{exclude}"
        );

        let broken = tempdir();
        std::fs::create_dir_all(broken.path().join(".git")).unwrap();
        // `.git/info` as a file makes the exclude append fail; init must still
        // create the store and leave the worktree usable.
        std::fs::write(broken.path().join(".git/info"), "not a directory").unwrap();
        let opened = CheckpointStore::ensure(broken.path()).unwrap();
        assert!(matches!(opened, OpenStore::Ready(_)), "{opened:?}");
        assert!(broken.path().join(".fodelta/pi-star.json").is_file());
    }

    #[test]
    fn a_wrong_marker_is_foreign() {
        let dir = tempdir();
        let dot = dir.path().join(DOT_DIR);
        fs::create_dir(&dot).unwrap();
        fs::write(
            dot.join(MARKER_FILE),
            r#"{"format":1,"managedBy":"someone-else"}"#,
        )
        .unwrap();
        assert_eq!(
            CheckpointStore::open(dir.path()).unwrap(),
            OpenStore::ForeignRepository
        );
    }
}

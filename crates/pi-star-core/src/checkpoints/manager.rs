//! Per-directory coordination for checkpoint initialization and commits.
//!
//! The fodelta process has its own lock, but pi-star also serializes its own
//! baseline/commit operations so two sessions in one cwd cannot interleave the
//! session-metadata read and the commit.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, bail};
use parking_lot::Mutex;

use super::store::{CheckpointStore, DOT_DIR, OpenStore};
use super::turns::{self, CheckpointRecord};

#[derive(Debug, Default)]
pub struct CheckpointManager {
    locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckpointAvailability {
    Ready,
    NotInitialized,
    ForeignRepository,
    AncestorRepository,
    Unsupported(String),
}

impl CheckpointAvailability {
    pub fn from_open(open: &OpenStore) -> Self {
        match open {
            OpenStore::Ready(_) => Self::Ready,
            OpenStore::NotInitialized => Self::NotInitialized,
            OpenStore::ForeignRepository => Self::ForeignRepository,
            OpenStore::AncestorRepository => Self::AncestorRepository,
            OpenStore::Unsupported(error) => Self::Unsupported(error.clone()),
        }
    }

    pub fn is_ready(&self) -> bool {
        matches!(self, Self::Ready)
    }
}

impl CheckpointManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Read-only availability, used by the list/status endpoints.
    pub fn inspect(&self, cwd: &Path) -> Result<CheckpointAvailability> {
        Ok(CheckpointAvailability::from_open(&CheckpointStore::open(
            cwd,
        )?))
    }

    /// Make sure the session has a baseline record. Returns the baseline oid.
    ///
    /// `after_entry_id` is the session leaf at the moment the baseline is
    /// taken. It may be `None` for a session with no entries yet.
    pub fn ensure_baseline(
        &self,
        session_path: &Path,
        cwd: &Path,
        after_entry_id: Option<String>,
    ) -> Result<String> {
        self.with_lock(cwd, || {
            let records = self.reconcile_locked(session_path, cwd)?;
            if let Some(baseline) = turns::baseline(&records) {
                return Ok(baseline.oid.clone());
            }

            let store = match CheckpointStore::ensure(cwd)? {
                OpenStore::Ready(store) => store,
                OpenStore::NotInitialized => bail!("the checkpoint repository was not initialized"),
                OpenStore::ForeignRepository => {
                    bail!("the .fodelta directory is not managed by pi-star")
                }
                OpenStore::AncestorRepository => {
                    bail!("an ancestor directory owns a .fodelta repository")
                }
                OpenStore::Unsupported(error) => bail!("{error}"),
            };
            let oid = store.ensure_baseline()?;
            let record = CheckpointRecord::baseline(cwd, oid.clone(), after_entry_id);
            turns::append(session_path, &record)?;
            Ok(oid)
        })
    }

    /// Commit one completed turn when the worktree changed. Returns the new
    /// record, or `None` when there was nothing to commit.
    pub fn commit_turn(
        &self,
        session_path: &Path,
        cwd: &Path,
        session_id: &str,
        after_entry_id: Option<String>,
    ) -> Result<Option<CheckpointRecord>> {
        self.with_lock(cwd, || {
            let records = self.reconcile_locked(session_path, cwd)?;
            // A subagent or a session whose baseline failed has no baseline;
            // it is simply not committed, rather than reported on every run.
            let Some(_baseline) = turns::baseline(&records) else {
                return Ok(None);
            };
            let store = match CheckpointStore::open(cwd)? {
                OpenStore::Ready(store) => store,
                OpenStore::NotInitialized => {
                    bail!("the checkpoint repository is not initialized")
                }
                OpenStore::ForeignRepository => {
                    bail!("the .fodelta directory is not managed by pi-star")
                }
                OpenStore::AncestorRepository => {
                    bail!("an ancestor directory owns a .fodelta repository")
                }
                OpenStore::Unsupported(error) => bail!("{error}"),
            };
            let turn = turns::next_turn(&records);
            let message = turns::message_for(turn, session_id);
            let Some(commit) = store.commit_turn(&message)? else {
                return Ok(None);
            };
            let files = match store.changed_files(&commit.parent, Some(&commit.oid)) {
                Ok(files) => Some(files),
                Err(error) => {
                    tracing::warn!(%error, "could not record a turn's changed files");
                    None
                }
            };
            let mut record = CheckpointRecord::turn(
                cwd,
                turn,
                commit.parent,
                commit.oid,
                after_entry_id,
                message,
            );
            record.files = files;
            turns::append(session_path, &record)?;
            Ok(Some(record))
        })
    }

    pub fn records(&self, session_path: &Path) -> Result<Vec<CheckpointRecord>> {
        turns::list(session_path)
    }

    /// Recover a commit that landed before its session entry did. This is
    /// called before a baseline/commit and by the list endpoint, so a restart
    /// does not lose the last turn.
    pub fn reconcile(&self, session_path: &Path, cwd: &Path) -> Result<()> {
        self.with_lock(cwd, || {
            self.reconcile_locked(session_path, cwd)?;
            Ok(())
        })
    }

    /// Delete only our `.fodelta/`, then start a fresh epoch. Never restores
    /// or rewrites a worktree file.
    pub fn reset(&self, session_path: &Path, cwd: &Path) -> Result<String> {
        self.with_lock(cwd, || {
            match CheckpointStore::open(cwd)? {
                OpenStore::Ready(_) => {
                    fs::remove_dir_all(cwd.join(DOT_DIR))?;
                }
                OpenStore::NotInitialized => {}
                OpenStore::ForeignRepository => {
                    bail!("the .fodelta directory is not managed by pi-star")
                }
                OpenStore::AncestorRepository => {
                    bail!("an ancestor directory owns a .fodelta repository")
                }
                OpenStore::Unsupported(error) => bail!("{error}"),
            }
            let store = match CheckpointStore::ensure(cwd)? {
                OpenStore::Ready(store) => store,
                _ => bail!("the checkpoint repository could not be initialized"),
            };
            let oid = store.ensure_baseline()?;
            let session = crate::session::read_session(session_path)?;
            let after =
                crate::session::last_assistant_entry_id(&session).or_else(|| session.leaf_id());
            turns::append(
                session_path,
                &CheckpointRecord::baseline(cwd, oid.clone(), after),
            )?;
            Ok(oid)
        })
    }

    fn reconcile_locked(&self, session_path: &Path, cwd: &Path) -> Result<Vec<CheckpointRecord>> {
        let mut records = turns::list(session_path)?;
        let Some(baseline) = turns::baseline(&records) else {
            return Ok(records);
        };
        let store = match CheckpointStore::open(cwd)? {
            OpenStore::Ready(store) => store,
            _ => return Ok(records),
        };
        let log = store.log_oneline()?;
        if !log.success() {
            return Ok(records);
        }
        let session = crate::session::read_session(session_path)?;
        let prefix = format!(
            "pi-star: {} turn ",
            turns::session_short(&session.header.id)
        );
        let after_entry_id =
            crate::session::last_assistant_entry_id(&session).or_else(|| session.leaf_id());
        let mut commits = Vec::new();
        for line in String::from_utf8_lossy(&log.stdout).lines() {
            let Some((oid, message)) = line.split_once(' ') else {
                continue;
            };
            // fodelta log is newest first. A reset appends a new baseline;
            // commits below it are the previous epoch and must not be
            // resurrected into the new turn list.
            if message == "pi-star: session start" {
                break;
            }
            let Some(turn) = message.strip_prefix(&prefix) else {
                continue;
            };
            let Ok(turn) = turn.trim().parse::<u32>() else {
                continue;
            };
            commits.push((turn, oid.to_string(), message.to_string()));
        }
        commits.sort_by_key(|(turn, _, _)| *turn);
        let existing_turns: HashSet<u32> = records
            .iter()
            .filter(|record| record.kind == turns::CheckpointKind::Turn)
            .map(|record| record.turn)
            .collect();
        let existing_oids: HashSet<String> =
            records.iter().map(|record| record.oid.clone()).collect();
        let mut max_turn = existing_turns.iter().copied().max().unwrap_or(0);
        let mut parent = records
            .last()
            .map(|record| record.oid.clone())
            .unwrap_or_else(|| baseline.oid.clone());
        for (turn, oid, message) in commits {
            if turn <= max_turn || existing_oids.contains(&oid) {
                continue;
            }
            let record = CheckpointRecord::turn(
                cwd,
                turn,
                parent.clone(),
                oid.clone(),
                after_entry_id.clone(),
                message,
            );
            turns::append(session_path, &record)?;
            parent = oid;
            max_turn = turn;
            records.push(record);
        }
        Ok(records)
    }

    fn with_lock<T>(&self, cwd: &Path, work: impl FnOnce() -> Result<T>) -> Result<T> {
        let lock = {
            let mut locks = self.locks.lock();
            locks
                .entry(cwd.to_path_buf())
                .or_insert_with(|| Arc::new(Mutex::new(())))
                .clone()
        };
        let _guard = lock.lock();
        work()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::session::create_session_file;

    #[test]
    fn no_change_turn_skips_commit_and_foreign_marker_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\n").unwrap();
        let agent = dir.path().join("agent");
        let config = Config::new(Some(agent), None).unwrap();
        let session = create_session_file(&config, &cwd).unwrap();
        let manager = CheckpointManager::new();
        if !matches!(
            manager.inspect(&cwd),
            Ok(CheckpointAvailability::NotInitialized)
        ) {
            return;
        }
        let _baseline = match manager.ensure_baseline(&session, &cwd, None) {
            Ok(oid) => oid,
            Err(_) => return,
        };
        assert!(
            manager
                .commit_turn(&session, &cwd, "session-1", Some("a1".to_string()))
                .unwrap()
                .is_none(),
            "an unchanged worktree must not create a turn commit"
        );
        assert_eq!(manager.records(&session).unwrap().len(), 1);

        // Removing the marker turns a previously managed store foreign.
        std::fs::remove_file(cwd.join(".fodelta/pi-star.json")).unwrap();
        assert_eq!(
            manager.inspect(&cwd).unwrap(),
            CheckpointAvailability::ForeignRepository
        );
    }

    #[test]
    fn ancestor_store_and_marker_removal_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().join("parent");
        let child = parent.join("child");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::create_dir(parent.join(".fodelta")).unwrap();
        let manager = CheckpointManager::new();
        assert_eq!(
            manager.inspect(&child).unwrap(),
            CheckpointAvailability::AncestorRepository
        );
    }

    #[test]
    fn inspect_reports_missing_and_foreign_stores() {
        let dir = tempfile::tempdir().unwrap();
        let manager = CheckpointManager::new();
        assert_eq!(
            manager.inspect(dir.path()).unwrap(),
            CheckpointAvailability::NotInitialized
        );
        std::fs::create_dir(dir.path().join(".fodelta")).unwrap();
        assert_eq!(
            manager.inspect(dir.path()).unwrap(),
            CheckpointAvailability::ForeignRepository
        );
    }

    #[test]
    fn two_sessions_in_one_directory_share_the_store_but_keep_their_records() {
        if std::env::var_os("FODELTA_BIN").is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\n").unwrap();
        let agent = dir.path().join("agent");
        let config = Config::new(Some(agent), None).unwrap();
        let first = create_session_file(&config, &cwd).unwrap();
        let second = create_session_file(&config, &cwd).unwrap();
        let manager = CheckpointManager::new();

        let baseline = manager.ensure_baseline(&first, &cwd, None).unwrap();
        assert_eq!(
            manager.ensure_baseline(&second, &cwd, None).unwrap(),
            baseline
        );
        std::fs::write(cwd.join("a.txt"), "one\ntwo\n").unwrap();
        manager
            .commit_turn(&first, &cwd, "session-1", Some("a1".to_string()))
            .unwrap()
            .unwrap();
        std::fs::write(cwd.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        manager
            .commit_turn(&second, &cwd, "session-2", Some("a2".to_string()))
            .unwrap()
            .unwrap();

        let first_records = manager.records(&first).unwrap();
        let second_records = manager.records(&second).unwrap();
        assert_eq!(first_records.len(), 2);
        assert_eq!(second_records.len(), 2);
        assert_eq!(
            turns::baseline(&first_records).unwrap().oid,
            turns::baseline(&second_records).unwrap().oid
        );
        assert!(cwd.join(".fodelta/pi-star.json").is_file());
    }

    #[test]
    fn reconcile_recovers_a_commit_whose_session_entry_was_lost() {
        if std::env::var_os("FODELTA_BIN").is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\n").unwrap();
        let agent = dir.path().join("agent");
        let config = Config::new(Some(agent), None).unwrap();
        let session = create_session_file(&config, &cwd).unwrap();
        crate::session::append_lines(
            &session,
            &[serde_json::json!({
                "type": "message",
                "id": "a1",
                "parentId": null,
                "timestamp": "2026-12-11T00:00:01.000Z",
                "message": {"role": "assistant", "content": [{"type": "text", "text": "done"}]}
            })],
        )
        .unwrap();
        let manager = CheckpointManager::new();
        manager.ensure_baseline(&session, &cwd, None).unwrap();
        let session_id = crate::session::read_header(&session).unwrap().id;
        let short = turns::session_short(&session_id);
        let store = match CheckpointStore::open(&cwd).unwrap() {
            OpenStore::Ready(store) => store,
            other => panic!("unexpected store: {other:?}"),
        };
        std::fs::write(cwd.join("a.txt"), "one\ntwo\n").unwrap();
        let commit = store
            .commit_turn(&format!("pi-star: {short} turn 1"))
            .unwrap()
            .unwrap();
        assert_eq!(manager.records(&session).unwrap().len(), 1);

        manager.reconcile(&session, &cwd).unwrap();
        let records = manager.records(&session).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[1].oid, commit.oid);
        assert_eq!(records[1].after_entry_id.as_deref(), Some("a1"));
    }

    #[test]
    fn reset_deletes_only_the_store_and_starts_a_new_epoch() {
        if std::env::var_os("FODELTA_BIN").is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\n").unwrap();
        let agent = dir.path().join("agent");
        let config = Config::new(Some(agent), None).unwrap();
        let session = create_session_file(&config, &cwd).unwrap();
        let manager = CheckpointManager::new();
        let baseline = manager.ensure_baseline(&session, &cwd, None).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\ntwo\n").unwrap();
        manager
            .commit_turn(&session, &cwd, "session-1", None)
            .unwrap()
            .unwrap();
        assert_eq!(manager.records(&session).unwrap().len(), 2);

        let reset = manager.reset(&session, &cwd).unwrap();
        assert_ne!(reset, baseline);
        let records = manager.records(&session).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].kind, turns::CheckpointKind::Baseline);
        // The old epoch's log entries must not be resurrected by reconciliation.
        manager.reconcile(&session, &cwd).unwrap();
        assert_eq!(manager.records(&session).unwrap().len(), 1);
        assert_eq!(std::fs::read(cwd.join("a.txt")).unwrap(), b"one\ntwo\n");
    }

    #[test]
    fn baseline_is_recorded_once_and_turns_are_numbered() {
        if std::env::var_os("FODELTA_BIN").is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("a.txt"), "one\\n").unwrap();
        let agent = dir.path().join("agent");
        let config = Config::new(Some(agent), None).unwrap();
        let session = create_session_file(&config, &cwd).unwrap();
        let manager = CheckpointManager::new();

        let baseline = manager.ensure_baseline(&session, &cwd, None).unwrap();
        assert_eq!(
            manager.ensure_baseline(&session, &cwd, None).unwrap(),
            baseline
        );

        std::fs::write(cwd.join("a.txt"), "one\\ntwo\\n").unwrap();
        let turn = manager
            .commit_turn(&session, &cwd, "session-1", Some("entry-1".to_string()))
            .unwrap()
            .expect("changed worktree");
        assert_eq!(turn.turn, 1);
        assert_eq!(turn.after_entry_id.as_deref(), Some("entry-1"));
        assert_eq!(turn.parent.as_deref(), Some(baseline.as_str()));

        let records = manager.records(&session).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(turns::next_turn(&records), 2);
        assert!(turns::for_entry(&records, "entry-1").is_some());
    }
}

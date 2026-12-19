//! Durable turn metadata stored in the session JSONL.
//!
//! The session file is the source of truth for which commit belongs to which
//! assistant answer. `afterEntryId` is the final assistant entry id, so the
//! chat can map an answer to its checkpoint without a global timeline.

use std::path::Path;

use anyhow::Result;
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::session;

use super::status::CheckpointFileChange;

pub const CUSTOM_TYPE: &str = "pi-star:checkpoints";
const FORMAT: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckpointKind {
    Baseline,
    Turn,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRecord {
    pub format: u32,
    pub cwd: String,
    pub kind: CheckpointKind,
    pub turn: u32,
    pub oid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_entry_id: Option<String>,
    pub message: String,
    pub created_at: String,
    /// The files this turn changed, recorded when the turn commit lands. Older
    /// records omit it and are derived from the fodelta repository on demand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<CheckpointFileChange>>,
}

impl CheckpointRecord {
    pub fn baseline(cwd: &Path, oid: String, after_entry_id: Option<String>) -> Self {
        Self {
            format: FORMAT,
            cwd: cwd.to_string_lossy().into_owned(),
            kind: CheckpointKind::Baseline,
            turn: 0,
            oid,
            parent: None,
            after_entry_id,
            message: "pi-star: session start".to_string(),
            created_at: now(),
            files: None,
        }
    }

    pub fn turn(
        cwd: &Path,
        turn: u32,
        parent: String,
        oid: String,
        after_entry_id: Option<String>,
        message: String,
    ) -> Self {
        Self {
            format: FORMAT,
            cwd: cwd.to_string_lossy().into_owned(),
            kind: CheckpointKind::Turn,
            turn,
            oid,
            parent: Some(parent),
            after_entry_id,
            message,
            created_at: now(),
            files: None,
        }
    }
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Append one record after the current session leaf.
pub fn append(session_path: &Path, record: &CheckpointRecord) -> Result<()> {
    let data = serde_json::to_value(record)?;
    session::append_custom_entry(session_path, CUSTOM_TYPE, data)
}

/// Read all valid records, oldest first. A malformed or unknown-format entry
/// is ignored rather than breaking the transcript or the chat.
pub fn list(session_path: &Path) -> Result<Vec<CheckpointRecord>> {
    let entries = session::custom_entries(session_path, CUSTOM_TYPE)?;
    Ok(trim_epoch(
        entries.iter().filter_map(parse_record).collect(),
    ))
}

/// Checkpoint records parsed from already-loaded session entries, root first.
/// Used by the session read so a client gets each turn's checkpoint metadata
/// without a second pass over the file.
pub fn from_entries(entries: &[serde_json::Value]) -> Vec<CheckpointRecord> {
    trim_epoch(entries.iter().filter_map(parse_record).collect())
}

fn parse_record(entry: &serde_json::Value) -> Option<CheckpointRecord> {
    if entry.get("type").and_then(serde_json::Value::as_str) != Some("custom")
        || entry.get("customType").and_then(serde_json::Value::as_str) != Some(CUSTOM_TYPE)
    {
        return None;
    }
    let record = serde_json::from_value::<CheckpointRecord>(entry.get("data")?.clone()).ok()?;
    (record.format == FORMAT && !record.oid.is_empty()).then_some(record)
}

fn trim_epoch(mut records: Vec<CheckpointRecord>) -> Vec<CheckpointRecord> {
    // A reset appends a new baseline; the records before it belong to the
    // previous epoch and must not reappear in the current turn list.
    if let Some(start) = records
        .iter()
        .rposition(|record| record.kind == CheckpointKind::Baseline)
    {
        records = records.split_off(start);
    }
    records
}

pub fn baseline(records: &[CheckpointRecord]) -> Option<&CheckpointRecord> {
    records
        .iter()
        .rev()
        .find(|record| record.kind == CheckpointKind::Baseline)
}

pub fn latest(records: &[CheckpointRecord]) -> Option<&CheckpointRecord> {
    records.last()
}

pub fn next_turn(records: &[CheckpointRecord]) -> u32 {
    records
        .iter()
        .filter(|record| record.kind == CheckpointKind::Turn)
        .map(|record| record.turn)
        .max()
        .unwrap_or(0)
        + 1
}

/// The turn a final assistant entry belongs to.
pub fn for_entry<'a>(
    records: &'a [CheckpointRecord],
    entry_id: &str,
) -> Option<&'a CheckpointRecord> {
    records
        .iter()
        .rev()
        .find(|record| record.after_entry_id.as_deref() == Some(entry_id))
}

pub fn message_for(turn: u32, session_id: &str) -> String {
    format!("pi-star: {} turn {turn}", session_short(session_id))
}

/// The session-short form used in commit messages, bounded to 12 characters.
pub fn session_short(session_id: &str) -> String {
    session_id.chars().take(12).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(turn: u32, oid: &str, entry: &str) -> CheckpointRecord {
        CheckpointRecord {
            format: FORMAT,
            cwd: "/repo".to_string(),
            kind: CheckpointKind::Turn,
            turn,
            oid: oid.to_string(),
            parent: Some("parent".to_string()),
            after_entry_id: Some(entry.to_string()),
            message: "pi-star: test turn".to_string(),
            created_at: "2026-12-11T00:00:00.000Z".to_string(),
            files: None,
        }
    }

    #[test]
    fn the_next_turn_starts_after_the_largest_recorded_turn() {
        let records = vec![record(1, "a", "e1"), record(3, "c", "e3")];
        assert_eq!(next_turn(&records), 4);
        assert_eq!(next_turn(&[]), 1);
    }

    #[test]
    fn an_entry_maps_to_its_turn() {
        let records = vec![record(1, "a", "e1"), record(2, "b", "e2")];
        assert_eq!(for_entry(&records, "e2").unwrap().oid, "b");
        assert!(for_entry(&records, "missing").is_none());
    }

    #[test]
    fn commit_messages_are_stable_and_bounded() {
        assert_eq!(
            message_for(7, "abcdef1234567890"),
            "pi-star: abcdef123456 turn 7"
        );
        assert_eq!(session_short("abcdef1234567890"), "abcdef123456");
    }

    #[test]
    fn records_round_trip_through_json() {
        let record = record(2, "oid", "entry");
        let text = serde_json::to_string(&record).unwrap();
        let back: CheckpointRecord = serde_json::from_str(&text).unwrap();
        assert_eq!(record, back);
        assert!(text.contains("\"afterEntryId\":\"entry\""));
    }

    #[test]
    fn a_malformed_data_entry_is_ignored() {
        // The parser is exercised in the session integration; this pins the
        // JSON shape the reader expects.
        let value = serde_json::json!({"format": 1, "cwd": "/repo"});
        assert!(serde_json::from_value::<CheckpointRecord>(value).is_err());
    }

    #[test]
    fn append_requires_a_valid_session_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.jsonl");
        let result = append(&path, &record(1, "a", "e1"));
        assert!(result.is_err());
    }

    #[test]
    fn entries_keep_embedded_files_after_the_last_baseline() {
        let mut first = record(1, "t1", "e1");
        first.files = Some(vec![CheckpointFileChange {
            file_path: "/repo/old.ts".to_string(),
            status: "modified".to_string(),
            original_path: None,
        }]);
        let baseline = CheckpointRecord::baseline(
            std::path::Path::new("/repo"),
            "b2".to_string(),
            Some("e2".to_string()),
        );
        let mut second = record(2, "t2", "e3");
        second.files = Some(vec![CheckpointFileChange {
            file_path: "/repo/new.ts".to_string(),
            status: "added".to_string(),
            original_path: None,
        }]);
        let entries = vec![
            serde_json::json!({"type": "custom", "customType": CUSTOM_TYPE, "data": serde_json::to_value(&first).unwrap()}),
            serde_json::json!({"type": "message", "id": "m1"}),
            serde_json::json!({"type": "custom", "customType": CUSTOM_TYPE, "data": serde_json::to_value(&baseline).unwrap()}),
            serde_json::json!({"type": "custom", "customType": CUSTOM_TYPE, "data": serde_json::to_value(&second).unwrap()}),
        ];
        let records = from_entries(&entries);
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].kind, CheckpointKind::Baseline);
        assert_eq!(records[1].oid, "t2");
        assert_eq!(
            records[1].files.as_ref().unwrap()[0].file_path,
            "/repo/new.ts"
        );
    }
}

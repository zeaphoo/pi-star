//! Per-session usage summaries, shared by the sync stats route, the live agent
//! state and the session-info reads.
//!
//! Sessions can reach tens of megabytes and the agent switcher polls every
//! running family member, so parsing the whole log on every read is not
//! affordable. Summaries are cached per path and only recomputed when the
//! file's size or modification time changes.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use serde_json::{Value, json};

use crate::session::{
    SessionActivity, compute_stats, read_session, session_active_spans, session_settings,
};

const CACHE_LIMIT: usize = 512;

#[derive(Debug, Clone)]
struct CachedSummary {
    fingerprint: (u64, u128),
    value: Value,
    last_access: u64,
}

#[derive(Default)]
struct SummaryCache {
    entries: HashMap<PathBuf, CachedSummary>,
    clock: u64,
}

fn cache() -> &'static Mutex<SummaryCache> {
    static CACHE: OnceLock<Mutex<SummaryCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(SummaryCache::default()))
}

fn file_fingerprint(path: &Path) -> Option<(u64, u128)> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    Some((meta.len(), modified))
}

/// The additive usage and activity summary for an entry list.
///
/// `activeSpans` accompanies `activeMs` so callers (the agent switcher) can
/// merge intervals across a family instead of summing overlapping durations.
pub fn summary_for_entries(entries: &[Value]) -> Value {
    summary_with_activity(entries, &session_active_spans(entries))
}

fn summary_with_activity(entries: &[Value], activity: &SessionActivity) -> Value {
    let value = compute_stats(entries);
    let (thinking_level, model) = session_settings(entries, None);
    json!({
        "tokens": value.tokens,
        "cost": value.cost,
        "toolCalls": value.tool_calls,
        "totalActiveMs": activity.active_ms,
        "activeMs": activity.active_ms,
        "activeSpans": activity.active_spans,
        "model": model,
        "thinkingLevel": thinking_level,
    })
}

/// Cached summary for a session file, recomputed when its fingerprint changes.
///
/// The cache lock is never held while the transcript is read and parsed: a
/// multi-megabyte session would otherwise stall every other stats read (and
/// every `state_json` call) behind one slow parse.
pub fn summary_for_path(path: &Path) -> Option<Value> {
    let fingerprint = file_fingerprint(path)?;
    {
        let mut guard = cache()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.clock = guard.clock.wrapping_add(1);
        let clock = guard.clock;
        if let Some(cached) = guard.entries.get_mut(path)
            && cached.fingerprint == fingerprint
        {
            cached.last_access = clock;
            return Some(cached.value.clone());
        }
    }
    let session = read_session(path).ok()?;
    let value = summary_for_entries(&session.entries);
    let mut guard = cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.clock = guard.clock.wrapping_add(1);
    let clock = guard.clock;
    // Another thread may have computed the same revision while this one read.
    if let Some(cached) = guard.entries.get_mut(path)
        && cached.fingerprint == fingerprint
    {
        cached.last_access = clock;
        return Some(cached.value.clone());
    }
    if guard.entries.len() >= CACHE_LIMIT && !guard.entries.contains_key(path) {
        if let Some(oldest) = guard
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.last_access)
            .map(|(key, _)| key.clone())
        {
            guard.entries.remove(&oldest);
        }
    }
    guard.entries.insert(
        path.to_path_buf(),
        CachedSummary {
            fingerprint,
            value: value.clone(),
            last_access: clock,
        },
    );
    Some(value)
}

/// Active time for a session path, using the summary cache.
pub fn active_ms_for_path(path: &Path) -> i64 {
    summary_for_path(path)
        .and_then(|summary| summary.get("activeMs").and_then(Value::as_i64))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_caches_until_the_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let line = |id: &str, duration: i64, ts: &str| {
            json!({
                "type": "message",
                "id": id,
                "timestamp": ts,
                "message": {
                    "role": "assistant",
                    "durationMs": duration,
                    "usage": { "input": 1, "output": 2, "cacheRead": 3, "cacheWrite": 4, "cost": { "total": 0.5 } }
                }
            })
            .to_string()
        };
        fs::write(
            &path,
            format!(
                "{}\n{}\n{}\n",
                json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"}),
                line("e1", 1000, "2026-01-01T00:00:01.000Z"),
                line("e2", 2000, "2026-01-01T00:00:04.000Z")
            ),
        )
        .unwrap();
        let first = summary_for_path(&path).unwrap();
        assert_eq!(first["activeMs"], 3000);
        assert_eq!(first["activeSpans"].as_array().unwrap().len(), 2);
        assert_eq!(first["tokens"]["total"], 20.0);

        // Appending changes the size without rewriting the cached value.
        let mut content = fs::read_to_string(&path).unwrap();
        content.push_str(&line("e3", 3000, "2026-01-01T00:00:08.000Z"));
        content.push('\n');
        fs::write(&path, content).unwrap();
        let second = summary_for_path(&path).unwrap();
        assert_eq!(second["activeMs"], 6000);
        assert_eq!(second["tokens"]["total"], 30.0);
    }
}

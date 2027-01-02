//! Per-session usage summaries, shared by the sync stats route, the live agent
//! state and the session-info reads.
//!
//! Sessions can reach tens of megabytes and the agent switcher polls every
//! running family member, so parsing the whole log on every read is not
//! affordable. Summaries are parsed one line at a time, cached per path, and
//! append-only growth is consumed incrementally from the previous byte offset.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use serde_json::{Value, json};

use crate::session::{
    ContextModel, SessionActivity, SessionStats, accumulate_stats, compute_stats,
    entry_duration_ms, entry_parent_id, entry_timestamp_ms, entry_type, finalize_stats,
    merge_active_spans, session_active_spans, session_settings,
};

const CACHE_LIMIT: usize = 512;

#[derive(Debug, Clone, Default)]
struct SettingsNode {
    parent: Option<String>,
    thinking: Option<String>,
    model_change: Option<ContextModel>,
    response_model: Option<ContextModel>,
}

#[derive(Debug, Clone, Default)]
struct SummaryState {
    offset: u64,
    stats: SessionStats,
    spans: Vec<[i64; 2]>,
    previous_activity: Option<i64>,
    thinking: Option<String>,
    response_model: Option<ContextModel>,
    model_change: Option<ContextModel>,
    last_entry_id: Option<String>,
}

impl SummaryState {
    fn apply_entry(&mut self, entry: &Value) {
        accumulate_stats(&mut self.stats, entry);

        let kind = entry_type(entry).unwrap_or("");
        if matches!(
            kind,
            "message" | "compaction" | "branch_summary" | "custom_message"
        ) && let Some(timestamp) = entry_timestamp_ms(entry)
        {
            let role = entry.pointer("/message/role").and_then(Value::as_str);
            if matches!(role, Some("user" | "bashExecution")) || kind == "custom_message" {
                self.previous_activity = Some(timestamp);
            } else if let Some(duration) = entry_duration_ms(entry) {
                let start = timestamp.saturating_sub(duration);
                if timestamp > start {
                    self.spans.push([start, timestamp]);
                }
                self.previous_activity = Some(timestamp);
            } else {
                if let Some(previous) = self.previous_activity
                    && timestamp > previous
                {
                    self.spans.push([previous, timestamp]);
                }
                self.previous_activity = Some(timestamp);
            }
        }

        match entry_type(entry) {
            Some("thinking_level_change") => {
                if let Some(level) = entry.get("thinkingLevel").and_then(Value::as_str) {
                    self.thinking = Some(level.to_owned());
                }
            }
            Some("model_change") => {
                if let (Some(provider), Some(model_id)) = (
                    entry.get("provider").and_then(Value::as_str),
                    entry.get("modelId").and_then(Value::as_str),
                ) {
                    self.model_change = Some(ContextModel {
                        provider: provider.to_owned(),
                        model_id: model_id.to_owned(),
                    });
                }
            }
            Some("message") => {
                if entry.pointer("/message/role").and_then(Value::as_str) == Some("assistant")
                    && let (Some(provider), Some(model)) = (
                        entry.pointer("/message/provider").and_then(Value::as_str),
                        entry.pointer("/message/model").and_then(Value::as_str),
                    )
                {
                    self.response_model = Some(ContextModel {
                        provider: provider.to_owned(),
                        model_id: model.to_owned(),
                    });
                }
            }
            _ => {}
        }

        self.last_entry_id = entry.get("id").and_then(Value::as_str).map(str::to_owned);
    }

    fn value(&self) -> Value {
        let mut stats = self.stats.clone();
        finalize_stats(&mut stats);
        let active_spans = merge_active_spans(self.spans.clone());
        let active_ms = active_spans
            .iter()
            .map(|span| span[1].saturating_sub(span[0]))
            .sum::<i64>();
        let activity = SessionActivity {
            active_spans,
            active_ms,
        };
        let model = self
            .model_change
            .clone()
            .or_else(|| self.response_model.clone());
        json!({
            "tokens": stats.tokens,
            "cost": stats.cost,
            "toolCalls": stats.tool_calls,
            "totalActiveMs": activity.active_ms,
            "activeMs": activity.active_ms,
            "activeSpans": activity.active_spans,
            "model": model,
            "thinkingLevel": self
                .thinking
                .clone()
                .unwrap_or_else(|| "off".to_string()),
        })
    }

    /// Consume only complete lines appended since `self.offset`. Returns false
    /// if an appended entry branches away from the previous leaf, in which case
    /// the caller rebuilds the exact branch settings from scratch.
    fn advance(&mut self, path: &Path) -> std::io::Result<bool> {
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::new(file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = reader.read_until(b'\n', &mut line)?;
            if read == 0 {
                break;
            }
            if line.last() != Some(&b'\n') {
                break;
            }
            let trimmed = trim_ascii(&line);
            if trimmed.is_empty() {
                self.offset += read as u64;
                continue;
            }
            let Ok(value) = serde_json::from_slice::<Value>(trimmed) else {
                self.offset += read as u64;
                continue;
            };
            if value.get("type").and_then(Value::as_str) == Some("session") {
                self.offset += read as u64;
                continue;
            }
            let parent = entry_parent_id(&value);
            if let (Some(previous), Some(parent)) = (&self.last_entry_id, parent.as_deref())
                && previous != parent
            {
                return Ok(false);
            }
            self.offset += read as u64;
            self.apply_entry(&value);
        }
        Ok(true)
    }
}

#[derive(Debug, Clone)]
struct CachedSummary {
    fingerprint: (u64, u128),
    state: SummaryState,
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

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[start..end]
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

fn local_node(entry: &Value) -> SettingsNode {
    let parent = entry_parent_id(entry);
    let mut node = SettingsNode {
        parent,
        ..SettingsNode::default()
    };
    match entry_type(entry) {
        Some("thinking_level_change") => {
            node.thinking = entry
                .get("thinkingLevel")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
        Some("model_change") => {
            if let (Some(provider), Some(model_id)) = (
                entry.get("provider").and_then(Value::as_str),
                entry.get("modelId").and_then(Value::as_str),
            ) {
                node.model_change = Some(ContextModel {
                    provider: provider.to_owned(),
                    model_id: model_id.to_owned(),
                });
            }
        }
        Some("message") => {
            if entry.pointer("/message/role").and_then(Value::as_str) == Some("assistant")
                && let (Some(provider), Some(model)) = (
                    entry.pointer("/message/provider").and_then(Value::as_str),
                    entry.pointer("/message/model").and_then(Value::as_str),
                )
            {
                node.response_model = Some(ContextModel {
                    provider: provider.to_owned(),
                    model_id: model.to_owned(),
                });
            }
        }
        _ => {}
    }
    node
}

fn resolve_settings(
    nodes: &HashMap<String, SettingsNode>,
    last: Option<&SettingsNode>,
) -> (Option<String>, Option<ContextModel>, Option<ContextModel>) {
    let mut thinking = None;
    let mut response_model = None;
    let mut model_change = None;
    let mut node = last;
    let mut next_parent = node.and_then(|node| node.parent.clone());
    while let Some(current) = node {
        if thinking.is_none() {
            thinking.clone_from(&current.thinking);
        }
        if response_model.is_none() {
            response_model.clone_from(&current.response_model);
        }
        if model_change.is_none() {
            model_change.clone_from(&current.model_change);
        }
        if thinking.is_some() && (model_change.is_some() || response_model.is_some()) {
            break;
        }
        let Some(parent_id) = next_parent.take() else {
            break;
        };
        node = nodes.get(&parent_id);
        next_parent = node.and_then(|node| node.parent.clone());
    }
    (thinking, model_change, response_model)
}

/// Parse a session's summary in one streaming pass. Only lightweight settings
/// nodes are retained while walking the active parent chain; tool output and
/// message bodies are dropped line by line.
fn build_summary_state(path: &Path) -> Option<SummaryState> {
    crate::session::read_header(path).ok()?;
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let header_bytes = reader.read_until(b'\n', &mut line).ok()?;
    if header_bytes == 0 {
        return None;
    }
    let mut state = SummaryState {
        offset: header_bytes as u64,
        ..SummaryState::default()
    };
    let mut nodes: HashMap<String, SettingsNode> = HashMap::new();
    let mut last_node: Option<SettingsNode> = None;
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line).ok()?;
        if read == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        let trimmed = trim_ascii(&line);
        if !trimmed.is_empty() {
            match serde_json::from_slice::<Value>(trimmed) {
                Ok(value) if value.get("type").and_then(Value::as_str) != Some("session") => {
                    state.offset += read as u64;
                    state.apply_entry(&value);
                    let node = local_node(&value);
                    if let Some(id) = value.get("id").and_then(Value::as_str) {
                        nodes.insert(id.to_owned(), node.clone());
                    }
                    last_node = Some(node);
                }
                Ok(_) => {
                    state.offset += read as u64;
                }
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "skipping invalid session line");
                    state.offset += read as u64;
                }
            }
        } else {
            state.offset += read as u64;
        }
    }
    let (thinking, model_change, response_model) = resolve_settings(&nodes, last_node.as_ref());
    state.thinking = thinking;
    state.model_change = model_change;
    state.response_model = response_model;
    Some(state)
}

/// Cached summary for a session file, recomputed when its fingerprint changes.
///
/// The cache lock is never held while the transcript is read and parsed: a
/// multi-megabyte session would otherwise stall every other stats read (and
/// every `state_json` call) behind one slow parse.
pub fn summary_for_path(path: &Path) -> Option<Value> {
    let fingerprint = file_fingerprint(path)?;
    let previous = {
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
        guard
            .entries
            .get(path)
            .map(|cached| (cached.fingerprint, cached.state.clone()))
    };

    let state = if let Some((old_fingerprint, mut state)) = previous
        && fingerprint.0 > old_fingerprint.0
        && state.advance(path).unwrap_or(false)
    {
        state
    } else {
        build_summary_state(path)?
    };
    let value = state.value();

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
            state,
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

    #[test]
    fn incremental_summary_matches_a_fresh_read_after_appends() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let header =
            json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"});
        let user = json!({
            "type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z",
            "message":{"role":"user","content":"go"}
        });
        let model = json!({
            "type":"model_change","id":"m1","parentId":"u1","timestamp":"2026-01-01T00:00:02.000Z",
            "provider":"provider-a","modelId":"model-a"
        });
        let assistant = json!({
            "type":"message","id":"a1","parentId":"m1","timestamp":"2026-01-01T00:00:05.000Z",
            "message":{
                "role":"assistant","provider":"provider-a","model":"model-a","durationMs":3000,
                "usage":{"input":10,"output":2,"cacheRead":1,"cacheWrite":0,"cost":{"total":0.25}},
                "content":[{"type":"text","text":"done"}]
            }
        });
        let thinking = json!({
            "type":"thinking_level_change","id":"t1","parentId":"a1",
            "thinkingLevel":"high"
        });
        std::fs::write(&path, format!("{}\n{}\n", header, user)).unwrap();
        let first = summary_for_path(&path).unwrap();
        assert_eq!(first["model"], Value::Null);
        assert_eq!(first["thinkingLevel"], "off");

        // Append the rest of a linear session; the cached state takes the
        // incremental path and must agree with a fresh full parse.
        let mut text = std::fs::read_to_string(&path).unwrap();
        text.push_str(&format!("{}\n{}\n{}\n", model, assistant, thinking));
        std::fs::write(&path, text).unwrap();
        let incremental = summary_for_path(&path).unwrap();
        let fresh = summary_for_entries(&crate::session::read_session(&path).unwrap().entries);
        assert_eq!(incremental, fresh);
        assert_eq!(incremental["thinkingLevel"], "high");
        assert_eq!(incremental["tokens"]["total"], 13.0);
        assert_eq!(incremental["cost"], 0.25);
        assert_eq!(incremental["activeMs"], 3000);
    }

    #[test]
    fn a_branched_append_falls_back_to_exact_branch_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let header =
            json!({"type":"session","id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"});
        let first = json!({
            "type":"thinking_level_change","id":"t1","parentId":null,"thinkingLevel":"low"
        });
        let branch = json!({
            "type":"thinking_level_change","id":"t2","parentId":"t1","thinkingLevel":"high"
        });
        let back = json!({
            "type":"thinking_level_change","id":"t3","parentId":"t1","thinkingLevel":"medium"
        });
        std::fs::write(&path, format!("{}\n{}\n{}\n", header, first, branch)).unwrap();
        let first_value = summary_for_path(&path).unwrap();
        assert_eq!(first_value["thinkingLevel"], "high");
        let mut text = std::fs::read_to_string(&path).unwrap();
        text.push_str(&format!("{}\n", back));
        std::fs::write(&path, text).unwrap();
        let value = summary_for_path(&path).unwrap();
        let fresh = summary_for_entries(&crate::session::read_session(&path).unwrap().entries);
        assert_eq!(value, fresh);
        assert_eq!(value["thinkingLevel"], "medium");
    }
}

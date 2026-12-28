//! A running command's output on the agent channel, sent as its changes.
//!
//! Each `tool_execution_update` carries the tool's whole partial result: for a
//! shell command, the last 2,000 lines or 50 KB, of which a line or two is new.
//! A subscriber that asks (`outputDeltas: true`) gets only the change to the
//! last output it received, plus an empty `partialResult.content`; the page's
//! `ToolOutputDecoder` puts the whole output back before reading the event.
//! Delta offsets are UTF-16 code units, matching JavaScript's `String.slice`.

use std::collections::HashMap;

use serde_json::{Value, json};

const PROBE_CHARS: usize = 256;
const MAX_PROBES: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolOutputDelta {
    pub start: usize,
    pub end: usize,
    pub append: String,
}

fn common_utf16(previous: &str, start_byte: usize, next: &str) -> (usize, usize) {
    let mut utf16 = 0usize;
    let mut bytes = 0usize;
    for (left, right) in previous[start_byte..].chars().zip(next.chars()) {
        if left != right {
            break;
        }
        utf16 += left.len_utf16();
        bytes += left.len_utf8();
    }
    (utf16, bytes)
}

fn char_boundary_at_chars(text: &str, count: usize) -> usize {
    text.char_indices()
        .nth(count)
        .map(|(index, _)| index)
        .unwrap_or(text.len())
}

/// `next` out of `previous`, or `None` when saying so would save little.
pub fn tool_output_delta(previous: &str, next: &str) -> Option<ToolOutputDelta> {
    let probe_end = char_boundary_at_chars(next, PROBE_CHARS);
    let probe = &next[..probe_end];
    let next_utf16 = next.encode_utf16().count();
    let previous_utf16 = previous.encode_utf16().count();
    let (mut best_utf16, mut best_bytes) = common_utf16(previous, 0, next);
    let mut best_start = 0usize;
    let mut search_from = 0usize;
    for _ in 0..MAX_PROBES {
        if best_start + best_utf16 >= previous_utf16 {
            break;
        }
        let Some(found) = previous[search_from..].find(probe) else {
            break;
        };
        let at = search_from + found;
        let (length, bytes) = common_utf16(previous, at, next);
        if length > best_utf16 {
            best_start = at;
            best_utf16 = length;
            best_bytes = bytes;
        }
        let step = previous[at..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        search_from = at + step;
        if search_from >= previous.len() {
            break;
        }
    }
    if best_utf16 * 2 <= next_utf16 {
        return None;
    }
    let start_utf16 = previous[..best_start].encode_utf16().count();
    Some(ToolOutputDelta {
        start: start_utf16,
        end: start_utf16 + best_utf16,
        append: next[best_bytes..].to_string(),
    })
}

/// The text of a partial result that is one plain text block and no more.
fn output_text(partial: &Value) -> Option<&str> {
    let object = partial.as_object()?;
    let content = object.get("content")?.as_array()?;
    if content.len() != 1 {
        return None;
    }
    let block = content[0].as_object()?;
    if block.len() != 2 || block.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    block.get("text").and_then(Value::as_str)
}

/// The output each running tool has reached on one subscriber. The first
/// update for a tool is sent whole; later ones are told against the last.
#[derive(Default)]
pub struct ToolOutputEncoder {
    texts: HashMap<String, String>,
}

impl ToolOutputEncoder {
    /// Encode a JSON event payload for one subscriber; returns the original
    /// payload untouched when the event carries no change to send.
    pub fn encode_payload(&mut self, payload: &str) -> String {
        let is_update = payload.contains("\"type\":\"tool_execution_update\"");
        let settles = payload.contains("\"type\":\"tool_execution_end\"")
            || payload.contains("\"type\":\"agent_end\"");
        if !is_update && !settles && self.texts.is_empty() {
            return payload.to_string();
        }
        let Ok(mut event) = serde_json::from_str::<Value>(payload) else {
            return payload.to_string();
        };
        let kind = event
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        match kind.as_str() {
            "tool_execution_update" => {
                let tool_call_id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let text = event
                    .get("partialResult")
                    .and_then(output_text)
                    .map(str::to_owned);
                let Some(tool_call_id) = tool_call_id else {
                    return payload.to_string();
                };
                let Some(text) = text else {
                    self.texts.remove(&tool_call_id);
                    return payload.to_string();
                };
                let previous = self.texts.get(&tool_call_id).cloned();
                self.texts.insert(tool_call_id, text.clone());
                let Some(previous) = previous else {
                    return payload.to_string();
                };
                let Some(delta) = tool_output_delta(&previous, &text) else {
                    return payload.to_string();
                };
                if let Some(partial) = event
                    .get_mut("partialResult")
                    .and_then(Value::as_object_mut)
                {
                    partial.insert("content".into(), json!([]));
                }
                if let Some(object) = event.as_object_mut() {
                    object.insert(
                        "outputDelta".into(),
                        json!({
                            "start": delta.start,
                            "end": delta.end,
                            "append": delta.append,
                        }),
                    );
                }
                event.to_string()
            }
            "tool_execution_end" => {
                if let Some(id) = event.get("toolCallId").and_then(Value::as_str) {
                    self.texts.remove(id);
                }
                payload.to_string()
            }
            "agent_end" => {
                self.texts.clear();
                payload.to_string()
            }
            _ => payload.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(id: &str, text: &str) -> String {
        json!({
            "type": "tool_execution_update",
            "toolCallId": id,
            "toolName": "bash",
            "partialResult": {"content": [{"type": "text", "text": text}], "details": {}},
        })
        .to_string()
    }

    #[test]
    fn finds_changes_grown_or_shifted_from_the_front() {
        let previous: String = (0..100).map(|i| format!("line {i}\n")).collect();
        let next = format!("{previous}line 100\nline 101\n");
        let delta = tool_output_delta(&previous, &next).unwrap();
        assert_eq!(delta.start, 0);
        assert_eq!(delta.end, previous.encode_utf16().count());
        assert_eq!(delta.append, "line 100\nline 101\n");

        let shifted: String = (20..105).map(|i| format!("line {i}\n")).collect();
        let delta = tool_output_delta(&previous, &shifted).unwrap();
        let prev16: Vec<u16> = previous.encode_utf16().collect();
        let kept = String::from_utf16(&prev16[delta.start..delta.end]).unwrap();
        assert_eq!(format!("{kept}{}", delta.append), shifted);

        let before = "a\n".repeat(500);
        let mut after = before.clone();
        after.push_str("b\n");
        let delta = tool_output_delta(&before, &after).unwrap();
        assert!(delta.append.ends_with("b\n"));
    }

    #[test]
    fn leaves_resends_and_unrelated_output_whole() {
        let previous = "first line\nsecond line\n";
        assert!(tool_output_delta(previous, "completely different\n").is_none());
        assert!(tool_output_delta("", "first").is_none());
        assert!(tool_output_delta("something", "").is_none());
    }

    #[test]
    fn encoder_sends_the_first_update_whole_then_deltas_and_resets() {
        let mut encoder = ToolOutputEncoder::default();
        let first = update("call-1", &"x\n".repeat(1000));
        assert_eq!(encoder.encode_payload(&first), first);

        let before = "x\n".repeat(1000);
        let second = update("call-1", &format!("{before}new line\n"));
        let encoded: Value = serde_json::from_str(&encoder.encode_payload(&second)).unwrap();
        assert_eq!(encoded["partialResult"]["content"], json!([]));
        assert_eq!(encoded["outputDelta"]["append"], "new line\n");
        assert_eq!(encoded["outputDelta"]["start"], 0);
        assert_eq!(
            encoded["outputDelta"]["end"],
            before.encode_utf16().count() as u64
        );

        let end = json!({"type":"tool_execution_end","toolCallId":"call-1","toolName":"bash"})
            .to_string();
        assert_eq!(encoder.encode_payload(&end), end);
        let after_end = update("call-1", &format!("{before}new line\nnext\n"));
        assert_eq!(encoder.encode_payload(&after_end), after_end);
    }

    #[test]
    fn delta_offsets_are_utf16_code_units() {
        let previous = "😀".repeat(50) + &"a\n".repeat(20);
        let next = format!("{previous}😀 end\n");
        let delta = tool_output_delta(&previous, &next).unwrap();
        assert_eq!(delta.end, previous.encode_utf16().count());
        let units: Vec<u16> = previous.encode_utf16().collect();
        let kept = String::from_utf16(&units[delta.start..delta.end]).unwrap();
        assert_eq!(format!("{kept}{}", delta.append), next);
    }

    #[test]
    fn leaves_other_shapes_untouched() {
        let mut encoder = ToolOutputEncoder::default();
        let other = json!({
            "type": "tool_execution_update",
            "toolCallId": "call-2",
            "toolName": "codemode",
            "partialResult": {"content": [], "details": {"calls": []}},
        })
        .to_string();
        assert_eq!(encoder.encode_payload(&other), other);
    }
}

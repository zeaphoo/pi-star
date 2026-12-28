//! One-shot session title generation, ported from pi-web's `lib/session-title.ts`.

use anyhow::{Result, anyhow};
use futures_util::StreamExt;
use serde_json::{Value, json};

use crate::agent::provider::{self, ProviderBlock, ProviderDelta, ProviderMessage};
use crate::models::ModelDef;

const TITLE_SYSTEM_PROMPT: &str =
    "You name chat sessions from a transcript. Reply with the title only.";
const TITLE_PROMPT: &str =
    "Create a concise title for this session based on the conversation above.

Requirements:
- Match the primary language used by the user.
- Describe the user's concrete goal or the outcome, not the act of chatting.
- Use 4-12 words for space-separated languages, or 8-24 characters for CJK text when practical.
- Do not call any tools.
- Return only the title as plain text, with no quotes, label, markdown, or explanation.";
const MAX_TITLE_LENGTH: usize = 80;
const TRANSCRIPT_CHARS: usize = 6000;

pub struct GeneratedTitle {
    pub title: String,
    pub usage: Option<Value>,
}

fn clip(text: &str, max: usize) -> String {
    let mut characters = text.chars();
    let clipped: String = characters.by_ref().take(max).collect();
    if characters.next().is_some() {
        format!("{clipped}…")
    } else {
        clipped
    }
}

fn text_of(message: &Value) -> String {
    let content = message.get("content").unwrap_or(message);
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    let Some(blocks) = content.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    let mut images = 0;
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    parts.push(text.to_string());
                }
            }
            Some("image") => images += 1,
            _ => {}
        }
    }
    let mut text = parts.join("\n").trim().to_string();
    if images > 0 {
        let marker = if images == 1 {
            "[image]".to_string()
        } else {
            format!("[image] ×{images}")
        };
        text = if text.is_empty() {
            marker
        } else {
            format!("{text}\n{marker}")
        };
    }
    text
}

/// Flatten a session into the transcript the title model reads.
///
/// What an extension sent (`custom_message` or a `custom` message) is not the
/// user's words: loaded context, notices and subagent reports would use up the
/// budget and set the title's language. A visible one still names a session that
/// has nothing from the user, such as one an extension command started; a hidden
/// one never does.
pub fn build_transcript(entries: &[Value]) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut last_assistant = None;
    for entry in entries {
        let role = entry.pointer("/message/role").and_then(Value::as_str);
        if role == Some("assistant")
            && !text_of(entry.get("message").unwrap_or(entry))
                .trim()
                .is_empty()
        {
            last_assistant = Some(entry.get("message").unwrap_or(entry).clone());
        }
    }
    let has_user_words = entries.iter().any(|entry| {
        let kind = entry.get("type").and_then(Value::as_str);
        entry.pointer("/message/role").and_then(Value::as_str) == Some("user")
            || matches!(kind, Some("compaction" | "branch_summary"))
    });
    for entry in entries {
        if let Some(summary) = entry.get("summary").and_then(Value::as_str) {
            if !summary.trim().is_empty() {
                lines.push(format!("[Earlier summary] {}", clip(summary.trim(), 600)));
                continue;
            }
        }
        let kind = entry.get("type").and_then(Value::as_str);
        if kind == Some("custom_message") {
            let hidden = entry.get("display").and_then(Value::as_bool) == Some(false);
            if has_user_words || hidden {
                continue;
            }
            let text = text_of(entry).trim().to_string();
            if !text.is_empty() {
                lines.push(format!("[Extension message] {}", clip(&text, 800)));
            }
            continue;
        }
        let Some(message) = entry.get("message") else {
            continue;
        };
        let role = message.get("role").and_then(Value::as_str).unwrap_or("");
        match role {
            "user" => {
                let text = text_of(message).trim().to_string();
                if !text.is_empty() {
                    lines.push(format!("User: {}", clip(&text, 800)));
                }
            }
            "assistant" => {
                let text = text_of(message).trim().to_string();
                if !text.is_empty() {
                    let is_last = last_assistant.as_ref().is_some_and(|last| last == message);
                    lines.push(format!(
                        "Assistant: {}",
                        clip(&text, if is_last { 600 } else { 300 })
                    ));
                }
            }
            "custom" => {
                let hidden = entry.get("display").and_then(Value::as_bool) == Some(false)
                    || message.get("display").and_then(Value::as_bool) == Some(false);
                if has_user_words || hidden {
                    continue;
                }
                let text = text_of(message).trim().to_string();
                if !text.is_empty() {
                    lines.push(format!("[Extension message] {}", clip(&text, 800)));
                }
            }
            "bashExecution" => {
                if let Some(command) = message.get("command").and_then(Value::as_str) {
                    if !command.trim().is_empty() {
                        lines.push(format!(
                            "User: {}",
                            clip(&format!("Ran `{}`", command.trim()), 800)
                        ));
                    }
                }
            }
            _ => {}
        }
    }
    let joined = lines.join("\n\n");
    if joined.chars().count() <= TRANSCRIPT_CHARS || lines.len() < 2 {
        return joined;
    }
    let head_budget = TRANSCRIPT_CHARS * 2 / 5;
    let mut head = Vec::new();
    let mut used = 8;
    let mut next = 0;
    for line in &lines {
        let size = used + line.chars().count() + 2;
        if !head.is_empty() && size > head_budget {
            break;
        }
        head.push(line.clone());
        used = size;
        next += 1;
    }
    let mut tail = Vec::new();
    for line in lines[next..].iter().rev() {
        let size = used + line.chars().count() + 2;
        if size > TRANSCRIPT_CHARS {
            break;
        }
        tail.insert(0, line.clone());
        used = size;
    }
    [head, vec!["[…]".to_string()], tail].concat().join("\n\n")
}

fn strip_wrapping_quotes(value: &str) -> String {
    for (start, end) in [
        ('"', '"'),
        ('\'', '\''),
        ('`', '`'),
        ('\u{201c}', '\u{201d}'),
        ('\u{300c}', '\u{300d}'),
        ('\u{300e}', '\u{300f}'),
    ] {
        if value.starts_with(start) && value.ends_with(end) && value.chars().count() > 2 {
            return value[start.len_utf8()..value.len() - end.len_utf8()]
                .trim()
                .to_string();
        }
    }
    value.to_string()
}

/// A fenced answer's body. The word after an opening fence on its own line is
/// the info string (```` ```markdown ````, ```` ```plaintext ````), never the
/// title; a one-line fence has none, so its words are the title.
fn fence_body(value: &str) -> Option<&str> {
    let inner = value.strip_prefix("```")?.strip_suffix("```")?;
    if let Some((_, body)) = inner.split_once('\n') {
        return Some(body);
    }
    // A one-line fence can still lead with an info string: ```` ```json {…}``` ````.
    let trimmed = inner.trim_start();
    for info in ["json", "text"] {
        let Some(head) = trimmed.get(..info.len()) else {
            continue;
        };
        if !head.eq_ignore_ascii_case(info) {
            continue;
        }
        let rest = &trimmed[info.len()..];
        if rest.is_empty() || rest.starts_with(char::is_whitespace) {
            return Some(rest.trim_start());
        }
    }
    Some(inner)
}

pub fn parse_title(raw: &str) -> Result<String> {
    let mut value = raw.trim().to_string();
    if let Some(fenced) = fence_body(&value) {
        value = fenced.trim().to_string();
    }
    if value.starts_with('{') {
        if let Ok(parsed) = serde_json::from_str::<Value>(&value) {
            if let Some(title) = parsed.get("title").and_then(Value::as_str) {
                value = title.trim().to_string();
            }
        }
    }
    value = value.lines().next().unwrap_or("").to_string();
    let lower = value.to_ascii_lowercase();
    for prefix in ["session title", "title", "标题"] {
        if lower.starts_with(prefix) {
            let rest = &value[prefix.len()..];
            value = rest
                .trim_start_matches(|ch: char| {
                    ch == ':' || ch == '：' || ch == '-' || ch.is_whitespace()
                })
                .to_string();
            break;
        }
    }
    value = strip_wrapping_quotes(&value)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    value = value.trim_end_matches(['.', '!', '。']).trim().to_string();
    if !value.chars().any(char::is_alphanumeric) {
        return Err(anyhow!("The model did not return a usable session title"));
    }
    Ok(value
        .chars()
        .take(MAX_TITLE_LENGTH)
        .collect::<String>()
        .trim()
        .to_string())
}

pub async fn generate_title(
    client: reqwest::Client,
    model: ModelDef,
    entries: &[Value],
) -> Result<GeneratedTitle> {
    let transcript = build_transcript(entries);
    if transcript.trim().is_empty() {
        return Err(anyhow!("The session has no usable text to name"));
    }
    let message = ProviderMessage {
        role: "user".to_string(),
        content: vec![ProviderBlock::Text(format!(
            "{transcript}\n\n{TITLE_PROMPT}"
        ))],
        tool_call_id: None,
    };
    let mut stream = provider::stream_chat(
        client,
        model,
        TITLE_SYSTEM_PROMPT.to_string(),
        vec![message],
        Vec::new(),
        256,
    );
    let mut text = String::new();
    let mut usage = None;
    while let Some(delta) = stream.next().await {
        match delta {
            ProviderDelta::TextDelta { text: delta, .. } => text.push_str(&delta),
            ProviderDelta::TextEnd { text: end, .. } => {
                if text.is_empty() {
                    text = end;
                }
            }
            ProviderDelta::Usage {
                input,
                output,
                cache_read,
                cache_write,
                ..
            } => {
                usage = Some(json!({
                    "input": input,
                    "output": output,
                    "cacheRead": cache_read,
                    "cacheWrite": cache_write,
                    "total": input + output,
                }));
            }
            ProviderDelta::Error { message } => return Err(anyhow!(message)),
            ProviderDelta::Done => break,
            _ => {}
        }
    }
    if text.trim().is_empty() {
        return Err(anyhow!("The model did not return a session title"));
    }
    Ok(GeneratedTitle {
        title: parse_title(&text)?,
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transcript_clips_long_sessions_and_keeps_both_ends() {
        let mut entries = Vec::new();
        for index in 0..40 {
            entries.push(json!({
                "type": "message",
                "message": {"role": if index % 2 == 0 {"user"} else {"assistant"}, "content": format!("line {index} {}", "x".repeat(400))}
            }));
        }
        let transcript = build_transcript(&entries);
        assert!(transcript.chars().count() <= TRANSCRIPT_CHARS + 20);
        assert!(transcript.contains("line 0 "));
        assert!(transcript.contains("line 39 "));
        assert!(transcript.contains("[…]"));
    }

    #[test]
    fn extension_messages_do_not_shape_a_session_with_user_words() {
        let entries = vec![
            json!({"type":"message","message":{"role":"user","content":"Fix the login bug"}}),
            json!({"type":"custom_message","customType":"hook","content":"Loaded project rules and checks","display":true}),
            json!({"type":"message","message":{"role":"custom","content":"Hidden extension note","display":false}}),
            json!({"type":"message","message":{"role":"assistant","content":"I fixed it"}}),
        ];
        let transcript = build_transcript(&entries);
        assert!(
            transcript.contains("User: Fix the login bug"),
            "{transcript}"
        );
        assert!(transcript.contains("Assistant: I fixed it"), "{transcript}");
        assert!(!transcript.contains("Loaded project rules"), "{transcript}");
        assert!(
            !transcript.contains("Hidden extension note"),
            "{transcript}"
        );
        assert!(!transcript.contains("[Extension message]"), "{transcript}");
    }

    #[test]
    fn a_visible_extension_message_names_a_session_without_user_words_but_a_hidden_one_does_not() {
        let visible = vec![
            json!({"type":"custom_message","customType":"command","content":"Review this pull request","display":true}),
            json!({"type":"message","message":{"role":"assistant","content":"On it"}}),
        ];
        let transcript = build_transcript(&visible);
        assert!(
            transcript.contains("[Extension message] Review this pull request"),
            "{transcript}"
        );
        assert!(!transcript.contains("User:"), "{transcript}");

        let hidden = vec![
            json!({"type":"custom_message","customType":"hook","content":"Internal check output","display":false}),
            json!({"type":"message","message":{"role":"custom","content":"Another hidden note","display":false}}),
        ];
        assert!(build_transcript(&hidden).trim().is_empty());
    }

    #[test]
    fn parses_plain_json_fenced_and_quoted_titles() {
        assert_eq!(parse_title("Fix login bug").unwrap(), "Fix login bug");
        assert_eq!(
            parse_title("Title: \"Fix login bug.\"").unwrap(),
            "Fix login bug"
        );
        assert_eq!(
            parse_title("```json\n{\"title\":\"修复登录\"}\n```").unwrap(),
            "修复登录"
        );
        assert_eq!(parse_title("「修复登录」").unwrap(), "修复登录");
        assert!(parse_title("   ").is_err());
    }

    #[test]
    fn reads_a_fenced_title_from_its_body_whatever_the_info_string() {
        for info in ["markdown", "md", "plaintext", "txt", "Markdown"] {
            assert_eq!(
                parse_title(&format!("```{info}\nFix the SSE reconnect race\n```")).unwrap(),
                "Fix the SSE reconnect race",
                "{info}"
            );
        }
        assert_eq!(
            parse_title("```\nFix the SSE reconnect race\n```").unwrap(),
            "Fix the SSE reconnect race"
        );
        assert_eq!(
            parse_title("```text\r\nFix the SSE reconnect race\r\n```").unwrap(),
            "Fix the SSE reconnect race"
        );
        // A fence on one line carries no info string: its words are the title.
        assert_eq!(
            parse_title("```Fix the SSE reconnect race```").unwrap(),
            "Fix the SSE reconnect race"
        );
        assert_eq!(
            parse_title("```json {\"title\":\"Fix the SSE reconnect race\"}```").unwrap(),
            "Fix the SSE reconnect race"
        );
    }
}

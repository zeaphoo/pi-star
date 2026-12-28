//! Browser-side copies of pi's tool results omit what the same result already
//! says, so a cut output is not sent twice. Session files, the model, exports
//! and raw tool results keep pi's own objects.

use serde_json::Value;

/// pi's tools whose `details.truncation` repeats the kept text as `content`.
const TRUNCATING_TOOLS: &[&str] = &["bash", "powershell", "read", "grep", "find", "ls"];

fn first_text(content: Option<&Value>) -> Option<&str> {
    content?
        .as_array()?
        .iter()
        .find(|item| item.get("type").and_then(Value::as_str) == Some("text"))
        .and_then(|item| item.get("text"))
        .and_then(Value::as_str)
}

/// A built-in tool's `details` without what the same result already says:
///
/// - Cut output is in the result twice, as its text (plus a notice) and as
///   `truncation.content`, up to 50 KB each. The counts beside it stay.
/// - An `edit` carries its change as a unified `patch` and as the `diff` pi's
///   TUI draws; a card draws the patch, and the diff only where there is none.
pub fn without_repeated_details(
    tool_name: Option<&str>,
    content: Option<&Value>,
    details: Option<Value>,
) -> Option<Value> {
    let Some(tool_name) = tool_name else {
        return details;
    };
    let Some(Value::Object(details)) = details else {
        return details;
    };
    if tool_name == "edit" {
        if details
            .get("patch")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
            || !details.contains_key("diff")
        {
            return Some(Value::Object(details));
        }
        let mut details = details;
        details.remove("diff");
        return Some(Value::Object(details));
    }
    if !TRUNCATING_TOOLS.contains(&tool_name) {
        return Some(Value::Object(details));
    }
    let Some(Value::Object(truncation)) = details.get("truncation") else {
        return Some(Value::Object(details));
    };
    let Some(kept) = truncation.get("content").and_then(Value::as_str) else {
        return Some(Value::Object(details));
    };
    if kept.is_empty() || !first_text(content).is_some_and(|text| text.starts_with(kept)) {
        return Some(Value::Object(details));
    }
    let mut details = details;
    if let Some(Value::Object(truncation)) = details.get_mut("truncation") {
        truncation.remove("content");
    }
    Some(Value::Object(details))
}

/// Apply the repeated-details rule to a message's `details` in place when it
/// is a `toolResult`. Other messages are left alone.
pub fn strip_repeated_tool_details(message: &mut Value) {
    let Some(object) = message.as_object_mut() else {
        return;
    };
    if object.get("role").and_then(Value::as_str) != Some("toolResult") {
        return;
    }
    let Some(tool_name) = object
        .get("toolName")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return;
    };
    let content = object.get("content").cloned();
    let Some(details) = object.get("details").cloned() else {
        return;
    };
    if let Some(next) = without_repeated_details(Some(&tool_name), content.as_ref(), Some(details))
    {
        object.insert("details".into(), next);
    }
}

/// Apply the rule to a `tool_execution_update`'s `partialResult.details`.
pub fn strip_repeated_partial_details(tool_name: &str, partial_result: &mut Value) {
    let Some(object) = partial_result.as_object_mut() else {
        return;
    };
    let content = object.get("content").cloned();
    let Some(details) = object.get("details").cloned() else {
        return;
    };
    if let Some(next) = without_repeated_details(Some(tool_name), content.as_ref(), Some(details)) {
        object.insert("details".into(), next);
    }
}

/// Apply the rule to a `tool_execution_end` result's `details`.
pub fn strip_repeated_result_details(tool_name: &str, result: &mut Value) {
    let Some(object) = result.as_object_mut() else {
        return;
    };
    let content = object.get("content").cloned();
    let Some(details) = object.get("details").cloned() else {
        return;
    };
    if let Some(next) = without_repeated_details(Some(tool_name), content.as_ref(), Some(details)) {
        object.insert("details".into(), next);
    }
}

/// For tests and callers that build a detached message.
#[allow(dead_code)]
pub fn without_repeated_tool_details(mut message: Value) -> Value {
    strip_repeated_tool_details(&mut message);
    message
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn drops_the_truncation_copy_only_when_the_text_carries_it() {
        let content = json!([{"type":"text","text":"aaaa\n[truncated]"}]);
        let details =
            json!({"truncation": {"content": "aaaa", "truncated": true, "totalBytes": 12}});
        let cleaned =
            without_repeated_details(Some("bash"), Some(&content), Some(details)).unwrap();
        assert_eq!(
            cleaned,
            json!({"truncation": {"truncated": true, "totalBytes": 12}})
        );

        let replaced = json!([{"type":"text","text":"something else"}]);
        let details = json!({"truncation": {"content": "aaaa", "truncated": true}});
        assert_eq!(
            without_repeated_details(Some("bash"), Some(&replaced), Some(details.clone())),
            Some(details)
        );
        let other_tool = without_repeated_details(
            Some("custom"),
            Some(&content),
            Some(json!({
                "truncation": {"content": "aaaa"}
            })),
        )
        .unwrap();
        assert_eq!(other_tool["truncation"]["content"], "aaaa");
    }

    #[test]
    fn drops_an_edits_diff_when_the_card_draws_its_patch() {
        let details = json!({"diff": "--- a\n+++ b", "patch": "*** Begin Patch\n*** End Patch"});
        let cleaned = without_repeated_details(Some("edit"), None, Some(details)).unwrap();
        assert_eq!(cleaned, json!({"patch": "*** Begin Patch\n*** End Patch"}));
        let no_patch = json!({"diff": "--- a"});
        assert_eq!(
            without_repeated_details(Some("edit"), None, Some(no_patch.clone())),
            Some(no_patch)
        );
    }

    #[test]
    fn strips_a_tool_result_message_and_leaves_other_messages_alone() {
        let mut message = json!({
            "role": "toolResult",
            "toolName": "bash",
            "content": [{"type":"text","text":"hello"}],
            "details": {"truncation": {"content": "hello", "truncated": true}},
        });
        strip_repeated_tool_details(&mut message);
        assert!(message.pointer("/details/truncation/content").is_none());
        assert_eq!(
            message.pointer("/details/truncation/truncated"),
            Some(&Value::Bool(true))
        );

        let mut user = json!({"role": "user", "content": "hi"});
        let original = user.clone();
        strip_repeated_tool_details(&mut user);
        assert_eq!(user, original);
    }
}

//! Concrete providers. Mirrors `packages/ai/src/api/*` + the in-tree faux
//! provider (`packages/agent/src/faux.ts`, hoisted here so every crate's tests
//! can reuse it without depending on `pi-agent`).
//!
//! Faux is always available. HTTP providers are enabled by the `providers`
//! feature.

pub mod faux;

#[cfg(feature = "providers")]
pub mod anthropic;

#[cfg(feature = "providers")]
pub mod openai_completions;

#[cfg(feature = "providers")]
pub mod openai_responses;

#[cfg(feature = "providers")]
mod request;

/// Whether a model's requests go to OpenCode (Zen/Go), which requires the
/// per-conversation `x-opencode-session` routing header.
#[cfg(feature = "providers")]
pub(crate) fn is_opencode_target(model: &crate::model::Model) -> bool {
    let provider = model.provider.trim().to_ascii_lowercase();
    if provider == "opencode" || provider == "opencode-go" {
        return true;
    }
    reqwest::Url::parse(&model.base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| host == "opencode.ai" || host.ends_with(".opencode.ai"))
}

/// Identity/routing headers OpenCode expects. Mirrors upstream pi's
/// `withOpenCodeSessionHeader` + identity attribution headers.
#[cfg(feature = "providers")]
pub(crate) fn opencode_identity_headers(
    model: &crate::model::Model,
    opts: &crate::provider::SimpleStreamOptions,
) -> Vec<(&'static str, String)> {
    if !is_opencode_target(model) {
        return Vec::new();
    }
    let mut headers = Vec::new();
    if let Some(session_id) = opts.session_id.as_deref().filter(|id| !id.is_empty()) {
        headers.push(("x-opencode-session", session_id.to_string()));
    }
    headers.push(("x-opencode-client", "pi".to_string()));
    headers
}

/// Whether a model's requests go to CommandCode, which rejects requests that
/// omit a per-conversation `CommandCode-Session-Id` header.
#[cfg(feature = "providers")]
pub(crate) fn is_commandcode_target(model: &crate::model::Model) -> bool {
    let provider = model.provider.trim().to_ascii_lowercase();
    if provider == "commandcode" || provider == "command-code" {
        return true;
    }
    reqwest::Url::parse(&model.base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| host == "commandcode.ai" || host.ends_with(".commandcode.ai"))
}

/// CommandCode routing header. One-shot requests without a conversation id get
/// a fresh UUID so they still satisfy the gateway's required header.
#[cfg(feature = "providers")]
pub(crate) fn commandcode_identity_headers(
    model: &crate::model::Model,
    opts: &crate::provider::SimpleStreamOptions,
) -> Vec<(&'static str, String)> {
    if !is_commandcode_target(model) {
        return Vec::new();
    }
    let session_id = opts
        .session_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    vec![("CommandCode-Session-Id", session_id)]
}

#[cfg(feature = "providers")]
pub(crate) fn insert_header_if_absent(
    headers: &mut std::collections::BTreeMap<String, String>,
    name: &str,
    value: String,
) {
    if !headers.keys().any(|key| key.eq_ignore_ascii_case(name)) {
        headers.insert(name.to_string(), value);
    }
}

// ---------------------------------------------------------------------------
// Streaming delta batching (shared policy)
// ---------------------------------------------------------------------------

/// Bytes accumulated before a batched text/thinking delta is emitted.
///
/// Every `AssistantMessageEvent` carries a full `partial: Arc<AssistantMessage>`
/// snapshot, so emitting one event per wire delta made a long stream quadratic
/// in the message length: measured, 8000 one-byte deltas cost ~105ms and the
/// scaling was superlinear. Batching keeps per-event work proportional to the
/// *batch* rather than to the whole message so far.
///
/// Channel boundaries always flush (`TextEnd`, `ThinkingEnd`, `ToolCallEnd`,
/// `Done`/`Error`, and a switch between text and thinking), so this changes only
/// how smoothly text appears — never the final message, and never the
/// concatenation of the deltas a consumer sees.
#[cfg(feature = "providers")]
pub(crate) const DELTA_FLUSH_BYTES: usize = 64;

/// Longest a delta may sit unemitted.
///
/// A pure byte threshold would hide output for `DELTA_FLUSH_BYTES / rate` on a
/// slow stream (a model emitting one character per 100ms would show nothing for
/// six seconds). This bounds that: a slow stream flushes on the timer, a fast
/// one on the byte count. 40ms is under three render frames, so it is
/// imperceptible.
#[cfg(feature = "providers")]
pub(crate) const DELTA_FLUSH_INTERVAL: std::time::Duration = std::time::Duration::from_millis(40);

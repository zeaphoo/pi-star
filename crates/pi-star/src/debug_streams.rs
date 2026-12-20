//! Client labels and clock helpers shared by the stream bus diagnostics.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::HeaderMap;

/// Longer than any IPv6 text with a zone; a longer entry is not an address.
const MAX_ADDRESS_LENGTH: usize = 64;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// Who opened a stream: the request's reported address and a short
/// browser/system label. A label, never an identity.
pub fn describe_stream_client(headers: &HeaderMap) -> (Option<String>, Option<String>) {
    (
        stream_address(
            headers
                .get("x-forwarded-for")
                .and_then(|value| value.to_str().ok()),
        ),
        stream_client_label(
            headers
                .get("user-agent")
                .and_then(|value| value.to_str().ok()),
        ),
    )
}

/// The first `x-forwarded-for` entry, IPv4-mapped IPv6 shortened
/// (`::ffff:10.0.0.2` becomes `10.0.0.2`).
pub fn stream_address(forwarded_for: Option<&str>) -> Option<String> {
    let first = forwarded_for?.split(',').next()?.trim();
    if first.is_empty()
        || first.len() > MAX_ADDRESS_LENGTH
        || !first
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ".:%[]_-".contains(ch))
    {
        return None;
    }
    if let Some(mapped) = first
        .strip_prefix("::ffff:")
        .or_else(|| first.strip_prefix("::FFFF:"))
    {
        if is_ipv4(mapped) {
            return Some(mapped.to_string());
        }
    }
    Some(first.to_string())
}

fn is_ipv4(value: &str) -> bool {
    let mut parts = 0;
    for part in value.split('.') {
        if part.is_empty() || part.len() > 3 || !part.chars().all(|ch| ch.is_ascii_digit()) {
            return false;
        }
        parts += 1;
    }
    parts == 4
}

/// "Chrome · macOS", "Safari · iOS"; null when the user agent names neither.
pub fn stream_client_label(user_agent: Option<&str>) -> Option<String> {
    let user_agent = user_agent?;
    if user_agent.is_empty() {
        return None;
    }
    // Order matters: Edge and Opera also say Chrome, Chrome also says Safari,
    // iOS browsers say Safari.
    let browser = if contains_any(user_agent, &["Edg/", "EdgA/", "EdgiOS/", "Edge/"]) {
        Some("Edge")
    } else if contains_any(user_agent, &["OPR/", "Opera"]) {
        Some("Opera")
    } else if contains_any(user_agent, &["Firefox/", "FxiOS/"]) {
        Some("Firefox")
    } else if contains_any(user_agent, &["Chrome/", "CriOS/"]) {
        Some("Chrome")
    } else if user_agent.contains("Version/") && user_agent.contains("Safari/") {
        Some("Safari")
    } else {
        None
    };
    // iPhones and iPads before the system says Mac (an iPad asking for desktop
    // sites says Macintosh).
    let system = if contains_any(user_agent, &["iPhone", "iPad", "iPod"]) {
        Some("iOS")
    } else if user_agent.contains("Android") {
        Some("Android")
    } else if user_agent.contains("CrOS") {
        Some("ChromeOS")
    } else if user_agent.contains("Windows") {
        Some("Windows")
    } else if contains_any(user_agent, &["Macintosh", "Mac OS X"]) {
        Some("macOS")
    } else if user_agent.contains("Linux") {
        Some("Linux")
    } else {
        None
    };
    let parts: Vec<&str> = [browser, system].into_iter().flatten().collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_shortened_and_validated() {
        assert_eq!(
            stream_address(Some("::ffff:10.0.0.2")).as_deref(),
            Some("10.0.0.2")
        );
        assert_eq!(
            stream_address(Some(" 203.0.113.9, 10.0.0.1")).as_deref(),
            Some("203.0.113.9")
        );
        assert_eq!(
            stream_address(Some("fe80::1%eth0")).as_deref(),
            Some("fe80::1%eth0")
        );
        assert_eq!(stream_address(Some("<script>")), None);
        assert_eq!(
            stream_address(Some(&"1".repeat(MAX_ADDRESS_LENGTH + 1))),
            None
        );
        assert_eq!(stream_address(None), None);
    }

    #[test]
    fn client_labels_read_browser_and_system() {
        assert_eq!(
            stream_client_label(Some("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")).as_deref(),
            Some("Chrome · macOS")
        );
        assert_eq!(
            stream_client_label(Some("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).as_deref(),
            Some("Safari · iOS")
        );
        assert_eq!(
            stream_client_label(Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0")).as_deref(),
            Some("Edge · Windows")
        );
        assert_eq!(stream_client_label(Some("curl/8.0")), None);
        assert_eq!(stream_client_label(None), None);
    }
}

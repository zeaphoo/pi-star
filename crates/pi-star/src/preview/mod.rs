//! Preview targets and the proxy that frames them.
//!
//! A dev server announces a URL; the window should show the page without
//! leaving the window. Most servers can be framed directly — the iframe points
//! at the target's own origin and keeps its cookies, storage and HMR socket.
//! Some cannot: `X-Frame-Options`, a `frame-ancestors` policy, or a browser that
//! will not send a third-party dev cookie into an iframe.
//!
//! For those, this module starts **one loopback listener per target**, so the
//! frame still lives at an origin root (`http://127.0.0.1:<port>/`). That is the
//! whole reason the proxy is not a `/p/<id>/` path on the main port: a dev
//! server writes root-relative URLs (`/src/main.tsx`, `/@vite/client`), and a
//! path prefix would send every one of them to the wrong place. A per-target
//! origin also gives each target its own localStorage and its own HMR socket.
//!
//! The proxy never shares the app's origin: a proxied page is the project's own
//! code, and same-origin would let it call pi-star's API with the user's cookie.
//! It strips pi-star's session cookie before forwarding, so the page cannot act
//! as the window that frames it.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Result, anyhow, bail};
use axum::http::{HeaderMap, HeaderValue};
use parking_lot::Mutex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

pub mod proxy;
pub mod ports;

/// The injected console bridge: served at this path on the proxy origin.
pub const AGENT_PATH: &str = "/__pi_star_preview.js";

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// Enough of an HTML page to read `<title>`; never the whole document.
const PROBE_BYTES: usize = 64 * 1024;
const MAX_TARGETS: usize = 32;

/// Whether the target lets another origin frame it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Framing {
    Ok,
    Denied,
    Unknown,
}

/// Whether the most recent probe reached the target at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reach {
    Ready,
    Unreachable,
}

#[derive(Debug, Clone, Serialize)]
pub struct Probe {
    pub reach: Reach,
    pub framing: Framing,
    pub status: Option<u16>,
    pub title: Option<String>,
    #[serde(rename = "probedAt")]
    pub probed_at_ms: i64,
}

impl Probe {
    fn unreachable() -> Self {
        Self {
            reach: Reach::Unreachable,
            framing: Framing::Unknown,
            status: None,
            title: None,
            probed_at_ms: now_ms(),
        }
    }
}

/// One target: an origin, and the proxy listener that stands in for it.
pub struct Target {
    pub id: String,
    pub project: String,
    /// `http://localhost:5173` — no trailing slash, no path.
    pub origin: String,
    pub proxy_port: u16,
    probe: Mutex<Probe>,
    shutdown: CancellationToken,
}

impl Target {
    pub fn probe(&self) -> Probe {
        self.probe.lock().clone()
    }

    fn set_probe(&self, probe: Probe) {
        *self.probe.lock() = probe;
    }

    /// What the UI gets. `proxy_host` is the hostname the browser reached
    /// pi-star on, so a LAN session frames the LAN address rather than loopback.
    pub fn view(&self, proxy_host: &str) -> TargetView {
        // `Host` may carry the app's port; the proxy has its own. Keep an IPv6
        // literal in brackets (`[::1]`) intact.
        let host = match proxy_host.rsplit_once(':') {
            Some((name, port))
                if !name.is_empty()
                    && !name.ends_with(':')
                    && port.chars().all(|c| c.is_ascii_digit()) =>
            {
                name.to_string()
            }
            _ => proxy_host.to_string(),
        };
        TargetView {
            id: self.id.clone(),
            project: self.project.clone(),
            origin: self.origin.clone(),
            proxy_origin: format!("http://{host}:{}", self.proxy_port),
            probe: self.probe(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetView {
    pub id: String,
    pub project: String,
    pub origin: String,
    pub proxy_origin: String,
    pub probe: Probe,
}

/// Every target this process serves. A target is in-memory only: a listener
/// port dies with the process, and a preview of a server that is gone is not
/// worth remembering.
pub struct PreviewRegistry {
    targets: Mutex<HashMap<String, Arc<Target>>>,
    bind_host: String,
    password: Option<String>,
    auth_token: String,
    client: reqwest::Client,
    shutdown: CancellationToken,
}

impl PreviewRegistry {
    pub fn new(bind_host: &str, password: Option<String>, auth_token: String) -> Self {
        // Loopback targets only: a system HTTP proxy has no business between
        // two processes on this machine, and a redirect would take the frame
        // away from the target the user chose.
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default();
        Self {
            targets: Mutex::new(HashMap::new()),
            bind_host: bind_host.to_string(),
            password,
            auth_token,
            client,
            shutdown: CancellationToken::new(),
        }
    }

    pub fn get(&self, id: &str) -> Option<Arc<Target>> {
        self.targets.lock().get(id).cloned()
    }

    pub fn remove(&self, id: &str) -> bool {
        let target = self.targets.lock().remove(id);
        if let Some(target) = target {
            target.shutdown.cancel();
            true
        } else {
            false
        }
    }

    /// Register `url` for `project` (idempotent by origin), probe it, and make
    /// sure its listener is running. A target that is not up yet is still
    /// registered: the dev server may still be compiling.
    pub async fn register(
        self: &Arc<Self>,
        project: &str,
        url: &str,
        server_port: u16,
    ) -> Result<Arc<Target>> {
        let origin = normalize_origin(url, server_port)?;
        let id = target_id(project, &origin);
        if let Some(existing) = self.get(&id) {
            let probe = self.probe(url).await;
            existing.set_probe(probe);
            return Ok(existing);
        }
        if self.targets.lock().len() >= MAX_TARGETS {
            bail!("Too many preview targets; close one first");
        }
        let listener = TcpListener::bind((self.bind_host.as_str(), 0))
            .await
            .map_err(|error| anyhow!("Could not start the preview proxy: {error}"))?;
        let proxy_port = listener.local_addr()?.port();
        let target = Arc::new(Target {
            id: id.clone(),
            project: project.to_string(),
            origin: origin.clone(),
            proxy_port,
            probe: Mutex::new(Probe::unreachable()),
            shutdown: CancellationToken::new(),
        });
        target.set_probe(self.probe(url).await);
        self.targets.lock().insert(id, target.clone());

        let context = Arc::new(proxy::Context {
            target: target.clone(),
            client: self.client.clone(),
            password: self.password.clone(),
            auth_token: self.auth_token.clone(),
        });
        let app = proxy::router(context);
        let target_shutdown = target.shutdown.clone();
        let registry_shutdown = self.shutdown.clone();
        tokio::spawn(async move {
            let shutdown = async move {
                tokio::select! {
                    _ = target_shutdown.cancelled() => {}
                    _ = registry_shutdown.cancelled() => {}
                }
            };
            if let Err(error) = axum::serve(listener, app)
                .with_graceful_shutdown(shutdown)
                .await
            {
                tracing::warn!(%error, origin = %origin, "preview proxy stopped");
            }
        });
        Ok(target)
    }

    /// Ask the target for its status, title and framing policy.
    async fn probe(&self, url: &str) -> Probe {
        self.probe_with_timeout(url, PROBE_TIMEOUT).await
    }

    /// Same probe with a caller-chosen timeout; port discovery uses a shorter
    /// budget so one slow non-HTTP socket cannot hold the whole scan.
    pub(crate) async fn probe_with_timeout(&self, url: &str, timeout: Duration) -> Probe {
        let response = match self.client.get(url).timeout(timeout).send().await {
            Ok(response) => response,
            Err(_) => return Probe::unreachable(),
        };
        let status = response.status().as_u16();
        let framing = framing_of(response.headers());
        let title = if response
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.to_ascii_lowercase().contains("text/html"))
        {
            read_title(response).await
        } else {
            None
        };
        Probe {
            reach: Reach::Ready,
            framing,
            status: Some(status),
            title,
            probed_at_ms: now_ms(),
        }
    }

    pub fn shutdown(&self) {
        self.shutdown.cancel();
    }
}

async fn read_title(response: reqwest::Response) -> Option<String> {
    use futures_util::StreamExt;
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else { break };
        body.extend_from_slice(&chunk);
        if body.len() >= PROBE_BYTES {
            break;
        }
    }
    title_in(&String::from_utf8_lossy(&body))
}

/// The document's `<title>`, whitespace collapsed, bounded.
pub fn title_in(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")? + "<title".len();
    let rest = &html[start..];
    let open_end = rest.find('>')? + 1;
    let body = &rest[open_end..];
    let end = body.to_ascii_lowercase().find("</title")?;
    let title = body[..end].split_whitespace().collect::<Vec<_>>().join(" ");
    (!title.is_empty()).then(|| title.chars().take(200).collect())
}

/// Any `X-Frame-Options`, or a `frame-ancestors` that is not `*`, means the
/// page may not be framed from pi-star's origin.
pub fn framing_of(headers: &HeaderMap) -> Framing {
    if headers.contains_key("x-frame-options") {
        return Framing::Denied;
    }
    for value in headers.get_all("content-security-policy") {
        let Ok(value) = value.to_str() else { continue };
        if let Some(rest) = value.to_ascii_lowercase().split_once("frame-ancestors") {
            let directive = rest.1.split(';').next().unwrap_or("").trim();
            if directive != "*" {
                return Framing::Denied;
            }
        }
    }
    Framing::Ok
}

/// `http://localhost:5173/app?x=1` → `http://localhost:5173`.
///
/// The target must be this machine's loopback or a private address: the proxy
/// would otherwise be an SSRF hole for anything that can reach the UI, and a
/// public origin is not a local dev server anyway.
pub fn normalize_origin(raw: &str, server_port: u16) -> Result<String> {
    let with_scheme = if raw.contains("://") {
        raw.trim().to_string()
    } else {
        format!("http://{}", raw.trim())
    };
    let url = reqwest::Url::parse(&with_scheme).map_err(|_| anyhow!("Not a URL: {raw}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        bail!("Preview URLs must be http:// or https://");
    }
    if !url.username().is_empty() || url.password().is_some() {
        bail!("Preview URLs cannot carry credentials");
    }
    let host = url
        .host_str()
        .ok_or_else(|| anyhow!("The URL has no host"))?;
    if !is_local_host(host) {
        bail!("Only loopback or private dev servers can be previewed");
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| anyhow!("The URL has no port"))?;
    if port == server_port {
        bail!("A preview cannot point at Pi Star itself");
    }
    Ok(url.origin().ascii_serialization())
}

fn is_local_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost")
        || host.ends_with(".localhost")
        || host.ends_with(".local")
    {
        return true;
    }
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unique_local(),
        Err(_) => false,
    }
}

fn target_id(project: &str, origin: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(project.as_bytes());
    hasher.update(b"\n");
    hasher.update(origin.as_bytes());
    hex::encode(&hasher.finalize()[..8])
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

// ── Header rules shared with the proxy ──────────────────────────────────────

/// Drop pi-star's own session cookie from a request bound for the target.
pub fn without_session_cookie(cookie: &str, token_names: &[&str]) -> Option<String> {
    let kept: Vec<&str> = cookie
        .split(';')
        .map(str::trim)
        .filter(|part| {
            let name = part
                .split_once('=')
                .map(|(name, _)| name.trim())
                .unwrap_or(part);
            !token_names
                .iter()
                .any(|known| name.eq_ignore_ascii_case(known))
        })
        .filter(|part| !part.is_empty())
        .collect();
    (!kept.is_empty()).then(|| kept.join("; "))
}

/// Strip the directives that stop this origin framing the page, keep the rest.
pub fn rewrite_csp(value: &str) -> Option<String> {
    let kept: Vec<&str> = value
        .split(';')
        .map(str::trim)
        .filter(|directive| {
            !directive
                .to_ascii_lowercase()
                .starts_with("frame-ancestors")
        })
        .filter(|directive| !directive.is_empty())
        .collect();
    (!kept.is_empty()).then(|| kept.join("; "))
}

/// A target's cookie for the proxy origin: no `Domain` (that name is not this
/// origin), no `Secure` (the proxy is http), and `SameSite=None` rewritten
/// because browsers reject it without `Secure`.
pub fn rewrite_set_cookie(value: &str) -> String {
    let mut parts = value
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty());
    let Some(pair) = parts.next() else {
        return String::new();
    };
    let mut out = vec![pair.to_string()];
    for part in parts {
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("domain=") || lower == "secure" {
            continue;
        }
        if lower.starts_with("samesite=none") {
            out.push("SameSite=Lax".to_string());
            continue;
        }
        out.push(part.to_string());
    }
    out.join("; ")
}

/// A redirect back into the target belongs on the proxy origin instead.
pub fn rewrite_location(value: &str, origin: &str, proxy_origin: &str) -> String {
    match value.strip_prefix(origin) {
        Some(rest) if rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') => {
            format!("{proxy_origin}{rest}")
        }
        _ => value.to_string(),
    }
}

/// The page's own document, plus one script tag for the console bridge. `None`
/// when there is nowhere sensible to put it.
pub fn inject_agent(html: &[u8]) -> Option<Vec<u8>> {
    let text = String::from_utf8_lossy(html);
    let tag = format!("<script src=\"{AGENT_PATH}\"></script>");
    let lower = text.to_ascii_lowercase();
    let at = lower
        .find("</head")
        .or_else(|| lower.find("</body"))
        .unwrap_or(0);
    let mut out = Vec::with_capacity(html.len() + tag.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&html[at..]);
    Some(out)
}

/// Hop-by-hop headers belong to the connection, not to the message.
pub fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

pub fn header_value(value: &str) -> Option<HeaderValue> {
    HeaderValue::from_str(value).ok()
}

#[cfg(test)]
mod tests;

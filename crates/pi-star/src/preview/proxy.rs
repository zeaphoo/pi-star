//! The per-target proxy listener.
//!
//! One listener per target, at an origin root. It answers only for the target
//! it was started for: there is no path prefix and no shared port, because a
//! dev server writes root-relative URLs and its HMR client reads
//! `location.host`. What it changes is exactly the set of things that stop a
//! different origin from showing the page: the frame headers come off, cookies
//! lose `Domain`/`Secure`, redirects point back here, and an HTML document gains
//! one script that reports its console to the pane that framed it.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};

use super::{
    AGENT_PATH, Target, header_value, inject_agent, is_hop_by_hop, rewrite_csp, rewrite_location,
    rewrite_set_cookie, without_session_cookie,
};

/// Uploads larger than this are not a dev server's traffic.
const MAX_BODY: usize = 32 * 1024 * 1024;
/// An HTML document is buffered to inject the console bridge; past this the
/// page is served untouched instead.
const MAX_HTML: usize = 16 * 1024 * 1024;

const PROXY_TIMEOUT_SECS: u64 = 600;

pub struct Context {
    pub target: Arc<Target>,
    pub client: reqwest::Client,
    pub password: Option<String>,
    pub auth_token: String,
}

pub fn router(context: Arc<Context>) -> Router {
    Router::new()
        .route(AGENT_PATH, get(agent_script))
        .fallback(any)
        .with_state(context)
}

async fn agent_script() -> Response {
    (
        [(
            header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        AGENT_JS,
    )
        .into_response()
}

async fn any(State(context): State<Arc<Context>>, request: Request) -> Response {
    if context.password.is_some()
        && !crate::auth::authenticated_with(
            &context.auth_token,
            context.password.as_deref(),
            request.headers(),
        )
    {
        return (StatusCode::UNAUTHORIZED, "Authentication required").into_response();
    }

    let (parts, body) = request.into_parts();
    let host = parts
        .headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("127.0.0.1")
        .to_string();
    let path = parts
        .uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/")
        .to_string();

    if parts.headers.contains_key(header::UPGRADE) {
        return upgrade(&context, parts, &host).await;
    }

    let method = parts.method.clone();
    let upstream_headers = forward_headers(&parts.headers, &context);
    let upstream_url = format!("{}{}", context.target.origin, path);
    let mut builder = context
        .client
        .request(method.clone(), &upstream_url)
        .timeout(std::time::Duration::from_secs(PROXY_TIMEOUT_SECS));
    if !upstream_headers.is_empty() {
        builder = builder.headers(upstream_headers);
    }
    if !matches!(method, Method::GET | Method::HEAD) {
        // Buffered rather than streamed: `Content-Length` stays meaningful and
        // reqwest does not switch a small form post to chunked encoding, which
        // some dev servers refuse.
        match axum::body::to_bytes(body, MAX_BODY).await {
            Ok(bytes) => builder = builder.body(bytes),
            Err(_) => {
                return (StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large")
                    .into_response();
            }
        }
    }
    let upstream = match builder.send().await {
        Ok(response) => response,
        Err(error) => return gateway_error(&error.to_string()),
    };
    translate(upstream, &context, &host).await
}

async fn upgrade(
    context: &Arc<Context>,
    mut parts: axum::http::request::Parts,
    host: &str,
) -> Response {
    let path = parts
        .uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/")
        .to_string();
    let upstream_url = match ws_url(&context.target.origin, &path) {
        Some(url) => url,
        None => return (StatusCode::BAD_REQUEST, "Not a WebSocket target").into_response(),
    };
    let request_headers = ws_headers(&parts.headers, context);
    let socket = match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(socket) => socket,
        Err(rejection) => return rejection.into_response(),
    };
    let target = context.target.clone();
    let _ = host;
    socket.on_upgrade(move |socket| async move {
        tunnel(socket, target, upstream_url, request_headers).await;
    })
}

async fn tunnel(
    socket: WebSocket,
    target: Arc<Target>,
    url: String,
    headers: Vec<(HeaderName, HeaderValue)>,
) {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    let Ok(mut request) = url.as_str().into_client_request() else {
        return;
    };
    for (name, value) in headers {
        request.headers_mut().append(name, value);
    }
    let upstream = match tokio_tungstenite::connect_async(request).await {
        Ok((stream, _)) => stream,
        Err(error) => {
            tracing::debug!(
                target = %target.origin,
                %error,
                "preview WebSocket could not connect"
            );
            let mut socket = socket;
            let _ = socket.close().await;
            return;
        }
    };

    let (mut client_sink, mut client_stream) = socket.split();
    let (mut upstream_sink, mut upstream_stream) = upstream.split();
    loop {
        tokio::select! {
            message = client_stream.next() => {
                match message {
                    Some(Ok(message)) => {
                        if upstream_sink.send(to_tungstenite(message)).await.is_err() {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            message = upstream_stream.next() => {
                match message {
                    Some(Ok(message)) => {
                        if client_sink.send(to_browser(message)).await.is_err() {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }
    }
    let _ = client_sink.close().await;
    let _ = upstream_sink.close().await;
}

fn to_tungstenite(message: Message) -> tokio_tungstenite::tungstenite::Message {
    use tokio_tungstenite::tungstenite::Message as Upstream;
    match message {
        Message::Text(text) => Upstream::Text(text.as_str().to_string().into()),
        Message::Binary(bytes) => Upstream::Binary(bytes.to_vec().into()),
        Message::Ping(bytes) => Upstream::Ping(bytes.to_vec().into()),
        Message::Pong(bytes) => Upstream::Pong(bytes.to_vec().into()),
        Message::Close(_) => Upstream::Close(None),
    }
}

fn to_browser(message: tokio_tungstenite::tungstenite::Message) -> Message {
    use tokio_tungstenite::tungstenite::Message as Upstream;
    match message {
        Upstream::Text(text) => Message::Text(text.as_str().to_string().into()),
        Upstream::Binary(bytes) => Message::Binary(bytes.to_vec().into()),
        Upstream::Ping(bytes) => Message::Ping(bytes.to_vec().into()),
        Upstream::Pong(bytes) => Message::Pong(bytes.to_vec().into()),
        Upstream::Close(_) => Message::Close(None),
        Upstream::Frame(_) => Message::Pong(Default::default()),
    }
}

/// `http://localhost:5173` + `/@vite/client` → `ws://localhost:5173/@vite/client`.
fn ws_url(origin: &str, path: &str) -> Option<String> {
    let scheme = if let Some(rest) = origin.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if let Some(rest) = origin.strip_prefix("https://") {
        format!("wss://{rest}")
    } else {
        return None;
    };
    Some(format!("{scheme}{path}"))
}

/// The upgrade request's headers that the target needs: no pi-star cookie, and
/// an `Origin` that names the target, not this proxy.
fn ws_headers(headers: &HeaderMap, context: &Context) -> Vec<(HeaderName, HeaderValue)> {
    // Only identity headers: forwarding `Sec-WebSocket-Extensions` would let the
    // target negotiate permessage-deflate, which this tunnel does not decode.
    const KEPT: &[&str] = &["user-agent", "sec-websocket-protocol"];
    let mut out = Vec::new();
    for (name, value) in headers {
        let lower = name.as_str().to_ascii_lowercase();
        if KEPT.contains(&lower.as_str()) {
            out.push((name.clone(), value.clone()));
        }
    }
    if let Some(value) = header_value(&context.target.origin) {
        out.push((header::ORIGIN, value));
    }
    if let Some(cookie) = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
    {
        if let Some(kept) = without_session_cookie(cookie, &[crate::auth::COOKIE]) {
            if let Some(value) = header_value(&kept) {
                out.push((header::COOKIE, value));
            }
        }
    }
    out
}

fn forward_headers(headers: &HeaderMap, context: &Context) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (name, value) in headers {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop(&lower)
            || lower == "host"
            || lower == "content-length"
            || lower == "accept-encoding"
            || lower == "origin"
            || lower == "referer"
            || lower == "cookie"
        {
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    // The target signs its responses to its own origin; a proxied page is that
    // origin from the server's point of view. A request the browser sent without
    // an `Origin` (a top-level navigation) keeps having none.
    if headers.contains_key(header::ORIGIN) {
        if let Some(value) = header_value(&context.target.origin) {
            out.insert(header::ORIGIN, value);
        }
    }
    if let Some(referer) = headers
        .get(header::REFERER)
        .and_then(|value| value.to_str().ok())
    {
        if let Some(path) = referer
            .split_once("://")
            .and_then(|(_, rest)| rest.find('/').map(|index| &rest[index..]))
        {
            if let Some(value) = header_value(&format!("{}{}", context.target.origin, path)) {
                out.insert(header::REFERER, value);
            }
        }
    }
    if let Some(cookie) = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
    {
        if let Some(kept) = without_session_cookie(cookie, &[crate::auth::COOKIE]) {
            if let Some(value) = header_value(&kept) {
                out.insert(header::COOKIE, value);
            }
        }
    }
    out
}

async fn translate(upstream: reqwest::Response, context: &Context, host: &str) -> Response {
    let status = upstream.status();
    let proxy_origin = format!("http://{host}");
    let mut headers = HeaderMap::new();
    for (name, value) in upstream.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop(&lower) || lower == "content-length" || lower == "content-encoding" {
            continue;
        }
        match lower.as_str() {
            "x-frame-options" => continue,
            "content-security-policy" => {
                if let Ok(text) = value.to_str() {
                    if let Some(kept) = rewrite_csp(text) {
                        if let Some(value) = header_value(&kept) {
                            headers.append(name.clone(), value);
                        }
                    }
                }
                continue;
            }
            "set-cookie" => {
                if let Ok(text) = value.to_str() {
                    let rewritten = rewrite_set_cookie(text);
                    if let Some(value) = header_value(&rewritten) {
                        headers.append(header::SET_COOKIE, value);
                    }
                }
                continue;
            }
            "location" => {
                if let Ok(text) = value.to_str() {
                    let rewritten = rewrite_location(text, &context.target.origin, &proxy_origin);
                    if let Some(value) = header_value(&rewritten) {
                        headers.insert(header::LOCATION, value);
                    }
                }
                continue;
            }
            _ => {}
        }
        headers.append(name.clone(), value.clone());
    }

    let is_html = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().contains("text/html"));
    if is_html {
        match read_capped(upstream, MAX_HTML).await {
            Ok(bytes) => {
                let body = inject_agent(&bytes).unwrap_or(bytes);
                if let Some(value) = header_value(&body.len().to_string()) {
                    headers.insert(header::CONTENT_LENGTH, value);
                }
                return with_body(status, headers, Body::from(body));
            }
            Err(error) => return gateway_error(&error),
        }
    }
    let stream = upstream
        .bytes_stream()
        .map(|chunk| chunk.map_err(std::io::Error::other));
    with_body(status, headers, Body::from_stream(stream))
}

async fn read_capped(upstream: reqwest::Response, cap: usize) -> Result<Vec<u8>, String> {
    let mut stream = upstream.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| error.to_string())?;
        body.extend_from_slice(&chunk);
        if body.len() > cap {
            return Err("The page is too large to preview".to_string());
        }
    }
    Ok(body)
}

fn with_body(status: reqwest::StatusCode, headers: HeaderMap, body: Body) -> Response {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

fn gateway_error(detail: &str) -> Response {
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>Preview unavailable</title>\
         <body style=\"font:14px system-ui;padding:32px;color:#444\">\
         <h1 style=\"font-size:16px\">Could not reach the dev server</h1>\
         <p>{}</p>\
         <p style=\"color:#888\">Check that the server is running, then reload the preview.</p>",
        html_escape(detail)
    );
    (
        StatusCode::BAD_GATEWAY,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        body,
    )
        .into_response()
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The console bridge. It only reads and forwards; it never touches the page's
/// data, and it posts to the parent — the pane checks the message's source.
const AGENT_JS: &str = r#"(function () {
  var send = function (level, args) {
    try {
      var text = Array.prototype.map.call(args, function (value) {
        if (typeof value === "string") return value;
        if (value instanceof Error) return value.stack || value.message || String(value);
        try {
          var json = JSON.stringify(value);
          return json === undefined ? String(value) : json;
        } catch (error) {
          return String(value);
        }
      }).join(" ");
      parent.postMessage({ source: "pi-star-preview", level: level, text: text }, "*");
    } catch (error) {}
  };
  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      send(level, arguments);
      if (original) original.apply(console, arguments);
    };
  });
  window.addEventListener("error", function (event) {
    var where = event.filename ? " (" + event.filename + ":" + event.lineno + ")" : "";
    send("error", [String(event.message) + where]);
  });
  window.addEventListener("unhandledrejection", function (event) {
    send("error", ["Unhandled rejection: " + String(event.reason)]);
  });
})();
"#;

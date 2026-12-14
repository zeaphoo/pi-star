use super::*;

#[test]
fn a_target_origin_keeps_scheme_host_and_port_only() {
    assert_eq!(
        normalize_origin("http://localhost:5173/app?x=1", 30151).unwrap(),
        "http://localhost:5173"
    );
    // A typo is still a URL: the scheme is assumed like the address bar does.
    assert_eq!(
        normalize_origin("127.0.0.1:8000", 30151).unwrap(),
        "http://127.0.0.1:8000"
    );
    assert_eq!(
        normalize_origin("https://[::1]:4321/", 30151).unwrap(),
        "https://[::1]:4321"
    );
}

#[test]
fn a_target_must_be_local_and_not_pi_star_itself() {
    // The proxy would otherwise be an SSRF hole for anything that reaches the UI.
    assert!(normalize_origin("http://example.com:3000", 30151).is_err());
    assert!(normalize_origin("http://169.254.169.254/", 30151).is_err());
    assert!(normalize_origin("http://127.0.0.1:30151", 30151).is_err());
    assert!(normalize_origin("file:///etc/passwd", 30151).is_err());
    assert!(normalize_origin("http://user:pass@localhost:3000", 30151).is_err());
    assert!(normalize_origin("http://192.168.1.9:5173", 30151).is_ok());
    assert!(normalize_origin("http://10.0.0.4:5173", 30151).is_ok());
}

#[test]
fn framing_is_denied_by_x_frame_options_or_a_frame_ancestors_policy() {
    let mut headers = HeaderMap::new();
    assert_eq!(framing_of(&headers), Framing::Ok);
    headers.insert("x-frame-options", "SAMEORIGIN".parse().unwrap());
    assert_eq!(framing_of(&headers), Framing::Denied);

    let mut headers = HeaderMap::new();
    headers.insert(
        "content-security-policy",
        "default-src 'self'; frame-ancestors 'none'"
            .parse()
            .unwrap(),
    );
    assert_eq!(framing_of(&headers), Framing::Denied);

    let mut headers = HeaderMap::new();
    headers.insert(
        "content-security-policy",
        "default-src 'self'; frame-ancestors *".parse().unwrap(),
    );
    assert_eq!(framing_of(&headers), Framing::Ok);
}

#[test]
fn the_frame_policy_comes_off_and_everything_else_stays() {
    assert_eq!(
        rewrite_csp("default-src 'self'; frame-ancestors 'none'; img-src *").as_deref(),
        Some("default-src 'self'; img-src *")
    );
    assert_eq!(rewrite_csp("frame-ancestors 'none'"), None);
}

#[test]
fn a_target_cookie_becomes_a_cookie_for_the_proxy_origin() {
    assert_eq!(
        rewrite_set_cookie("sid=1; Domain=localhost; Path=/; Secure; HttpOnly; SameSite=None"),
        "sid=1; Path=/; HttpOnly; SameSite=Lax"
    );
    assert_eq!(
        rewrite_set_cookie("theme=dark; Path=/; Max-Age=60"),
        "theme=dark; Path=/; Max-Age=60"
    );
}

#[test]
fn a_redirect_into_the_target_stays_on_the_proxy() {
    let origin = "http://localhost:5173";
    let proxy = "http://127.0.0.1:4000";
    assert_eq!(
        rewrite_location("http://localhost:5173/next?x=1", origin, proxy),
        "http://127.0.0.1:4000/next?x=1"
    );
    // A relative redirect is already on the proxy origin.
    assert_eq!(rewrite_location("/next", origin, proxy), "/next");
    // Another site is left alone: leaving the target is the page's own decision.
    assert_eq!(
        rewrite_location("https://example.com/oauth", origin, proxy),
        "https://example.com/oauth"
    );
}

#[test]
fn the_console_bridge_goes_into_the_document_head() {
    let page = b"<html><head><title>App</title></head><body>hi</body></html>";
    let injected = String::from_utf8(inject_agent(page).unwrap()).unwrap();
    let at = injected.find("<script").unwrap();
    assert!(at < injected.find("</head>").unwrap());
    assert!(injected.contains(&format!("src=\"{AGENT_PATH}\"")));
    // A document without a head still gets the script.
    let bare = inject_agent(b"<p>fragment</p>").unwrap();
    assert!(String::from_utf8_lossy(&bare).starts_with("<script"));
}

#[test]
fn pi_stars_session_cookie_never_reaches_the_target() {
    assert_eq!(
        without_session_cookie("pi-star-auth=secret; sid=1", &["pi-star-auth"]).as_deref(),
        Some("sid=1")
    );
    assert_eq!(
        without_session_cookie("pi-star-auth=secret", &["pi-star-auth"]),
        None
    );
    assert_eq!(
        without_session_cookie("sid=1; theme=dark", &["pi-star-auth"]).as_deref(),
        Some("sid=1; theme=dark")
    );
}

#[test]
fn a_document_title_is_read_and_bounded() {
    assert_eq!(
        title_in("<html><HEAD><title>\n  My   App \n</title>").as_deref(),
        Some("My App")
    );
    assert_eq!(title_in("<html><body>no title</body>").as_deref(), None);
    assert_eq!(title_in("<title></title>").as_deref(), None);
}

#[test]
fn a_proxy_origin_keeps_the_browsers_host_and_takes_its_own_port() {
    let target = Target {
        id: "x".into(),
        project: "/p".into(),
        origin: "http://localhost:5173".into(),
        proxy_port: 4000,
        probe: Mutex::new(Probe::unreachable()),
        shutdown: CancellationToken::new(),
    };
    assert_eq!(
        target.view("127.0.0.1:30151").proxy_origin,
        "http://127.0.0.1:4000"
    );
    assert_eq!(
        target.view("192.168.1.5:30151").proxy_origin,
        "http://192.168.1.5:4000"
    );
    // An IPv6 literal keeps its brackets; only the port changes.
    assert_eq!(target.view("[::1]:30151").proxy_origin, "http://[::1]:4000");
}

#[test]
fn ids_are_stable_per_project_and_origin() {
    let a = target_id("/p", "http://localhost:5173");
    assert_eq!(a, target_id("/p", "http://localhost:5173"));
    assert_ne!(a, target_id("/other", "http://localhost:5173"));
    assert_ne!(a, target_id("/p", "http://localhost:3000"));
    assert_eq!(a.len(), 16);
}

// ── The proxy, end to end ───────────────────────────────────────────────────

struct Upstream {
    origin: String,
    shutdown: CancellationToken,
}

async fn upstream() -> Upstream {
    use axum::routing::get;

    let app = axum::Router::new()
        .route(
            "/",
            get(|| async {
                (
                    [
                        ("x-frame-options", "SAMEORIGIN"),
                        (
                            "content-security-policy",
                            "default-src 'self'; frame-ancestors 'none'",
                        ),
                        (
                            "set-cookie",
                            "sid=1; Domain=localhost; Path=/; Secure; SameSite=None",
                        ),
                        ("content-type", "text/html; charset=utf-8"),
                    ],
                    "<!doctype html><html><head><title>Demo</title></head><body>ok</body></html>",
                )
            }),
        )
        .route(
            "/echo",
            get(|headers: HeaderMap| async move {
                let cookie = headers
                    .get("cookie")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                let origin = headers
                    .get("origin")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                axum::Json(serde_json::json!({ "cookie": cookie, "origin": origin }))
            }),
        )
        .route(
            "/redirect",
            get(|headers: HeaderMap| async move {
                // An absolute redirect to this server, with the port it really
                // listens on; the proxy has to put its own origin in front.
                let host = headers
                    .get("host")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("127.0.0.1");
                let mut response = axum::response::Response::new(axum::body::Body::empty());
                *response.status_mut() = axum::http::StatusCode::FOUND;
                response.headers_mut().insert(
                    "location",
                    axum::http::HeaderValue::from_str(&format!("http://{host}/landing")).unwrap(),
                );
                response
            }),
        )
        .route(
            "/ws",
            get(|upgrade: axum::extract::WebSocketUpgrade| async move {
                upgrade.on_upgrade(|mut socket| async move {
                    while let Some(Ok(message)) = socket.recv().await {
                        if socket.send(message).await.is_err() {
                            break;
                        }
                    }
                })
            }),
        )
        .route("/asset.js", get(|| async { "console.log('asset')" }));

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let shutdown = CancellationToken::new();
    let token = shutdown.clone();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move { token.cancelled().await })
            .await;
    });
    Upstream {
        origin: format!("http://localhost:{port}"),
        shutdown,
    }
}

/// Start the proxy router for `origin` on its own loopback listener.
async fn proxy_for(origin: &str, password: Option<&str>) -> (String, CancellationToken) {
    let target = Arc::new(Target {
        id: "test".into(),
        project: "/p".into(),
        origin: origin.to_string(),
        proxy_port: 0,
        probe: Mutex::new(Probe::unreachable()),
        shutdown: CancellationToken::new(),
    });
    let context = Arc::new(proxy::Context {
        target,
        // The proxy reads `Host` for its own origin; tests reach it on loopback.
        client: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        password: password.map(str::to_owned),
        auth_token: "test-token".into(),
    });
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let shutdown = CancellationToken::new();
    let token = shutdown.clone();
    let app = proxy::router(context);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move { token.cancelled().await })
            .await;
    });
    (format!("http://127.0.0.1:{port}"), shutdown)
}

#[tokio::test]
async fn a_proxied_page_loses_its_frame_headers_and_gains_the_console_bridge() {
    let upstream = upstream().await;
    let (proxy_origin, shutdown) = proxy_for(&upstream.origin, None).await;
    let response = reqwest::Client::new()
        .get(format!("{proxy_origin}/"))
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    assert!(response.headers().get("x-frame-options").is_none());
    let csp = response
        .headers()
        .get("content-security-policy")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    assert!(csp.contains("default-src"), "kept: {csp}");
    assert!(!csp.contains("frame-ancestors"), "dropped: {csp}");
    let cookie = response
        .headers()
        .get("set-cookie")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    assert!(cookie.starts_with("sid=1"));
    assert!(!cookie.to_ascii_lowercase().contains("domain="));
    assert!(!cookie.to_ascii_lowercase().contains("secure"));
    assert!(cookie.contains("SameSite=Lax"));
    let body = response.text().await.unwrap();
    assert!(body.contains(&format!("src=\"{AGENT_PATH}\"")));
    assert!(body.contains("<title>Demo</title>"));

    // The bridge is served by the proxy, not forwarded to the target.
    let script = reqwest::Client::new()
        .get(format!("{proxy_origin}{AGENT_PATH}"))
        .send()
        .await
        .unwrap();
    assert_eq!(script.status(), 200);
    assert!(script.text().await.unwrap().contains("postMessage"));

    shutdown.cancel();
    upstream.shutdown.cancel();
}

#[tokio::test]
async fn the_target_never_sees_pi_stars_cookie_and_its_own_origin() {
    let upstream = upstream().await;
    let (proxy_origin, shutdown) = proxy_for(&upstream.origin, None).await;
    let response = reqwest::Client::new()
        .get(format!("{proxy_origin}/echo"))
        .header("cookie", "pi-star-auth=secret; sid=1; theme=dark")
        .header("origin", &proxy_origin)
        .send()
        .await
        .unwrap();
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["cookie"], "sid=1; theme=dark");
    assert_eq!(body["origin"], upstream.origin.as_str());
    shutdown.cancel();
    upstream.shutdown.cancel();
}

#[tokio::test]
async fn a_redirect_into_the_target_is_rewritten_to_the_proxy() {
    let upstream = upstream().await;
    let (proxy_origin, shutdown) = proxy_for(&upstream.origin, None).await;
    // Redirects are what this test reads, so the client must not follow them.
    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
        .get(format!("{proxy_origin}/redirect"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 302);
    assert_eq!(
        response
            .headers()
            .get("location")
            .and_then(|value| value.to_str().ok()),
        Some(format!("{proxy_origin}/landing").as_str())
    );
    shutdown.cancel();
    upstream.shutdown.cancel();
}

#[tokio::test]
async fn a_websocket_upgrade_is_tunnelled_to_the_target() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    let upstream = upstream().await;
    let (proxy_origin, shutdown) = proxy_for(&upstream.origin, None).await;
    let url = proxy_origin.replacen("http://", "ws://", 1) + "/ws";
    let (mut socket, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    socket
        .send(Message::Text("hello hmr".into()))
        .await
        .unwrap();
    let echoed = socket.next().await.unwrap().unwrap();
    assert_eq!(echoed, Message::Text("hello hmr".into()));
    shutdown.cancel();
    upstream.shutdown.cancel();
}

#[tokio::test]
async fn the_proxy_asks_for_the_login_cookie_when_one_is_configured() {
    let upstream = upstream().await;
    let (proxy_origin, shutdown) = proxy_for(&upstream.origin, Some("hunter2")).await;
    let client = reqwest::Client::new();
    let denied = client.get(format!("{proxy_origin}/")).send().await.unwrap();
    assert_eq!(denied.status(), 401);
    let allowed = client
        .get(format!("{proxy_origin}/"))
        .header("cookie", "pi-star-auth=test-token")
        .send()
        .await
        .unwrap();
    assert_eq!(allowed.status(), 200);
    shutdown.cancel();
    upstream.shutdown.cancel();
}

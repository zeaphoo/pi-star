use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::state::AppState;

struct Fixture {
    _temp: tempfile::TempDir,
    agent_dir: PathBuf,
    data_dir: PathBuf,
    ui_dir: PathBuf,
    session_id: String,
    cwd: PathBuf,
}

fn write_fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    // macOS tempdirs live under `/var`, a symlink to `/private/var`; the server
    // canonicalizes allowed roots, so the fixture paths must match that form.
    let root = temp.path().canonicalize().unwrap();
    let agent_dir = root.join("agent");
    let data_dir = root.join("data");
    let ui_dir = root.join("ui");
    let cwd = root.join("project");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(
        ui_dir.join("index.html"),
        "<!doctype html><title>pi-star test</title>",
    )
    .unwrap();
    std::fs::create_dir_all(ui_dir.join("assets")).unwrap();
    std::fs::write(ui_dir.join("assets/app.js"), "console.log('fixture')\n").unwrap();
    std::fs::write(cwd.join("hello.txt"), "hello from the fixture\n").unwrap();
    std::fs::write(cwd.join(".editorconfig"), "root = true\n").unwrap();
    std::fs::write(cwd.join("app.ts"), "import { hello } from \"./hello\";\n").unwrap();

    let session_id = "test-session-0001";
    let encoded = pi_star_core::config::encode_cwd(&cwd);
    let sessions = agent_dir.join("sessions").join(encoded);
    std::fs::create_dir_all(&sessions).unwrap();
    let path = sessions.join(format!("2026-01-01T00-00-00.000Z_{session_id}.jsonl"));
    let now = "2026-01-01T00:00:00.000Z";
    let lines = [
        json!({"type":"session","version":3,"id":session_id,"timestamp":now,"cwd":cwd.to_string_lossy()}),
        json!({"type":"message","id":"u1","parentId":null,"timestamp":now,"message":{"role":"user","content":[{"type":"text","text":"hello fixture"}]}}),
        json!({"type":"message","id":"a1","parentId":"u1","timestamp":now,"message":{"role":"assistant","content":[{"type":"text","text":"fixture reply"}],"provider":"test","model":"test","usage":{"input":10,"output":2,"cacheRead":0,"cacheWrite":0,"cost":{"total":0.01}}}}),
        json!({"type":"message","id":"t1","parentId":"a1","timestamp":now,"message":{"role":"toolResult","toolCallId":"call-1","toolName":"read","content":[{"type":"text","text":"file body"}],"isError":false}}),
        json!({"type":"session_info","id":"s1","parentId":"t1","timestamp":now,"name":"Fixture session"}),
    ];
    std::fs::write(
        &path,
        lines
            .iter()
            .map(|line| line.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    Fixture {
        _temp: temp,
        agent_dir,
        data_dir,
        ui_dir,
        session_id: session_id.to_string(),
        cwd,
    }
}

async fn router(fixture: &Fixture) -> axum::Router {
    router_with_password(fixture, None).await
}

async fn router_with_password(fixture: &Fixture, password: Option<&str>) -> axum::Router {
    let state = AppState::new_with_paths(
        Some(fixture.agent_dir.clone()),
        Some(fixture.data_dir.clone()),
        Some(fixture.ui_dir.clone()),
        "127.0.0.1",
        password.map(str::to_owned),
    )
    .await
    .unwrap();
    crate::app::router(state)
}

fn trust_fixture_project(fixture: &Fixture) {
    let config = pi_star_core::Config::new(
        Some(fixture.agent_dir.clone()),
        Some(fixture.ui_dir.clone()),
    )
    .unwrap();
    pi_star_core::settings::set_project_trust(&config, &fixture.cwd, true).unwrap();
}

async fn call(app: axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

async fn call_text(app: axum::Router, request: Request<Body>) -> (StatusCode, String) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::test]
async fn health_and_static_spa() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "pi-star");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    // The version of the pi the binary finds on disk, or null without a staged
    // runtime: never a value compiled in at build time.
    for key in ["piVersion", "pythonVersion"] {
        assert!(
            body[key].is_null() || body[key].as_str().is_some(),
            "{key} must be a string or null: {}",
            body[key]
        );
    }
    assert_eq!(body["assets"]["source"], "disk");
    assert!(body["assets"]["files"].as_u64().unwrap() >= 2);

    let (status, text) = call_text(
        app.clone(),
        Request::builder()
            .uri("/login")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(text.contains("pi-star test"));

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("HEAD")
                .uri("/login")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert!(body.is_empty());

    // A page names its framing policy; an asset does not (it is not a page).
    let page = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(
        page.headers().get("content-security-policy").unwrap(),
        "frame-ancestors 'self'"
    );
    assert_eq!(page.headers().get("x-frame-options").unwrap(), "SAMEORIGIN");
    page.into_body().collect().await.unwrap();

    let (status, text) = call_text(
        app.clone(),
        Request::builder()
            .uri("/assets/app.js")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(text.contains("fixture"));

    let asset = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/assets/app.js")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(asset.headers().get("content-security-policy").is_none());
    asset.into_body().collect().await.unwrap();

    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/missing")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "Not found");
}

#[tokio::test]
async fn a_session_reference_quotes_its_active_branch() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{}/reference", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // The quote is the conversation: the fixture's user message and reply, with
    // the path the agent may open and what the chat reads back.
    assert_eq!(body["id"], fixture.session_id);
    let markdown = body["markdown"].as_str().unwrap();
    assert!(markdown.contains("hello fixture"), "{markdown}");
    assert!(body["path"].as_str().unwrap().ends_with(".jsonl"));
    assert!(body["messageCount"].as_u64().unwrap() >= 2);
    assert_eq!(body["omittedMessages"], 0);
}

#[tokio::test]
async fn transcript_notices_follow_the_switch_and_the_project_file() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let ui_dir = temp.path().join("ui");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(ui_dir.join("index.html"), "<!doctype html>").unwrap();
    let encoded = pi_star_core::config::encode_cwd(&cwd);
    let dir = agent_dir.join("sessions").join(encoded);
    std::fs::create_dir_all(&dir).unwrap();
    let id = "11111111-2222-3333-4444-555555555555";
    let message = |id: &str, parent: Option<&str>, input: f64, cache_read: f64, total: f64| {
        serde_json::json!({
            "type": "message",
            "id": id,
            "parentId": parent,
            "timestamp": "2026-01-01T00:00:00.000Z",
            "message": {
                "role": "assistant",
                "provider": "test",
                "model": "test",
                "content": [{"type": "text", "text": "ok"}],
                "timestamp": 1_700_000_000_000i64,
                "usage": {
                    "input": input,
                    "output": 1,
                    "cacheRead": cache_read,
                    "cacheWrite": 0,
                    "cost": {"input": total, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": total}
                }
            }
        })
    };
    let lines = [
        serde_json::json!({
            "type": "session",
            "version": 3,
            "id": id,
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": cwd.to_string_lossy()
        }),
        message("a1", None, 9_500.0, 500.0, 0.0),
        message("a2", Some("a1"), 30_000.0, 0.0, 0.5),
    ];
    let text = lines
        .iter()
        .map(|line| line.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(
        dir.join(format!("2026-01-01T00-00-00.000Z_{id}.jsonl")),
        text,
    )
    .unwrap();
    let fixture = Fixture {
        data_dir: temp.path().join("data"),
        agent_dir: agent_dir.clone(),
        ui_dir,
        session_id: id.to_string(),
        cwd: cwd.clone(),
        _temp: temp,
    };
    let app = router(&fixture).await;

    // Off by default: no notices on the messages.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let notices_of = |body: &Value| -> Vec<Value> {
        body["context"]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|message| {
                message["transcriptNotices"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            })
            .collect()
    };
    assert!(notices_of(&body).is_empty());

    // Switched on globally.
    pi_star_core::settings::write_json_atomic(
        &agent_dir.join("settings.json"),
        &serde_json::json!({"notices": {"cacheMisses": true}}),
        0o600,
    )
    .unwrap();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let notices = notices_of(&body);
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0]["kind"], "cache_miss");

    // A project file turns it off again for this folder.
    let project = cwd.join(".pi");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("settings.json"),
        serde_json::json!({"notices": {"cacheMisses": false}}).to_string(),
    )
    .unwrap();
    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(notices_of(&body).is_empty());
}

#[tokio::test]
async fn desktop_heartbeat_tracks_the_last_beat() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/desktop/alive?client=main")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["alive"], false, "no beat yet");
    assert!(body["ageMs"].is_null());

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/desktop/alive?client=main")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/desktop/alive?client=main")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["alive"], true);
    assert!(body["ageMs"].as_u64().is_some());

    let (status, _) = call(
        app,
        Request::builder()
            .uri(&format!("/api/desktop/alive?client={}", "x".repeat(65)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn desktop_heartbeat_is_public_when_a_password_is_set() {
    let fixture = write_fixture();
    let app = router_with_password(&fixture, Some("secret")).await;
    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/desktop/alive?client=main")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "the login page must be able to beat"
    );
}

#[tokio::test]
async fn desktop_running_lists_nothing_while_idle_and_stays_public() {
    let fixture = write_fixture();
    let app = router_with_password(&fixture, Some("secret")).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/desktop/running")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "the shell has no cookie yet");
    assert_eq!(body["sessions"], json!([]), "nothing is running");
    assert!(body["lang"].is_null(), "no page has beaten yet");
}

#[tokio::test]
async fn desktop_running_carries_the_last_ui_language() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/desktop/alive?client=main&lang=zh-TW")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/desktop/running")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lang"], "zh-TW");

    // Garbage is dropped rather than echoed back to the shell.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/desktop/alive?client=main&lang=%22%3E%3Cscript%3E")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = call(
        app,
        Request::builder()
            .uri("/api/desktop/running")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert!(body["lang"].is_null());
}

#[tokio::test]
async fn sessions_list_read_and_pagination() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    // The bare list is the cheap sidebar listing and carries no transcript
    // details; only an explicit details request parses the file.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/sessions")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let sessions = body["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], fixture.session_id);
    assert_eq!(sessions[0]["detailsPending"], true);
    assert_eq!(sessions[0]["messageCount"], 0);
    assert!(
        body["sessionListVersion"].is_u64(),
        "the running poll's numeric version must match the list's"
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/sessions?details=1")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let sessions = body["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], fixture.session_id);
    assert_eq!(sessions[0]["messageCount"], 3);
    assert_eq!(sessions[0]["firstMessage"], "hello fixture");
    assert_eq!(sessions[0]["name"], "Fixture session");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}?tail=2", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["info"]["name"], "Fixture session");
    assert_eq!(body["context"]["messages"].as_array().unwrap().len(), 3);
    assert_eq!(body["context"]["leadingTurnAnchorEntryId"], "u1");
    assert_eq!(body["context"]["thinkingLevel"], "off");
    assert!(body["tree"].as_array().is_some());

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/context?tail=1",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["context"]["messages"].as_array().unwrap().len(), 2);
    assert_eq!(body["context"]["hasMore"], true);
}

#[tokio::test]
async fn session_read_exposes_labels_and_through_context() {
    let fixture = write_fixture();
    let path = fixture_session_path(&fixture);
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap();
    writeln!(file, "{}", json!({"type":"label","id":"l1","parentId":"s1","timestamp":"2026-01-01T00:00:00.000Z","targetId":"u1","label":"bookmark"})).unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}?tail=2", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["labels"]["u1"], "bookmark");

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/context?tail=2&before=t1&through=u1",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["context"]["entryIds"], json!(["u1", "a1"]));
}

#[tokio::test]
async fn deleted_session_stream_ends_instead_of_retrying_a_missing_file() {
    let fixture = write_fixture();
    let state = AppState::new_with_paths(
        Some(fixture.agent_dir.clone()),
        Some(fixture.data_dir.clone()),
        Some(fixture.ui_dir.clone()),
        "127.0.0.1",
        None,
    )
    .await
    .unwrap();
    let app = crate::app::router(state.clone());
    let (status, _) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (tx, mut rx) = tokio::sync::mpsc::channel(8);
    let conn = state.hub.register_conn(None, tx, None, None).unwrap();
    let key = format!("agent:{}", fixture.session_id);
    state
        .hub
        .subscribe(&state, &conn, &key, None, false)
        .await
        .unwrap();
    let frame = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    match frame {
        crate::stream::Outbound::Text(text) => {
            assert!(text.contains("session_ended"), "{text}");
            assert!(text.contains(&fixture.session_id), "{text}");
        }
        crate::stream::Outbound::Close(code, reason) => panic!("closed {code}: {reason}"),
    }
}

#[tokio::test]
async fn session_entries_serves_the_raw_log_for_the_trace_view() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    // The header line is not an entry: read_session strips it, so the trace
    // never has to skip a pseudo-event.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}/entries", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let entries = body["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 4);
    assert_eq!(body["total"], 4);
    assert_eq!(body["hasMore"], false);
    assert_eq!(body["nextAfter"], "s1");
    // Unprojected: `/context` would drop `session_info` and keep only messages,
    // which is exactly what a trace must not do.
    assert_eq!(entries[0]["type"], "message");
    assert_eq!(entries[0]["parentId"], Value::Null);
    assert_eq!(entries[3]["type"], "session_info");
    assert_eq!(entries[3]["name"], "Fixture session");

    // previewChars caps a block and reports what it cut; the list page never
    // carries a 20 MB tool result.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/entries?previewChars=4",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let reply = &body["entries"][1]["message"]["content"][0];
    assert_eq!(reply["text"], "fixt");
    assert_eq!(reply["truncated"], true);
    assert_eq!(reply["fullLength"], 13);

    // previewChars=0 sends the stored entry through untouched.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/entries?previewChars=0",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let reply = &body["entries"][1]["message"]["content"][0];
    assert_eq!(reply["text"], "fixture reply");
    assert!(reply.get("truncated").is_none());

    // The cursor is exclusive, so paging never repeats the entry it starts at.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/entries?after=a1&limit=1",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["entries"].as_array().unwrap().len(), 1);
    assert_eq!(body["entries"][0]["id"], "t1");
    assert_eq!(body["hasMore"], true);
    assert_eq!(body["nextAfter"], "t1");

    // A cursor from another session restarts silently, which would duplicate
    // the whole list; it is an error instead.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/entries?after=not-an-entry",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // limit=0 falls back to the default page rather than returning nothing.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/entries?limit=0",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["entries"].as_array().unwrap().len(), 4);

    // The detail panel re-reads one entry uncapped.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}/entries/a1", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["entry"]["id"], "a1");
    assert_eq!(
        body["entry"]["message"]["content"][0]["text"],
        "fixture reply"
    );

    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{}/entries/nope", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn session_ui_state_round_trip() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/sessions/ui-state")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"action":"set","ids":[fixture.session_id],"pinned":true}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["state"]["revision"], 1);
    assert!(body["state"]["sessions"][&fixture.session_id]["pinnedAt"].is_number());

    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/sessions/ui-state")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["state"]["revision"], 1);
}

#[tokio::test]
async fn data_directory_is_independent_and_migrates_legacy_ui_state() {
    let fixture = write_fixture();
    let legacy = fixture.agent_dir.join("pi-star-session-state.json");
    std::fs::write(
        &legacy,
        json!({
            "version": 1,
            "revision": 4,
            "sessions": {},
            "projects": {},
            "projectOrder": ["/repo"],
            "projectNames": {"/repo": "Repo"}
        })
        .to_string(),
    )
    .unwrap();
    let legacy_index = fixture.agent_dir.join("pi-star-session-index.json");
    std::fs::write(&legacy_index, "{}").unwrap();

    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/sessions/ui-state")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["state"]["revision"], 4);
    assert!(
        body["state"].get("projectNames").is_none(),
        "names move to project settings"
    );
    let (status, settings) = call(
        app,
        Request::builder()
            .uri("/api/project-settings")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{settings}");
    assert_eq!(settings["projects"]["/repo"]["appearance"]["name"], "Repo");

    let migrated = fixture.data_dir.join("state/session-state.json");
    assert!(migrated.exists(), "migrated UI state lives in data_dir");
    assert!(
        !legacy.exists(),
        "legacy file is removed from pi's directory"
    );
    assert!(!legacy_index.exists(), "legacy session index is dropped");
    assert!(
        fixture.data_dir.join("cache/session-index.json").exists(),
        "session index lives under data_dir/cache"
    );
    assert!(
        !fixture
            .agent_dir
            .read_dir()
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().starts_with("pi-star-")),
        "pi's directory has no pi-star-owned files"
    );
}

#[tokio::test]
async fn project_settings_patch_migrates_legacy_names_and_round_trips() {
    let fixture = write_fixture();
    // The pre-migration session UI state carries project names beside its pins.
    let ui_state_path = fixture.data_dir.join("state/session-state.json");
    std::fs::create_dir_all(ui_state_path.parent().unwrap()).unwrap();
    std::fs::write(
        &ui_state_path,
        json!({
            "version": 1,
            "revision": 2,
            "sessions": {},
            "projects": {},
            "projectOrder": [],
            "projectNames": {"/repo": "Legacy Name"}
        })
        .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/project-settings")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["projects"]["/repo"]["appearance"]["name"],
        "Legacy Name"
    );
    let migrated: Value =
        serde_json::from_str(&std::fs::read_to_string(&ui_state_path).unwrap()).unwrap();
    assert!(
        migrated.get("projectNames").is_none(),
        "legacy names move out of session state"
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PATCH")
            .uri("/api/project-settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "projectKey": "/repo",
                    "patch": {"appearance": {"color": "blue"}}
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["settings"]["appearance"]["name"], "Legacy Name");
    assert_eq!(body["settings"]["appearance"]["color"], "blue");
    assert_eq!(body["revision"], 2);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PATCH")
            .uri("/api/project-settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "projectKey": "/repo",
                    "patch": {"appearance": {"color": "not-a-color"}}
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let stored = fixture.data_dir.join("state/project-settings.json");
    assert!(stored.exists());
    let doc: Value = serde_json::from_str(&std::fs::read_to_string(&stored).unwrap()).unwrap();
    assert_eq!(doc["projects"]["/repo"]["appearance"]["color"], "blue");
}

#[tokio::test]
async fn workspace_state_round_trip_and_conflict() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let project = fixture.cwd.to_string_lossy().to_string();
    let terminal_state = json!({
        &project: {
            "projectKey": project,
            "tabs": [{
                "id": "tab",
                "cwd": project,
                "activePaneId": "pane",
                "root": {"kind":"pane","id":"pane","terminalId":"term-1","cwd":project}
            }],
            "activeTabId": "tab"
        }
    });
    let put = |base_revision: u64, state: Value| {
        Request::builder()
            .method("PUT")
            .uri("/api/workspace-state")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "projectKey": project,
                    "section": "terminal",
                    "baseRevision": base_revision,
                    "state": state,
                })
                .to_string(),
            ))
            .unwrap()
    };
    let (status, body) = call(app.clone(), put(0, terminal_state.clone())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["revision"], 1);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/workspace-state?projectKey={project}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["document"]["sections"]["terminal"]["revision"], 1);
    assert_eq!(
        body["document"]["sections"]["terminal"]["state"][&project]["tabs"][0]["cwd"],
        project
    );
    let file = fixture.data_dir.join("state/workspaces").join(
        pi_star_core::workspace_state::WorkspaceStore::file_name(&project),
    );
    assert!(file.exists());

    // A stale revision conflicts and returns the current section.
    let (status, body) = call(app, put(0, terminal_state)).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["current"]["revision"], 1);
}

#[tokio::test]
async fn files_list_read_and_index() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let path = fixture.cwd.to_string_lossy();
    let encoded = path.trim_start_matches('/');

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}?type=list"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == "hello.txt")
    );
    assert_eq!(body["total"], 3);

    let (status, page) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}?type=list&offset=1&limit=1"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["total"], 3);
    assert_eq!(page["offset"], 1);
    assert_eq!(page["entries"].as_array().unwrap().len(), 1);
    assert_eq!(page["entries"][0]["name"], "app.ts");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/hello.txt?type=read"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["content"]
            .as_str()
            .unwrap()
            .contains("hello from the fixture")
    );

    // Unknown text extensions (mime_guess reports application/octet-stream)
    // still come back as the JSON text chunk, not as raw bytes.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/.editorconfig?type=read"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["content"], "root = true\n");
    assert_eq!(body["binary"], false);

    // `.ts` is TypeScript here, not an MPEG transport stream: `mime_guess`
    // calls it video/*, and serving it raw made the viewer parse source as JSON.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/app.ts?type=read"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["language"], "typescript");
    assert_eq!(body["content"], "import { hello } from \"./hello\";\n");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/hello.txt?type=meta"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["size"], 23);

    let boundary = "----pi-star-test-boundary";
    let upload_body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"upload.txt\"\r\nContent-Type: text/plain\r\n\r\nuploaded from test\n\r\n--{boundary}--\r\n"
    );
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=upload"))
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(Body::from(upload_body))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["uploaded"].as_array().unwrap().len(), 1);
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("upload.txt")).unwrap(),
        "uploaded from test\n"
    );

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/file-index?cwd={}&q=hello",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["matches"].as_array().unwrap()[0]["path"], "hello.txt");
}

#[tokio::test]
async fn file_index_browse_lists_one_directory_under_the_typed_prefix() {
    let fixture = write_fixture();
    std::fs::create_dir_all(fixture.cwd.join("sub/inner")).unwrap();
    std::fs::write(fixture.cwd.join("sub/zeta.txt"), "z").unwrap();
    std::fs::write(fixture.cwd.join("sub/alpha.ts"), "a").unwrap();
    std::fs::create_dir_all(fixture.cwd.join("sub/.git")).unwrap();
    let app = router(&fixture).await;
    let cwd = urlencoding(&fixture.cwd);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/file-index/browse?cwd={cwd}&path=./sub/"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let entries = body["entries"].as_array().unwrap();
    let paths: Vec<&str> = entries
        .iter()
        .filter_map(|entry| entry["path"].as_str())
        .collect();
    assert_eq!(
        paths,
        vec!["./sub/inner", "./sub/alpha.ts", "./sub/zeta.txt"]
    );
    assert!(entries[0]["isDir"].as_bool().unwrap());
    assert_eq!(body["truncated"], false);

    // Mid-typing prefixes name no directory yet: empty, not an error.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/file-index/browse?cwd={cwd}&path=./missing/"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["entries"].as_array().unwrap().is_empty());

    // A token without a directory part is not a listing; a relative cwd is refused.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/file-index/browse?cwd={cwd}&path=src"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(
        app,
        Request::builder()
            .uri("/api/file-index/browse?cwd=relative&path=./")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn html_preview_assets_resolve_through_a_capability_url() {
    let fixture = write_fixture();
    std::fs::write(
        fixture.cwd.join("index.html"),
        "<script type=\"module\" src=\"/src/app.js\"></script>\n",
    )
    .unwrap();
    std::fs::create_dir_all(fixture.cwd.join("src")).unwrap();
    std::fs::write(
        fixture.cwd.join("src/app.js"),
        "export const answer = 42;\n",
    )
    .unwrap();
    let app = router(&fixture).await;
    let encoded = fixture.cwd.to_string_lossy();
    let encoded = encoded.trim_start_matches('/');

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/index.html?type=read"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let base = body["previewBase"]
        .as_str()
        .expect("an HTML read names its preview base")
        .to_string();
    assert!(base.starts_with("/api/preview/"));
    assert!(base.ends_with('/'));

    // A module script from the opaque preview origin: no cookie, `Origin: null`.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{base}src/app.js"))
                .header(header::ORIGIN, "null")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "null"
    );
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/javascript; charset=utf-8"
    );
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        String::from_utf8_lossy(&bytes),
        "export const answer = 42;\n"
    );

    // The same HTML document served as an asset can be opened in a new tab;
    // the CSP keeps it sandboxed on the app's own origin.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{base}index.html"))
                .header(header::ORIGIN, "null")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_SECURITY_POLICY],
        "sandbox allow-scripts"
    );

    // A tampered token is refused, and so is a path outside the token's directory.
    let forged = base.replacen("/api/preview/", "/api/preview/x", 1);
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{forged}src/app.js"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{base}../hello.txt"))
                .header(header::ORIGIN, "null")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    // Everywhere else an opaque origin is still refused.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/hello.txt?type=read"))
            .header(header::ORIGIN, "null")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_preview_asset_needs_no_login_cookie_but_the_file_api_does() {
    use base64::Engine;

    let fixture = write_fixture();
    std::fs::write(fixture.cwd.join("index.html"), "<h1>hi</h1>\n").unwrap();
    let app = router_with_password(&fixture, Some("secret")).await;
    let encoded = fixture.cwd.to_string_lossy();
    let encoded = encoded.trim_start_matches('/');
    let authorization = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("pi:secret")
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}/index.html?type=read"))
            .header(header::AUTHORIZATION, authorization)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let base = body["previewBase"].as_str().unwrap().to_string();

    // The login cookie is `SameSite=Strict`, so an opaque-origin preview never
    // sends it; the token in the URL authorizes the request instead.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{base}index.html"))
                .header(header::ORIGIN, "null")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!("/api/files/{encoded}/hello.txt?type=read"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn files_create_a_folder_and_move_an_entry_inside_the_allowed_roots() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let encoded = fixture
        .cwd
        .to_string_lossy()
        .trim_start_matches('/')
        .to_string();
    std::fs::write(fixture.cwd.join("move-me.txt"), "x").unwrap();

    // A new folder at the root.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=mkdir"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"name":"docs"}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let docs = fixture.cwd.join("docs");
    assert!(docs.is_dir());

    // The same name again is refused, not overwritten.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=mkdir"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"name":"docs"}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // A file moves into it, keeping its name.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}/move-me.txt?type=move"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"destination": docs.to_string_lossy()}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["path"].as_str().unwrap().ends_with("docs/move-me.txt"));
    assert!(docs.join("move-me.txt").is_file());
    assert!(!fixture.cwd.join("move-me.txt").exists());

    // A project root cannot be moved, and a destination outside the roots is
    // refused before anything touches the disk.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=move"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"destination": docs.to_string_lossy()}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "a project root is not a move source"
    );

    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}/docs/move-me.txt?type=move"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"destination":"/etc"}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(docs.join("move-me.txt").is_file());
}

#[tokio::test]
async fn files_rename_and_delete_respect_the_allowed_roots() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let encoded = fixture
        .cwd
        .to_string_lossy()
        .trim_start_matches('/')
        .to_string();
    std::fs::write(fixture.cwd.join("rename-me.txt"), "x").unwrap();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}/rename-me.txt?type=rename"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"name":"renamed.txt"}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["path"].as_str().unwrap().ends_with("renamed.txt"));
    assert!(!fixture.cwd.join("rename-me.txt").exists());
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("renamed.txt")).unwrap(),
        "x"
    );

    // A name that already exists is refused instead of overwriting it.
    std::fs::write(fixture.cwd.join("taken.txt"), "keep").unwrap();
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}/renamed.txt?type=rename"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"name":"taken.txt"}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("taken.txt")).unwrap(),
        "keep"
    );

    std::fs::create_dir_all(fixture.cwd.join("tree/sub")).unwrap();
    std::fs::write(fixture.cwd.join("tree/sub/leaf.txt"), "leaf").unwrap();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/files/{encoded}/renamed.txt"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["deleted"], true);
    assert!(!fixture.cwd.join("renamed.txt").exists());

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/files/{encoded}/tree"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!fixture.cwd.join("tree").exists());

    // The project itself is browsable but never deletable from the file tree.
    let (status, _) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/files/{encoded}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(fixture.cwd.is_dir());
}

#[tokio::test]
async fn agent_ensure_session_creates_a_file() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|| async { "data: [DONE]\n\n" }),
    );
    tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });
    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("models.json"),
        json!({
            "providers": {
                "test": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "test-key",
                    "models": [{"id": "test", "name": "Test Model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        fixture.agent_dir.join("settings.json"),
        json!({"defaultProvider": "test", "defaultModel": "test"}).to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/agent/new")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd.to_string_lossy(),
                    "type": "ensure_session",
                    "backend": "quick"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = body["sessionId"].as_str().unwrap().to_string();
    assert!(
        pi_star_core::session::resolve_session_path(
            &pi_star_core::Config::new(
                Some(fixture.agent_dir.clone()),
                Some(fixture.ui_dir.clone())
            )
            .unwrap(),
            &id
        )
        .is_some()
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/agent/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["backend"], "quick");
    let prompt = body["state"]["systemPrompt"].as_str().unwrap();
    assert!(prompt.contains("<tools>"), "{prompt}");
    assert!(prompt.contains("<cwd>"), "{prompt}");
    assert!(prompt.contains("- read: Read file contents"), "{prompt}");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/agent/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"type": "set_tools", "toolNames": ["read"]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // Dropping the idle wrapper makes the next get_tools rebuild the harness
    // from the pi-star:tool-selection entry it just persisted.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/agent/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"type": "set_backend", "backend": "quick"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/agent/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"type": "get_tools"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let tools = body["data"].as_array().unwrap();
    let active: Vec<&str> = tools
        .iter()
        .filter(|tool| tool["active"] == true)
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(active, vec!["read"]);
}

#[tokio::test]
async fn agent_backends_are_listed_in_product_order() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/agent/backends")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body[0]["id"], "rpc");
    assert_eq!(body[0]["name"], "标准 PI (Node.js)");
    assert_eq!(body[1]["id"], "quick");
    assert_eq!(body[1]["name"], "极速 PI (QuickPI)");
}

#[tokio::test]
async fn switching_the_backend_persists_and_routes_to_the_other_registry() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, created) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/agent/new")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd.to_string_lossy(),
                    "type": "ensure_session",
                    "backend": "quick"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(created["backend"], "quick");
    let id = created["sessionId"].as_str().unwrap().to_string();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/agent/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["backend"], "quick");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/agent/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"type":"set_backend","backend":"rpc"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["data"]["backend"], "rpc");

    let config = pi_star_core::Config::new(
        Some(fixture.agent_dir.clone()),
        Some(fixture.ui_dir.clone()),
    )
    .unwrap();
    let path = pi_star_core::session::resolve_session_path(&config, &id).unwrap();
    assert_eq!(
        pi_star_core::agent::backend::session_backend(&path),
        pi_star_core::agent::backend::BackendKind::Rpc
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/agent/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["backend"], "rpc");

    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/agent/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"type":"set_backend","backend":"nope"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn mcp_test_reports_missing_server() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/mcp/test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"scope":"global","name":"missing"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].as_str().unwrap().contains("not found"));
}

#[cfg(unix)]
#[tokio::test]
async fn mcp_test_omits_a_missing_cwd() {
    let fixture = write_fixture();
    // A minimal stdio server: answer `initialize` with id 1, then `tools/list`
    // with id 2, so the test path runs without a network or SDK.
    let script = r#"read init; printf '{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"demo","version":"1"}}}\n'; read note; read list; printf '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo"},{"name":"echo_two"},{"name":"other"}]}}\n'"#;
    std::fs::write(
        fixture.agent_dir.join("mcp.json"),
        json!({"mcpServers": {"demo": {
            "command": "sh",
            "args": ["-c", script],
            "exposure": "direct",
            "toolExposure": {"echo": "hidden", "echo*": "deferred", "ec*": "codemode"},
        }}})
        .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/mcp/test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"scope": "global", "name": "demo"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["result"]["state"], "connected");
    // Per tool: the exact name wins, then the first matching pattern, then the server's exposure.
    assert_eq!(body["result"]["tools"][0]["exposure"], "hidden");
    assert_eq!(body["result"]["tools"][1]["exposure"], "deferred");
    assert_eq!(body["result"]["tools"][2]["exposure"], "direct");
    // No cwd was asked for, so the key is omitted; a null would crash the panel.
    assert!(body["result"].get("cwd").is_none());
}

#[tokio::test]
async fn forbidden_path_is_rejected() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/files/%2Fetc/passwd?type=read")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "Access denied");
}

/// An API key saved while pi is rewriting `auth.json` waits for pi's lock
/// instead of overwriting its edit; the lock is released afterwards.
#[tokio::test]
async fn saving_a_credential_waits_for_the_lock_pi_holds() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let lock = fixture.agent_dir.join("auth.json.lock");
    std::fs::create_dir_all(&lock).unwrap();
    let locked = lock.clone();
    let release = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        std::fs::remove_dir(&locked).unwrap();
    });

    let started = std::time::Instant::now();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/auth/api-key/demo")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"apiKey": "sk-from-pi-star"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(
        started.elapsed() >= std::time::Duration::from_millis(60),
        "the save waited for pi's lock"
    );
    release.await.unwrap();
    assert!(!lock.exists(), "the write releases the lock");
    let auth = std::fs::read_to_string(fixture.agent_dir.join("auth.json")).unwrap();
    assert!(auth.contains("sk-from-pi-star"));
}

/// A session that appears after startup (created by the CLI, or by another
/// window) makes its folder a place the trust and worktree panels may inspect.
/// The startup scan cannot know it, so the listing has to register it.
#[tokio::test]
async fn a_session_created_while_running_allows_its_folder() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let later = fixture.cwd.parent().unwrap().join("later");
    std::fs::create_dir_all(&later).unwrap();
    let sessions = fixture
        .agent_dir
        .join("sessions")
        .join(pi_star_core::config::encode_cwd(&later));
    std::fs::create_dir_all(&sessions).unwrap();
    let now = "2026-01-02T00:00:00.000Z";
    std::fs::write(
        sessions.join(format!("{now}_later-session.jsonl")),
        json!({"type":"session","version":3,"id":"later-session","timestamp":now,"cwd":later.to_string_lossy()})
            .to_string()
            + "\n",
    )
    .unwrap();
    let trust = || {
        Request::builder()
            .uri(format!("/api/project-trust?cwd={}", urlencoding(&later)))
            .body(Body::empty())
            .unwrap()
    };

    let (status, body) = call(app.clone(), trust()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "Access denied");

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri("/api/sessions")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = call(app.clone(), trust()).await;
    assert_eq!(status, StatusCode::OK);
}

fn urlencoding(path: &Path) -> String {
    path.to_string_lossy()
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

#[tokio::test]
async fn git_status_lists_untracked_files() {
    let fixture = write_fixture();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&fixture.cwd)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    };
    git(&["init", "-q"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    git(&["add", "hello.txt"]);
    git(&["commit", "-qm", "initial"]);
    std::fs::write(fixture.cwd.join("changed.txt"), "new file\n").unwrap();
    std::fs::create_dir_all(fixture.cwd.join("site/src")).unwrap();
    std::fs::write(fixture.cwd.join("site/package.json"), "{\n}\n").unwrap();
    std::fs::write(fixture.cwd.join("site/src/index.astro"), "hello\n").unwrap();

    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/git/status?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["isGitRepository"], true);
    assert!(body["files"].as_array().unwrap().iter().any(|file| {
        file["filePath"].as_str().unwrap().ends_with("changed.txt") && file["status"] == "untracked"
    }));
    // The untracked directory is expanded per file, not collapsed into "site".
    let untracked = body["files"].as_array().unwrap();
    assert!(untracked.iter().any(|file| {
        file["filePath"]
            .as_str()
            .unwrap()
            .ends_with("site/package.json")
            && file["kind"] == "file"
    }));
    assert!(untracked.iter().any(|file| {
        file["filePath"]
            .as_str()
            .unwrap()
            .ends_with("site/src/index.astro")
    }));
    assert!(
        !untracked
            .iter()
            .any(|file| file["filePath"].as_str().unwrap().ends_with("/site"))
    );

    let changed = fixture.cwd.join("changed.txt");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/git/diff?cwd={}&path={}",
                urlencoding(&fixture.cwd),
                urlencoding(&changed)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["supported"], true);
    assert_eq!(body["kind"], "text");
    assert_eq!(body["status"], "untracked");
    assert!(body["patch"].as_str().unwrap().contains("+new file"));

    // A file inside an untracked directory gets a scoped diff too.
    let nested = fixture.cwd.join("site/src/index.astro");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/git/diff?cwd={}&path={}",
                urlencoding(&fixture.cwd),
                urlencoding(&nested)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["supported"], true);
    assert_eq!(body["kind"], "text");
    assert_eq!(body["additions"], 1);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/git/untracked?cwd={}&path={}",
                urlencoding(&fixture.cwd),
                urlencoding(&fixture.cwd.join("site"))
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["files"].as_array().unwrap().len(), 2);
    assert_eq!(body["truncated"], false);

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/git/untracked?cwd={}&path={}",
                urlencoding(&fixture.cwd),
                urlencoding(&fixture.cwd.join("changed.txt"))
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "a file is not a directory");

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/worktrees?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["isGit"], true);
    assert_eq!(
        body["currentWorktreePath"],
        fixture.cwd.to_string_lossy().as_ref()
    );
    assert_eq!(body["worktrees"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn password_login_throttles_failures() {
    let fixture = write_fixture();
    let app = router_with_password(&fixture, Some("correct horse")).await;

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/web-auth")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"password":"wrong"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/web-auth")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"password":"wrong again"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(body["retryAfterMs"].as_u64().unwrap() >= 1000);

    let (status, _) = call(
        app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn real_pi_session_fixture_reads_and_forks() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let ui_dir = temp.path().join("ui");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(
        ui_dir.join("index.html"),
        "<!doctype html><title>fixture</title>",
    )
    .unwrap();
    let fixture = include_str!("../../pi-star-core/tests/fixtures/session-with-tool.jsonl")
        .replace(
            "/home/ubuntu/workspace/pi-star/pi-star",
            &cwd.to_string_lossy(),
        );
    let encoded = pi_star_core::config::encode_cwd(&cwd);
    let dir = agent_dir.join("sessions").join(encoded);
    std::fs::create_dir_all(&dir).unwrap();
    let id = "d8612e2c-78c3-4929-90e9-d6b1777b46d6";
    std::fs::write(
        dir.join(format!("2026-01-01T00-00-00.000Z_{id}.jsonl")),
        fixture,
    )
    .unwrap();
    let fixture = Fixture {
        data_dir: temp.path().join("data"),
        agent_dir: agent_dir.clone(),
        ui_dir: ui_dir.clone(),
        session_id: id.to_string(),
        cwd: cwd.clone(),
        _temp: temp,
    };
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{id}?tail=10"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["info"]["id"], id);
    assert_eq!(body["stats"]["toolCalls"], 1);
    assert!(body["context"]["messages"].as_array().unwrap().len() >= 4);
    assert!(body["activeMs"].is_number());
    assert!(body["totalActiveMs"].is_number());
    assert_eq!(body["activeMs"], body["totalActiveMs"]);
    assert!(body["activeSpans"].is_array());

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/sessions/{id}/fork"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let fork_id = body["sessionId"].as_str().unwrap();
    assert_ne!(fork_id, id);
    assert_eq!(body["session"]["relation"]["kind"], "fork");
    assert_eq!(body["session"]["relation"]["originSessionId"], id);
}

#[tokio::test]
async fn fork_into_another_folder_copies_a_session_whose_cwd_is_gone() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let ui_dir = temp.path().join("ui");
    let cwd = temp.path().join("project");
    let target = temp.path().join("moved");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(ui_dir.join("index.html"), "<!doctype html>").unwrap();
    let source_text = include_str!("../../pi-star-core/tests/fixtures/session-with-tool.jsonl")
        .replace(
            "/home/ubuntu/workspace/pi-star/pi-star",
            &cwd.to_string_lossy(),
        );
    let encoded = pi_star_core::config::encode_cwd(&cwd);
    let dir = agent_dir.join("sessions").join(encoded);
    std::fs::create_dir_all(&dir).unwrap();
    let id = "d8612e2c-78c3-4929-90e9-d6b1777b46d6";
    let source_path = dir.join(format!("2026-01-01T00-00-00.000Z_{id}.jsonl"));
    std::fs::write(&source_path, &source_text).unwrap();
    let fixture = Fixture {
        data_dir: temp.path().join("data"),
        agent_dir,
        ui_dir,
        session_id: id.to_string(),
        cwd: cwd.clone(),
        _temp: temp,
    };
    let app = router(&fixture).await;
    std::fs::remove_dir_all(&cwd).unwrap();

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/sessions/{id}/fork"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::json!({"cwd": target}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let new_id = body["sessionId"].as_str().unwrap();
    assert_ne!(new_id, id);
    assert_eq!(body["session"]["cwd"], target.to_string_lossy().as_ref());
    assert_eq!(body["session"]["relation"]["kind"], "fork");
    assert_eq!(body["session"]["relation"]["originSessionId"], id);
    assert_eq!(std::fs::read_to_string(source_path).unwrap(), source_text);

    let encoded_target = pi_star_core::config::encode_cwd(&target);
    assert!(fixture_agent_dir_session_exists(
        &fixture,
        &encoded_target,
        new_id
    ));
}

fn fixture_agent_dir_session_exists(fixture: &Fixture, encoded: &str, id: &str) -> bool {
    let dir = fixture.agent_dir.join("sessions").join(encoded);
    std::fs::read_dir(dir)
        .map(|entries| {
            entries.flatten().any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .ends_with(&format!("_{id}.jsonl"))
            })
        })
        .unwrap_or(false)
}

#[tokio::test]
async fn oauth_login_emits_an_authorization_url() {
    let fixture = write_fixture();
    let state = crate::state::AppState::new_with_paths(
        Some(fixture.agent_dir.clone()),
        Some(fixture.data_dir.clone()),
        Some(fixture.ui_dir.clone()),
        "127.0.0.1",
        None,
    )
    .await
    .unwrap();
    let mut flow = crate::routes::auth::start_flow(state, "anthropic".into())
        .await
        .expect("the Anthropic flow starts");
    let event = tokio::time::timeout(std::time::Duration::from_secs(5), flow.rx.recv())
        .await
        .expect("an auth event before the timeout")
        .expect("a flow event");
    assert_eq!(event["type"], "auth");
    assert!(
        event["url"]
            .as_str()
            .is_some_and(|url| url.contains("claude.ai/oauth/authorize"))
    );

    let app = router(&fixture).await;
    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/auth/login/anthropic")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"token":"missing","code":"x"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn skills_install_and_update_from_a_git_source() {
    let fixture = write_fixture();
    let repo = fixture.cwd.join("skill-repo");
    std::fs::create_dir_all(repo.join("skills/demo")).unwrap();
    std::fs::write(
        repo.join("skills/demo/SKILL.md"),
        "---\nname: demo\ndescription: A demo skill\n---\n# Demo\n",
    )
    .unwrap();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    };
    git(&["init", "-q"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    git(&["add", "."]);
    git(&["commit", "-qm", "skill"]);
    let package = format!("file://{}@demo", repo.to_string_lossy());
    trust_fixture_project(&fixture);
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/skills/install")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "package": package,
                    "scope": "project",
                    "cwd": fixture.cwd.to_string_lossy(),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(fixture.cwd.join(".agents/skills/demo/SKILL.md").exists());
    assert!(fixture.cwd.join("skills-lock.json").exists());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/skills?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let skill = body["skills"]
        .as_array()
        .unwrap()
        .iter()
        .find(|skill| skill["name"] == "demo")
        .expect("installed skill");
    assert!(skill["install"]["versionHash"].as_str().is_some());

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/skills/update")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd.to_string_lossy(),
                    "package": package,
                    "scope": "project",
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["success"], true);
}

#[tokio::test]
async fn plugins_install_update_and_remove_a_local_package() {
    let fixture = write_fixture();
    let plugin = fixture.cwd.join("my-plugin");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(plugin.join("index.js"), "export default {};\n").unwrap();
    let source = plugin.to_string_lossy().into_owned();
    let config = pi_star_core::Config::new(
        Some(fixture.agent_dir.clone()),
        Some(fixture.ui_dir.clone()),
    )
    .unwrap();
    pi_star_core::settings::set_project_trust(&config, &fixture.cwd, true).unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "action": "install",
                    "source": source,
                    "scope": "project",
                    "cwd": fixture.cwd.to_string_lossy(),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(plugin.join("index.js").exists());
    assert!(fixture.cwd.join(".pi/settings.json").exists());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/plugins?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["packages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|package| package["source"] == source)
    );

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "action": "update",
                    "source": source,
                    "scope": "project",
                    "cwd": fixture.cwd.to_string_lossy(),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "action": "remove",
                    "source": source,
                    "scope": "project",
                    "cwd": fixture.cwd.to_string_lossy(),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(plugin.join("index.js").exists());
    assert!(body["packages"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn skills_discover_settings_package_and_auto_sources() {
    let fixture = write_fixture();
    let external = fixture.cwd.join("external-skills");
    std::fs::create_dir_all(external.join("configured")).unwrap();
    std::fs::write(
        external.join("configured/SKILL.md"),
        "---\nname: configured\ndescription: From a settings path\n---\nbody\n",
    )
    .unwrap();
    let project_skill = fixture.cwd.join(".pi/skills/project-one");
    std::fs::create_dir_all(&project_skill).unwrap();
    std::fs::write(
        project_skill.join("SKILL.md"),
        "---\nname: project-one\ndescription: Project skill\n---\nbody\n",
    )
    .unwrap();
    let package_skill = fixture
        .agent_dir
        .join("npm/node_modules/demo-package/skills/packaged");
    std::fs::create_dir_all(&package_skill).unwrap();
    std::fs::write(
        package_skill.join("SKILL.md"),
        "---\nname: packaged\ndescription: Package skill\n---\nbody\n",
    )
    .unwrap();
    std::fs::write(
        fixture.agent_dir.join("settings.json"),
        json!({
            "skills": [external.to_string_lossy()],
            "packages": ["npm:demo-package"]
        })
        .to_string(),
    )
    .unwrap();

    trust_fixture_project(&fixture);
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/skills?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let skills = body["skills"].as_array().unwrap();
    let configured = skills
        .iter()
        .find(|skill| skill["name"] == "configured")
        .expect("settings skill path");
    assert_eq!(configured["sourceInfo"]["source"], "local");
    let project = skills
        .iter()
        .find(|skill| skill["name"] == "project-one")
        .expect("project skill");
    assert_eq!(project["sourceInfo"]["scope"], "project");
    let packaged = skills
        .iter()
        .find(|skill| skill["name"] == "packaged")
        .expect("package skill");
    assert_eq!(packaged["sourceInfo"]["source"], "npm:demo-package");
    assert_eq!(packaged["sourceInfo"]["origin"], "package");
    assert_eq!(body["projectResourcesLoaded"], true);
}

#[tokio::test]
async fn subagent_settings_builtins_workspace_and_profile_fields_match_pi_web() {
    let fixture = write_fixture();
    let workspace = fixture.cwd.join(".agents/agents");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(
        workspace.join("workspace-review.md"),
        "---\nname: workspace-review\ndisplay_name: Workspace review\ndescription: Reviews in the workspace\nload_skills: true\ncodemode: inherit\nmax_turns: 4\nallowed_subagents: [general-purpose]\n---\n\nReview carefully.\n",
    )
    .unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/subagents/settings")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], false);
    assert_eq!(body["maxConcurrent"], 10);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/subagents/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"enabled": true}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], true);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/subagents/profiles?cwd={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let profiles = body["profiles"].as_array().unwrap();
    assert!(
        profiles
            .iter()
            .any(|profile| profile["name"] == "general-purpose" && profile["scope"] == "builtin")
    );
    assert!(
        profiles
            .iter()
            .any(|profile| profile["name"] == "explore" && profile["scope"] == "builtin")
    );
    let workspace_profile = profiles
        .iter()
        .find(|profile| profile["name"] == "workspace-review")
        .expect("workspace profile");
    assert_eq!(workspace_profile["scope"], "workspace");
    assert_eq!(workspace_profile["displayName"], "Workspace review");
    assert_eq!(workspace_profile["loadSkills"], true);
    assert_eq!(workspace_profile["codemode"], "inherit");
    assert_eq!(workspace_profile["maxTurns"], 4);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PATCH")
            .uri("/api/subagents/profiles")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cwd": fixture.cwd, "scope": "builtin", "name": "explore", "enabled": false})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["profile"]["enabled"], false);

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/subagents/profiles?cwd={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let explore = body["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|profile| profile["name"] == "explore")
        .unwrap();
    assert_eq!(explore["enabled"], false);
}

#[tokio::test]
async fn plugins_discover_resources_and_toggle_in_bulk() {
    let fixture = write_fixture();
    let package = fixture.agent_dir.join("npm/node_modules/demo-plugin");
    std::fs::create_dir_all(package.join("skills/one")).unwrap();
    std::fs::create_dir_all(package.join("extensions")).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"name": "demo-plugin", "version": "1.2.3", "description": "Demo plugin"})
            .to_string(),
    )
    .unwrap();
    std::fs::write(
        package.join("skills/one/SKILL.md"),
        "---\nname: one\ndescription: One\n---\nbody\n",
    )
    .unwrap();
    std::fs::write(package.join("extensions/hello.js"), "export default {};\n").unwrap();
    std::fs::create_dir_all(fixture.agent_dir.join("extensions")).unwrap();
    std::fs::write(
        fixture.agent_dir.join("extensions/standalone.js"),
        "export default {};\n",
    )
    .unwrap();
    std::fs::write(
        fixture.agent_dir.join("settings.json"),
        json!({"packages": ["npm:demo-plugin"]}).to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/plugins?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let package = body["packages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|package| package["source"] == "npm:demo-plugin")
        .expect("configured package");
    assert_eq!(package["status"], "loaded");
    assert_eq!(package["packageName"], "demo-plugin");
    assert_eq!(package["version"], "1.2.3");
    assert_eq!(package["counts"]["skills"], 1);
    assert_eq!(package["counts"]["extensions"], 1);
    assert!(
        package["resources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|resource| resource["kind"] == "skill" && resource["name"] == "one")
    );
    assert!(
        body["standaloneExtensions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|extension| extension["name"] == "standalone")
    );
    assert_eq!(body["totals"]["skills"], 1);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "action": "disable",
                    "packages": [{"source": "npm:demo-plugin", "scope": "global"}]
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["results"][0]["source"], "npm:demo-plugin");
    assert_eq!(body["packages"][0]["disabled"], true,);
    let stored: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.agent_dir.join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(stored["packages"][0]["extensions"], json!([]));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "action": "enable",
                    "packages": [{"source": "npm:demo-plugin", "scope": "global"}]
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["packages"][0]["disabled"], false);
    let stored: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.agent_dir.join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(stored["packages"][0], json!("npm:demo-plugin"));

    // A standalone extension listed for the scope switches through the scope's
    // settings extensions override; unknown paths are refused without writing.
    let extension_path = fixture
        .agent_dir
        .join("extensions/standalone.js")
        .to_string_lossy()
        .into_owned();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "action": "disable-extension",
                    "path": extension_path,
                    "scope": "global"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let extension = body["standaloneExtensions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|extension| extension["path"] == extension_path)
        .expect("standalone extension");
    assert_eq!(extension["enabled"], false);
    let stored: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.agent_dir.join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(stored["extensions"], json!(["-extensions/standalone.js"]));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "action": "enable-extension",
                    "path": extension_path,
                    "scope": "global"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let extension = body["standaloneExtensions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|extension| extension["path"] == extension_path)
        .expect("standalone extension");
    assert_eq!(extension["enabled"], true);
    let stored: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.agent_dir.join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(stored["extensions"], json!(["+extensions/standalone.js"]));

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/plugins")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "action": "disable-extension",
                    "path": fixture.agent_dir.join("extensions/missing.js").to_string_lossy(),
                    "scope": "global"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
}

#[tokio::test]
async fn mcp_oauth_discovers_registers_and_stores_tokens() {
    use axum::routing::{get, post};

    // The discovery payload must point at this listener, so build it after bind.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let oauth = axum::Router::new()
        .route(
            "/.well-known/oauth-authorization-server",
            get(move || async move {
                axum::Json(json!({
                    "authorization_endpoint": format!("http://127.0.0.1:{port}/authorize"),
                    "token_endpoint": format!("http://127.0.0.1:{port}/token"),
                    "registration_endpoint": format!("http://127.0.0.1:{port}/register"),
                    "scopes_supported": ["mcp"],
                }))
            }),
        )
        .route(
            "/register",
            post(|| async {
                axum::Json(json!({"client_id": "client-1", "client_secret": "secret-1"}))
            }),
        )
        .route(
            "/token",
            post(|| async {
                axum::Json(json!({
                    "access_token": "access-1",
                    "refresh_token": "refresh-1",
                    "token_type": "Bearer",
                    "expires_in": 3600
                }))
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, oauth).await;
    });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("mcp.json"),
        json!({"mcpServers": {"demo": {"url": format!("http://127.0.0.1:{port}/mcp")}}})
            .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/mcp/sign-in")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"scope": "global", "name": "demo"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["phase"], "authorize");
    let flow_id = body["flowId"].as_str().unwrap();
    let auth_url = reqwest::Url::parse(body["authorizationUrl"].as_str().unwrap()).unwrap();
    let state = auth_url
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .unwrap();

    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/mcp/sign-in/{flow_id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"redirectUrl": format!("http://localhost/callback?code=abc&state={state}")})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["phase"], "done");
    let auth: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.agent_dir.join("mcp-auth.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        auth["mcp__demo|http://127.0.0.1:".to_string() + &port.to_string() + "/mcp"]["tokens"]["access_token"],
        "access-1"
    );
}

#[tokio::test]
async fn debug_snapshot_has_the_shape_the_panel_renders() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/agent/debug")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["now"].is_number(),
        "now is epoch ms, not a timestamp string"
    );
    let server = &body["server"];
    assert!(server["startedAt"].is_number());
    assert!(server["idleTimeoutMs"].is_number());
    assert!(server["heartbeatMs"].is_number());
    assert!(server["wrappers"]["alive"].is_number());
    assert!(server["eventStreams"]["total"].is_number());
    assert!(server["sseTotal"].is_number());
    assert!(server["pages"].is_array());
    assert!(server["fileWatches"].is_number());
    assert!(server["terminals"]["count"].is_number());
    assert!(body["sessions"].is_array());
    assert!(body["session"].is_null());

    let (status, detail) = call(
        app,
        Request::builder()
            .uri(format!("/api/agent/debug?session={}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let session = &detail["session"];
    assert_eq!(session["sessionId"], fixture.session_id);
    assert!(session["eventStreams"].is_array());
    assert!(session["subagents"]["runs"].is_array());
    assert!(session["subagents"]["notifications"].is_array());
    assert!(session["providers"].is_array());
}

#[tokio::test]
async fn models_config_refuses_an_invalid_image_limit() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let body = json!({
        "providers": {
            "gateway": {
                "models": [{
                    "id": "vision",
                    "inputLimits": { "images": { "resize": { "maxBytes": 1.5 } } }
                }]
            }
        }
    });
    let (status, reply) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/models-config")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        reply["error"],
        "Image size limit of gateway/vision must be a positive whole number of bytes"
    );

    let good = json!({
        "providers": {
            "gateway": {
                "models": [{
                    "id": "vision",
                    "inputLimits": { "images": { "resize": { "maxBytes": 524288 } } }
                }]
            }
        }
    });
    let (status, reply) = call(
        app,
        Request::builder()
            .method("PUT")
            .uri("/api/models-config")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(good.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply["success"], true);
}

async fn post_json_body(app: axum::Router, uri: &str, body: Value) -> (StatusCode, Value) {
    call(
        app,
        Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap(),
    )
    .await
}

fn json_artifact_leftovers(agent_dir: &Path) -> Vec<String> {
    std::fs::read_dir(agent_dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".models.json-") || name == "models.json.lock")
        .collect()
}

#[tokio::test]
async fn local_provider_probe_only_contacts_fixed_loopback_presets() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let fixture = write_fixture();
    let app = router(&fixture).await;

    // A reachable listener the probe must never contact, even when the request
    // body and query ask for it.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let trap_addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let trap_hits = hits.clone();
    let trap = axum::Router::new().route(
        "/v1/models",
        axum::routing::get(move || {
            let hits = trap_hits.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                axum::Json(json!({"data": []}))
            }
        }),
    );
    let trap_handle = tokio::spawn(async move {
        axum::serve(listener, trap).await.unwrap();
    });

    let started = std::time::Instant::now();
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/local-providers/probe?baseUrl=http://{trap_addr}"
            ))
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, "Bearer sk-probe-never-sent")
            .body(Body::from(
                json!({
                    "baseUrl": format!("http://{trap_addr}"),
                    "host": trap_addr.ip().to_string(),
                    "port": trap_addr.port(),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(
        started.elapsed() < std::time::Duration::from_millis(3_500),
        "probe must stay within its total timeout"
    );
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "probe contacted a client target"
    );
    assert!(body["candidates"].is_array());
    let results = body["results"].as_array().unwrap();
    assert_eq!(results.len(), 5);
    let allowed: std::collections::HashSet<&str> = [
        "http://127.0.0.1:11434",
        "http://127.0.0.1:1234",
        "http://127.0.0.1:8080",
        "http://127.0.0.1:8000",
        "http://127.0.0.1:30000",
    ]
    .into_iter()
    .collect();
    for result in results {
        let base_url = result["baseUrl"].as_str().unwrap();
        assert!(allowed.contains(base_url), "unexpected target {base_url}");
        assert!(result["reachable"].is_boolean());
        assert!(result["kind"].is_string());
    }
    for candidate in body["candidates"].as_array().unwrap() {
        let base_url = candidate["baseUrl"].as_str().unwrap();
        assert!(
            allowed.contains(base_url),
            "unexpected candidate {base_url}"
        );
        assert!(candidate["modelCount"].is_u64());
        assert!(candidate["models"].is_array());
    }
    assert!(!body.to_string().contains("sk-probe-never-sent"));
    assert!(!body.to_string().contains(&trap_addr.port().to_string()));
    trap_handle.abort();
}

#[tokio::test]
async fn models_config_connect_creates_merges_and_preserves_a_single_provider() {
    let fixture = write_fixture();
    let models_path = fixture.agent_dir.join("models.json");
    let initial = json!({
        "providers": {
            "existing": {
                "api": "openai-completions",
                "baseUrl": "http://other.test/v1",
                "models": [{"id": "other-model", "name": "Other"}]
            }
        }
    });
    std::fs::write(
        &models_path,
        serde_json::to_string_pretty(&initial).unwrap(),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&models_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let app = router(&fixture).await;

    // New provider: no API key is required for a local endpoint.
    let create_body = json!({
        "intent": "local",
        "id": "local-test",
        "name": "Local Test",
        "api": "openai-completions",
        "baseUrl": "http://LOCALHOST:11434/",
        "compat": {"sendSessionAffinityHeaders": true},
        "models": [{
            "id": "llama3",
            "name": "Llama 3",
            "contextWindow": 8192,
            "samplingParams": {"temperature": 0.2}
        }]
    });
    let (status, created) =
        post_json_body(app.clone(), "/api/models-config/connect", create_body).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["providerId"], "local-test");
    assert_eq!(created["status"], "created");
    assert_eq!(created["created"], true);
    assert_eq!(created["provider"]["name"], "Local Test");
    assert_eq!(created["provider"]["baseUrl"], "http://localhost:11434");
    assert_eq!(created["provider"]["api"], "openai-completions");
    assert_eq!(
        created["provider"]["compat"]["sendSessionAffinityHeaders"],
        true
    );
    assert!(created["provider"].get("apiKey").is_none());

    let on_disk: Value =
        serde_json::from_str(&std::fs::read_to_string(&models_path).unwrap()).unwrap();
    assert_eq!(
        on_disk["providers"]["existing"],
        initial["providers"]["existing"]
    );
    assert_eq!(
        on_disk["providers"]["local-test"]["models"][0]["id"],
        "llama3"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&models_path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }
    assert!(json_artifact_leftovers(&fixture.agent_dir).is_empty());

    // Same normalized Base URL under another id/path spelling: reuse the same
    // provider, append missing models and keep every existing field.
    let merge_body = json!({
        "id": "different-id",
        "name": "Attempted Name",
        "api": "anthropic-messages",
        "baseUrl": "http://localhost:11434",
        "apiKey": "sk-merge-key",
        "models": [
            {
                "id": "llama3",
                "name": "Attempted Overwrite",
                "contextWindow": 1,
                "samplingParams": {"temperature": 9}
            },
            {"id": "qwen2.5", "name": "Qwen"}
        ],
        "headers": {"X-Test": "1"},
        "compat": {
            "thinkingFormat": "deepseek",
            "sendSessionAffinityHeaders": false
        }
    });
    let (status, merged) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        merge_body.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{merged}");
    assert_eq!(merged["providerId"], "local-test");
    assert_eq!(merged["status"], "merged");
    assert_eq!(merged["created"], false);
    assert_eq!(merged["provider"]["name"], "Local Test");
    assert_eq!(merged["provider"]["api"], "openai-completions");
    assert_eq!(merged["provider"]["baseUrl"], "http://localhost:11434");
    let models = merged["provider"]["models"].as_array().unwrap();
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["name"], "Llama 3");
    assert_eq!(models[0]["contextWindow"], 8192);
    assert_eq!(models[0]["samplingParams"]["temperature"], 0.2);
    assert_eq!(models[1]["id"], "qwen2.5");
    assert_eq!(merged["provider"]["headers"]["X-Test"], "1");
    assert_eq!(
        merged["provider"]["compat"]["sendSessionAffinityHeaders"],
        true
    );
    assert_eq!(merged["provider"]["compat"]["thinkingFormat"], "deepseek");
    assert_eq!(merged["provider"]["apiKey"], "sk-merge-key");

    // Repeating the same connect is idempotent, down to the written bytes.
    let before_repeat = std::fs::read_to_string(&models_path).unwrap();
    let (status, repeated) =
        post_json_body(app.clone(), "/api/models-config/connect", merge_body).await;
    assert_eq!(status, StatusCode::OK, "{repeated}");
    assert_eq!(repeated["providerId"], "local-test");
    assert_eq!(repeated["provider"]["models"].as_array().unwrap().len(), 2);
    assert_eq!(
        std::fs::read_to_string(&models_path).unwrap(),
        before_repeat
    );

    // Same id at a different endpoint gets a suffixed id instead of merging
    // two unrelated addresses or touching the existing provider.
    let (status, suffixed) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "local-test",
            "baseUrl": "http://localhost:9999",
            "models": [{"id": "local-model"}]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{suffixed}");
    assert_eq!(suffixed["providerId"], "local-test-2");
    assert_eq!(suffixed["status"], "created");
    assert_eq!(suffixed["provider"]["baseUrl"], "http://localhost:9999");
    let on_disk: Value =
        serde_json::from_str(&std::fs::read_to_string(&models_path).unwrap()).unwrap();
    assert_eq!(
        on_disk["providers"]["local-test"]["baseUrl"],
        "http://localhost:11434"
    );
    assert_eq!(
        on_disk["providers"]["existing"],
        initial["providers"]["existing"]
    );
    assert!(json_artifact_leftovers(&fixture.agent_dir).is_empty());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&models_path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }
}

#[tokio::test]
async fn models_config_connect_rejects_invalid_entries_without_modifying_models_json() {
    let fixture = write_fixture();
    let models_path = fixture.agent_dir.join("models.json");
    let original = "{\n  \"providers\": {\n    \"existing\": {\n      \"api\": \"openai-completions\",\n      \"baseUrl\": \"http://other.test/v1\",\n      \"models\": [{\"id\": \"m\"}]\n    }\n  }\n}\n";
    std::fs::write(&models_path, original).unwrap();
    let app = router(&fixture).await;
    let secret = "sk-very-secret-key-value-12345";

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({"id": "empty"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "empty_provider");
    assert_eq!(reply["provider"], "empty");
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("needs a Base URL or at least one model")
    );
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "oauth-provider",
            "api": "oauth",
            "apiKey": secret,
            "models": [{"id": "m"}]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "missing_base_url");
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("needs a Base URL")
    );
    assert!(!reply.to_string().contains(secret));
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "bad-params",
            "baseUrl": "http://127.0.0.1:11434",
            "apiKey": secret,
            "models": [{"id": "m", "samplingParams": "not-an-object"}]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "invalid_provider");
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("samplingParams of bad-params/m must be a JSON object")
    );
    assert!(!reply.to_string().contains(secret));
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "bad-image",
            "baseUrl": "http://127.0.0.1:11434",
            "apiKey": secret,
            "models": [{
                "id": "vision",
                "inputLimits": {"images": {"resize": {"maxBytes": 1.5}}}
            }]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "invalid_provider");
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("Image size limit of bad-image/vision")
    );
    assert!(!reply.to_string().contains(secret));
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "bad-url",
            "baseUrl": "not a url",
            "apiKey": secret
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "invalid_base_url");
    assert!(!reply.to_string().contains(secret));
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);

    let (status, reply) = post_json_body(
        app.clone(),
        "/api/models-config/connect",
        json!({
            "id": "bad-model",
            "baseUrl": "http://127.0.0.1:11434",
            "apiKey": secret,
            "models": [{"id": " "}]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
    assert_eq!(reply["code"], "invalid_model");
    assert!(!reply.to_string().contains(secret));
    assert_eq!(std::fs::read_to_string(&models_path).unwrap(), original);
    assert!(json_artifact_leftovers(&fixture.agent_dir).is_empty());
}

#[tokio::test]
async fn manifest_is_json_and_skill_content_accepts_file_path() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/manifest.webmanifest")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Pi Star");
    assert_eq!(body["start_url"], "/");
    assert_eq!(body["icons"].as_array().unwrap().len(), 3);

    let skill_dir = fixture.agent_dir.join("skills").join("fixture");
    std::fs::create_dir_all(&skill_dir).unwrap();
    let skill = skill_dir.join("SKILL.md");
    std::fs::write(&skill, "---\nname: Fixture\n---\n\n# Fixture skill\n").unwrap();
    let reference = skill_dir.join("reference.md");
    std::fs::write(&reference, "# Reference\n").unwrap();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/skills/content?cwd={}&filePath={}",
                urlencoding(&fixture.cwd),
                urlencoding(&skill)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["content"].as_str().unwrap().contains("Fixture skill"));

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/skills/content?cwd={}&filePath={}&document=reference.md",
                urlencoding(&fixture.cwd),
                urlencoding(&skill)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["content"], "# Reference\n");
}

#[tokio::test]
async fn mcp_overview_has_the_codemode_shape_the_panel_reads() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/mcp")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["mcp"]["available"], true);
    assert_eq!(body["codemode"]["sandbox"]["state"], "not-checked");
    assert!(body["codemode"]["preference"].is_string());
    assert!(body["codemode"]["mode"]["value"].is_string());
    assert_eq!(
        body["codemode"]["mode"]["settingsPath"],
        fixture
            .agent_dir
            .join("settings.json")
            .to_string_lossy()
            .as_ref()
    );
    assert_eq!(body["codemode"]["inlineBudget"]["default"], 3000);
    assert_eq!(body["codemode"]["inlineBudget"]["max"], 1_000_000);
}

fn fixture_session_path(fixture: &Fixture) -> PathBuf {
    fixture
        .agent_dir
        .join("sessions")
        .join(pi_star_core::config::encode_cwd(&fixture.cwd))
        .join(format!(
            "2026-01-01T00-00-00.000Z_{}.jsonl",
            fixture.session_id
        ))
}

#[tokio::test]
async fn agent_bash_output_requires_a_referenced_temp_file() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let name = format!("pi-bash-{}.log", uuid::Uuid::new_v4().simple());
    let output = std::env::temp_dir().join(name);
    std::fs::write(&output, "full bash output\nsecond line\n").unwrap();

    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(fixture_session_path(&fixture))
        .unwrap();
    writeln!(
        file,
        "{}",
        json!({
            "type": "message", "id": "bash-1", "parentId": "a1", "timestamp": "2026-01-01T00:00:00.000Z",
            "message": {
                "role": "bashExecution", "command": "echo full", "output": "full",
                "fullOutputPath": output.to_string_lossy(), "exitCode": 0
            }
        })
    )
    .unwrap();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/agent/{}/bash-output?path={}",
                fixture.session_id,
                urlencoding(&output)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["data"]["output"]
            .as_str()
            .unwrap()
            .contains("second line")
    );

    let other = std::env::temp_dir().join(format!("pi-bash-{}.log", uuid::Uuid::new_v4().simple()));
    std::fs::write(&other, "not referenced\n").unwrap();
    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/agent/{}/bash-output?path={}",
                fixture.session_id,
                urlencoding(&other)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let _ = std::fs::remove_file(output);
    let _ = std::fs::remove_file(other);
}

#[tokio::test]
async fn skills_check_reports_an_unsupported_lock_entry() {
    let fixture = write_fixture();
    trust_fixture_project(&fixture);
    let app = router(&fixture).await;
    let skill_dir = fixture.cwd.join(".pi").join("skills").join("check");
    std::fs::create_dir_all(&skill_dir).unwrap();
    std::fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: check\ndescription: fixture\n---\n\n# Check\n",
    )
    .unwrap();
    std::fs::write(
        fixture.cwd.join("skills-lock.json"),
        json!({
            "version": 1,
            "skills": {
                "check": {
                    "source": "owner/repo",
                    "sourceType": "github",
                    "ref": "HEAD",
                    "computedHash": "abc123"
                }
            }
        })
        .to_string(),
    )
    .unwrap();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/skills/check")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd,
                    "package": "owner/repo@check",
                    "scope": "project"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["updates"][0]["state"], "unsupported");
    assert_eq!(body["updates"][0]["package"], "owner/repo@check");

    let skill_file = skill_dir.join("SKILL.md");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PATCH")
            .uri("/api/skills")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cwd": fixture.cwd, "filePath": skill_file, "disableModelInvocation": true})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["success"], true);
    assert!(
        std::fs::read_to_string(&skill_file)
            .unwrap()
            .contains("disable-model-invocation: true")
    );

    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/skills/check")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cwd": fixture.cwd, "package": "owner/repo@check"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn models_refresh_and_tools_settings_keep_their_contract() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/tools/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"codemode": "always", "codemodeMode": "only", "codemodeInlineBudget": 1234})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["codemode"], "always");
    assert_eq!(body["codemodeMode"]["value"], "only");
    assert_eq!(body["codemodeInlineBudget"]["value"], 1234);

    // Built-in tools are the global defaultTools, written against pi's
    // defaults so +codemode and other entries stay.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/tools/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"builtinTools": ["read", "grep"]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["builtinTools"], json!(["read", "grep"]));
    assert_eq!(body["codemode"], "always");
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/tools/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"builtinTools": ["read", "not-a-tool"]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The global proxy: saved as pi's settings.json key, displayed without
    // credentials, and refused when it is not a proxy URL.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/http-proxy")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"enabled": true, "httpProxy": "socks5://user:secret@127.0.0.1:1080"})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], true);
    assert_eq!(body["displayAddress"], "socks5://127.0.0.1:1080");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("GET")
            .uri("/api/http-proxy")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["displayAddress"], "socks5://127.0.0.1:1080");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/http-proxy")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"enabled": true, "httpProxy": "ftp://x"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["reason"], "invalid-proxy");
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/http-proxy")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"enabled": false}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], false);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/notices")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cacheMisses": true, "reasoningDrops": true}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cacheMisses"], true);
    assert_eq!(body["reasoningDrops"], true);
    assert_eq!(body["cacheWarming"], false);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/notices")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cacheMisses"], true);
    assert_eq!(body["compactionCosts"], false);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/queue-modes")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"steeringMode": "all"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["steeringMode"], "all");
    assert_eq!(body["followUpMode"], "one-at-a-time");

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/queue-modes")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"steeringMode": "sometimes"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PUT")
            .uri("/api/subagents/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"maxConcurrent": 3}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["maxConcurrent"], 3);

    // The model list comes from the global config: a cwd outside the allowed
    // roots (a pinned project with no sessions yet) must still list models.
    let outside_roots = fixture._temp.path().to_string_lossy().into_owned();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/models?cwd={}",
                urlencoding(Path::new(&outside_roots))
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["models"].is_object());

    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/models/enabled")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["providers"].is_array());
    assert!(body["availableTotal"].is_number());
}

#[tokio::test]
async fn session_rename_search_stats_and_delete() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("PATCH")
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"name": "Renamed fixture"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["info"]["name"], "Renamed fixture");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/sessions/search?q=hello%20fixture")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["results"].as_array().unwrap().iter().any(|result| {
        result.pointer("/session/id").and_then(Value::as_str) == Some(fixture.session_id.as_str())
    }));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/sessions/stats")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"ids": [fixture.session_id]}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["stats"][fixture.session_id.as_str()]["totalActiveMs"].is_number());
    assert!(body["stats"][fixture.session_id.as_str()]["activeMs"].is_number());
    assert!(body["stats"][fixture.session_id.as_str()]["activeSpans"].is_array());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/sessions/{}/auto-name", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!body["title"].as_str().unwrap().is_empty());

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn cwd_browse_create_and_misc_reports() {
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/home")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["home"].as_str().unwrap().starts_with('/'));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/cwd/browse?path={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["path"], fixture.cwd.to_string_lossy().as_ref());
    assert!(body["homePath"].is_string() || body["homePath"].is_null());
    assert!(body["directories"].is_array());

    let hidden_dir = fixture.cwd.join(".hidden-project");
    std::fs::create_dir_all(&hidden_dir).unwrap();
    let visible_dir = fixture.cwd.join("visible-child");
    std::fs::create_dir_all(&visible_dir).unwrap();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/cwd/browse?path={}&showHidden=0",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["directories"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["name"] != ".hidden-project")
    );
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/cwd/browse?path={}&showHidden=1",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["directories"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == ".hidden-project")
    );
    let visible = body["directories"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == "visible-child")
        .expect("visible child directory");
    assert!(visible["modifiedMs"].is_u64());

    let new_dir = format!("created-{}", uuid::Uuid::new_v4().simple());
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/cwd/browse")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"path": fixture.cwd, "name": new_dir}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(std::path::Path::new(body["path"].as_str().unwrap()).is_dir());
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/cwd/browse")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"path": fixture.cwd, "name": new_dir}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/cwd/validate")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"cwd": fixture.cwd}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cwd"], fixture.cwd.to_string_lossy().as_ref());
    assert!(body["projectKey"].is_string());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/open-in-explorer")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["platform"].is_string());

    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/web-auth")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], false);
    assert_eq!(body["authenticated"], true);
}

#[tokio::test]
async fn terminal_create_get_and_kill() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/terminal")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cwd": fixture.cwd, "cols": 80, "rows": 24}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = body["id"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 32);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/terminal/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cwd"], fixture.cwd.to_string_lossy().as_ref());

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/terminal/{id}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"type": "resize", "cols": 100, "rows": 30}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/terminal/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!("/api/terminal/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn mcp_config_is_listed_and_auth_keys_round_trip() {
    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("mcp.json"),
        json!({
            "mcpServers": {
                "demo": {"command": "echo", "args": ["hello"], "env": {"TOKEN": "secret"}}
            }
        })
        .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/mcp?cwd={}", urlencoding(&fixture.cwd)))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["servers"][0]["name"], "demo");
    assert_eq!(body["servers"][0]["scope"], "global");
    assert_eq!(body["servers"][0]["transport"], "stdio");
    assert_eq!(body["servers"][0]["envNames"][0], "TOKEN");
    assert_eq!(body["servers"][0]["command"], "echo");
    // The SDK's default, not an unknown "default": the panel translates this value.
    assert_eq!(body["servers"][0]["exposure"], "codemode");
    // An absent url is left out, never sent as null (the panel reads it as a
    // string and would crash).
    assert!(body["servers"][0].get("url").is_none());
    assert!(
        body["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["exists"] == true)
    );

    std::fs::create_dir_all(fixture.cwd.join(".pi")).unwrap();
    std::fs::write(
        fixture.cwd.join(".pi").join("mcp.json"),
        json!({"mcpServers": {"project-demo": {"command": "echo"}}}).to_string(),
    )
    .unwrap();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/project-trust?cwd={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["requiresTrust"], true);
    assert_eq!(body["trusted"], false);
    assert_eq!(body["mcpServers"][0]["name"], "project-demo");
    assert!(body["mcpServers"][0].get("url").is_none());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/project-trust")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"cwd": fixture.cwd, "trusted": true}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["trusted"], true);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/auth/api-key/openai")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"apiKey": "sk-test-fixture"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/auth/providers")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let api_key = body["apiKeyProviders"].as_array().unwrap();
    // The exact count follows the bundled pi catalog, which a debug build only
    // finds when the runtime is staged; what this test is about is the key.
    let ids = api_key
        .iter()
        .map(|provider| provider["id"].as_str().unwrap_or_default())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(ids.len(), api_key.len(), "one row per provider");
    assert!(ids.contains("openai"));
    assert!(
        api_key
            .iter()
            .any(|provider| { provider["id"] == "openai" && provider["configured"] == true })
    );
    assert!(api_key.iter().any(|provider| provider["id"] == "google"));
    assert!(api_key.iter().any(|provider| provider["id"] == "groq"));
    assert!(api_key.iter().any(|provider| provider["id"] == "typesafe"));
    let oauth = body["oauthProviders"].as_array().unwrap();
    assert_eq!(oauth.len(), 9);
    assert!(oauth.iter().any(|provider| {
        provider["id"] == "openai-codex" && provider["name"] == "ChatGPT Plus/Pro (legacy)"
    }));
    assert!(oauth.iter().any(|provider| provider["id"] == "anthropic"));
    assert_eq!(body["providerNames"]["radius"], "Radius");

    let (status, _) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri("/api/auth/api-key/openai")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let auth = std::fs::read_to_string(fixture.agent_dir.join("auth.json")).unwrap();
    assert!(!auth.contains("sk-test-fixture"));
}

fn catalog_fixture() -> Value {
    json!({
        "demo": {
            "name": "Demo",
            "api": "https://api.demo.test",
            "models": {
                "demo-large": {
                    "id": "demo-large", "name": "Demo Large", "reasoning": true,
                    "modalities": {"input": ["text", "image"]},
                    "limit": {"context": 128000, "output": 8192},
                    "cost": {"input": 1, "output": 2, "cache_read": 0.1, "cache_write": 0}
                }
            }
        }
    })
}

#[tokio::test]
async fn a_stored_api_key_that_does_not_resolve_is_reported_unresolved() {
    let fixture = write_fixture();
    // A key command that fails leaves pi's requests unauthenticated (#12164).
    std::fs::write(
        fixture.agent_dir.join("auth.json"),
        json!({
            "openai": {"type": "api_key", "key": "!exit 1"},
            "anthropic": {"type": "api_key", "key": "sk-literal"},
        })
        .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/auth/providers")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let find = |id: &str| -> Value {
        body["apiKeyProviders"]
            .as_array()
            .unwrap()
            .iter()
            .find(|provider| provider["id"] == id)
            .cloned()
            .unwrap_or(Value::Null)
    };
    let openai = find("openai");
    assert_eq!(openai["configured"], false);
    assert_eq!(openai["unresolved"], true);
    assert_eq!(openai["source"], "stored");
    let anthropic = find("anthropic");
    assert_eq!(anthropic["configured"], true);
    assert!(anthropic.get("unresolved").is_none());
}

#[tokio::test]
async fn model_discovery_hands_the_upstream_listing_over_whole() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new()
        .route(
            "/v1/models",
            axum::routing::get(|| async {
                axum::Json(json!({
                    "object": "list",
                    "data": [{
                        "id": "deepseek-v4.1-flash-1017",
                        "context_length": 1_000_000,
                        "max_output_tokens": 384_000,
                        "supports_reasoning": true,
                        "effort": {"default_level": "high", "supported_levels": ["low", "high", "max"]},
                        "input_modalities": ["text", "image"]
                    }]
                }))
            }),
        )
        .route(
            "/empty/v1/models",
            axum::routing::get(|| async { axum::Json(json!({"data": []})) }),
        );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });
    let fixture = write_fixture();
    let app = router(&fixture).await;

    // The capabilities travel to the browser, which reads every gateway's
    // spelling of them (lib/model-discovery.ts); this route must not drop them.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/models-config/discover")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "providerName": "gateway",
                    "provider": {"baseUrl": format!("http://{addr}"), "api": "openai-completions"}
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let model = &body["listing"]["data"][0];
    assert_eq!(model["input_modalities"][1], "image");
    assert_eq!(model["effort"]["supported_levels"][2], "max");
    assert_eq!(body["endpoint"], format!("http://{addr}/v1/models"));

    // An upstream listing with no models is refused rather than shown as empty.
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/models-config/discover")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "providerName": "empty",
                    "provider": {"baseUrl": format!("http://{addr}/empty"), "api": "openai-completions"}
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(body["error"], "No models found in the upstream response");

    handle.abort();
}

#[tokio::test]
async fn model_catalog_refresh_and_app_update_use_the_remote_feed() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new()
        .route(
            "/api.json",
            axum::routing::get(|| async { axum::Json(catalog_fixture()) }),
        )
        .route(
            "/release",
            axum::routing::get(|| async {
                axum::Json(json!({
                    "version": "9.9.9",
                    "html_url": "https://example.test/releases/9.9.9"
                }))
            }),
        );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });

    // SAFETY: this test owns the only readers of these variables while it runs;
    // tests that read them only check their shapes.
    unsafe {
        std::env::set_var("PI_MODELS_DEV_URL", format!("http://{addr}/api.json"));
        std::env::set_var("PI_STAR_UPDATE_URL", format!("http://{addr}/release"));
    }
    let fixture = write_fixture();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri("/api/models-config/catalog?q=demo-large&provider=demo&baseUrl=https%3A%2F%2Fapi.demo.test&limit=10")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["models"][0]["key"], "demo/demo-large");
    assert_eq!(body["recommendation"]["metadataMethod"], "provider");
    assert_eq!(body["recommendation"]["preset"]["name"], "Demo Large");
    assert_eq!(body["recommendation"]["price"]["status"], "reliable");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/models/refresh")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"provider": "demo"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["completed"], true);
    assert_eq!(body["changed"], true);
    let store = std::fs::read_to_string(fixture.agent_dir.join("models-store.json")).unwrap();
    assert!(store.contains("demo-large"));
    assert!(store.contains("128000"));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/models/refresh")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"provider": "demo"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["completed"], true);
    assert_eq!(body["changed"], false);

    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/app-update")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["latestVersion"], "9.9.9");
    assert_eq!(body["updateAvailable"], true);
    assert_eq!(body["releaseUrl"], "https://example.test/releases/9.9.9");

    unsafe {
        std::env::remove_var("PI_MODELS_DEV_URL");
        std::env::remove_var("PI_STAR_UPDATE_URL");
    }
    handle.abort();
}

#[tokio::test]
async fn stale_model_refresh_fetches_a_provider_once_until_it_goes_stale_again() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let server_hits = hits.clone();
    let server = axum::Router::new().route(
        "/v1/models",
        axum::routing::get(move || {
            let hits = server_hits.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                axum::Json(json!({"data": [{"id": "fresh-one"}]}))
            }
        }),
    );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });

    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("models.json"),
        json!({
            "providers": {
                "local-test": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "test-key",
                    "models": [{"id": "old-model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/models/refresh")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"stale": true}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["completed"], true);
    assert_eq!(body["changed"], true);
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    let store = std::fs::read_to_string(fixture.agent_dir.join("models-store.json")).unwrap();
    assert!(store.contains("fresh-one"));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/models/refresh")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"stale": true}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["changed"], false);
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    // An explicit provider refresh bypasses the freshness window.
    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/models/refresh")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"provider": "local-test"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hits.load(Ordering::SeqCst), 2);

    handle.abort();
}

#[tokio::test]
async fn auto_name_uses_the_configured_model_and_reports_usage() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|| async {
            (
                [(header::CONTENT_TYPE, "text/event-stream")],
                "data: {\"choices\":[{\"delta\":{\"content\":\"Fixture Title\"}}]}\n\n\
                 data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3}}\n\n\
                 data: [DONE]\n\n",
            )
        }),
    );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });

    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("models.json"),
        json!({
            "providers": {
                "test": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "test-key",
                    "models": [{"id": "test", "name": "Test Model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        fixture.agent_dir.join("settings.json"),
        json!({"defaultProvider": "test", "defaultModel": "test"}).to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/sessions/{}/auto-name", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["title"], "Fixture Title");
    assert_eq!(body["usage"]["input"], 12);
    assert_eq!(body["usage"]["output"], 3);
    handle.abort();
}

/// A generated title is a suggestion until the reader applies it: `dry=1` answers
/// with what the model wrote and leaves the session's name alone, so the title
/// panel can show it before anything is stored.
#[tokio::test]
async fn a_dry_auto_name_suggests_a_title_without_storing_it() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|| async {
            (
                [(header::CONTENT_TYPE, "text/event-stream")],
                "data: {\"choices\":[{\"delta\":{\"content\":\"Fixture Title\"}}]}\n\n\
                 data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3}}\n\n\
                 data: [DONE]\n\n",
            )
        }),
    );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });

    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("models.json"),
        json!({
            "providers": {
                "test": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "test-key",
                    "models": [{"id": "test", "name": "Test Model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        fixture.agent_dir.join("settings.json"),
        json!({"defaultProvider": "test", "defaultModel": "test"}).to_string(),
    )
    .unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/sessions/{}/auto-name?dry=1",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["title"], "Fixture Title");

    // The transcript keeps the name it had: a suggestion is the client's to store.
    let sessions = fixture
        .agent_dir
        .join("sessions")
        .join(pi_star_core::config::encode_cwd(&fixture.cwd));
    let path = std::fs::read_dir(&sessions)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.extension().and_then(|extension| extension.to_str()) == Some("jsonl"))
        .unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("\"name\":\"Fixture session\""), "{text}");
    assert!(!text.contains("Fixture Title"), "{text}");

    // The same route without `dry` stores the title, which is what Apply does.
    let (status, body) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/sessions/{}/auto-name", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["title"], "Fixture Title");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("Fixture Title"), "{text}");
    handle.abort();
}

#[tokio::test]
async fn mcp_runtime_lists_and_calls_http_tools() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = axum::Router::new().route(
        "/",
        axum::routing::post(|axum::Json(request): axum::Json<Value>| async move {
            let id = request.get("id").cloned().unwrap_or(Value::Null);
            let result = match request.get("method").and_then(Value::as_str) {
                Some("initialize") => json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "serverInfo": {"name": "demo", "version": "1"}
                }),
                Some("tools/list") => json!({
                    "tools": [{
                        "name": "echo",
                        "description": "Echo text",
                        "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}
                    }]
                }),
                Some("tools/call") => {
                    let text = request
                        .pointer("/params/arguments/text")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    {
                        let text = format!("echo:{text}");
                        json!({"content": [{"type": "text", "text": text}]})
                    }
                }
                _ => Value::Null,
            };
            axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result}))
        }),
    );
    let handle = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });

    let fixture = write_fixture();
    std::fs::write(
        fixture.agent_dir.join("mcp.json"),
        json!({"mcpServers": {"demo": {"url": format!("http://{addr}/")}}}).to_string(),
    )
    .unwrap();
    let config = pi_star_core::Config::new(
        Some(fixture.agent_dir.clone()),
        Some(fixture.ui_dir.clone()),
    )
    .unwrap();
    let mut runtime = pi_star_core::mcp_runtime::McpRuntime::connect(&config, &fixture.cwd).await;
    assert_eq!(runtime.tools.len(), 1);
    assert_eq!(runtime.tools[0].name, "mcp__demo__echo");
    assert_eq!(runtime.tools[0].description, "Echo text");
    let output = runtime
        .call("mcp__demo__echo", json!({"text": "hello"}))
        .await
        .unwrap();
    assert_eq!(output, "echo:hello");
    handle.abort();
}

#[tokio::test]
async fn pi_rpc_backend_speaks_jsonl_and_streams_events() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let script = temp.path().join("fake-pi-rpc.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json, os, socket
def control_response(request):
    address = os.environ.get("PI_STAR_CONTROL_ADDR", "")
    token = os.environ.get("PI_STAR_CONTROL_TOKEN", "")
    host, _, port = address.rpartition(":")
    sock = socket.create_connection((host, int(port)))
    sock.sendall((json.dumps({"type": "hello", "token": token}) + "\n").encode())
    if request["method"] == "get_context_usage":
        data = {"contextUsage": {"tokens": 84000, "contextWindow": 200000, "percent": 42.0}}
    else:
        data = [{"name": "read", "label": "Read", "description": "Read a file", "parameters": {"type": "object"}, "active": True}]
    sock.sendall((json.dumps({"type": "response", "id": request["id"], "success": True, "data": data}) + "\n").encode())
    sock.close()
forked = False
for line in sys.stdin:
    try:
        command = json.loads(line)
    except Exception:
        continue
    kind = command.get("type")
    request_id = command.get("id")
    message = command.get("message") or ""
    if kind == "fork":
        forked = True
        print(json.dumps({"id": request_id, "type": "response", "command": "fork", "success": True, "data": {"cancelled": False}}), flush=True)
        continue
    if kind == "prompt" and message.startswith("/pi-star-host "):
        request = json.loads(message[len("/pi-star-host "):])
        control_response(request)
        print(json.dumps({"id": request_id, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "handled"}}), flush=True)
        continue
    if kind == "get_state":
        print(json.dumps({"id": request_id, "type": "response", "command": "get_state", "success": True, "data": {
            "sessionId": "forked" if forked else "fake", "sessionFile": "/tmp/forked.jsonl" if forked else "", "model": {"provider": "fake", "id": "fake"},
            "thinkingLevel": "off", "isStreaming": False, "isCompacting": False,
            "autoCompactionEnabled": True, "messageCount": 0, "pendingMessageCount": 0
        }}), flush=True)
    elif kind == "prompt":
        print(json.dumps({"id": request_id, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "started"}}), flush=True)
        # Fire-and-forget extension UI: no response and no close ever follows.
        print(json.dumps({"type": "extension_ui_request", "id": "status-1", "method": "setStatus", "statusKey": "fake", "statusText": "working"}), flush=True)
        print(json.dumps({"type": "agent_start"}), flush=True)
        print(json.dumps({"type": "message_start", "message": {"role": "assistant", "content": []}}), flush=True)
        print(json.dumps({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "hello"}]}}), flush=True)
        print(json.dumps({"type": "agent_end", "messages": [], "willRetry": False}), flush=True)
        print(json.dumps({"type": "agent_settled"}), flush=True)
    else:
        print(json.dumps({"id": request_id, "type": "response", "command": kind, "success": True, "data": {}}), flush=True)
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let extension = temp.path().join("fake-extension.ts");
    std::fs::write(&extension, "export default function () {}\n").unwrap();
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    unsafe { std::env::set_var("PI_STAR_AGENT_EXTENSION", &extension) };
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_cli(config, script.to_string_lossy());
    let completed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let completed = completed.clone();
        registry.set_completion_callback(std::sync::Arc::new(move |_, _| {
            completed.store(true, std::sync::atomic::Ordering::SeqCst);
        }));
    }
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    assert!(!session.is_running());
    // pi's RPC get_state omits systemPrompt; the backend must fill it in.
    assert!(
        session
            .state_json()
            .get("systemPrompt")
            .and_then(Value::as_str)
            .is_some_and(|prompt| !prompt.is_empty())
    );
    // pi's RPC get_state omits context usage too; the host extension supplies it.
    let usage = session.state_json()["contextUsage"].clone();
    assert_eq!(usage["tokens"], json!(84000));
    assert_eq!(usage["contextWindow"], json!(200000));
    assert_eq!(usage["percent"], json!(42.0));
    let mut events = session.subscribe();
    let response = session
        .send(&json!({"type": "prompt", "message": "hi"}))
        .await
        .unwrap();
    assert_eq!(response["disposition"], "started");
    let mut saw_message_end = false;
    let mut saw_prompt_done = false;
    for _ in 0..20 {
        let event = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv())
            .await
            .unwrap()
            .unwrap();
        match event.get("type").and_then(Value::as_str) {
            Some("agent_start") => assert!(
                session.pending_extension_ui_ids().is_empty(),
                "a fire-and-forget UI request must not look like awaiting input"
            ),
            Some("message_end") => saw_message_end = true,
            Some("prompt_done") => {
                saw_prompt_done = true;
                break;
            }
            _ => {}
        }
    }
    assert!(saw_message_end);
    assert!(saw_prompt_done);
    assert!(session.pending_extension_ui_ids().is_empty());
    assert!(!session.is_awaiting_input());
    assert!(completed.load(std::sync::atomic::Ordering::SeqCst));
    let tools = session.send(&json!({"type": "get_tools"})).await.unwrap();
    assert_eq!(tools[0]["name"], "read");
    assert_eq!(tools[0]["active"], true);
    let old_id = session.id();
    let fork = session
        .send(&json!({"type": "fork", "entryId": "entry-1"}))
        .await
        .unwrap();
    assert_eq!(fork["newSessionId"], "forked");
    assert!(registry.get(&old_id).is_none());
    assert!(registry.get("forked").is_some());
    unsafe { std::env::remove_var("PI_STAR_AGENT_EXTENSION") };
    registry.shutdown();
}

#[tokio::test]
async fn pi_rpc_reloads_a_session_the_cli_moved_ahead_of() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let reload_log = temp.path().join("reloads.jsonl");
    let script = temp.path().join("fake-pi-rpc.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json, os

args = sys.argv[1:]
path = None
for i, arg in enumerate(args):
    if arg == "--session" and i + 1 < len(args):
        path = args[i + 1]

def load():
    entries = []
    header_id = None
    if path and os.path.exists(path):
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    value = json.loads(line)
                except Exception:
                    continue
                if value.get("type") == "session":
                    header_id = value.get("id")
                else:
                    entries.append(value)
    return entries, header_id

entries, header_id = load()
pid = os.getpid()
seq = 0

def leaf():
    return entries[-1].get("id") if entries else None

for line in sys.stdin:
    try:
        command = json.loads(line)
    except Exception:
        continue
    kind = command.get("type")
    request_id = command.get("id")
    if kind == "get_entries":
        since = command.get("since")
        if since is not None:
            index = next((i for i, entry in enumerate(entries) if entry.get("id") == since), None)
            if index is None:
                print(json.dumps({
                    "id": request_id, "type": "response", "command": "get_entries",
                    "success": False, "error": f"Entry not found: {since}",
                }), flush=True)
                continue
            out = entries[index + 1:]
        else:
            out = entries
        print(json.dumps({
            "id": request_id, "type": "response", "command": "get_entries",
            "success": True, "data": {"entries": out, "leafId": leaf()},
        }), flush=True)
    elif kind == "switch_session":
        path = command.get("sessionPath") or path
        entries, header_id = load()
        log = os.environ.get("FAKE_PI_RELOAD_LOG")
        if log:
            with open(log, "a") as log_file:
                log_file.write(json.dumps({"path": path, "pid": pid}) + "\n")
        print(json.dumps({
            "id": request_id, "type": "response", "command": "switch_session",
            "success": True, "data": {"cancelled": False},
        }), flush=True)
    elif kind == "get_state":
        print(json.dumps({
            "id": request_id, "type": "response", "command": "get_state",
            "success": True,
            "data": {
                "sessionId": header_id or "missing-id", "sessionFile": path or "",
                "model": {"provider": "fake", "id": "fake"}, "thinkingLevel": "off",
                "isStreaming": False, "isCompacting": False,
                "autoCompactionEnabled": True, "messageCount": len(entries),
                "pendingMessageCount": 0, "processId": pid,
            },
        }), flush=True)
    elif kind == "prompt":
        seq += 1
        entry = {
            "type": "message", "id": f"u{seq}-{pid}", "parentId": leaf(),
            "timestamp": "2026-01-01T00:00:00.000Z",
            "message": {"role": "user", "content": [{"type": "text", "text": command.get("message", "")}]},
        }
        if path:
            with open(path, "a") as session_file:
                session_file.write(json.dumps(entry) + "\n")
        entries.append(entry)
        print(json.dumps({
            "id": request_id, "type": "response", "command": "prompt",
            "success": True, "data": {"disposition": "started"},
        }), flush=True)
    else:
        print(json.dumps({
            "id": request_id, "type": "response", "command": kind,
            "success": True, "data": {},
        }), flush=True)
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        script.to_string_lossy(),
        None,
        vec![(
            "FAKE_PI_RELOAD_LOG".into(),
            reload_log.to_string_lossy().into(),
        )],
        8,
    );
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    let session = registry.fresh_for_write(session, "prompt").await.unwrap();
    session
        .send(&json!({"type": "prompt", "message": "first"}))
        .await
        .unwrap();
    let path = session.path();
    let first = pi_star_core::session::read_session(&path).unwrap();
    let first_entry_id = first.leaf_id().unwrap();
    let first_pid = session.state_json()["processId"].as_u64().unwrap();

    // The pi CLI appends another turn while the RPC process still holds the old tree.
    let external = json!({
        "type": "message",
        "id": "cli-entry",
        "parentId": first_entry_id,
        "timestamp": "2026-01-01T00:01:00.000Z",
        "message": {"role": "user", "content": [{"type": "text", "text": "from cli"}]},
    });
    pi_star_core::session::append_lines(&path, &[external]).unwrap();

    // Read-only commands keep the wrapper and do not reload.
    let session = registry
        .fresh_for_write(session, "get_state")
        .await
        .unwrap();
    let state = session.send(&json!({"type": "get_state"})).await.unwrap();
    assert_eq!(state["processId"].as_u64().unwrap(), first_pid);
    assert!(
        !reload_log.exists()
            || std::fs::read_to_string(&reload_log)
                .unwrap()
                .trim()
                .is_empty(),
        "a read-only command must not reload the session"
    );

    // A mutating command reloads the same session from disk before sending.
    let session = registry.fresh_for_write(session, "prompt").await.unwrap();
    let state = session.send(&json!({"type": "get_state"})).await.unwrap();
    assert_eq!(
        state["processId"].as_u64().unwrap(),
        first_pid,
        "the in-place reload keeps the process"
    );
    let reloads = std::fs::read_to_string(&reload_log).unwrap();
    assert_eq!(reloads.lines().count(), 1, "{reloads}");

    session
        .send(&json!({"type": "prompt", "message": "second"}))
        .await
        .unwrap();
    let after = pi_star_core::session::read_session(&path).unwrap();
    let last = after.entries.last().unwrap();
    assert_eq!(
        last["parentId"], "cli-entry",
        "the new prompt must continue from the CLI's newest entry"
    );
    registry.shutdown();
}

#[tokio::test]
async fn pi_rpc_shutdown_gracefully_aborts_a_running_session_before_killing() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let log = temp.path().join("events.log");
    let script = temp.path().join("fake-pi-rpc.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json, os, time
log_path = os.environ.get("FAKE_PI_LOG")
def log(event):
    if log_path:
        with open(log_path, "a") as file:
            file.write(event + "\n")
for line in sys.stdin:
    try:
        command = json.loads(line)
    except Exception:
        continue
    kind = command.get("type")
    request_id = command.get("id")
    if kind == "prompt":
        log("prompt")
        print(json.dumps({"type": "agent_start"}), flush=True)
        print(json.dumps({"id": request_id, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "started"}}), flush=True)
    elif kind == "abort":
        log("abort")
        time.sleep(0.2)
        log("settled")
        print(json.dumps({"type": "agent_settled", "aborted": True}), flush=True)
        print(json.dumps({"id": request_id, "type": "response", "command": "abort", "success": True, "data": {}}), flush=True)
    else:
        print(json.dumps({"id": request_id, "type": "response", "command": kind, "success": True, "data": {}}), flush=True)
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        script.to_string_lossy(),
        None,
        vec![("FAKE_PI_LOG".into(), log.to_string_lossy().into_owned())],
        8,
    );
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    let started = session
        .send(&json!({"type": "prompt", "message": "hi"}))
        .await
        .unwrap();
    assert_eq!(started["disposition"], "started");
    assert!(session.is_running());

    let started_at = std::time::Instant::now();
    let running = registry
        .shutdown_gracefully(std::time::Duration::from_secs(2))
        .await;
    assert_eq!(running, vec![session.id()]);
    assert!(
        started_at.elapsed() >= std::time::Duration::from_millis(100),
        "shutdown waited for agent_settled instead of killing immediately"
    );
    assert!(!session.is_running());
    let events = std::fs::read_to_string(&log).unwrap();
    assert!(events.contains("abort\n"), "sent abort: {events}");
    assert!(events.contains("settled\n"), "waited for settle: {events}");
    registry.shutdown();
}

#[tokio::test]
async fn pi_rpc_returns_queued_prompt_images_on_clear_and_abort() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let script = temp.path().join("fake-pi-queue.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json
steering, follow = [], []
def emit(obj): print(json.dumps(obj), flush=True)
for line in sys.stdin:
    try: cmd = json.loads(line)
    except Exception: continue
    kind = cmd.get("type"); rid = cmd.get("id")
    if kind == "prompt":
        behavior = cmd.get("streamingBehavior")
        if behavior:
            text = cmd.get("message", "")
            (follow if behavior == "followUp" else steering).append(text)
            emit({"type": "queue_update", "steering": list(steering), "followUp": list(follow)})
            emit({"id": rid, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "queued"}})
        else:
            emit({"type": "agent_start"})
            emit({"id": rid, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "started"}})
    elif kind == "clear_queue":
        data = {"steering": list(steering), "followUp": list(follow)}
        steering.clear(); follow.clear()
        emit({"type": "queue_update", "steering": [], "followUp": []})
        emit({"id": rid, "type": "response", "command": "clear_queue", "success": True, "data": data})
    elif kind == "abort":
        emit({"type": "agent_settled", "aborted": True})
        emit({"id": rid, "type": "response", "command": "abort", "success": True, "data": {}})
    else:
        emit({"id": rid, "type": "response", "command": kind, "success": True, "data": {}})
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        script.to_string_lossy(),
        None,
        Vec::new(),
        8,
    );
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    let started = session
        .send(&json!({"type": "prompt", "message": "first"}))
        .await
        .unwrap();
    assert_eq!(started["disposition"], "started");

    let queued = session
        .send(&json!({
            "type": "prompt",
            "message": "second",
            "streamingBehavior": "steer",
            "images": [{"type": "image", "data": "AQID", "mimeType": "image/png"}],
        }))
        .await
        .unwrap();
    assert_eq!(queued["disposition"], "queued");
    let recalled = session.send(&json!({"type": "clear_queue"})).await.unwrap();
    assert_eq!(recalled["steering"], json!(["second"]));
    assert_eq!(recalled["images"][0]["data"], "AQID");
    assert_eq!(recalled["images"][0]["mimeType"], "image/png");

    let queued = session
        .send(&json!({
            "type": "prompt",
            "message": "third",
            "streamingBehavior": "steer",
            "images": [{"type": "image", "data": "BAUG", "mimeType": "image/jpeg"}],
        }))
        .await
        .unwrap();
    assert_eq!(queued["disposition"], "queued");
    let stopped = session.send(&json!({"type": "abort"})).await.unwrap();
    assert_eq!(stopped["steering"], json!(["third"]));
    assert_eq!(stopped["images"][0]["data"], "BAUG");
    registry.shutdown();
}

#[tokio::test]
async fn pi_rpc_parks_prompts_during_compaction_and_flushes_them_in_order() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let flush_log = temp.path().join("flushed.jsonl");
    let script = temp.path().join("fake-pi-rpc.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json, os
flush_log = os.environ.get("FAKE_PI_FLUSH_LOG")
compacting = False
compact_id = None
for line in sys.stdin:
    try:
        command = json.loads(line)
    except Exception:
        continue
    kind = command.get("type")
    request_id = command.get("id")
    if kind == "compact":
        compacting = True
        compact_id = request_id
        print(json.dumps({"type": "compaction_start", "reason": "manual"}), flush=True)
        continue
    if kind == "prompt":
        if compacting:
            print(json.dumps({
                "id": request_id, "type": "response", "command": "prompt",
                "success": False,
                "error": "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
            }), flush=True)
            compacting = False
            print(json.dumps({
                "type": "compaction_end", "reason": "manual",
                "result": {"tokensBefore": 100, "estimatedTokensAfter": 10},
            }), flush=True)
            if compact_id:
                print(json.dumps({
                    "id": compact_id, "type": "response", "command": "compact",
                    "success": True,
                    "data": {"tokensBefore": 100, "estimatedTokensAfter": 10},
                }), flush=True)
                compact_id = None
            continue
        if flush_log:
            with open(flush_log, "a") as log:
                log.write(json.dumps(command) + "\n")
        print(json.dumps({"type": "agent_start"}), flush=True)
        print(json.dumps({"type": "agent_settled", "aborted": False}), flush=True)
        print(json.dumps({
            "id": request_id, "type": "response", "command": "prompt",
            "success": True, "data": {"disposition": "started"},
        }), flush=True)
        continue
    if kind == "get_state":
        print(json.dumps({
            "id": request_id, "type": "response", "command": "get_state",
            "success": True,
            "data": {
                "isStreaming": False, "isCompacting": compacting,
                "autoCompactionEnabled": True, "pendingMessageCount": 0,
            },
        }), flush=True)
        continue
    print(json.dumps({
        "id": request_id, "type": "response", "command": kind,
        "success": True, "data": {},
    }), flush=True)
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        script.to_string_lossy(),
        None,
        vec![(
            "FAKE_PI_FLUSH_LOG".into(),
            flush_log.to_string_lossy().into(),
        )],
        8,
    );
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    let mut events = session.subscribe();
    let compact_session = session.clone();
    let compact = tokio::spawn(async move {
        compact_session
            .send(&json!({"type": "compact", "customInstructions": "keep it short"}))
            .await
    });
    let event = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event["type"], "compaction_start");
    assert!(session.state_json()["isCompacting"].as_bool().unwrap());

    let queued = session
        .send(&json!({
            "type": "prompt",
            "message": "queued while compacting",
            "images": [{"type": "image", "data": "AQID", "mimeType": "image/png"}],
        }))
        .await
        .unwrap();
    assert_eq!(
        queued["queued"], true,
        "a prompt during compaction is parked"
    );

    let compact_result = tokio::time::timeout(std::time::Duration::from_secs(2), compact)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(compact_result["tokensBefore"], 100);

    let mut saw_queued = false;
    for _ in 0..20 {
        let event =
            match tokio::time::timeout(std::time::Duration::from_millis(50), events.recv()).await {
                Ok(Ok(event)) => event,
                _ => break,
            };
        if event["type"] == "queue_update"
            && event["steering"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item == "queued while compacting"))
        {
            saw_queued = true;
        }
    }
    assert!(saw_queued, "the parked prompt is shown as a queue row");

    let flushed = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        loop {
            if let Ok(text) = std::fs::read_to_string(&flush_log) {
                if let Some(line) = text.lines().last() {
                    if let Ok(value) = serde_json::from_str::<Value>(line) {
                        return value;
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(flushed["message"], "queued while compacting");
    assert_eq!(flushed["streamingBehavior"], "steer");
    assert_eq!(flushed["images"][0]["data"], "AQID");
    assert!(
        session.state_json()["queuedMessages"]["steering"]
            .as_array()
            .is_some_and(Vec::is_empty)
    );
    assert_eq!(session.state_json()["isCompacting"], false);
    registry.shutdown();
}

/// A tool preset reaches the live session through the host extension, not as
/// `--tools`: that flag filters the registry, so it would drop the tools pi
/// activates on registration (code mode, the built-in subagent tools).
#[tokio::test]
async fn pi_rpc_applies_a_tool_selection_without_pis_allowlist() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let argv_file = temp.path().join("argv.json");
    let host_file = temp.path().join("host.jsonl");
    let script = temp.path().join("fake-pi-rpc.py");
    std::fs::write(
        &script,
        r#"#!/usr/bin/env python3
import sys, json, os, socket
argv_file = os.environ.get("FAKE_PI_ARGV")
if argv_file:
    open(argv_file, "w").write(json.dumps(sys.argv[1:]))
host_file = os.environ.get("FAKE_PI_HOST")
def control_response(request):
    if host_file:
        with open(host_file, "a") as log:
            log.write(json.dumps(request) + "\n")
    address = os.environ.get("PI_STAR_CONTROL_ADDR", "")
    token = os.environ.get("PI_STAR_CONTROL_TOKEN", "")
    host, _, port = address.rpartition(":")
    sock = socket.create_connection((host, int(port)))
    sock.sendall((json.dumps({"type": "hello", "token": token}) + "\n").encode())
    if request["method"] == "get_context_usage":
        data = {"contextUsage": {"tokens": 1, "contextWindow": 10, "percent": 10.0}}
    else:
        data = [{"name": "read", "label": "Read", "description": "Read", "parameters": {"type": "object"}, "active": True}]
    sock.sendall((json.dumps({"type": "response", "id": request["id"], "success": True, "data": data}) + "\n").encode())
    sock.close()
for line in sys.stdin:
    try:
        command = json.loads(line)
    except Exception:
        continue
    kind = command.get("type")
    request_id = command.get("id")
    message = command.get("message") or ""
    if kind == "prompt" and message.startswith("/pi-star-host "):
        control_response(json.loads(message[len("/pi-star-host "):]))
        print(json.dumps({"id": request_id, "type": "response", "command": "prompt", "success": True, "data": {"disposition": "handled"}}), flush=True)
        continue
    if kind == "get_state":
        print(json.dumps({"id": request_id, "type": "response", "command": "get_state", "success": True, "data": {
            "model": {"provider": "fake", "id": "fake"},
            "thinkingLevel": "off", "isStreaming": False, "isCompacting": False,
            "autoCompactionEnabled": True, "messageCount": 0, "pendingMessageCount": 0
        }}), flush=True)
    else:
        print(json.dumps({"id": request_id, "type": "response", "command": kind, "success": True, "data": {}}), flush=True)
"#,
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let extension = temp.path().join("fake-extension.ts");
    std::fs::write(&extension, "export default function () {}\n").unwrap();
    let config = pi_star_core::Config::new(Some(agent_dir), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        script.to_string_lossy(),
        Some(extension),
        vec![
            ("FAKE_PI_ARGV".into(), argv_file.to_string_lossy().into()),
            ("FAKE_PI_HOST".into(), host_file.to_string_lossy().into()),
        ],
        8,
    );
    let pinned = vec![
        "read".to_string(),
        "bash".to_string(),
        "edit".to_string(),
        "write".to_string(),
        "grep".to_string(),
        "find".to_string(),
        "ls".to_string(),
    ];
    let session = registry
        .create(
            &cwd,
            crate::pi_rpc::PiSpawnOptions {
                tool_names: Some(pinned.clone()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let argv = std::fs::read_to_string(&argv_file).unwrap();
    assert!(!argv.contains("--tools"), "{argv}");
    assert!(!argv.contains("--no-tools"), "{argv}");

    let host = std::fs::read_to_string(&host_file).unwrap();
    let selection = host
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|request| request["method"] == "set_tools")
        .expect("the selection reaches the extension");
    assert_eq!(selection["params"]["toolNames"], serde_json::json!(pinned));

    let saved = std::fs::read_to_string(session.path()).unwrap();
    assert!(saved.contains("pi-star:tool-selection"), "{saved}");
    registry.shutdown();
}

async fn fake_openai_stream(body: Value) -> String {
    let messages = body.get("messages").and_then(Value::as_array);
    let has_tool = messages.is_some_and(|messages| {
        messages
            .iter()
            .any(|message| message.get("role").and_then(Value::as_str) == Some("tool"))
    });
    let slow = messages.is_some_and(|messages| {
        messages
            .iter()
            .rev()
            .find(|message| message.get("role").and_then(Value::as_str) == Some("user"))
            .is_some_and(|message| match message.get("content") {
                Some(Value::String(content)) => content.contains("SLOW"),
                Some(Value::Array(blocks)) => blocks.iter().any(|block| {
                    block
                        .get("text")
                        .and_then(Value::as_str)
                        .is_some_and(|text| text.contains("SLOW"))
                }),
                _ => false,
            })
    });
    if slow {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    if !has_tool && !slow {
        return "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"tool_calls\":[{\"index\":0,\"id\":\"call-e2e\",\"type\":\"function\",\"function\":{\"name\":\"bash\",\"arguments\":\"{\\\"command\\\":\\\"printf e2e-tool\\\"}\"}}]}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n".to_string();
    }
    "data: {\"choices\":[{\"delta\":{\"content\":\"E2E final answer\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n".to_string()
}

#[tokio::test]
async fn pi_rpc_backend_full_e2e_with_fake_model() {
    let pi_version = std::process::Command::new("pi")
        .arg("--version")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .unwrap_or_default();
    let pi_major = pi_version
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok());
    if !pi_major.is_some_and(|major| major >= 1) {
        eprintln!(
            "skipping pi RPC e2e: pi CLI 1.x is required (found {:?})",
            pi_version
        );
        return;
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let model_server = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|axum::Json(body): axum::Json<Value>| async move {
            let sse = fake_openai_stream(body).await;
            ([(header::CONTENT_TYPE, "text/event-stream")], sse)
        }),
    );
    let model_handle = tokio::spawn(async move {
        axum::serve(listener, model_server).await.unwrap();
    });

    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(
        agent_dir.join("models.json"),
        json!({
            "providers": {
                "fake": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "fake-key",
                    "models": [{"id": "fake-model", "name": "Fake Model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        agent_dir.join("settings.json"),
        json!({
            "defaultProvider": "fake",
            "defaultModel": "fake-model",
            "defaultThinkingLevel": "off"
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        agent_dir.join("auth.json"),
        json!({"fake": {"type": "api_key", "key": "fake-key"}}).to_string(),
    )
    .unwrap();
    // The `Agent` tool registers only while built-in subagents are switched on.
    std::fs::create_dir_all(agent_dir.join("agents")).unwrap();
    std::fs::write(
        agent_dir.join("agents").join("settings.json"),
        json!({"version": 1, "builtInEnabled": true}).to_string(),
    )
    .unwrap();

    let extension_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("agent-extension")
        .join("index.js");
    let wrapper = temp.path().join("e2e-extension.ts");
    std::fs::write(
        &wrapper,
        format!(
            "import piStarHost from {};\n\
             export default function (pi) {{\n\
               piStarHost(pi);\n\
               pi.registerCommand(\"pi-star-ui-confirm\", {{ handler: async (_args, ctx) => {{ await ctx.ui.confirm(\"E2E\", \"Continue?\"); }} }});\n\
             }}\n",
            serde_json::to_string(&extension_path.to_string_lossy().to_string()).unwrap()
        ),
    )
    .unwrap();
    let config = pi_star_core::Config::new(Some(agent_dir.clone()), None).unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_options(
        config,
        "pi",
        Some(wrapper),
        vec![(
            "PI_CODING_AGENT_DIR".to_string(),
            agent_dir.to_string_lossy().to_string(),
        )],
        4,
    );
    let session = registry
        .create(&cwd, crate::pi_rpc::PiSpawnOptions::default())
        .await
        .unwrap();
    let tools = session.send(&json!({"type": "get_tools"})).await.unwrap();
    assert!(
        tools
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "Agent")
    );
    assert!(
        tools
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "get_subagent_result")
    );
    assert!(
        tools
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "stop_subagent")
    );
    let mut events = session.subscribe();
    let response = session
        .send(&json!({"type": "prompt", "message": "Use the bash tool for the E2E"}))
        .await
        .unwrap();
    assert_eq!(response["disposition"], "started");
    let mut saw_tool_start = false;
    let mut saw_tool_end = false;
    let mut final_text = String::new();
    for _ in 0..80 {
        let event = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .unwrap()
            .unwrap();
        match event.get("type").and_then(Value::as_str) {
            Some("tool_execution_start") => saw_tool_start = true,
            Some("tool_execution_end") => saw_tool_end = true,
            Some("message_end") => {
                let role = event.pointer("/message/role").and_then(Value::as_str);
                if role == Some("assistant") {
                    final_text = event
                        .pointer("/message/content/0/text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                }
            }
            Some("prompt_done") => break,
            _ => {}
        }
    }
    assert!(saw_tool_start, "the fake model's bash call must run");
    assert!(saw_tool_end, "bash must finish");
    assert_eq!(final_text, "E2E final answer");

    // The toolbar's context percentage: pi's RPC state has no usage, so the
    // host extension reads it from the live session after the run.
    let state = session.send(&json!({"type": "get_state"})).await.unwrap();
    assert_eq!(state["contextUsage"]["contextWindow"], json!(128000));
    assert!(
        state["contextUsage"]["tokens"]
            .as_u64()
            .is_some_and(|tokens| tokens > 0),
        "expected a measured context size, got {:?}",
        state["contextUsage"]
    );

    // Extension UI: the wrapper command asks a question; the RPC client answers it.
    // The prompt response is held until the command handler returns, so send it
    // from a task and answer the UI request concurrently.
    let prompt_session = session.clone();
    let prompt_task = tokio::spawn(async move {
        prompt_session
            .send(&json!({"type": "prompt", "message": "/pi-star-ui-confirm"}))
            .await
    });
    let mut ui_request = None;
    for _ in 0..20 {
        let event = tokio::time::timeout(std::time::Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap();
        if event.get("type").and_then(Value::as_str) == Some("extension_ui_request") {
            ui_request = Some(event);
            break;
        }
    }
    let ui_request = ui_request.expect("extension UI request");
    assert_eq!(ui_request["method"], "confirm");
    session
        .send(&json!({
            "type": "extension_ui_response",
            "id": ui_request["id"],
            "confirmed": true
        }))
        .await
        .unwrap();
    let prompt = prompt_task.await.unwrap().unwrap();
    assert_eq!(prompt["disposition"], "handled");
    assert!(session.pending_extension_ui_ids().is_empty());

    // Abort a slow provider request.
    let mut abort_events = session.subscribe();
    session
        .send(&json!({"type": "prompt", "message": "SLOW request"}))
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    session.send(&json!({"type": "abort"})).await.unwrap();
    let mut aborted = false;
    for _ in 0..40 {
        let event = tokio::time::timeout(std::time::Duration::from_secs(10), abort_events.recv())
            .await
            .unwrap()
            .unwrap();
        if event.get("type").and_then(Value::as_str) == Some("prompt_done") {
            aborted = event.get("aborted").and_then(Value::as_bool) == Some(true);
            break;
        }
    }
    assert!(aborted, "abort must settle the run as aborted");

    // Fork the completed session and rekey the runtime to the new session id.
    let entries = session.send(&json!({"type": "get_entries"})).await.unwrap();
    let entry_id = entries
        .get("entries")
        .and_then(Value::as_array)
        .and_then(|entries| {
            entries.iter().find_map(|entry| {
                let message = entry.get("message");
                (entry.get("type").and_then(Value::as_str) == Some("message")
                    && message
                        .and_then(|message| message.get("role"))
                        .and_then(Value::as_str)
                        == Some("user"))
                .then(|| entry.get("id").and_then(Value::as_str))
                .flatten()
            })
        })
        .unwrap_or_default()
        .to_string();
    let old_id = session.id();
    let fork = session
        .send(&json!({"type": "fork", "entryId": entry_id}))
        .await
        .unwrap();
    let new_id = fork
        .get("newSessionId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    assert!(!new_id.is_empty());
    assert_ne!(new_id, old_id);
    assert!(registry.get(&old_id).is_none());
    assert!(registry.get(new_id).is_some());

    registry.shutdown();
    model_handle.abort();
}

#[tokio::test]
async fn pi_rpc_refuses_a_session_owned_by_a_subagent() {
    let fixture = write_fixture();
    let lock_dir = fixture.agent_dir.join("pi-star-subagent-locks");
    std::fs::create_dir_all(&lock_dir).unwrap();
    std::fs::write(
        lock_dir.join(format!("{}.json", fixture.session_id)),
        json!({"pid": 12345}).to_string(),
    )
    .unwrap();
    let config = pi_star_core::Config::new(
        Some(fixture.agent_dir.clone()),
        Some(fixture.ui_dir.clone()),
    )
    .unwrap();
    let registry = crate::pi_rpc::PiRpcRegistry::new_with_cli(config, "pi-does-not-exist");
    let error = match registry
        .open(
            &fixture.session_id,
            crate::pi_rpc::PiSpawnOptions::default(),
        )
        .await
    {
        Ok(_) => panic!("a locked subagent session must not open"),
        Err(error) => error,
    };
    assert!(error.to_string().contains("owned by a running subagent"));
}

#[tokio::test]
async fn git_blob_serves_image_versions() {
    let fixture = write_fixture();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&fixture.cwd)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    };
    git(&["init", "-q"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    let image = fixture.cwd.join("logo.png");
    std::fs::write(&image, b"old-bytes").unwrap();
    git(&["add", "logo.png"]);
    git(&["commit", "-qm", "seed"]);
    std::fs::write(&image, b"new-bytes").unwrap();

    let app = router(&fixture).await;
    let get = |rev: &str| {
        Request::builder()
            .uri(format!(
                "/api/git/blob?cwd={}&path={}&rev={rev}",
                urlencoding(&fixture.cwd),
                urlencoding(&image)
            ))
            .body(Body::empty())
            .unwrap()
    };

    let response = app.clone().oneshot(get("head")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers().get(header::CONTENT_TYPE).unwrap(),
        "image/png"
    );
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"old-bytes");

    let response = app.clone().oneshot(get("worktree")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"new-bytes");

    // The route is for images only, not a general blob reader.
    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/git/blob?cwd={}&path={}&rev=head",
                urlencoding(&fixture.cwd),
                urlencoding(&fixture.cwd.join("hello.txt"))
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn git_commit_blob_serves_image_history() {
    let fixture = write_fixture();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&fixture.cwd)
            .args(args)
            .env("LC_ALL", "C")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    };
    git(&["init", "-q"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    let image = fixture.cwd.join("logo.png");
    std::fs::write(&image, b"old-bytes").unwrap();
    git(&["add", "logo.png"]);
    git(&["commit", "-qm", "seed"]);
    let parent = git(&["rev-parse", "HEAD"]);
    std::fs::write(&image, b"new-bytes").unwrap();
    git(&["add", "logo.png"]);
    git(&["commit", "-qm", "update"]);
    let head = git(&["rev-parse", "HEAD"]);

    let app = router(&fixture).await;
    let get = |rev: &str, path: &str| {
        Request::builder()
            .uri(format!(
                "/api/git/commit-blob?cwd={}&rev={rev}&path={path}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap()
    };

    // The commit's own version, with the length the UI uses for its caption.
    let response = app.clone().oneshot(get(&head, "logo.png")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers().get(header::CONTENT_TYPE).unwrap(),
        "image/png"
    );
    assert_eq!(response.headers().get(header::CONTENT_LENGTH).unwrap(), "9");
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"new-bytes");

    // The parent's version backs the "Deleted" side of the history diff.
    let response = app.clone().oneshot(get(&parent, "logo.png")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"old-bytes");

    // Paths are repository-relative and may not escape the repository.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/git/commit-blob?cwd={}&rev={head}&path=../outside.png",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // The route is for images only, not a general blob reader.
    let (status, _) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/git/commit-blob?cwd={}&rev={head}&path=hello.txt",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn git_tab_scans_status_history_and_commit_detail() {
    let fixture = write_fixture();
    let run_git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&fixture.cwd)
            .args(args)
            .env("LC_ALL", "C")
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&status.stderr)
        );
        String::from_utf8_lossy(&status.stdout).into_owned()
    };
    run_git(&["init", "-q"]);
    run_git(&["add", "-A"]);
    run_git(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "initial",
    ]);
    std::fs::write(fixture.cwd.join("hello.txt"), "changed\n").unwrap();

    let app = router(&fixture).await;
    let cwd = urlencoding(&fixture.cwd);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/git/repos?root={cwd}&depth=3"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let repos = body["repos"].as_array().unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0]["isCurrent"], true);
    assert_eq!(
        repos[0]["path"].as_str(),
        Some(fixture.cwd.to_string_lossy().as_ref())
    );

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/git/status?cwd={cwd}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["branch"].is_string());
    assert_eq!(body["files"][0]["status"], "modified");
    assert_eq!(body["files"][0]["worktreeStatus"], "M");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/git/history?cwd={cwd}&limit=10"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let commits = body["commits"].as_array().unwrap();
    assert_eq!(commits.len(), 1);
    let sha = commits[0]["sha"].as_str().unwrap().to_string();
    assert_eq!(commits[0]["subject"], "initial");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/git/commit?cwd={cwd}&sha={sha}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["subject"], "initial");
    assert!(
        body["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "hello.txt")
    );

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!(
                "/api/git/commit-diff?cwd={cwd}&sha={sha}&path=hello.txt"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["patch"].as_str().unwrap().contains("diff --git"));
}

#[tokio::test]
async fn in_place_edit_reads_writes_and_confirms_outside_paths() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let path = fixture.cwd.join("hello.txt");
    let encoded = urlencoding(&path);
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{encoded}?type=edit"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["editable"], true);
    assert_eq!(body["text"], "hello from the fixture\n");
    assert_eq!(body["lineEnding"], "lf");
    assert_eq!(body["external"], false);
    let base = body["sha256"].as_str().unwrap().to_string();

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=write"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"text": "hello edited\n", "base": base}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "hello edited\n");
    // The old base is a conflict and leaves the new text alone.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{encoded}?type=write"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"text": "stale\n", "base": base}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["reason"], "conflict");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "hello edited\n");

    // A file outside every project root is readable, but saving it needs the
    // explicit confirmation the UI sends after its prompt.
    let outside = fixture._temp.path().join("outside.txt");
    std::fs::write(&outside, "outside\n").unwrap();
    let outside_encoded = urlencoding(&outside);
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/files/{outside_encoded}?type=edit"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["external"], true);
    let outside_base = body["sha256"].as_str().unwrap().to_string();
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/files/{outside_encoded}?type=write"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"text": "outside edited\n", "base": outside_base}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/files/{outside_encoded}?type=write&confirmExternal=1"
            ))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"text": "outside edited\n", "base": outside_base}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(&outside).unwrap(),
        "outside edited\n"
    );
}

#[tokio::test]
async fn stream_bus_carries_file_watch_events_over_one_websocket() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    let fixture = write_fixture();
    let state = crate::state::AppState::new_with_paths(
        Some(fixture.agent_dir.clone()),
        Some(fixture.data_dir.clone()),
        Some(fixture.ui_dir.clone()),
        "127.0.0.1",
        None,
    )
    .await
    .unwrap();
    let hub = state.hub.clone();
    let app = axum::Router::new()
        .route(
            "/api/stream",
            axum::routing::get(crate::stream::ws::handler),
        )
        .route(
            "/api/agent/debug",
            axum::routing::get(crate::routes::agent::debug),
        )
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let (mut socket, _) =
        tokio_tungstenite::connect_async(format!("ws://{addr}/api/stream?holder=test-page"))
            .await
            .unwrap();

    async fn next_json<S>(socket: &mut S) -> Value
    where
        S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
            + Unpin,
    {
        loop {
            let message = tokio::time::timeout(std::time::Duration::from_secs(5), socket.next())
                .await
                .expect("a frame before the timeout")
                .expect("a frame")
                .expect("no websocket error");
            match message {
                Message::Text(text) => return serde_json::from_str(&text).unwrap(),
                Message::Ping(_) | Message::Pong(_) => continue,
                other => panic!("unexpected frame: {other:?}"),
            }
        }
    }

    let ready = next_json(&mut socket).await;
    assert_eq!(ready["op"], "ready");
    assert_eq!(ready["protocol"], 1);

    let file = fixture.cwd.join("hello.txt");
    let channel = format!("file:{}", file.to_string_lossy());
    socket
        .send(Message::Text(
            json!({"op": "sub", "id": 1, "channel": channel})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

    let mut saw_connected = false;
    let mut saw_change = false;
    for _ in 0..12 {
        let frame = next_json(&mut socket).await;
        match frame["op"].as_str() {
            Some("sub_ok") => assert_eq!(frame["channel"], channel),
            Some("ev") if frame["channel"] == channel => {
                match frame["data"]["type"].as_str() {
                    Some("connected") if !saw_connected => {
                        saw_connected = true;
                        // The watch has its baseline now; a later write must
                        // arrive as a change, not as part of the snapshot.
                        std::fs::write(&file, "hello again\n").unwrap();
                    }
                    Some("change") if saw_connected => {
                        saw_change = true;
                        break;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    assert!(saw_connected, "the file channel greeted the subscriber");
    assert!(saw_change, "a write to the file reached the socket");

    // The Debug snapshot sees the same subscription: the hub counts it, and
    // its page row carries the holder and kind the panel renders.
    let snapshot = hub.snapshot();
    assert_eq!(snapshot["subscribers"], 1);
    assert_eq!(snapshot["streamsByKind"]["file"], 1);
    let pages = hub.pages();
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0]["holder"], "test-page");
    assert_eq!(pages[0]["fileWatch"], 1);

    // The debug endpoint reports the hub's counts; no legacy SSE streams remain.
    let debug: Value = reqwest::get(format!("http://{addr}/api/agent/debug"))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(debug["server"]["sseTotal"], 0);
    assert_eq!(debug["server"]["busTotal"], 1);
    assert_eq!(debug["server"]["streamTotal"], 1);
    assert_eq!(
        debug["server"]["eventStreams"]["total"], 0,
        "no agent stream"
    );
    assert_eq!(debug["server"]["pages"][0]["holder"], "test-page");
    assert_eq!(debug["server"]["pages"][0]["fileWatch"], 1);
    assert_eq!(debug["hub"]["subscribers"], 1);
}

#[tokio::test]
async fn sessions_status_pushes_sessions_created_outside_the_server() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    let fixture = write_fixture();
    let state = crate::state::AppState::new_with_paths(
        Some(fixture.agent_dir.clone()),
        Some(fixture.data_dir.clone()),
        Some(fixture.ui_dir.clone()),
        "127.0.0.1",
        None,
    )
    .await
    .unwrap();
    // Warm the detailed index so the only version bump left is the external
    // session created below.
    state.session_index.scan(&state.config, false);
    let baseline = state.session_index.version();
    let app = axum::Router::new()
        .route(
            "/api/stream",
            axum::routing::get(crate::stream::ws::handler),
        )
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let (mut socket, _) =
        tokio_tungstenite::connect_async(format!("ws://{addr}/api/stream?holder=sessions-page"))
            .await
            .unwrap();

    async fn next_json<S>(socket: &mut S) -> Value
    where
        S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
            + Unpin,
    {
        loop {
            let message = tokio::time::timeout(std::time::Duration::from_secs(8), socket.next())
                .await
                .expect("a frame before the timeout")
                .expect("a frame")
                .expect("no websocket error");
            match message {
                Message::Text(text) => return serde_json::from_str(&text).unwrap(),
                Message::Ping(_) | Message::Pong(_) => continue,
                other => panic!("unexpected frame: {other:?}"),
            }
        }
    }

    let ready = next_json(&mut socket).await;
    assert_eq!(ready["op"], "ready");

    socket
        .send(Message::Text(
            json!({"op": "sub", "id": 1, "channel": "sessions:status"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

    let mut saw_initial = false;
    for _ in 0..8 {
        let frame = next_json(&mut socket).await;
        if frame["op"] == "ev" && frame["channel"] == "sessions:status" {
            assert_eq!(frame["data"]["sessionListVersion"], baseline);
            saw_initial = true;
            break;
        }
    }
    assert!(
        saw_initial,
        "the initial sessions snapshot reached the socket"
    );
    // Let the source take its baseline scan before a new file appears, so the
    // next scan can publish a delta rather than the initial snapshot change.
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;

    // Another pi process writes a new session file; no browser asks for it.
    let sessions_dir = fixture
        .agent_dir
        .join("sessions")
        .join(pi_star_core::config::encode_cwd(&fixture.cwd));
    let header = json!({
        "type": "session",
        "version": 3,
        "id": "external-session",
        "timestamp": "2026-01-02T00:00:00.000Z",
        "cwd": fixture.cwd.to_string_lossy(),
    });
    std::fs::write(
        sessions_dir.join("2026-01-02T00-00-00.000Z_external-session.jsonl"),
        format!("{header}\n"),
    )
    .unwrap();

    let mut discovered = None;
    for _ in 0..12 {
        let frame = next_json(&mut socket).await;
        if frame["op"] == "ev" && frame["channel"] == "sessions:status" {
            let version = frame["data"]["sessionListVersion"].as_u64().unwrap();
            if version > baseline {
                discovered = Some(frame);
                break;
            }
        }
    }
    let frame = discovered
        .expect("the backend scan discovered the external session and pushed the new version");
    assert_eq!(frame["data"]["sessionListDeltaFrom"], baseline);
    let updated = frame["data"]["updatedSessions"].as_array().unwrap();
    assert!(
        updated
            .iter()
            .any(|session| session["id"] == "external-session"),
        "the pushed delta carries the new row so the sidebar need not refetch"
    );
}

/// The QuickPI subagent path end to end: the model calls `subagent`, a real
/// child session runs on the fake provider, its status and result are written,
/// and the background report reaches the parent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quickpi_subagent_runs_end_to_end_with_fake_model() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let model_server = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|axum::Json(body): axum::Json<Value>| async move {
            let messages = body.get("messages").and_then(Value::as_array);
            let text_of = |message: &Value| -> String {
                match message.get("content") {
                    Some(Value::String(text)) => text.clone(),
                    Some(Value::Array(blocks)) => blocks
                        .iter()
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join(" "),
                    _ => String::new(),
                }
            };
            let last_user = messages
                .and_then(|messages| {
                    messages
                        .iter()
                        .rev()
                        .find(|message| message.get("role").and_then(Value::as_str) == Some("user"))
                })
                .map(text_of)
                .unwrap_or_default();
            let has_tool_result = messages.is_some_and(|messages| {
                messages
                    .iter()
                    .any(|message| message.get("role").and_then(Value::as_str) == Some("tool"))
            });
            let sse = if last_user.contains("TASK") {
                "data: {\"choices\":[{\"delta\":{\"content\":\"child report\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n".to_string()
            } else if !has_tool_result {
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"tool_calls\":[{\"index\":0,\"id\":\"call-sub\",\"type\":\"function\",\"function\":{\"name\":\"subagent\",\"arguments\":\"{\\\"prompt\\\":\\\"TASK: say hi\\\",\\\"description\\\":\\\"probe\\\",\\\"run_in_background\\\":true}\"}}]}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n".to_string()
            } else {
                "data: {\"choices\":[{\"delta\":{\"content\":\"parent done\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n".to_string()
            };
            ([(header::CONTENT_TYPE, "text/event-stream")], sse)
        }),
    );
    let model_handle = tokio::spawn(async move {
        axum::serve(listener, model_server).await.unwrap();
    });

    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let ui_dir = temp.path().join("ui");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&agent_dir).unwrap();
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(ui_dir.join("index.html"), "<!doctype html>").unwrap();
    std::fs::write(
        agent_dir.join("models.json"),
        json!({
            "providers": {
                "fake": {
                    "api": "openai-completions",
                    "baseUrl": format!("http://{addr}/v1"),
                    "apiKey": "fake-key",
                    "models": [{"id": "fake-model", "name": "Fake Model"}]
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        agent_dir.join("settings.json"),
        json!({
            "defaultProvider": "fake",
            "defaultModel": "fake-model",
            "defaultThinkingLevel": "off"
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        agent_dir.join("auth.json"),
        json!({"fake": {"type": "api_key", "key": "fake-key"}}).to_string(),
    )
    .unwrap();
    std::fs::create_dir_all(agent_dir.join("agents")).unwrap();
    std::fs::write(
        agent_dir.join("agents").join("settings.json"),
        json!({"version": 1, "builtInEnabled": true}).to_string(),
    )
    .unwrap();

    let fixture = Fixture {
        data_dir: temp.path().join("data"),
        agent_dir: agent_dir.clone(),
        ui_dir,
        session_id: "unused".to_string(),
        cwd: cwd.clone(),
        _temp: temp,
    };
    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/agent/new")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": cwd,
                    "backend": "quick",
                    "message": "DELEGATE: investigate"
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert!(status.is_success(), "{body}");
    let parent_id = body["sessionId"].as_str().unwrap().to_string();

    // Wait for the child's result entry.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let mut child_id = None;
    while std::time::Instant::now() < deadline {
        for (id, entries) in session_entries(&agent_dir) {
            let is_child = entries.iter().any(|entry| {
                entry.get("customType").and_then(Value::as_str) == Some("pi-star:subagent")
            });
            if !is_child || id == parent_id {
                continue;
            }
            let status = entries
                .iter()
                .rev()
                .find(|entry| {
                    entry.get("customType").and_then(Value::as_str)
                        == Some("pi-star:subagent-status")
                })
                .and_then(|entry| entry.pointer("/data/status"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if status == "completed" {
                child_id = Some(id);
            }
        }
        if child_id.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let child_id = child_id.expect("the subagent should complete");
    let entries = session_entries(&agent_dir)
        .into_iter()
        .find(|(id, _)| *id == child_id)
        .map(|(_, entries)| entries)
        .unwrap();
    let meta = entries
        .iter()
        .find(|entry| entry.get("customType").and_then(Value::as_str) == Some("pi-star:subagent"))
        .expect("subagent metadata");
    assert_eq!(
        meta.pointer("/data/parentSessionId")
            .and_then(Value::as_str),
        Some(parent_id.as_str())
    );
    assert_eq!(
        meta.pointer("/data/profile").and_then(Value::as_str),
        Some("general-purpose")
    );
    let result = entries
        .iter()
        .find(|entry| {
            entry.get("customType").and_then(Value::as_str) == Some("pi-star:subagent-result")
        })
        .expect("subagent result");
    assert_eq!(
        result.pointer("/data/result").and_then(Value::as_str),
        Some("child report")
    );

    // The background report reaches the parent (a steer or a follow-up run).
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let mut reported = false;
    while std::time::Instant::now() < deadline && !reported {
        for (id, entries) in session_entries(&agent_dir) {
            if id != parent_id {
                continue;
            }
            reported = entries.iter().any(|entry| {
                // The report is a custom message, so it lives under `message`.
                entry.pointer("/message/customType").and_then(Value::as_str)
                    == Some("pi-star:subagent-notification")
                    || entry.get("customType").and_then(Value::as_str)
                        == Some("pi-star:subagent-notification")
            });
        }
        if !reported {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    assert!(reported, "the parent should receive the subagent report");
    let parent_entries = session_entries(&agent_dir)
        .into_iter()
        .find(|(id, _)| id == &parent_id)
        .map(|(_, entries)| entries)
        .expect("parent session file");
    let tool_result = parent_entries
        .iter()
        .find(|entry| entry.pointer("/message/role").and_then(Value::as_str) == Some("toolResult"))
        .expect("the parent's subagent tool result");
    assert!(
        tool_result
            .pointer("/message/durationMs")
            .and_then(Value::as_u64)
            .is_some(),
        "QuickPI tool results must record durationMs: {tool_result}"
    );

    // The sidebar lists the child as a completed subagent.
    let (status, list) = call(
        app,
        Request::builder()
            .uri("/api/sessions?details=1")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let child = list["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["id"] == child_id.as_str())
        .expect("child session in the list");
    assert_eq!(
        child.pointer("/relation/kind").and_then(Value::as_str),
        Some("subagent")
    );
    assert_eq!(
        child.pointer("/relation/status").and_then(Value::as_str),
        Some("completed")
    );

    model_handle.abort();
}

/// `(session id, entries)` for every session file under the agent dir.
fn session_entries(agent_dir: &Path) -> Vec<(String, Vec<Value>)> {
    let mut out = Vec::new();
    let root = agent_dir.join("sessions");
    let Ok(dirs) = std::fs::read_dir(&root) else {
        return out;
    };
    for dir in dirs.flatten() {
        let Ok(files) = std::fs::read_dir(dir.path()) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(session) = pi_star_core::session::read_session(&path) else {
                continue;
            };
            out.push((session.header.id.clone(), session.entries));
        }
    }
    out
}

/// A dev server that answers every request with the same response.
async fn spawn_preview_target(body: &'static str, headers: &'static str) -> u16 {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer).await;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n{headers}\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    port
}

#[tokio::test]
async fn preview_targets_register_probe_and_delete() {
    let fixture = write_fixture();
    let port = spawn_preview_target(
        "<!doctype html><html><head><title>Demo</title></head><body>hi</body></html>",
        "Content-Type: text/html; charset=utf-8\r\nX-Frame-Options: DENY\r\n",
    )
    .await;
    let app = router(&fixture).await;
    let (status, value) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/previews")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "cwd": fixture.cwd.to_string_lossy(),
                    "url": format!("http://127.0.0.1:{port}/"),
                })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{value}");
    assert_eq!(value["preview"]["probe"]["reach"], "ready");
    // The page refuses framing, so the UI has to use the proxy.
    assert_eq!(value["preview"]["probe"]["framing"], "denied");
    assert_eq!(value["preview"]["probe"]["title"], "Demo");
    let proxy_origin = value["preview"]["proxyOrigin"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        proxy_origin.starts_with("http://127.0.0.1:"),
        "{proxy_origin}"
    );
    let id = value["preview"]["id"].as_str().unwrap().to_string();

    // The proxy is a real listener on its own origin.
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("{proxy_origin}/"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().get("x-frame-options").is_none());
    let page = response.text().await.unwrap();
    assert!(page.contains("<title>Demo</title>"), "{page}");
    assert!(page.contains(crate::preview::AGENT_PATH), "{page}");

    // A public origin is not a local dev server.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/previews")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "url": "http://example.com:3000" })
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, value) = call(
        app.clone(),
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/previews/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["removed"], true);
    let (status, _) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/previews/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn preview_port_discovery_is_project_scoped_read_only() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let cwd = fixture.cwd.to_string_lossy();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/previews/ports?cwd={cwd}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(value["candidates"].is_array(), "{value}");
    assert_eq!(value["truncated"], false);
    assert!(value["scannedAt"].is_number(), "{value}");

    // Arbitrary host/port/pid parameters are never query inputs.
    let (status, value) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/previews/ports?cwd={cwd}&host=example.com&port=1&pid=1"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(value["candidates"].is_array(), "{value}");

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri("/api/previews/ports")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let outside = fixture.agent_dir.to_string_lossy();
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/previews/ports?cwd={outside}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri("/api/previews/ports")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
}

fn tiny_png() -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        .unwrap()
}

fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
    bytes.extend_from_slice(&[0, 0, 0, 0]);
    bytes
}

fn capture_files(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect()
}

#[tokio::test]
async fn preview_capture_saves_png_and_recreates_deleted_directory() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let png = tiny_png();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/previews/captures")
                .header(header::CONTENT_TYPE, "image/png")
                .body(Body::from(png.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["bytes"], png.len() as u64);
    assert_eq!(body["width"], 1);
    assert_eq!(body["height"], 1);
    let name = body["name"].as_str().unwrap();
    assert!(name.starts_with("preview-capture-"), "{name}");
    assert!(name.ends_with(".png"), "{name}");
    let path = PathBuf::from(body["path"].as_str().unwrap());
    assert!(path.is_absolute(), "{}", path.display());
    let captures_dir = fixture.data_dir.join("tmp/preview-captures");
    assert_eq!(path.parent(), Some(captures_dir.as_path()));
    assert_eq!(std::fs::read(&path).unwrap(), png);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = std::fs::metadata(&captures_dir)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        let file_mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(file_mode, 0o600);
    }

    // The capture directory is disposable and recreated on demand. A charset
    // parameter on the PNG content type is accepted too.
    std::fs::remove_dir_all(&captures_dir).unwrap();
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/previews/captures")
                .header(header::CONTENT_TYPE, "image/png; charset=utf-8")
                .body(Body::from(png.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(PathBuf::from(body["path"].as_str().unwrap()).is_file());
}

#[tokio::test]
async fn preview_capture_rejects_invalid_requests_without_writing_files() {
    let fixture = write_fixture();
    let app = router(&fixture).await;
    let png = tiny_png();
    let post = |content_type: Option<&str>, body: Vec<u8>| {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/api/previews/captures");
        if let Some(value) = content_type {
            builder = builder.header(header::CONTENT_TYPE, value);
        }
        builder.body(Body::from(body)).unwrap()
    };

    let (status, _) = call(app.clone(), post(Some("image/jpeg"), png.clone())).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(app.clone(), post(None, png.clone())).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(app.clone(), post(Some("image/png"), b"not a png".to_vec())).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(app.clone(), post(Some("image/png"), png_header(8193, 1))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(app.clone(), post(Some("image/png"), png_header(1, 0))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let oversized = vec![0u8; pi_star_core::preview_captures::MAX_CAPTURE_BYTES + 1];
    let (status, _) = call(app, post(Some("image/png"), oversized)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);

    let captures_dir = fixture.data_dir.join("tmp/preview-captures");
    assert!(
        capture_files(&captures_dir).is_empty(),
        "rejected captures must not leave files: {:?}",
        capture_files(&captures_dir)
    );
}

#[tokio::test]
async fn preview_capture_requires_auth_and_same_origin() {
    use base64::Engine;

    let fixture = write_fixture();
    let app = router_with_password(&fixture, Some("secret")).await;
    let png = tiny_png();
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/previews/captures")
            .header(header::CONTENT_TYPE, "image/png")
            .body(Body::from(png.clone()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let captures_dir = fixture.data_dir.join("tmp/preview-captures");
    assert!(capture_files(&captures_dir).is_empty());

    let authorization = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("pi:secret")
    );
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/previews/captures")
            .header(header::CONTENT_TYPE, "image/png")
            .header(header::AUTHORIZATION, &authorization)
            .header(header::HOST, "127.0.0.1:3000")
            .header(header::ORIGIN, "http://evil.example")
            .body(Body::from(png.clone()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(capture_files(&captures_dir).is_empty());

    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/previews/captures")
                .header(header::CONTENT_TYPE, "image/png")
                .header(header::AUTHORIZATION, authorization)
                .header(header::HOST, "127.0.0.1:3000")
                .header(header::ORIGIN, "http://127.0.0.1:3000")
                .body(Body::from(png))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(PathBuf::from(body["path"].as_str().unwrap()).is_file());
}

#[tokio::test]
async fn startup_cleans_expired_preview_captures_and_tolerates_cleanup_errors() {
    let fixture = write_fixture();
    let dir = fixture.data_dir.join("tmp/preview-captures");
    std::fs::create_dir_all(&dir).unwrap();
    let stale = dir.join("stale.png");
    let fresh = dir.join("fresh.png");
    std::fs::write(&stale, b"old").unwrap();
    std::fs::write(&fresh, b"new").unwrap();
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(&stale)
        .unwrap();
    file.set_times(
        std::fs::FileTimes::new()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(25 * 60 * 60)),
    )
    .unwrap();

    let app = router(&fixture).await;
    assert!(!stale.exists(), "expired capture is removed at startup");
    assert!(fresh.exists(), "fresh capture is kept");
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    // A cleanup error (here the capture path is not a directory) must not stop
    // the server from starting.
    let broken = write_fixture();
    let tmp = broken.data_dir.join("tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(tmp.join("preview-captures"), b"not a directory").unwrap();
    let app = router(&broken).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);
}

#[tokio::test]
async fn log_routes_are_read_only_and_project_scoped() {
    let fixture = write_fixture();
    std::fs::create_dir_all(fixture.cwd.join("logs/sub")).unwrap();
    std::fs::create_dir_all(fixture.cwd.join("dist")).unwrap();
    std::fs::create_dir_all(fixture.cwd.join("node_modules/pkg")).unwrap();
    std::fs::create_dir_all(fixture.cwd.join("other")).unwrap();
    std::fs::write(fixture.cwd.join("logs/app.log"), "first\nsecond ERROR\n").unwrap();
    std::fs::write(fixture.cwd.join("dist/build.log"), "ignored\n").unwrap();
    std::fs::write(fixture.cwd.join("node_modules/pkg/debug.log"), "ignored\n").unwrap();
    std::fs::write(fixture.cwd.join("binary.log"), [0u8, 1, 2, 3]).unwrap();
    let outside = fixture.agent_dir.join("outside.log");
    std::fs::write(&outside, "secret\n").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, fixture.cwd.join("escape.log")).unwrap();
    }

    let app = router(&fixture).await;
    let cwd = urlencoding(&fixture.cwd);
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/logs/sources?cwd={cwd}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    let paths = value["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|file| file["path"].as_str())
        .collect::<Vec<_>>();
    assert!(paths.contains(&"logs/app.log"), "{paths:?}");
    assert!(paths.contains(&"binary.log"), "{paths:?}");
    assert!(
        !paths.iter().any(|path| path.contains("dist/")),
        "{paths:?}"
    );
    assert!(
        !paths.iter().any(|path| path.contains("node_modules")),
        "{paths:?}"
    );
    assert!(
        !paths.iter().any(|path| path.contains("outside")),
        "{paths:?}"
    );
    assert!(value["runs"].is_array(), "{value}");

    // Initial tail, then incremental append via the opaque cursor.
    let (status, first) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path=logs/app.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["source"], "file");
    assert_eq!(first["path"], "logs/app.log");
    assert_eq!(first["lines"].as_array().unwrap().len(), 2);
    assert_eq!(first["lines"][1]["text"], "second ERROR");
    let cursor = first["cursor"].as_str().unwrap().to_string();

    std::fs::OpenOptions::new()
        .append(true)
        .open(fixture.cwd.join("logs/app.log"))
        .unwrap()
        .write_all(b"third INFO\n")
        .unwrap();
    let (status, appended) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/logs/file?cwd={cwd}&path=logs/app.log&cursor={cursor}"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{appended}");
    assert_eq!(appended["lines"].as_array().unwrap().len(), 1);
    assert_eq!(appended["lines"][0]["text"], "third INFO");

    // Truncation/rotation resets rather than concatenating.
    std::fs::write(fixture.cwd.join("logs/app.log"), "reset\n").unwrap();
    let (status, reset) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/logs/file?cwd={cwd}&path=logs/app.log&cursor={cursor}"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reset}");
    assert_eq!(reset["reset"], true);
    assert_eq!(reset["truncated"], true);
    assert_eq!(reset["lines"][0]["text"], "reset");

    // Path and parameter errors.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path=../outside.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let outside_path = urlencoding(&outside);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path={outside_path}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    #[cfg(unix)]
    {
        let (status, _) = call(
            app.clone(),
            Request::builder()
                .uri(format!("/api/logs/file?cwd={cwd}&path=escape.log"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path=logs/sub"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path=missing.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={cwd}&path=binary.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/logs/file?cwd={cwd}&path=logs/app.log&cursor=not-a-cursor"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let outside_cwd = urlencoding(&fixture.agent_dir);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/file?cwd={outside_cwd}&path=outside.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/logs/file?cwd={cwd}&path=logs/app.log"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);

    // Task output: reuse the server runner, read via cursor, reject other roots.
    let task = pi_star_core::tasks::ProjectTask {
        id: "package:#echo-log".to_string(),
        label: "echo-log".to_string(),
        command: "echo alpha && echo beta".to_string(),
        repo: None,
        cwd: fixture.cwd.to_string_lossy().into_owned(),
        dir: String::new(),
        source: pi_star_core::tasks::TaskSource::Package,
        detail: None,
    };
    let run = pi_star_core::tasks::runner()
        .start(&fixture.cwd, &task)
        .await
        .unwrap();
    let _ = pi_star_core::tasks::runner()
        .wait(&run.id, Duration::from_secs(10), 100)
        .await
        .unwrap();
    let (status, task_log) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/task/{}?cwd={cwd}", run.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{task_log}");
    assert_eq!(task_log["source"], "task");
    assert_eq!(task_log["run"]["label"], "echo-log");
    let texts = task_log["lines"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|line| line["text"].as_str())
        .collect::<Vec<_>>();
    assert!(texts.iter().any(|text| text.contains("alpha")), "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("beta")), "{texts:?}");
    let task_cursor = task_log["cursor"].as_str().unwrap();
    let (status, next_task) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/logs/task/{}?cwd={cwd}&cursor={task_cursor}",
                run.id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{next_task}");
    assert!(
        next_task["lines"].as_array().unwrap().is_empty(),
        "{next_task}"
    );
    assert_eq!(next_task["eof"], true);

    let other_cwd = urlencoding(&fixture.cwd.join("other"));
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/task/{}?cwd={other_cwd}", run.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "a run belongs to its project only"
    );
    let (status, missing) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/task/does-not-exist?cwd={cwd}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(missing["expired"], true);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/task/{}?cwd={cwd}&cursor=bad", run.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(
        app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/logs/task/{}?cwd={cwd}", run.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);

    // The log file was never changed by reading it (except by the test itself).
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("logs/app.log")).unwrap(),
        "reset\n"
    );
}

#[tokio::test]
async fn log_routes_require_auth_and_send_no_store() {
    use base64::Engine;

    let fixture = write_fixture();
    std::fs::write(fixture.cwd.join("app.log"), "hello\n").unwrap();
    let app = router_with_password(&fixture, Some("secret")).await;
    let cwd = urlencoding(&fixture.cwd);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/logs/sources?cwd={cwd}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let authorization = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("pi:secret")
    );
    let response = app
        .oneshot(
            Request::builder()
                .uri(format!("/api/logs/file?cwd={cwd}&path=app.log"))
                .header(header::AUTHORIZATION, authorization)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
}

#[tokio::test]
async fn sqlite_browsing_is_read_only_and_project_scoped() {
    let fixture = write_fixture();
    {
        let connection = rusqlite::Connection::open(fixture.cwd.join("dev.db")).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
                 INSERT INTO users (name) VALUES ('ada'), ('grace');",
            )
            .unwrap();
    }
    // A database outside the project: the API must not open it by path.
    let outside = fixture.agent_dir.join("outside.db");
    rusqlite::Connection::open(&outside)
        .unwrap()
        .execute_batch("CREATE TABLE secret (id INTEGER);")
        .unwrap();

    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sqlite/files?cwd={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["files"][0]["path"], "dev.db");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/sqlite/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "dev.db" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["connection"]["label"], "dev.db");
    assert_eq!(body["connection"]["tables"], 1);
    let id = body["connection"]["id"].as_str().unwrap().to_string();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sqlite/{id}/schema"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["schema"]["objects"][0]["name"], "users");
    assert_eq!(body["schema"]["objects"][0]["columns"][1]["name"], "name");
    assert_eq!(body["schema"]["objects"][0]["columns"][1]["notNull"], true);
    assert!(
        body["schema"]["objects"][0]["sql"]
            .as_str()
            .is_some_and(|sql| sql.contains("CREATE TABLE users"))
    );
    assert!(body["schema"]["objects"][0]["triggers"].is_array());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sqlite/{id}/rows?table=users&limit=1"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(body["result"]["truncated"], true);
    assert_eq!(body["result"]["total"], 2);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sqlite/{id}/rows?table=users&q=grace"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"][0][1], "grace");
    assert_eq!(body["result"]["total"], 1);

    let filters = urlencoding(Path::new(
        &json!([{ "column": "name", "op": "contains", "value": "ad" }]).to_string(),
    ));
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sqlite/{id}/rows?table=users&filters={filters}"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(body["result"]["rows"][0][1], "ada");
    assert!(body["result"]["rowIds"].is_array());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/sqlite/{id}/cell"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "table": "users", "column": "name", "rowid": 1 }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["cell"]["text"], "ada");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sqlite/{id}/stat"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["stat"]["size"].as_u64().is_some());

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/sqlite/{id}/query"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "sql": "SELECT count(*) AS n FROM users" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"][0][0], 2);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/sqlite/{id}/query"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "sql": "DELETE FROM users" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"].as_str().unwrap().contains("read-only"),
        "{body}"
    );

    // The same write runs only when the request explicitly unlocks writing.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri(format!("/api/sqlite/{id}/query"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "sql": "UPDATE users SET name = 'ada2' WHERE id = 1", "write": true })
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["changes"], 1);

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/sqlite/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "../agent/outside.db" })
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, body) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/sqlite/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["removed"], true);
}

#[tokio::test]
async fn dataset_routes_read_pages_and_respect_project_scope() {
    let fixture = write_fixture();
    std::fs::write(
        fixture.cwd.join("orders.csv"),
        "id,name,total\n1,Ada,10\n2,Bob,20\n3,Cy,30\n",
    )
    .unwrap();
    std::fs::write(
        fixture.cwd.join("items.json5"),
        "{// config\n  name: 'demo',\n  items: [{ id: 1, label: 'a' }, { id: 2, label: 'b' }],\n}\n",
    )
    .unwrap();
    std::fs::write(
        fixture.cwd.join("events.jsonl"),
        "{\"id\":1,\"name\":\"a\"}\nnot json\n{\"id\":2,\"extra\":true}\n",
    )
    .unwrap();
    let outside = fixture.agent_dir.join("outside.csv");
    std::fs::write(&outside, "x\n1\n").unwrap();

    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/datasets/files?cwd={}",
                urlencoding(&fixture.cwd)
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let paths: Vec<&str> = body["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|file| file["path"].as_str())
        .collect();
    assert!(paths.contains(&"orders.csv"));
    assert!(paths.contains(&"items.json5"));
    assert!(paths.contains(&"events.jsonl"));

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/datasets/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "orders.csv" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["dataset"]["format"], "csv");
    assert_eq!(body["dataset"]["kind"], "table");
    let csv_id = body["dataset"]["id"].as_str().unwrap().to_string();

    let filters = urlencoding(Path::new(
        &json!([{ "column": "total", "op": "gte", "value": "20" }]).to_string(),
    ));
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/datasets/{csv_id}/table?sort=total&dir=desc&limit=1&filters={filters}"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(body["result"]["rows"][0]["name"], "Cy");
    assert_eq!(body["result"]["hasMore"], true);

    // A second window of the same query reuses the per-handle table cache.
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/datasets/{csv_id}/table?sort=total&dir=desc&limit=1&offset=1&filters={filters}"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"][0]["name"], "Bob");
    assert_eq!(body["result"]["total"], 2);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/datasets/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "items.json5" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["dataset"]["kind"], "json");
    assert_eq!(body["dataset"]["root"]["kind"], "object");
    let json_id = body["dataset"]["id"].as_str().unwrap().to_string();

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/datasets/{json_id}/tree?path=/items&limit=1"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["node"]["kind"], "array");
    assert_eq!(body["node"]["total"], 2);
    assert_eq!(body["node"]["hasMore"], true);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/datasets/{json_id}/tree?path=/items&offset=1&limit=1"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["node"]["children"][0]["path"], "/items/1");
    assert_eq!(body["node"]["hasMore"], false);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/datasets/{json_id}/table?path=/items&sort=id&dir=desc"
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"][0]["label"], "b");

    // The root object itself is a one-row table (one column per key).
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/datasets/{json_id}/table"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(body["result"]["rows"][0]["name"], "demo");
    assert_eq!(body["result"]["total"], 1);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/datasets/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "events.jsonl" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let jsonl_id = body["dataset"]["id"].as_str().unwrap().to_string();
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/datasets/{jsonl_id}/table"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 2);
    assert_eq!(body["result"]["errors"][0]["line"], 2);

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .method("POST")
            .uri("/api/datasets/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "cwd": fixture.cwd.to_string_lossy(), "path": "../agent/outside.csv" })
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri("/api/datasets/does-not-exist/table")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, body) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/datasets/{csv_id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["removed"], true);
}

#[tokio::test]
async fn session_artifacts_merge_explicit_writes_with_checkpoint_turns() {
    let fixture = write_fixture();
    let session_dir = std::fs::read_dir(fixture.agent_dir.join("sessions"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let session_file = std::fs::read_dir(&session_dir)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    std::fs::write(fixture.cwd.join("generated.ts"), "export const x = 1\n").unwrap();
    let cwd = fixture.cwd.to_string_lossy().into_owned();
    let generated = fixture
        .cwd
        .join("generated.ts")
        .to_string_lossy()
        .into_owned();
    let hello = fixture.cwd.join("hello.txt").to_string_lossy().into_owned();
    let deleted = fixture
        .cwd
        .join("deleted.ts")
        .to_string_lossy()
        .into_owned();
    let extra = [
        json!({
            "type": "message",
            "id": "a2",
            "parentId": "s1",
            "timestamp": "2026-01-01T00:00:01.000Z",
            "message": {
                "role": "assistant",
                "content": [{
                    "type": "toolCall",
                    "id": "call-w",
                    "name": "write",
                    "arguments": {"path": generated}
                }]
            }
        }),
        json!({
            "type": "message",
            "id": "tr2",
            "parentId": "a2",
            "timestamp": "2026-01-01T00:00:02.000Z",
            "message": {
                "role": "toolResult",
                "toolCallId": "call-w",
                "toolName": "write",
                "content": [{"type": "text", "text": "ok"}],
                "isError": false,
                "timestamp": 5000
            }
        }),
        json!({
            "type": "custom",
            "customType": "pi-star:checkpoints",
            "id": "cp1",
            "parentId": "tr2",
            "timestamp": "2026-01-01T00:00:06.000Z",
            "data": {
                "format": 1,
                "cwd": cwd,
                "kind": "turn",
                "turn": 1,
                "oid": "turn1",
                "parent": "base",
                "afterEntryId": "a2",
                "message": "pi-star: test turn 1",
                "createdAt": "2026-01-01T00:00:06.000Z",
                "files": [
                    {"filePath": hello, "status": "modified"},
                    {"filePath": deleted, "status": "deleted"}
                ]
            }
        }),
    ];
    let mut text = std::fs::read_to_string(&session_file).unwrap();
    for entry in &extra {
        text.push_str(&entry.to_string());
        text.push('\n');
    }
    std::fs::write(&session_file, text).unwrap();

    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}/artifacts", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["checkpointAvailable"], true);
    assert_eq!(body["incomplete"], false);
    let artifacts = body["artifacts"].as_array().unwrap();
    assert_eq!(artifacts.len(), 2, "{body}");
    assert_eq!(artifacts[0]["filePath"], hello);
    assert_eq!(artifacts[0]["status"], "modified");
    assert_eq!(artifacts[0]["sources"], json!(["checkpoint"]));
    assert_eq!(artifacts[0]["writes"], 0);
    assert_eq!(artifacts[0]["missing"], false);
    assert_eq!(artifacts[1]["filePath"], generated);
    assert_eq!(artifacts[1]["sources"], json!(["tool"]));
    assert_eq!(artifacts[1]["writes"], 1);

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}/checkpoints", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["turns"][0]["afterEntryId"], "a2");
    assert_eq!(body["turns"][0]["files"].as_array().unwrap().len(), 2);

    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let turn_checkpoints = body["turnCheckpoints"].as_array().unwrap();
    assert_eq!(turn_checkpoints.len(), 1, "{body}");
    assert_eq!(turn_checkpoints[0]["afterEntryId"], "a2");
    assert_eq!(turn_checkpoints[0]["oid"], "turn1");
    assert_eq!(turn_checkpoints[0]["files"].as_array().unwrap().len(), 2);
}

async fn fixture_bytes(app: axum::Router, uri: &str) -> (StatusCode, Vec<u8>) {
    let response = app
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    (status, bytes)
}

#[tokio::test]
async fn checkpoint_routes_read_list_status_diff_blob_and_leave_worktree() {
    let fixture = write_fixture();
    trust_fixture_project(&fixture);
    if pi_star_core::checkpoints::Fodelta::discover(&fixture.cwd).is_err() {
        return;
    }
    let session_path = fixture_session_path(&fixture);
    let manager = pi_star_core::checkpoints::CheckpointManager::new();
    let baseline = manager
        .ensure_baseline(&session_path, &fixture.cwd, None)
        .unwrap();
    assert!(!baseline.is_empty());

    std::fs::write(
        fixture.cwd.join("hello.txt"),
        "hello from the fixture\nupdated\n",
    )
    .unwrap();
    std::fs::create_dir_all(fixture.cwd.join("assets")).unwrap();
    std::fs::write(fixture.cwd.join("assets/logo.png"), b"PNG-one").unwrap();
    std::fs::write(fixture.cwd.join("rename.txt"), "rename me\n").unwrap();
    // Commit a turn after each change; the second turn covers the image and
    // rename, the first the modified text file.
    let turn1 = manager
        .commit_turn(
            &session_path,
            &fixture.cwd,
            &fixture.session_id,
            Some("a1".to_string()),
        )
        .unwrap()
        .expect("modified worktree must commit");
    std::fs::remove_file(fixture.cwd.join("rename.txt")).unwrap();
    std::fs::write(fixture.cwd.join("renamed.txt"), "rename me\n").unwrap();
    std::fs::write(fixture.cwd.join("assets/logo.png"), b"PNG-two").unwrap();
    let turn2 = manager
        .commit_turn(
            &session_path,
            &fixture.cwd,
            &fixture.session_id,
            Some("a1".to_string()),
        )
        .unwrap()
        .expect("second change must commit");

    let app = router(&fixture).await;
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{}/checkpoints", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["enabled"], true, "{body}");
    assert_eq!(body["state"], "ready", "{body}");
    assert_eq!(body["baseline"], baseline, "{body}");
    let turns = body["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2, "{body}");
    assert_eq!(turns[0]["oid"], turn2.oid, "{body}");
    assert_eq!(turns[1]["oid"], turn1.oid, "{body}");
    assert!(turns[0]["files"].is_array(), "{body}");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/status?rev={}",
                fixture.session_id, turn1.oid
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "checkpoint", "{body}");
    let files = body["files"].as_array().unwrap();
    let hello = fixture.cwd.join("hello.txt");
    let hello_change = files
        .iter()
        .find(|file| file["filePath"] == hello.to_string_lossy().as_ref())
        .expect("hello.txt change");
    assert_eq!(hello_change["status"], "modified", "{body}");

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/status?rev={}",
                fixture.session_id, turn2.oid
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let files = body["files"].as_array().unwrap();
    let renamed = files
        .iter()
        .find(|file| {
            file["filePath"]
                .as_str()
                .is_some_and(|path| path.ends_with("renamed.txt"))
        })
        .expect("renamed.txt change");
    assert_eq!(renamed["status"], "renamed", "{body}");
    assert!(
        renamed["originalPath"]
            .as_str()
            .is_some_and(|path| path.ends_with("rename.txt")),
        "{body}"
    );

    let hello_uri = format!(
        "/api/sessions/{}/checkpoints/diff?rev={}&path={}",
        fixture.session_id,
        turn1.oid,
        hello.to_string_lossy()
    );
    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(&hello_uri)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "checkpoint", "{body}");
    assert_eq!(body["supported"], true, "{body}");
    assert!(
        body["patch"]
            .as_str()
            .is_some_and(|patch| patch.contains("+updated")),
        "{body}"
    );

    // Invalid revision, relative path and outside-cwd path are rejected.
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/diff?rev=missing&path={}",
                fixture.session_id,
                hello.to_string_lossy()
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/diff?rev=worktree&path=hello.txt",
                fixture.session_id
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let outside = fixture.cwd.parent().unwrap().join("outside.txt");
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/diff?rev=worktree&path={}",
                fixture.session_id,
                outside.to_string_lossy()
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Image blob after/before and non-image rejection.
    let image = fixture.cwd.join("assets/logo.png");
    let (status, bytes) = fixture_bytes(
        app.clone(),
        &format!(
            "/api/sessions/{}/checkpoints/blob?rev={}&path={}&side=after",
            fixture.session_id,
            turn2.oid,
            image.to_string_lossy()
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes.as_slice(), b"PNG-two");
    let (status, bytes) = fixture_bytes(
        app.clone(),
        &format!(
            "/api/sessions/{}/checkpoints/blob?rev={}&path={}&side=before",
            fixture.session_id,
            turn2.oid,
            image.to_string_lossy()
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes.as_slice(), b"PNG-one");
    let (status, _) = call(
        app.clone(),
        Request::builder()
            .uri(format!(
                "/api/sessions/{}/checkpoints/blob?rev=worktree&path={}",
                fixture.session_id,
                hello.to_string_lossy()
            ))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Reads/commits did not rewrite the worktree.
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("hello.txt")).unwrap(),
        "hello from the fixture\nupdated\n"
    );
    assert_eq!(std::fs::read(image).unwrap(), b"PNG-two");

    // Deleting the session removes the session file but keeps the shared store.
    let (status, body) = call(
        app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/sessions/{}", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(fixture.cwd.join(".fodelta").is_dir());
    assert!(fixture.cwd.join(".fodelta/pi-star.json").is_file());
}

#[tokio::test]
async fn checkpoint_list_reports_foreign_store_without_writing_it() {
    let fixture = write_fixture();
    trust_fixture_project(&fixture);
    std::fs::create_dir_all(fixture.cwd.join(".fodelta")).unwrap();
    let app = router(&fixture).await;
    let (status, body) = call(
        app,
        Request::builder()
            .uri(format!("/api/sessions/{}/checkpoints", fixture.session_id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["state"], "foreign-repository", "{body}");
    assert_eq!(body["enabled"], false, "{body}");
    assert_eq!(
        std::fs::read_dir(fixture.cwd.join(".fodelta"))
            .unwrap()
            .count(),
        0,
        "a foreign store must be left untouched"
    );
}

#[tokio::test]
async fn user_images_defer_to_a_private_route_and_return_the_original_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let agent_dir = temp.path().join("agent");
    let data_dir = temp.path().join("data");
    let ui_dir = temp.path().join("ui");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(ui_dir.join("index.html"), "<!doctype html>").unwrap();
    let session_id = "image-session-0001";
    let dir = agent_dir
        .join("sessions")
        .join(pi_star_core::config::encode_cwd(&cwd));
    std::fs::create_dir_all(&dir).unwrap();
    let lines = [
        json!({"type":"session","version":3,"id":session_id,"timestamp":"2026-01-01T00:00:00.000Z","cwd":cwd.to_string_lossy()}),
        json!({
            "type":"message","id":"u1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z",
            "message":{"role":"user","content":[
                {"type":"text","text":"look at these"},
                {"type":"image","source":{"type":"base64","media_type":"image/png","data":"AQID"}},
                {"type":"image","data":"BAUG","mimeType":"image/jpeg"}
            ]}
        }),
        json!({
            "type":"message","id":"a1","parentId":"u1","timestamp":"2026-01-01T00:00:02.000Z",
            "message":{"role":"assistant","content":[{"type":"text","text":"seen"}]}
        }),
    ];
    std::fs::write(
        dir.join(format!("2026-01-01T00-00-00.000Z_{session_id}.jsonl")),
        lines
            .iter()
            .map(|line| line.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    let fixture = Fixture {
        data_dir,
        agent_dir,
        ui_dir,
        session_id: session_id.to_string(),
        cwd,
        _temp: temp,
    };
    let app = router(&fixture).await;

    let (status, body) = call(
        app.clone(),
        Request::builder()
            .uri(format!("/api/sessions/{session_id}/context?deferMedia=1"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let user = body["context"]["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|message| message["role"] == "user")
        .expect("user message");
    assert_eq!(
        user["content"][1]["source"]["url"],
        format!("/api/sessions/{session_id}/entries/u1/user-image?blockIndex=1")
    );
    assert_eq!(user["content"][1]["source"]["uploadBytes"], 3);
    assert_eq!(user["content"][1]["source"]["media_type"], "image/png");
    assert_eq!(
        user["content"][2]["source"]["url"],
        format!("/api/sessions/{session_id}/entries/u1/user-image?blockIndex=2")
    );
    assert_eq!(user["content"][2]["source"]["uploadBytes"], 3);
    assert_eq!(user["content"][2]["source"]["media_type"], "image/jpeg");

    for (index, expected, mime) in [
        (1, vec![1_u8, 2, 3], "image/png"),
        (2, vec![4_u8, 5, 6], "image/jpeg"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/api/sessions/{session_id}/entries/u1/user-image?blockIndex={index}"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get(header::CONTENT_TYPE).unwrap(), mime);
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, max-age=31536000, immutable"
        );
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.as_ref(), expected.as_slice());
    }

    // The tool-result route does not serve a user's upload.
    let response = app
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/sessions/{session_id}/entries/u1/tool-result-image?blockIndex=1"
                ))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

//! Read-only probing of fixed loopback model runtimes.
//!
//! The route never accepts a target from the client: it only asks the fixed
//! loopback presets below, sends no credentials, follows no redirects, uses no
//! proxy and bounds every request as well as the whole sweep.

use std::time::Duration;

use axum::response::Response;
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::Value;

use pi_star_core::models::FetchedModel;

const ITEM_TIMEOUT: Duration = Duration::from_millis(1_000);
const TOTAL_TIMEOUT: Duration = Duration::from_millis(3_000);
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const SAMPLE_MODELS: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProbeMode {
    Fixed,
    Ollama,
    /// llama.cpp, LocalAI and generic OpenAI-compatible servers share 8080.
    Shared8080,
}

#[derive(Debug, Clone)]
struct ProbeSpec {
    kind: &'static str,
    name: &'static str,
    base_url: String,
    mode: ProbeMode,
}

impl ProbeSpec {
    fn fixed(kind: &'static str, name: &'static str, base_url: &str, mode: ProbeMode) -> Self {
        Self {
            kind,
            name,
            base_url: base_url.to_string(),
            mode,
        }
    }
}

/// The fixed loopback presets the route probes. Port 8080 appears once for
/// llama.cpp/LocalAI/generic OpenAI-compatible and is classified by response.
fn default_specs() -> Vec<ProbeSpec> {
    vec![
        ProbeSpec::fixed(
            "ollama",
            "Ollama",
            "http://127.0.0.1:11434",
            ProbeMode::Ollama,
        ),
        ProbeSpec::fixed(
            "lm-studio",
            "LM Studio",
            "http://127.0.0.1:1234",
            ProbeMode::Fixed,
        ),
        ProbeSpec::fixed(
            "openai-compatible",
            "OpenAI-compatible local service",
            "http://127.0.0.1:8080",
            ProbeMode::Shared8080,
        ),
        ProbeSpec::fixed("vllm", "vLLM", "http://127.0.0.1:8000", ProbeMode::Fixed),
        ProbeSpec::fixed(
            "sglang",
            "SGLang",
            "http://127.0.0.1:30000",
            ProbeMode::Fixed,
        ),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProbeError {
    Unreachable,
    Timeout,
    HttpStatus,
    InvalidResponse,
}

impl ProbeError {
    fn as_str(self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::Timeout => "timeout",
            Self::HttpStatus => "http_error",
            Self::InvalidResponse => "invalid_response",
        }
    }
}

#[derive(Debug, Clone)]
struct ModelListing {
    models: Vec<FetchedModel>,
    markers: String,
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    kind: String,
    name: String,
    base_url: String,
    error: Option<&'static str>,
    models: Vec<FetchedModel>,
}

impl ProbeOutcome {
    fn ok(spec: &ProbeSpec, kind: &str, name: &str, models: Vec<FetchedModel>) -> Self {
        Self {
            kind: kind.to_string(),
            name: name.to_string(),
            base_url: spec.base_url.trim_end_matches('/').to_string(),
            error: None,
            models: dedup_models(models),
        }
    }

    fn error(spec: &ProbeSpec, error: ProbeError) -> Self {
        Self {
            kind: spec.kind.to_string(),
            name: spec.name.to_string(),
            base_url: spec.base_url.trim_end_matches('/').to_string(),
            error: Some(error.as_str()),
            models: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeCandidate {
    kind: String,
    name: String,
    base_url: String,
    model_count: usize,
    models: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeResult {
    kind: String,
    name: String,
    base_url: String,
    reachable: bool,
    error: Option<&'static str>,
}

#[derive(Debug, Serialize)]
struct ProbeResponse {
    candidates: Vec<ProbeCandidate>,
    results: Vec<ProbeResult>,
}

/// `POST /api/local-providers/probe`: probe only the fixed loopback presets.
/// Any request body/query/header is ignored; there is no target parameter.
pub async fn probe() -> Response {
    let response = probe_specs(default_specs(), ITEM_TIMEOUT, TOTAL_TIMEOUT).await;
    crate::routes::no_store(response)
}

async fn probe_specs(
    specs: Vec<ProbeSpec>,
    item_timeout: Duration,
    total_timeout: Duration,
) -> ProbeResponse {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let jobs = specs.iter().cloned().map(|spec| {
        let client = client.clone();
        async move {
            match tokio::time::timeout(item_timeout, probe_one(&client, &spec)).await {
                Ok(outcome) => outcome,
                Err(_) => ProbeOutcome::error(&spec, ProbeError::Timeout),
            }
        }
    });

    let outcomes =
        match tokio::time::timeout(total_timeout, futures_util::future::join_all(jobs)).await {
            Ok(outcomes) => outcomes,
            Err(_) => specs
                .iter()
                .map(|spec| ProbeOutcome::error(spec, ProbeError::Timeout))
                .collect(),
        };

    let mut candidates = Vec::new();
    let mut results = Vec::new();
    for outcome in outcomes {
        results.push(ProbeResult {
            kind: outcome.kind.clone(),
            name: outcome.name.clone(),
            base_url: outcome.base_url.clone(),
            reachable: outcome.error.is_none(),
            error: outcome.error,
        });
        if outcome.error.is_some() {
            continue;
        }
        let model_count = outcome.models.len();
        let models = outcome
            .models
            .iter()
            .map(|model| {
                model
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(&model.id)
                    .to_string()
            })
            .take(SAMPLE_MODELS)
            .collect();
        candidates.push(ProbeCandidate {
            kind: outcome.kind,
            name: outcome.name,
            base_url: outcome.base_url,
            model_count,
            models,
        });
    }
    ProbeResponse {
        candidates,
        results,
    }
}

async fn probe_one(client: &reqwest::Client, spec: &ProbeSpec) -> ProbeOutcome {
    let base = spec.base_url.trim_end_matches('/');
    match spec.mode {
        ProbeMode::Ollama => {
            let v1_url = format!("{base}/v1/models");
            let tags_url = format!("{base}/api/tags");
            let (v1, tags) = tokio::join!(
                fetch_openai_models(client, &v1_url),
                fetch_ollama_tags(client, &tags_url),
            );
            match (v1, tags) {
                (Ok(listing), tags) => {
                    let models = if listing.models.is_empty() {
                        tags.map(|tags| tags.models).unwrap_or_default()
                    } else {
                        listing.models
                    };
                    ProbeOutcome::ok(spec, spec.kind, spec.name, models)
                }
                (Err(_), Ok(tags)) => ProbeOutcome::ok(spec, spec.kind, spec.name, tags.models),
                (Err(error), Err(_)) => ProbeOutcome::error(spec, error),
            }
        }
        _ => match fetch_openai_models(client, &format!("{base}/v1/models")).await {
            Ok(listing) => {
                let (kind, name) = if spec.mode == ProbeMode::Shared8080 {
                    classify_shared_8080(&listing)
                } else {
                    (spec.kind, spec.name)
                };
                ProbeOutcome::ok(spec, kind, name, listing.models)
            }
            Err(error) => ProbeOutcome::error(spec, error),
        },
    }
}

fn classify_shared_8080(listing: &ModelListing) -> (&'static str, &'static str) {
    let markers = listing.markers.to_ascii_lowercase();
    if markers.contains("localai") {
        ("localai", "LocalAI")
    } else if markers.contains("llama.cpp")
        || markers.contains("llamacpp")
        || markers.contains("llama_cpp")
        || markers.contains("llama-server")
        || markers.contains("llama")
    {
        ("llama-cpp", "llama.cpp")
    } else {
        ("openai-compatible", "OpenAI-compatible local service")
    }
}

async fn fetch_openai_models(
    client: &reqwest::Client,
    url: &str,
) -> Result<ModelListing, ProbeError> {
    let (payload, header_hints) = fetch_json(client, url).await?;
    let models = parse_openai_models(&payload).ok_or(ProbeError::InvalidResponse)?;
    let markers = format!("{} {}", header_hints, collect_owner_markers(&payload));
    Ok(ModelListing { models, markers })
}

async fn fetch_ollama_tags(
    client: &reqwest::Client,
    url: &str,
) -> Result<ModelListing, ProbeError> {
    let (payload, header_hints) = fetch_json(client, url).await?;
    let models = parse_ollama_tags(&payload).ok_or(ProbeError::InvalidResponse)?;
    let markers = format!("{} {}", header_hints, collect_owner_markers(&payload));
    Ok(ModelListing { models, markers })
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Result<(Value, String), ProbeError> {
    // No Authorization/API key/cookie header: probes are strictly anonymous.
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(map_reqwest_error)?;
    if !response.status().is_success() {
        return Err(ProbeError::HttpStatus);
    }
    let headers = response.headers().clone();
    let mut hints = String::new();
    for name in [
        reqwest::header::SERVER,
        reqwest::header::HeaderName::from_static("x-powered-by"),
    ] {
        if let Some(value) = headers.get(name).and_then(|value| value.to_str().ok()) {
            hints.push_str(value);
            hints.push(' ');
        }
    }
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(map_reqwest_error)?;
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(ProbeError::InvalidResponse);
        }
        bytes.extend_from_slice(&chunk);
    }
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| ProbeError::InvalidResponse)?;
    Ok((payload, hints))
}

fn map_reqwest_error(error: reqwest::Error) -> ProbeError {
    if error.is_timeout() {
        ProbeError::Timeout
    } else {
        ProbeError::Unreachable
    }
}

fn parse_openai_models(payload: &Value) -> Option<Vec<FetchedModel>> {
    // Reuse the server's existing provider-list parser first.
    let parsed = pi_star_core::models::parse_models_response("openai-completions", payload);
    if !parsed.is_empty() {
        return Some(parsed);
    }
    if let Some(items) = payload.as_array() {
        return Some(items.iter().filter_map(parse_generic_model).collect());
    }
    let keys = ["data", "models", "results", "items"];
    for key in keys {
        if let Some(items) = payload.get(key).and_then(Value::as_array) {
            return Some(items.iter().filter_map(parse_generic_model).collect());
        }
        if let Some(items) = payload.get(key).and_then(Value::as_object) {
            return Some(items.values().filter_map(parse_generic_model).collect());
        }
    }
    None
}

fn parse_ollama_tags(payload: &Value) -> Option<Vec<FetchedModel>> {
    let items = payload.get("models")?.as_array()?;
    Some(items.iter().filter_map(parse_generic_model).collect())
}

fn parse_generic_model(value: &Value) -> Option<FetchedModel> {
    match value {
        Value::String(id) => {
            let id = id.trim();
            (!id.is_empty()).then(|| FetchedModel {
                id: id.to_string(),
                name: None,
                ..FetchedModel::default()
            })
        }
        Value::Object(map) => {
            let raw_id = map
                .get("id")
                .or_else(|| map.get("model"))
                .or_else(|| map.get("name"))
                .and_then(Value::as_str)?
                .trim();
            let id = raw_id.strip_prefix("models/").unwrap_or(raw_id);
            if id.is_empty() {
                return None;
            }
            let name = map
                .get("display_name")
                .or_else(|| map.get("displayName"))
                .or_else(|| map.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty() && *name != id)
                .map(str::to_string);
            Some(FetchedModel {
                id: id.to_string(),
                name,
                ..FetchedModel::default()
            })
        }
        _ => None,
    }
}

fn collect_owner_markers(payload: &Value) -> String {
    let mut markers = String::new();
    for key in ["data", "models", "results", "items"] {
        if let Some(items) = payload.get(key).and_then(Value::as_array) {
            for item in items {
                if let Some(owner) = item
                    .get("owned_by")
                    .or_else(|| item.get("ownedBy"))
                    .and_then(Value::as_str)
                {
                    markers.push_str(owner);
                    markers.push(' ');
                }
            }
        }
    }
    markers
}

fn dedup_models(models: Vec<FetchedModel>) -> Vec<FetchedModel> {
    let mut seen = std::collections::HashSet::new();
    models
        .into_iter()
        .filter(|model| seen.insert(model.id.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct SeenHeaders {
        requests: Arc<Mutex<Vec<(String, Vec<(String, String)>)>>>,
    }

    impl SeenHeaders {
        fn record(&self, method: &str, headers: &axum::http::HeaderMap) {
            let values = headers
                .iter()
                .filter_map(|(name, value)| {
                    Some((name.as_str().to_string(), value.to_str().ok()?.to_string()))
                })
                .collect();
            self.requests
                .lock()
                .unwrap()
                .push((method.to_string(), values));
        }
    }

    fn test_server(routes: axum::Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, routes).await;
        });
        (format!("http://{}", addr), handle)
    }

    #[test]
    fn default_presets_are_loopback_and_ports_are_unique() {
        let specs = default_specs();
        let mut ports = std::collections::BTreeSet::new();
        for spec in &specs {
            let rest = spec
                .base_url
                .strip_prefix("http://127.0.0.1:")
                .expect("only loopback presets");
            ports.insert(rest.parse::<u16>().unwrap());
        }
        assert_eq!(ports.len(), specs.len(), "shared ports are deduped");
        for port in [11434, 1234, 8080, 8000, 30000] {
            assert!(ports.contains(&port), "missing preset port {port}");
        }
    }

    #[tokio::test]
    async fn probe_parses_models_and_sends_no_credentials() {
        let seen = SeenHeaders::default();
        let handler_seen_v1 = seen.clone();
        let handler_seen_tags = seen.clone();
        let router = axum::Router::new()
            .route(
                "/v1/models",
                axum::routing::get(move |headers: axum::http::HeaderMap| {
                    let seen = handler_seen_v1.clone();
                    async move {
                        seen.record("GET", &headers);
                        axum::Json(serde_json::json!({
                            "object": "list",
                            "data": [
                                {"id": "llama3.2:latest", "display_name": "Llama 3.2"},
                                {"id": "qwen2.5:7b"}
                            ]
                        }))
                    }
                }),
            )
            .route(
                "/api/tags",
                axum::routing::get(move |headers: axum::http::HeaderMap| {
                    let seen = handler_seen_tags.clone();
                    async move {
                        seen.record("GET", &headers);
                        axum::Json(serde_json::json!({
                            "models": [{"name": "llama3.2:latest"}]
                        }))
                    }
                }),
            );
        let (base, handle) = test_server(router);
        let specs = vec![ProbeSpec::fixed(
            "ollama",
            "Ollama",
            &base,
            ProbeMode::Ollama,
        )];
        let response = probe_specs(specs, Duration::from_millis(500), Duration::from_secs(1)).await;
        assert_eq!(response.candidates.len(), 1);
        let candidate = &response.candidates[0];
        assert_eq!(candidate.kind, "ollama");
        assert_eq!(candidate.model_count, 2);
        assert_eq!(candidate.models, vec!["Llama 3.2", "qwen2.5:7b"]);
        assert_eq!(response.results[0].base_url, base);
        assert!(response.results[0].reachable);

        let requests = seen.requests.lock().unwrap();
        assert!(!requests.is_empty());
        for (method, headers) in requests.iter() {
            assert_eq!(method, "GET");
            for (name, _) in headers {
                assert_ne!(name, "authorization");
                assert_ne!(name, "cookie");
                assert_ne!(name, "x-api-key");
            }
        }
        handle.abort();
    }

    #[tokio::test]
    async fn shared_8080_identifies_by_response() {
        let llama = axum::Router::new().route(
            "/v1/models",
            axum::routing::get(|| async {
                let mut response =
                    axum::Json(serde_json::json!({"data": [{"id": "model-a"}]})).into_response();
                response
                    .headers_mut()
                    .insert("server", "llama.cpp".parse().unwrap());
                response
            }),
        );
        let generic = axum::Router::new().route(
            "/v1/models",
            axum::routing::get(|| async {
                axum::Json(serde_json::json!({"data": [{"id": "model-b"}]}))
            }),
        );
        let localai = axum::Router::new().route(
            "/v1/models",
            axum::routing::get(|| async {
                axum::Json(serde_json::json!({
                    "data": [{"id": "model-c", "owned_by": "localai"}]
                }))
            }),
        );
        let (llama_base, llama_handle) = test_server(llama);
        let (generic_base, generic_handle) = test_server(generic);
        let (localai_base, localai_handle) = test_server(localai);

        let cases = [
            (llama_base, "llama-cpp", "llama.cpp"),
            (
                generic_base,
                "openai-compatible",
                "OpenAI-compatible local service",
            ),
            (localai_base, "localai", "LocalAI"),
        ];
        for (base, kind, name) in cases {
            let specs = vec![ProbeSpec::fixed(
                "openai-compatible",
                "OpenAI-compatible local service",
                &base,
                ProbeMode::Shared8080,
            )];
            let response =
                probe_specs(specs, Duration::from_millis(500), Duration::from_secs(1)).await;
            assert_eq!(response.candidates.len(), 1);
            assert_eq!(response.candidates[0].kind, kind);
            assert_eq!(response.candidates[0].name, name);
        }
        llama_handle.abort();
        generic_handle.abort();
        localai_handle.abort();
    }

    #[tokio::test]
    async fn probe_timeout_is_bounded_and_errors_are_not_candidates() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let slow_addr = listener.local_addr().unwrap();
        let slow_handle = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    drop(socket);
                });
            }
        });
        let dead_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);
        let invalid =
            axum::Router::new().route("/v1/models", axum::routing::get(|| async { "not json" }));
        let (invalid_base, invalid_handle) = test_server(invalid);

        let specs = vec![
            ProbeSpec::fixed(
                "slow",
                "Slow",
                &format!("http://{slow_addr}"),
                ProbeMode::Fixed,
            ),
            ProbeSpec::fixed(
                "dead",
                "Dead",
                &format!("http://{dead_addr}"),
                ProbeMode::Fixed,
            ),
            ProbeSpec::fixed("invalid", "Invalid", &invalid_base, ProbeMode::Fixed),
        ];
        let started = std::time::Instant::now();
        let response =
            probe_specs(specs, Duration::from_millis(80), Duration::from_millis(500)).await;
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "bounded timeout"
        );
        assert!(response.candidates.is_empty());
        let error_for = |kind: &str| {
            response
                .results
                .iter()
                .find(|result| result.kind == kind)
                .unwrap()
        };
        assert_eq!(error_for("slow").error, Some("timeout"));
        assert_eq!(error_for("dead").error, Some("unreachable"));
        assert_eq!(error_for("invalid").error, Some("invalid_response"));
        assert!(response.results.iter().all(|result| !result.reachable));
        slow_handle.abort();
        invalid_handle.abort();
    }

    #[tokio::test]
    async fn total_timeout_caps_the_whole_sweep() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    drop(socket);
                });
            }
        });
        let specs = vec![
            ProbeSpec::fixed("one", "One", &format!("http://{addr}"), ProbeMode::Fixed),
            ProbeSpec::fixed("two", "Two", &format!("http://{addr}"), ProbeMode::Fixed),
        ];
        let started = std::time::Instant::now();
        let response = probe_specs(specs, Duration::from_secs(5), Duration::from_millis(100)).await;
        assert!(started.elapsed() < Duration::from_millis(700));
        assert!(response.candidates.is_empty());
        assert_eq!(response.results.len(), 2);
        assert!(
            response
                .results
                .iter()
                .all(|result| result.error == Some("timeout"))
        );
        handle.abort();
    }
}

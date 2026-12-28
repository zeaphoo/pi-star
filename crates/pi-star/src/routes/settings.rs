use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use pi_star_core::agent::backend::BackendKind;
use pi_star_core::models::{self, model_defs, read_json};
use pi_star_core::settings;

use crate::routes::{bad_request, blocking, forbidden, internal, no_store, not_found};
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct CwdQuery {
    cwd: Option<String>,
    scope: Option<String>,
}

pub async fn models(State(state): State<Arc<AppState>>, Query(query): Query<CwdQuery>) -> Response {
    // The model list comes from the global agent config. The cwd is accepted for
    // client compatibility but is not read here, so it needs no roots check.
    let all = query.scope.as_deref() == Some("all");
    let state_for_models = state.clone();
    let data = match blocking(move || {
        if all {
            state_for_models.models_all()
        } else {
            state_for_models.models()
        }
    })
    .await
    {
        Ok(data) => data,
        Err(response) => return response,
    };
    match data {
        Ok(data) => no_store(data),
        Err(error) => internal(error),
    }
}

#[derive(Debug, Deserialize)]
pub struct DefaultModelBody {
    #[serde(rename = "provider")]
    provider: Option<String>,
    #[serde(rename = "modelId")]
    model_id: Option<String>,
    #[serde(rename = "thinkingLevel")]
    thinking_level: Option<String>,
}

pub async fn set_default_model(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DefaultModelBody>,
) -> Response {
    let state_for = state.clone();
    match blocking(move || set_default_model_sync(&state_for, body)).await {
        Ok(response) => response,
        Err(response) => response,
    }
}

fn set_default_model_sync(state: &AppState, body: DefaultModelBody) -> Response {
    if let (Some(provider), Some(model_id)) = (body.provider.as_ref(), body.model_id.as_ref()) {
        if models::find_model(&state.config, provider, model_id)
            .ok()
            .flatten()
            .is_none()
        {
            return not_found(format!("Model not available: {provider}/{model_id}"));
        }
        if let Err(error) = settings::set_default_model(
            &state.config,
            provider,
            model_id,
            body.thinking_level.as_deref(),
        ) {
            return internal(error);
        }
    } else if let Some(level) = body.thinking_level.as_deref() {
        if let Err(error) = settings::set_default_thinking_level(&state.config, level) {
            return internal(error);
        }
        state.invalidate_models();
    } else {
        return bad_request("Expected provider and modelId, or a valid thinkingLevel");
    }
    no_store(json!({"ok": true}))
}

pub async fn enabled_models(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CwdQuery>,
) -> Response {
    let _ = query;
    let state_for_view = state.clone();
    match blocking(move || enabled_models_view(&state_for_view)).await {
        Ok(Ok(view)) => no_store(view),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

fn enabled_patterns(state: &AppState) -> Vec<String> {
    settings::read_settings(&state.config)
        .get("enabledModels")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

fn custom_providers(state: &AppState) -> HashSet<String> {
    read_json(&state.config.models_path())
        .and_then(|value| {
            value
                .get("providers")
                .and_then(Value::as_object)
                .map(|providers| providers.keys().cloned().collect())
        })
        .unwrap_or_default()
}

fn enabled_models_view(state: &AppState) -> anyhow::Result<Value> {
    let patterns = enabled_patterns(state);
    let all_enabled = patterns.is_empty();
    let data = state.models_all()?;
    let refs = data
        .model_list
        .iter()
        .map(|model| format!("{}/{}", model.provider, model.id))
        .collect::<Vec<_>>();
    let resolutions = models::resolve_patterns(&patterns, &refs);
    let enabled = models::enabled_model_refs(&patterns, &refs);
    let pins = models::thinking_pins_for(&patterns, &refs);
    let custom = custom_providers(state);
    let custom_names = models::custom_provider_names(&state.config);
    let mut providers: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for model in &data.model_list {
        let reference = format!("{}/{}", model.provider, model.id);
        let mut entry = json!({
            "id": model.id,
            "name": model.name,
            "ref": reference,
            "enabled": enabled.contains(&reference),
            "thinkingPin": pins.get(&reference),
        });
        // The panel shows this as the override box's placeholder. Absent when
        // pi resolves no window for the model, as in pi-web.
        if let Some(context_window) = model.context_window {
            entry["contextWindow"] = Value::from(context_window);
        }
        providers
            .entry(model.provider.clone())
            .or_default()
            .push(entry);
    }
    let providers = providers
        .into_iter()
        .map(|(id, models)| {
            let enabled_count = models
                .iter()
                .filter(|model| model.get("enabled").and_then(Value::as_bool) == Some(true))
                .count();
            json!({
                "id": id.clone(),
                "name": custom_names
                    .get(&id)
                    .cloned()
                    .unwrap_or_else(|| models::provider_display_name(&id)),
                "kind": if custom.contains(&id) { "custom" } else { "builtin" },
                "enabledCount": enabled_count,
                "models": models,
            })
        })
        .collect::<Vec<_>>();
    let stale = resolutions
        .iter()
        .filter(|(_, matched, _)| matched.is_empty())
        .map(|(pattern, _, _)| pattern.clone())
        .collect::<Vec<_>>();
    Ok(json!({
        "allEnabled": all_enabled,
        "patterns": if all_enabled { Value::Null } else { json!(patterns) },
        "stalePatterns": stale,
        "enabledTotal": if all_enabled { refs.len() } else { enabled.len() },
        "availableTotal": refs.len(),
        "providers": providers,
        "scope": "global",
        "settingsPath": state.config.settings_path().to_string_lossy(),
        "editable": true,
    }))
}

#[derive(Debug, Deserialize, Default)]
pub struct RenamePair {
    from: String,
    to: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnabledModelsBody {
    op: Option<String>,
    enabled: Option<bool>,
    refs: Option<Vec<String>>,
    provider: Option<String>,
    /// `resync`: provider and model renames made by the models.json save.
    #[serde(default)]
    renames: Vec<RenamePair>,
    #[serde(default)]
    model_renames: Vec<RenamePair>,
    /// Providers that were fully enabled before the save.
    #[serde(default)]
    fully_enabled: Vec<String>,
}

pub async fn set_enabled_models(
    State(state): State<Arc<AppState>>,
    Json(body): Json<EnabledModelsBody>,
) -> Response {
    let state_for = state.clone();
    let (mut patterns, data) = match blocking(move || -> anyhow::Result<_> {
        let patterns = enabled_patterns(&state_for);
        let data = state_for.models_all()?;
        Ok((patterns, data))
    })
    .await
    {
        Ok(Ok(values)) => values,
        Ok(Err(error)) => return internal(error),
        Err(response) => return response,
    };
    let refs = data
        .model_list
        .iter()
        .map(|model| format!("{}/{}", model.provider, model.id))
        .collect::<Vec<_>>();
    match body.op.as_deref() {
        Some("clear") => patterns.clear(),
        Some("models") | Some("provider") => {
            let enabled = body.enabled.unwrap_or(true);
            let current = models::enabled_model_refs(&patterns, &refs);
            let pins = models::thinking_pins_for(&patterns, &refs);
            let targets = if let Some(provider) = body.provider {
                refs.iter()
                    .filter(|reference| reference.starts_with(&format!("{provider}/")))
                    .cloned()
                    .collect::<Vec<_>>()
            } else {
                body.refs.clone().unwrap_or_default()
            };
            let mut next = current;
            for reference in targets {
                if enabled {
                    next.insert(reference);
                } else {
                    next.remove(&reference);
                }
            }
            patterns = models::patterns_for(&next, &refs, &pins);
        }
        Some("prune") => {
            let resolutions = models::resolve_patterns(&patterns, &refs);
            patterns = resolutions
                .into_iter()
                .filter(|(_, matched, _)| !matched.is_empty())
                .map(|(pattern, _, _)| pattern)
                .collect();
        }
        Some("resync") => {
            // Repair the patterns after models.json changed: carry renames
            // through each entry and keep fully enabled providers fully on.
            for pattern in &mut patterns {
                for rename in &body.model_renames {
                    if pattern == &rename.from {
                        *pattern = rename.to.clone();
                    }
                }
                if let Some((provider, rest)) = pattern.split_once('/') {
                    if let Some(rename) = body.renames.iter().find(|rename| rename.from == provider)
                    {
                        *pattern = format!("{}/{}", rename.to, rest);
                    }
                }
            }
            for provider in &body.fully_enabled {
                let provider = body
                    .renames
                    .iter()
                    .find(|rename| &rename.from == provider)
                    .map(|rename| rename.to.clone())
                    .unwrap_or_else(|| provider.clone());
                for reference in refs
                    .iter()
                    .filter(|reference| reference.starts_with(&format!("{provider}/")))
                {
                    if !patterns.contains(reference) {
                        patterns.push(reference.clone());
                    }
                }
            }
        }
        _ => return bad_request("Invalid op"),
    }
    let config = state.config.clone();
    match blocking(move || settings::set_enabled_models(&config, patterns)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return internal(error),
        Err(response) => return response,
    }
    state.invalidate_models();
    let state_for = state.clone();
    match blocking(move || enabled_models_view(&state_for)).await {
        Ok(Ok(view)) => no_store(view),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct RefreshBody {
    provider: Option<String>,
    /// Only refresh providers whose cached list is stale; without a provider
    /// this sweeps every stale available provider.
    #[serde(default)]
    stale: bool,
}

fn models_dev_url() -> String {
    std::env::var("PI_MODELS_DEV_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "https://models.dev/api.json".to_string())
}

/// What arrived when the catalog body is not JSON. A proxy or a blocked
/// network answers 200 with a page, and the parser's own message ("expected
/// value at line 1 column 1") names neither the size nor the content.
fn catalog_decode_error(
    url: &str,
    content_type: &str,
    body: &[u8],
    error: &serde_json::Error,
) -> String {
    let start = String::from_utf8_lossy(&body[..body.len().min(120)])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "{url} sent {} bytes of {content_type} that are not JSON: {error} (starts with {start:?})",
        body.len()
    )
}

pub(crate) async fn load_model_catalog(
    state: &AppState,
) -> Result<Vec<pi_star_core::model_catalog::CatalogEntry>, String> {
    {
        let cache = state.catalog_cache.lock();
        if let Some((at, entries)) = cache.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(60 * 60) {
                return Ok(entries.clone());
            }
        }
    }
    let url = models_dev_url();
    // The catalog is ~6.7 MB (gzip brings it under 1 MB), and a slow link needs
    // longer than a request-wide deadline: an aborted body read surfaces as
    // "error decoding response body", which says nothing about the cause. Guard
    // the connect and each read instead, with a generous cap for the whole call.
    let response = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(60))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .unwrap_or_default()
        .get(&url)
        .header("Accept", "application/json")
        .header("User-Agent", concat!("pi-star/", env!("CARGO_PKG_VERSION")))
        .send()
        .await
        .map_err(|error| format!("cannot reach {url}: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("{url} returned HTTP {status}"));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("unknown")
        .to_string();
    let body = response
        .bytes()
        .await
        .map_err(|error| format!("cannot read {url}: {error}"))?;
    let url_for_parse = url.clone();
    let entries = match tokio::task::spawn_blocking(move || -> Result<Vec<_>, String> {
        let payload: Value = serde_json::from_slice(&body)
            .map_err(|error| catalog_decode_error(&url_for_parse, &content_type, &body, &error))?;
        let entries = pi_star_core::model_catalog::flatten_models_dev(&payload);
        if entries.is_empty() {
            return Err(format!("{url_for_parse} returned an empty catalog"));
        }
        Ok(entries)
    })
    .await
    {
        Ok(Ok(entries)) => entries,
        Ok(Err(error)) => return Err(error),
        Err(error) => return Err(format!("could not parse the model catalog: {error}")),
    };
    *state.catalog_cache.lock() = Some((std::time::Instant::now(), entries.clone()));
    Ok(entries)
}

pub async fn refresh_models(
    State(state): State<Arc<AppState>>,
    body: Option<Json<RefreshBody>>,
) -> Response {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    let value = crate::model_refresh::refresh_request(&state, body.provider, body.stale).await;
    no_store(value)
}

pub async fn models_config(State(state): State<Arc<AppState>>) -> Response {
    let models_path = state.config.models_path();
    match blocking(move || std::fs::read_to_string(&models_path)).await {
        Ok(Ok(text)) => match models::parse_json_text(&text) {
            Some(value) => no_store(value),
            None => crate::routes::json_error(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "models.json is not valid JSON",
            ),
        },
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            no_store(json!({"providers": {}}))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

/// pi's schema wants `samplingParams` to be an object and
/// `samplingParamsByThinkingLevel` an object of objects per thinking level; it
/// drops the whole models.json on anything else, so refuse the save instead.
fn check_sampling_params(config: &Value) -> Result<(), String> {
    const LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    let Some(providers) = config.get("providers").and_then(Value::as_object) else {
        return Ok(());
    };
    for (provider_id, provider) in providers {
        let Some(models) = provider.get("models").and_then(Value::as_array) else {
            continue;
        };
        for model in models {
            let Some(entry) = model.as_object() else {
                continue;
            };
            // The store drops models with a blank id before writing.
            if entry
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.trim().is_empty())
            {
                continue;
            }
            let model_id = entry.get("id").and_then(Value::as_str).unwrap_or("?");
            if let Some(params) = entry.get("samplingParams")
                && !params.is_object()
            {
                return Err(format!(
                    "samplingParams of {provider_id}/{model_id} must be a JSON object"
                ));
            }
            if let Some(by_level) = entry.get("samplingParamsByThinkingLevel") {
                let valid = by_level.as_object().is_some_and(|map| {
                    LEVELS
                        .iter()
                        .all(|level| map.get(*level).is_none_or(Value::is_object))
                });
                if !valid {
                    return Err(format!(
                        "samplingParamsByThinkingLevel of {provider_id}/{model_id} must be a JSON object of objects per thinking level"
                    ));
                }
            }
        }
    }
    Ok(())
}

pub async fn set_models_config(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    if !body.is_object() {
        return bad_request("Expected a JSON object");
    }
    if let Err(error) = pi_star_core::models::check_image_max_bytes(&body) {
        return bad_request(error);
    }
    if let Err(error) = check_sampling_params(&body) {
        return bad_request(error);
    }
    if let Some(providers) = body.get("providers").and_then(Value::as_object) {
        for (name, provider) in providers {
            if provider.get("api").and_then(Value::as_str) == Some("oauth")
                && provider.get("baseUrl").and_then(Value::as_str).is_none()
            {
                return bad_request(format!("Provider {name} uses oauth but has no Base URL"));
            }
        }
    }
    let models_path = state.config.models_path();
    let write_body = body.clone();
    match blocking(move || settings::write_json_atomic(&models_path, &write_body, 0o600)).await {
        Ok(Ok(())) => {
            state.invalidate_models();
            crate::model_refresh::invalidate_provider(&state, None);
            no_store(json!({"success": true}))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnectProviderBody {
    /// Optional connection intent (e.g. local/custom); never written to models.json.
    intent: Option<String>,
    #[serde(alias = "providerId")]
    id: Option<String>,
    name: Option<String>,
    api: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    models: Option<Vec<Value>>,
    /// Provider-level fields such as headers, compat, modelOverrides and authHeader.
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

struct ConnectInput {
    id: Option<String>,
    name: Option<String>,
    api: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    models: Vec<Value>,
    extra: BTreeMap<String, Value>,
}

struct ConnectOutcome {
    provider_id: String,
    created: bool,
    provider: Value,
}

struct ConnectValidationError {
    code: &'static str,
    message: String,
    provider: Option<String>,
}

impl ConnectValidationError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            provider: None,
        }
    }

    fn for_provider(code: &'static str, provider: &str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            provider: Some(provider.to_string()),
        }
    }
}

fn connect_error(
    status: StatusCode,
    code: &str,
    message: impl Into<String>,
    provider: Option<&str>,
) -> Response {
    let mut body = json!({
        "error": message.into(),
        "code": code,
    });
    if let Some(provider) = provider {
        body["provider"] = Value::String(provider.to_string());
    }
    (
        status,
        [("Content-Type", "application/json")],
        body.to_string(),
    )
        .into_response()
}

fn connect_validation_response(error: ConnectValidationError) -> Response {
    connect_error(
        StatusCode::BAD_REQUEST,
        error.code,
        error.message,
        error.provider.as_deref(),
    )
}

/// Lowercase the scheme and host, drop a default port, drop trailing slashes.
/// The path case is preserved.
fn normalize_base_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return None;
    }
    let (scheme, rest) = trimmed.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" || rest.is_empty() {
        return None;
    }
    if rest.contains('?') || rest.contains('#') {
        return None;
    }
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let (host, tail) = after_bracket.split_once(']')?;
        if host.is_empty() {
            return None;
        }
        let port = if tail.is_empty() {
            None
        } else {
            let port = tail.strip_prefix(':')?;
            if port.is_empty() {
                return None;
            }
            Some(port)
        };
        (format!("[{}]", host.to_ascii_lowercase()), port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') => {
                if host.is_empty() || port.is_empty() {
                    return None;
                }
                (host.to_ascii_lowercase(), Some(port))
            }
            Some(_) => return None,
            None => (authority.to_ascii_lowercase(), None),
        }
    };
    if host.is_empty() {
        return None;
    }
    let port = match port {
        Some(port) => {
            let port = port.parse::<u16>().ok()?;
            if port == 0 {
                return None;
            }
            let default = (scheme == "http" && port == 80) || (scheme == "https" && port == 443);
            if default { None } else { Some(port) }
        }
        None => None,
    };
    let path = path.trim_end_matches('/');
    let mut normalized = format!("{scheme}://{host}");
    if let Some(port) = port {
        normalized.push(':');
        normalized.push_str(&port.to_string());
    }
    normalized.push_str(path);
    Some(normalized)
}

fn clean_string(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

fn slugify_provider_id(raw: &str) -> String {
    let mut out = String::new();
    let mut separator = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            separator = false;
        } else if !out.is_empty() && !separator {
            out.push('-');
            separator = true;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "provider".to_string()
    } else {
        out
    }
}

fn derive_provider_id(name: Option<&str>, base_url: Option<&str>) -> String {
    if let Some(name) = name.filter(|name| !name.trim().is_empty()) {
        return slugify_provider_id(name);
    }
    if let Some(base_url) = base_url.and_then(normalize_base_url) {
        let rest = base_url
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or(&base_url);
        let authority = rest.split('/').next().unwrap_or(rest);
        let slug = slugify_provider_id(authority);
        if slug != "provider" {
            return slug;
        }
    }
    "provider".to_string()
}

fn unique_provider_id(base: &str, providers: &serde_json::Map<String, Value>) -> String {
    if !providers.contains_key(base) {
        return base.to_string();
    }
    let mut suffix = 2u32;
    loop {
        let candidate = format!("{base}-{suffix}");
        if !providers.contains_key(&candidate) {
            return candidate;
        }
        suffix = suffix.saturating_add(1);
    }
}

fn json_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64().is_some_and(|number| number != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn has_nonempty_string(entry: &serde_json::Map<String, Value>, key: &str) -> bool {
    entry
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|value| !value.trim().is_empty())
}

fn validate_connect_request(
    body: ConnectProviderBody,
) -> Result<ConnectInput, ConnectValidationError> {
    let _ = body.intent;
    let id = clean_string(body.id);
    if let Some(id) = id.as_deref()
        && (id.contains('/') || id.chars().any(char::is_control))
    {
        return Err(ConnectValidationError::for_provider(
            "invalid_id",
            id,
            format!("Provider id \"{id}\" is not valid"),
        ));
    }
    let name = clean_string(body.name);
    let api = clean_string(body.api);
    let base_url = match body.base_url {
        Some(raw) if !raw.trim().is_empty() => match normalize_base_url(&raw) {
            Some(normalized) => Some(normalized),
            None => {
                return Err(ConnectValidationError::new(
                    "invalid_base_url",
                    "Base URL must be an http or https URL",
                ));
            }
        },
        _ => None,
    };
    let api_key = clean_string(body.api_key);

    let mut models = Vec::new();
    let mut seen = HashSet::new();
    for model in body.models.unwrap_or_default() {
        let Some(object) = model.as_object() else {
            return Err(ConnectValidationError::new(
                "invalid_model",
                "Model entries must be JSON objects with a non-empty id",
            ));
        };
        let Some(id) = object
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            return Err(ConnectValidationError::new(
                "invalid_model",
                "Model entries must be JSON objects with a non-empty id",
            ));
        };
        if seen.insert(id.to_string()) {
            models.push(model);
        }
    }

    Ok(ConnectInput {
        id,
        name,
        api,
        base_url,
        api_key,
        models,
        extra: body.extra,
    })
}

fn provider_base_matches(entry: &serde_json::Map<String, Value>, normalized: &str) -> bool {
    entry
        .get("baseUrl")
        .and_then(Value::as_str)
        .and_then(normalize_base_url)
        .is_some_and(|existing| existing == normalized)
}

fn merge_provider_document(
    document: &mut Value,
    input: ConnectInput,
) -> Result<ConnectOutcome, ConnectValidationError> {
    let root = document.as_object_mut().ok_or_else(|| {
        ConnectValidationError::new("invalid_config", "models.json must contain a JSON object")
    })?;
    if !root.contains_key("providers") || root.get("providers").is_some_and(Value::is_null) {
        root.insert("providers".to_string(), json!({}));
    }
    let providers = root
        .get_mut("providers")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| {
            ConnectValidationError::new(
                "invalid_config",
                "models.json providers must be a JSON object",
            )
        })?;

    let base_match = input.base_url.as_deref().and_then(|wanted| {
        providers.iter().find_map(|(id, entry)| {
            let entry = entry.as_object()?;
            provider_base_matches(entry, wanted).then(|| id.clone())
        })
    });

    let mut created = false;
    let provider_id = if let Some(matched) = base_match {
        matched
    } else if let Some(requested) = input.id.clone() {
        match providers.get(&requested) {
            Some(existing) => {
                let existing_entry = existing.as_object().ok_or_else(|| {
                    ConnectValidationError::for_provider(
                        "invalid_provider",
                        &requested,
                        format!("Provider {requested} is not a JSON object"),
                    )
                })?;
                let existing_base = existing_entry
                    .get("baseUrl")
                    .and_then(Value::as_str)
                    .and_then(normalize_base_url);
                let same_endpoint = input.base_url.is_none()
                    || existing_base.is_none()
                    || existing_base == input.base_url;
                if same_endpoint {
                    requested
                } else {
                    created = true;
                    unique_provider_id(&requested, providers)
                }
            }
            None => {
                created = true;
                requested
            }
        }
    } else {
        created = true;
        let base = derive_provider_id(input.name.as_deref(), input.base_url.as_deref());
        unique_provider_id(&base, providers)
    };

    let provider = if created {
        let mut entry = serde_json::Map::new();
        if let Some(name) = input.name.clone() {
            entry.insert("name".to_string(), Value::String(name));
        }
        entry.insert(
            "api".to_string(),
            Value::String(
                input
                    .api
                    .clone()
                    .unwrap_or_else(|| "openai-completions".to_string()),
            ),
        );
        if let Some(base_url) = input.base_url.clone() {
            entry.insert("baseUrl".to_string(), Value::String(base_url));
        }
        if let Some(api_key) = input.api_key.clone() {
            entry.insert("apiKey".to_string(), Value::String(api_key));
        }
        for (key, value) in input.extra.clone() {
            entry.insert(key, value);
        }
        if !input.models.is_empty() {
            entry.insert("models".to_string(), Value::Array(input.models.clone()));
        }
        let provider = Value::Object(entry);
        providers.insert(provider_id.clone(), provider.clone());
        provider
    } else {
        let existing = providers.get_mut(&provider_id).expect("matched provider");
        let entry = existing.as_object_mut().ok_or_else(|| {
            ConnectValidationError::for_provider(
                "invalid_provider",
                &provider_id,
                format!("Provider {provider_id} is not a JSON object"),
            )
        })?;

        if let Some(name) = input.name.clone()
            && !has_nonempty_string(entry, "name")
        {
            entry.insert("name".to_string(), Value::String(name));
        }
        if let Some(api) = input.api.clone()
            && !has_nonempty_string(entry, "api")
        {
            entry.insert("api".to_string(), Value::String(api));
        }
        if let Some(base_url) = input.base_url.clone()
            && !has_nonempty_string(entry, "baseUrl")
        {
            entry.insert("baseUrl".to_string(), Value::String(base_url));
        }
        if let Some(api_key) = input.api_key.clone()
            && !has_nonempty_string(entry, "apiKey")
        {
            entry.insert("apiKey".to_string(), Value::String(api_key));
        }
        for (key, value) in input.extra.clone() {
            if key == "compat" {
                if entry.get("compat").is_some_and(Value::is_object) {
                    let existing = entry
                        .get_mut("compat")
                        .and_then(Value::as_object_mut)
                        .expect("compat object");
                    if let Some(incoming) = value.as_object() {
                        for (compat_key, compat_value) in incoming {
                            if existing.get(compat_key).is_none_or(Value::is_null) {
                                existing.insert(compat_key.clone(), compat_value.clone());
                            }
                        }
                    }
                } else if entry.get("compat").is_none_or(Value::is_null) {
                    entry.insert(key, value);
                }
                continue;
            }
            if entry.get(&key).is_none_or(Value::is_null) {
                entry.insert(key, value);
            }
        }
        if !input.models.is_empty() {
            if !entry.contains_key("models") || entry.get("models").is_some_and(Value::is_null) {
                entry.insert("models".to_string(), Value::Array(Vec::new()));
            }
            let models = entry
                .get_mut("models")
                .and_then(Value::as_array_mut)
                .ok_or_else(|| {
                    ConnectValidationError::for_provider(
                        "invalid_provider",
                        &provider_id,
                        format!("Provider {provider_id} models must be a JSON array"),
                    )
                })?;
            let mut existing_ids: HashSet<String> = models
                .iter()
                .filter_map(|model| model.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            for model in input.models.clone() {
                let id = model
                    .get("id")
                    .and_then(Value::as_str)
                    .expect("validated model id")
                    .to_string();
                if existing_ids.insert(id) {
                    models.push(model);
                }
            }
        }
        existing.clone()
    };

    validate_provider_entry(&provider_id, &provider)?;
    Ok(ConnectOutcome {
        provider_id,
        created,
        provider,
    })
}

fn validate_provider_entry(
    provider_id: &str,
    provider: &Value,
) -> Result<(), ConnectValidationError> {
    let entry = provider.as_object().ok_or_else(|| {
        ConnectValidationError::for_provider(
            "invalid_provider",
            provider_id,
            format!("Provider {provider_id} is not a JSON object"),
        )
    })?;
    let base_url = entry
        .get("baseUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let api = entry.get("api").and_then(Value::as_str).unwrap_or("");
    let oauth = api == "oauth" || entry.get("oauth").is_some_and(json_truthy);
    if oauth && base_url.is_empty() {
        return Err(ConnectValidationError::for_provider(
            "missing_base_url",
            provider_id,
            format!("Provider {provider_id} needs a Base URL"),
        ));
    }
    if let Some(models) = entry.get("models")
        && !models.is_array()
    {
        return Err(ConnectValidationError::for_provider(
            "invalid_provider",
            provider_id,
            format!("Provider {provider_id} models must be a JSON array"),
        ));
    }

    // Reuse the existing models.json validators on this one provider entry.
    let wrapper = json!({ "providers": { provider_id: provider } });
    if let Err(message) = models::check_image_max_bytes(&wrapper) {
        return Err(ConnectValidationError::for_provider(
            "invalid_provider",
            provider_id,
            message,
        ));
    }
    if let Err(message) = check_sampling_params(&wrapper) {
        return Err(ConnectValidationError::for_provider(
            "invalid_provider",
            provider_id,
            message,
        ));
    }

    let has_models = entry
        .get("models")
        .and_then(Value::as_array)
        .is_some_and(|models| {
            models.iter().any(|model| {
                model
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !id.trim().is_empty())
            })
        });
    let has_overrides = entry
        .get("modelOverrides")
        .and_then(Value::as_object)
        .is_some_and(|overrides| !overrides.is_empty());
    let has_base_url = !base_url.is_empty();
    let has_headers = entry.get("headers").is_some_and(json_truthy);
    let has_compat = entry.get("compat").is_some_and(json_truthy);
    let has_api_key = entry.get("apiKey").is_some_and(json_truthy);
    let has_auth_header = entry.contains_key("authHeader");
    if !has_base_url
        && !has_models
        && !has_headers
        && !has_compat
        && !has_overrides
        && !has_api_key
        && !oauth
        && !has_auth_header
    {
        return Err(ConnectValidationError::for_provider(
            "empty_provider",
            provider_id,
            format!("Provider {provider_id} needs a Base URL or at least one model"),
        ));
    }
    Ok(())
}

fn outcome_json(outcome: ConnectOutcome) -> Value {
    json!({
        "providerId": outcome.provider_id,
        "status": if outcome.created { "created" } else { "merged" },
        "created": outcome.created,
        "provider": outcome.provider,
    })
}

fn connect_provider_sync(
    config: &pi_star_core::Config,
    body: ConnectProviderBody,
) -> Result<ConnectOutcome, Response> {
    let input = validate_connect_request(body).map_err(connect_validation_response)?;
    let models_path = config.models_path();
    let outcome = pi_star_core::file_lock::with_lock(&models_path, false, || {
        let existing = match std::fs::read_to_string(&models_path) {
            Ok(text) => Some(text),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        let mut document = match existing {
            Some(text) => match models::parse_json_text(&text) {
                Some(document) => document,
                None => {
                    return Ok(Err(crate::routes::json_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "models.json is not valid JSON",
                    )));
                }
            },
            None => json!({"providers": {}}),
        };
        let outcome = match merge_provider_document(&mut document, input) {
            Ok(outcome) => outcome,
            Err(error) => return Ok(Err(connect_validation_response(error))),
        };
        settings::write_json_atomic(&models_path, &document, 0o600)?;
        Ok(Ok(outcome))
    })
    .map_err(internal)??;
    Ok(outcome)
}

pub async fn connect_provider(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ConnectProviderBody>,
) -> Response {
    let config = state.config.clone();
    let outcome = match blocking(move || connect_provider_sync(&config, body)).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(response)) => return response,
        Err(response) => return response,
    };
    state.invalidate_models();
    crate::model_refresh::invalidate_provider(&state, Some(&outcome.provider_id));
    no_store(outcome_json(outcome))
}

#[derive(Debug, Deserialize, Default)]
pub struct CatalogQuery {
    q: Option<String>,
    provider: Option<String>,
    #[serde(rename = "baseUrl")]
    base_url: Option<String>,
    limit: Option<usize>,
}

pub async fn catalog(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CatalogQuery>,
) -> Response {
    let entries = match load_model_catalog(&state).await {
        Ok(entries) => entries,
        Err(error) => {
            return crate::routes::json_error(axum::http::StatusCode::BAD_GATEWAY, error);
        }
    };
    let query_text = query
        .q
        .unwrap_or_default()
        .chars()
        .take(120)
        .collect::<String>();
    let provider = query
        .provider
        .unwrap_or_default()
        .chars()
        .take(120)
        .collect::<String>();
    let base_url = query
        .base_url
        .unwrap_or_default()
        .chars()
        .take(500)
        .collect::<String>();
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let models = pi_star_core::model_catalog::search(&entries, &query_text, &provider, limit);
    let recommendation =
        pi_star_core::model_catalog::recommend(&entries, &query_text, &provider, &base_url);
    no_store(json!({
        "models": models,
        "recommendation": recommendation,
        "source": models_dev_url(),
    }))
}

#[derive(Debug, Deserialize)]
pub struct DiscoverBody {
    #[serde(rename = "providerName")]
    provider_name: Option<String>,
    provider: Option<Value>,
}

pub async fn discover(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<DiscoverBody>,
) -> Response {
    let Some(name) = body.provider_name else {
        return bad_request("providerName is required");
    };
    let provider = body.provider.unwrap_or(Value::Null);
    let base_url = provider
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("");
    if base_url.is_empty() {
        return bad_request("Base URL is required");
    }
    let api = provider
        .get("api")
        .and_then(Value::as_str)
        .unwrap_or("openai-completions");
    let api_key_raw = provider
        .get("apiKey")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let api_key = match api_key_raw {
        Some(raw) => match blocking(move || models::resolve_config_value(&raw)).await {
            Ok(value) => value,
            Err(response) => return response,
        },
        None => None,
    };
    let url = if base_url.trim_end_matches('/').ends_with("/v1") {
        format!("{}/models", base_url.trim_end_matches('/'))
    } else {
        format!("{}/v1/models", base_url.trim_end_matches('/'))
    };
    let client = reqwest::Client::new();
    let mut request = client.get(&url).header("Accept", "application/json");
    if let Some(key) = api_key {
        if api == "anthropic-messages" {
            request = request
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01");
        } else {
            request = request.bearer_auth(key);
        }
    }
    match request.send().await {
        Ok(response) => {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            if !status.is_success() {
                return crate::routes::json_error(
                    axum::http::StatusCode::BAD_GATEWAY,
                    format!(
                        "Upstream returned HTTP {status}: {}",
                        &text[..text.len().min(500)]
                    ),
                );
            }
            let payload: Value = match serde_json::from_str(&text) {
                Ok(payload) => payload,
                Err(_) => {
                    return crate::routes::json_error(
                        axum::http::StatusCode::BAD_GATEWAY,
                        "Upstream model list was not valid JSON",
                    );
                }
            };
            // The listing goes to the browser whole: its capabilities
            // (context window, input modalities, effort list) are read there by
            // `lib/model-discovery.ts`, which knows every gateway's spelling.
            // Parsing here would either duplicate that or drop the fields (#1820).
            if !payload_has_models(&payload) {
                return crate::routes::json_error(
                    axum::http::StatusCode::BAD_GATEWAY,
                    "No models found in the upstream response",
                );
            }
            let _ = name;
            no_store(json!({"listing": payload, "endpoint": url}))
        }
        Err(error) => {
            crate::routes::json_error(axum::http::StatusCode::BAD_GATEWAY, error.to_string())
        }
    }
}

/// Whether an upstream listing carries any model at all, in the shapes the
/// gateways use (`data` / `models` / `results` / `items`, as a list or a map).
fn payload_has_models(payload: &Value) -> bool {
    if payload.as_array().is_some_and(|models| !models.is_empty()) {
        return true;
    }
    ["data", "models", "results", "items"]
        .iter()
        .any(|key| match payload.get(*key) {
            Some(Value::Array(models)) => !models.is_empty(),
            Some(Value::Object(models)) => !models.is_empty(),
            _ => false,
        })
}

#[derive(Debug, Deserialize)]
pub struct TestModelBody {
    #[serde(rename = "providerName")]
    provider_name: Option<String>,
    provider: Option<Value>,
    model: Option<Value>,
}

pub async fn test_model(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TestModelBody>,
) -> Response {
    let Some(provider_name) = body.provider_name else {
        return bad_request("providerName is required");
    };
    let provider = body.provider.unwrap_or(Value::Null);
    let model = body.model.unwrap_or(Value::Null);
    let Some(model_id) = model.get("id").and_then(Value::as_str) else {
        return bad_request("Model ID is required");
    };
    let base_url = provider
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("");
    // A template or `!command` key is resolved before the request, as pi does.
    let api_key_raw = provider
        .get("apiKey")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let api_key = match api_key_raw {
        Some(raw) => match blocking(move || models::resolve_config_value(&raw)).await {
            Ok(value) => value,
            Err(response) => return response,
        },
        None => None,
    };
    if base_url.is_empty() {
        return bad_request("Base URL is required");
    }
    if api_key.is_none() {
        return no_store(
            json!({"ok": false, "error": format!("No API key found for \"{provider_name}\"")}),
        );
    }
    let api = provider
        .get("api")
        .and_then(Value::as_str)
        .unwrap_or("openai-completions");
    let started = std::time::Instant::now();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_default();
    let response = if api == "anthropic-messages" {
        client
            .post(format!("{}/v1/messages", base_url.trim_end_matches('/')))
            .header("x-api-key", api_key.unwrap_or_default())
            .header("anthropic-version", "2023-06-01")
            .json(&json!({
                "model": model_id,
                "max_tokens": 16,
                "messages": [{"role":"user","content":"Reply with OK only."}]
            }))
            .send()
            .await
    } else {
        client
            .post(format!(
                "{}/v1/chat/completions",
                base_url.trim_end_matches('/')
            ))
            .bearer_auth(api_key.unwrap_or_default())
            .json(&json!({
                "model": model_id,
                "max_tokens": 16,
                "messages": [{"role":"user","content":"Reply with OK only."}]
            }))
            .send()
            .await
    };
    let _ = state;
    match response {
        Ok(response) => {
            let status = response.status();
            let ok = status.is_success();
            let text = response.text().await.unwrap_or_default();
            no_store(json!({
                "ok": ok,
                "latencyMs": started.elapsed().as_millis() as u64,
                "status": status.as_u16(),
                "responseText": text.chars().take(300).collect::<String>(),
            }))
        }
        Err(error) => no_store(json!({"ok": false, "error": error.to_string()})),
    }
}

pub async fn providers(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    let (defs, auth, models_config, custom_names, unresolved_keys) = match blocking(move || {
        let defs = model_defs(&config).unwrap_or_default();
        let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
        let models_config = read_json(&config.models_path()).unwrap_or(Value::Null);
        let custom_names = models::custom_provider_names(&config);
        // A stored key that does not resolve may run a `!command`, so it is
        // settled here, on the blocking pool, not on a runtime thread.
        let unresolved_keys: std::collections::HashMap<String, bool> = auth
            .as_object()
            .map(|entries| {
                entries
                    .iter()
                    .filter(|(_, entry)| {
                        entry.get("type").and_then(Value::as_str) == Some("api_key")
                    })
                    .filter_map(|(provider, entry)| {
                        Some((
                            provider.clone(),
                            models::stored_key_resolves(entry) == Some(false),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
        (defs, auth, models_config, custom_names, unresolved_keys)
    })
    .await
    {
        Ok(values) => values,
        Err(response) => return response,
    };
    let models_entries = models_config.get("providers").and_then(Value::as_object);
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for model in defs.values() {
        *counts.entry(model.provider.clone()).or_default() += 1;
    }

    // Every runtime provider gets a display name, including ones with no chat
    // model (TypeSafe is classifier-only) and models.json providers.
    let mut provider_names: BTreeMap<String, String> = models::BUILTIN_PROVIDERS
        .iter()
        .map(|provider| (provider.id.to_string(), provider.name.to_string()))
        .collect();
    for id in counts.keys() {
        provider_names.entry(id.clone()).or_insert_with(|| {
            custom_names
                .get(id)
                .cloned()
                .unwrap_or_else(|| models::provider_display_name(id))
        });
    }
    for (id, name) in &custom_names {
        provider_names.insert(id.clone(), name.clone());
    }

    // pi lists API-key providers by the auth methods they declare, not by a
    // hardcoded id list. Custom models.json providers stay in the Models
    // panel's own section: a provider whose credential comes from models.json
    // is excluded here, exactly as pi-web's provider-listing does.
    let mut api_key_providers: Vec<Value> = Vec::new();
    for provider in models::BUILTIN_PROVIDERS {
        if !provider.api_key_login {
            continue;
        }
        let auth_entry = auth.get(provider.id);
        let credential_type = auth_entry
            .and_then(|entry| entry.get("type"))
            .and_then(Value::as_str);
        let models_json_key = models_entries
            .and_then(|entries| entries.get(provider.id))
            .and_then(|entry| entry.get("apiKey"))
            .is_some();
        if auth_entry.is_none() && models_json_key {
            continue;
        }
        let environment = auth_entry.is_none() && models::provider_env_configured(provider.id);
        // A stored key that does not resolve (a failing `!command`, a missing
        // variable) leaves the provider unconfigured, as pi reports it, but the
        // entry stays so the panel can offer Disconnect.
        let unresolved = unresolved_keys.get(provider.id).copied().unwrap_or(false);
        let configured = auth_entry.is_some() || environment;
        let model_count = counts
            .get(provider.id)
            .copied()
            .unwrap_or(0)
            .max(provider.model_count);
        let mut value = json!({
            "id": provider.id,
            "displayName": provider.name,
            "configured": configured && credential_type != Some("oauth") && !unresolved,
            "modelCount": model_count,
            "supportsOAuth": provider.oauth_name.is_some(),
        });
        if unresolved {
            value["unresolved"] = json!(true);
        }
        if auth_entry.is_some() {
            value["source"] = json!("stored");
        } else if environment {
            value["source"] = json!("environment");
        }
        api_key_providers.push(value);
    }

    // Catalog providers pi-star knows from models-store.json but pi does not
    // ship as built-ins (an extension or a newer catalog can add one).
    let builtin_ids: HashSet<&str> = models::BUILTIN_PROVIDERS
        .iter()
        .map(|provider| provider.id)
        .collect();
    for (id, count) in &counts {
        if builtin_ids.contains(id.as_str())
            || models_entries.is_some_and(|entries| entries.contains_key(id))
        {
            continue;
        }
        let auth_entry = auth.get(id);
        let credential_type = auth_entry
            .and_then(|entry| entry.get("type"))
            .and_then(Value::as_str);
        let environment = auth_entry.is_none() && models::provider_env_configured(id);
        let unresolved = unresolved_keys.get(id).copied().unwrap_or(false);
        let configured = auth_entry.is_some() || environment;
        let mut value = json!({
            "id": id,
            "displayName": provider_names.get(id).cloned().unwrap_or_else(|| id.clone()),
            "configured": configured && credential_type != Some("oauth") && !unresolved,
            "modelCount": count,
            "supportsOAuth": false,
        });
        if unresolved {
            value["unresolved"] = json!(true);
        }
        if auth_entry.is_some() {
            value["source"] = json!("stored");
        } else if environment {
            value["source"] = json!("environment");
        }
        api_key_providers.push(value);
    }

    let oauth_providers = models::BUILTIN_PROVIDERS
        .iter()
        .filter_map(|provider| {
            let name = provider.oauth_name?;
            let logged_in = auth
                .get(provider.id)
                .and_then(|entry| entry.get("type"))
                .and_then(Value::as_str)
                == Some("oauth");
            Some(json!({
                "id": provider.id,
                "name": name,
                "usesCallbackServer": false,
                "loggedIn": logged_in,
                "supportsApiKey": provider.api_key_login,
            }))
        })
        .collect::<Vec<_>>();

    no_store(json!({
        "providers": oauth_providers.clone(),
        "oauthProviders": oauth_providers,
        "apiKeyProviders": api_key_providers,
        "providerNames": provider_names,
    }))
}

pub async fn logout(
    State(state): State<Arc<AppState>>,
    AxumPath(provider): AxumPath<String>,
) -> Response {
    let config = state.config.clone();
    let removed = provider.clone();
    match blocking(move || {
        pi_star_core::models::update_auth(&config, |auth| {
            auth.remove(&removed);
            Ok(())
        })
    })
    .await
    {
        Ok(Ok(_)) => {
            // A provider's models only enter the list once it can authenticate.
            state.invalidate_models();
            crate::model_refresh::invalidate_provider(&state, Some(&provider));
            no_store(json!({"ok": true}))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct ApiKeyBody {
    #[serde(rename = "apiKey")]
    api_key: Option<String>,
    key: Option<String>,
}

pub async fn set_api_key(
    State(state): State<Arc<AppState>>,
    AxumPath(provider): AxumPath<String>,
    Json(body): Json<ApiKeyBody>,
) -> Response {
    let Some(key) = body
        .api_key
        .or(body.key)
        .filter(|key| !key.trim().is_empty())
    else {
        return bad_request("apiKey is required");
    };
    let config = state.config.clone();
    let provider_name = provider.clone();
    match blocking(move || {
        pi_star_core::models::update_auth(&config, |auth| {
            auth.insert(provider, json!({"type": "api_key", "key": key}));
            Ok(())
        })
    })
    .await
    {
        Ok(Ok(_)) => {
            // A provider's models only enter the list once it can authenticate.
            state.invalidate_models();
            crate::model_refresh::invalidate_provider(&state, Some(&provider_name));
            no_store(json!({"ok": true}))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn delete_api_key(
    State(state): State<Arc<AppState>>,
    AxumPath(provider): AxumPath<String>,
) -> Response {
    let config = state.config.clone();
    let removed = provider.clone();
    match blocking(move || {
        pi_star_core::models::update_auth(&config, |auth| {
            auth.remove(&removed);
            Ok(())
        })
    })
    .await
    {
        Ok(Ok(_)) => {
            // A provider's models only enter the list once it can authenticate.
            state.invalidate_models();
            crate::model_refresh::invalidate_provider(&state, Some(&provider));
            no_store(json!({"ok": true}))
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn tools(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::tools_settings(&config)).await {
        Ok(tools) => no_store(tools),
        Err(response) => response,
    }
}

pub async fn set_tools(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    if let Some(selected) = body.get("builtinTools") {
        let valid = selected.as_array().is_some_and(|items| {
            items.iter().all(|item| {
                item.as_str()
                    .is_some_and(|name| settings::SETTINGS_BUILTIN_TOOLS.contains(&name))
            })
        });
        if !valid {
            return bad_request("builtinTools must list built-in tool names");
        }
    }
    let config = state.config.clone();
    match blocking(move || settings::update_tools_settings(&config, &body)).await {
        Ok(Ok(settings)) => no_store(settings),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn notices(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::notices_settings(&config)).await {
        Ok(value) => no_store(value),
        Err(response) => response,
    }
}

pub async fn set_notices(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::update_notices_settings(&config, &body)).await {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

pub async fn queue_modes(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::queue_modes(&config)).await {
        Ok(value) => no_store(value),
        Err(response) => response,
    }
}

pub async fn set_queue_modes(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::update_queue_modes(&config, &body)).await {
        Ok(Ok(value)) => no_store(value),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

pub async fn subagent_settings(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    let settings = match blocking(move || settings::subagent_settings(&config)).await {
        Ok(settings) => settings,
        Err(response) => return response,
    };
    no_store(json!({
        "enabled": settings.built_in_enabled,
        "maxConcurrent": settings.max_concurrent,
    }))
}

pub async fn set_subagent_settings(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let enabled = body
        .get("enabled")
        .or_else(|| body.get("builtInEnabled"))
        .and_then(Value::as_bool);
    let max_concurrent = body.get("maxConcurrent").and_then(Value::as_u64);
    if enabled.is_none() && max_concurrent.is_none() {
        return bad_request("enabled or maxConcurrent is required");
    }
    if let Some(enabled) = enabled {
        let config = state.config.clone();
        match blocking(move || pi_star_core::subagents::set_builtin_enabled(&config, enabled)).await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return internal(error),
            Err(response) => return response,
        }
    }
    if let Some(max) = max_concurrent {
        if !(1..=32).contains(&max) {
            return bad_request("maxConcurrent must be an integer between 1 and 32");
        }
        let config = state.config.clone();
        match blocking(move || pi_star_core::subagents::set_max_concurrent(&config, max as u32))
            .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return internal(error),
            Err(response) => return response,
        }
        state.agents.set_max_subagents(max as usize);
        if let Some(controller) = state.agents.subagent_controller() {
            controller.set_max_concurrent(max as usize);
        }
    }
    subagent_settings(State(state)).await
}

fn cwd_from_body(state: &AppState, body: &Value) -> Result<PathBuf, Response> {
    let Some(cwd) = body.get("cwd").and_then(Value::as_str) else {
        return Err(bad_request("Valid cwd required"));
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_dir() {
        return Err(bad_request("Valid cwd required"));
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return Err(forbidden("Access denied"));
    }
    Ok(cwd)
}

pub async fn subagent_profiles(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CwdQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("Valid cwd required");
    };
    let cwd = PathBuf::from(cwd);
    if !cwd.is_dir() {
        return bad_request("Valid cwd required");
    }
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let config = state.config.clone();
    let profiles_cwd = cwd.clone();
    let profiles = match blocking(move || {
        pi_star_core::subagents::list_profiles(&config, &profiles_cwd)
    })
    .await
    {
        Ok(profiles) => profiles,
        Err(response) => return response,
    };
    no_store(json!({
        "profiles": profiles,
    }))
}

pub async fn save_subagent_profile(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let cwd = match cwd_from_body(&state, &body) {
        Ok(cwd) => cwd,
        Err(response) => return response,
    };
    let Some(scope) = body.get("scope").and_then(Value::as_str) else {
        return bad_request("scope must be global or project");
    };
    if !matches!(scope, "global" | "project") {
        return bad_request("scope must be global or project");
    }
    let Some(profile) = body.get("profile") else {
        return bad_request("profile required");
    };
    let config = state.config.clone();
    let profile = profile.clone();
    let scope = scope.to_string();
    match blocking(move || pi_star_core::subagents::save_profile(&config, &cwd, &scope, &profile))
        .await
    {
        Ok(Ok(profile)) => no_store(json!({ "profile": profile })),
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

pub async fn toggle_subagent_profile(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let cwd = match cwd_from_body(&state, &body) {
        Ok(cwd) => cwd,
        Err(response) => return response,
    };
    let Some(name) = body.get("name").and_then(Value::as_str) else {
        return bad_request("name required");
    };
    let Some(enabled) = body.get("enabled").and_then(Value::as_bool) else {
        return bad_request("enabled required");
    };
    let Some(scope) = body.get("scope").and_then(Value::as_str) else {
        return bad_request("scope must be global, project, or builtin");
    };
    if !matches!(scope, "global" | "project" | "builtin") {
        return bad_request("scope must be global, project, or builtin");
    }
    let config = state.config.clone();
    let name = name.to_string();
    let scope = scope.to_string();
    match blocking(move || {
        pi_star_core::subagents::toggle_profile(&config, &cwd, &scope, &name, enabled)
    })
    .await
    {
        Ok(Ok(profile)) => no_store(json!({ "profile": profile })),
        Ok(Err(error)) if error.to_string() == "Agent profile not found" => {
            not_found(error.to_string())
        }
        Ok(Err(error)) => bad_request(error.to_string()),
        Err(response) => response,
    }
}

pub async fn delete_subagent_profile(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let cwd = match cwd_from_body(&state, &body) {
        Ok(cwd) => cwd,
        Err(response) => return response,
    };
    let Some(name) = body.get("name").and_then(Value::as_str) else {
        return bad_request("name required");
    };
    let Some(scope) = body.get("scope").and_then(Value::as_str) else {
        return bad_request("scope must be global or project");
    };
    if !matches!(scope, "global" | "project") {
        return bad_request("scope must be global or project");
    }
    let config = state.config.clone();
    let name = name.to_string();
    let scope = scope.to_string();
    match blocking(move || pi_star_core::subagents::delete_profile(&config, &cwd, &scope, &name))
        .await
    {
        Ok(Ok(())) => no_store(json!({"ok": true})),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn subagent_view(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let config = state.config.clone();
    let view_id = id.clone();
    let relation = match blocking(move || -> Option<Value> {
        let path = pi_star_core::session::resolve_session_path(&config, &view_id)?;
        let session = pi_star_core::session::read_session(&path).ok()?;
        let info = session.info();
        info.relation.and_then(|relation| match relation {
            pi_star_core::session::SessionRelation::Subagent {
                parent_session_id,
                profile,
                description,
                status,
            } => Some(json!({
                "sessionId": view_id,
                "parentSessionId": parent_session_id,
                "profile": profile,
                "description": description,
                "status": status,
            })),
            _ => None,
        })
    })
    .await
    {
        Ok(relation) => relation,
        Err(response) => return response,
    };
    match relation {
        Some(run) => no_store(json!({ "run": run })),
        None => not_found("Subagent not found"),
    }
}

pub async fn subagent_action(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Response {
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    if state.route_backend_async(&id).await == BackendKind::Rpc {
        let Some(session) = state.pi_rpc.get(&id) else {
            return crate::routes::json_error(
                axum::http::StatusCode::CONFLICT,
                "Subagent is not running",
            );
        };
        let command = match action {
            "abort" => json!({"type": "abort"}),
            "steer" => {
                let Some(message) = body.get("message").and_then(Value::as_str) else {
                    return bad_request("message required");
                };
                json!({
                    "type": "prompt",
                    "message": message,
                    "streamingBehavior": "steer",
                })
            }
            _ => return bad_request("action must be steer or abort"),
        };
        let command_type = command.get("type").and_then(Value::as_str).unwrap_or("");
        let session = match state.pi_rpc.fresh_for_write(session, command_type).await {
            Ok(session) => session,
            Err(error) => return internal(error),
        };
        return match session.send(&command).await {
            Ok(_) => no_store(json!({"ok": true})),
            Err(error) => internal(error),
        };
    }

    let Some(runtime) = state.agents.get(&id) else {
        return crate::routes::json_error(
            axum::http::StatusCode::CONFLICT,
            "Subagent is not running",
        );
    };
    match action {
        "abort" => {
            runtime.abort();
            no_store(json!({"ok": true}))
        }
        "steer" => {
            let Some(message) = body.get("message").and_then(Value::as_str) else {
                return bad_request("message required");
            };
            match runtime
                .send(&json!({
                    "type": "prompt",
                    "message": message,
                    "streamingBehavior": "steer",
                }))
                .await
            {
                Ok(_) => no_store(json!({"ok": true})),
                Err(error) => internal(error),
            }
        }
        _ => bad_request("action must be steer or abort"),
    }
}

pub async fn project_trust(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CwdQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd is required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed(&cwd) {
        return forbidden("Access denied");
    }
    if !cwd.is_dir() {
        return not_found("Directory not found");
    }
    let config = state.config.clone();
    let trust_cwd = cwd.clone();
    let (status, listing) = match blocking(move || {
        let status = settings::project_trust(&config, &trust_cwd);
        let listing = project_mcp_listing(&trust_cwd);
        (status, listing)
    })
    .await
    {
        Ok(result) => result,
        Err(response) => return response,
    };
    no_store(json!({
        "requiresTrust": status.requires_trust,
        "trusted": status.trusted,
        "decision": status.decision,
        "decisionPath": status.decision_path,
        "inherited": status.inherited,
        "decisionError": status.decision_error,
        "mcpServers": listing,
    }))
}

fn project_mcp_listing(cwd: &Path) -> Vec<Value> {
    let path = cwd.join(".pi").join("mcp.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Some(value) = settings::parse_mcp_json(&text) else {
        return Vec::new();
    };
    value
        .get("mcpServers")
        .and_then(Value::as_object)
        .map(|servers| {
            servers
                .iter()
                .filter_map(|(name, server)| {
                    server.as_object()?;
                    Some(json!({"name": name, "enabled": server.get("enabled").and_then(Value::as_bool).unwrap_or(true)}))
                })
                .collect()
        })
        .unwrap_or_default()
}

pub async fn set_project_trust(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let Some(cwd) = body.get("cwd").and_then(Value::as_str) else {
        return bad_request("cwd is required");
    };
    let cwd = PathBuf::from(cwd);
    let trusted = body.get("trusted").and_then(Value::as_bool).unwrap_or(true);
    let config = state.config.clone();
    let trust_cwd = cwd.clone();
    match blocking(move || {
        settings::set_project_trust(&config, &trust_cwd, trusted)
            .map(|status| (status, project_mcp_listing(&trust_cwd)))
    })
    .await
    {
        Ok(Ok((status, listing))) => no_store(json!({
            "requiresTrust": status.requires_trust,
            "trusted": status.trusted,
            "decision": status.decision,
            "decisionPath": status.decision_path,
            "inherited": status.inherited,
            "mcpServers": listing,
        })),
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

pub async fn mcp(State(state): State<Arc<AppState>>, Query(query): Query<CwdQuery>) -> Response {
    let state_for = state.clone();
    let cwd = query.cwd;
    match blocking(move || mcp_overview(&state_for, cwd.as_deref())).await {
        Ok(overview) => no_store(overview),
        Err(response) => response,
    }
}

fn mcp_overview(state: &AppState, cwd: Option<&str>) -> Value {
    let mut files = Vec::new();
    let mut servers = Vec::new();
    let global_path = state.config.agent_dir.join("mcp.json");
    collect_mcp_file(&global_path, "global", &mut files, &mut servers);
    if let Some(cwd) = cwd {
        let project_path = PathBuf::from(cwd).join(".pi").join("mcp.json");
        collect_mcp_file(&project_path, "project", &mut files, &mut servers);
    }
    // The panel renders Code mode even when the MCP section is not open: keep
    // the shape complete (`sandbox` is read unconditionally).
    let tools = settings::tools_settings(&state.config);
    let settings_path = state.config.settings_path().to_string_lossy().into_owned();
    let mut mode = json!({
        "value": tools.codemode_mode.value,
        "settingsPath": settings_path,
    });
    if let Some(invalid) = tools.codemode_mode.invalid {
        mode["invalid"] = Value::String(invalid);
    }
    let mut inline_budget = json!({
        "settingsPath": settings_path,
        "default": 3000,
        "max": 1_000_000,
    });
    if let Some(value) = tools.codemode_inline_budget.value {
        inline_budget["value"] = Value::from(value);
    }
    if let Some(invalid) = tools.codemode_inline_budget.invalid {
        inline_budget["invalid"] = Value::String(invalid);
    }
    json!({
        "mcp": {"available": true},
        "codemode": {
            "sandbox": {"state": "not-checked"},
            "builtinDisabled": false,
            "preference": tools.codemode,
            "mode": mode,
            "inlineBudget": inline_budget,
        },
        "files": files,
        "servers": servers,
    })
}

fn collect_mcp_file(path: &Path, scope: &str, files: &mut Vec<Value>, servers: &mut Vec<Value>) {
    let exists = path.is_file();
    let mut problems = Vec::new();
    let mut entries: Vec<(String, Value)> = Vec::new();
    if exists {
        match std::fs::read_to_string(path) {
            Ok(text) => match settings::parse_mcp_json(&text) {
                Some(value) => {
                    if let Some(server_map) = value.get("mcpServers").and_then(Value::as_object) {
                        entries.extend(
                            server_map
                                .iter()
                                .map(|(name, server)| (name.clone(), server.clone())),
                        );
                    } else {
                        problems.push(json!({"reason": "invalid-shape", "error": "mcpServers must be an object"}));
                    }
                }
                None => problems
                    .push(json!({"reason": "unparsable", "error": "mcp.json is not valid JSON"})),
            },
            Err(error) => {
                problems.push(json!({"reason": "unreadable", "error": error.to_string()}))
            }
        }
    }
    files.push(json!({
        "scope": scope,
        "path": path.to_string_lossy(),
        "exists": exists,
        "problems": problems,
    }));
    for (name, server) in entries {
        let object = server.as_object();
        let config_key = hex::encode(Sha256::digest(
            serde_json::to_vec(&server).unwrap_or_default(),
        ));
        let env_names = object
            .and_then(|object| object.get("env"))
            .and_then(Value::as_object)
            .map(|env| env.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        let header_names = object
            .and_then(|object| object.get("headers"))
            .and_then(Value::as_object)
            .map(|headers| headers.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        let url = object
            .and_then(|object| object.get("url"))
            .and_then(Value::as_str);
        let command = object
            .and_then(|object| object.get("command"))
            .and_then(Value::as_str);
        // A non-array `args` (or non-string members) would reach the panel as
        // the wrong shape, so only the strings are passed on.
        let args = object
            .and_then(|object| object.get("args"))
            .and_then(Value::as_array)
            .map(|args| {
                args.iter()
                    .filter_map(Value::as_str)
                    .map(|arg| Value::String(arg.to_string()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let mut info = serde_json::Map::new();
        info.insert("name".into(), Value::String(name));
        info.insert("scope".into(), Value::String(scope.to_string()));
        info.insert(
            "sourcePath".into(),
            Value::String(path.to_string_lossy().into_owned()),
        );
        info.insert("configKey".into(), Value::String(config_key));
        info.insert(
            "enabled".into(),
            Value::Bool(
                object
                    .and_then(|object| object.get("enabled"))
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
            ),
        );
        info.insert("validated".into(), Value::Bool(true));
        info.insert(
            "transport".into(),
            Value::String(if url.is_some() { "http" } else { "stdio" }.to_string()),
        );
        info.insert(
            "exposure".into(),
            Value::String(
                mcp_exposure(object.and_then(|object| object.get("exposure")))
                    .unwrap_or("codemode")
                    .to_string(),
            ),
        );
        // Absent fields are left out, not sent as null: the panel reads them
        // as optional strings and crashes on a null (`url`, `command`).
        if let Some(command) = command {
            info.insert("command".into(), Value::String(command.to_string()));
        }
        info.insert("args".into(), Value::Array(args));
        info.insert("envNames".into(), json!(env_names));
        info.insert("headerNames".into(), json!(header_names));
        if let Some(url) = url {
            info.insert("url".into(), Value::String(url.to_string()));
        }
        info.insert("usesOAuth".into(), Value::Bool(false));
        info.insert("commandFields".into(), Value::Array(Vec::new()));
        info.insert("variableReferences".into(), Value::Array(Vec::new()));
        servers.push(Value::Object(info));
    }
}

pub async fn mcp_post(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    let scope = body
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("global");
    let path = if scope == "project" {
        let Some(cwd) = body.get("cwd").and_then(Value::as_str) else {
            return bad_request("A project server needs the project's cwd");
        };
        PathBuf::from(cwd).join(".pi").join("mcp.json")
    } else {
        state.config.agent_dir.join("mcp.json")
    };
    let read_path = path.clone();
    let mut config = match blocking(move || std::fs::read_to_string(&read_path)).await {
        Ok(Ok(text)) => {
            settings::parse_mcp_json(&text).unwrap_or_else(|| json!({"mcpServers": {}}))
        }
        Ok(Err(_)) => json!({"mcpServers": {}}),
        Err(response) => return response,
    };
    let Some(servers) = config.get_mut("mcpServers").and_then(Value::as_object_mut) else {
        return internal("mcp.json has no mcpServers object");
    };
    match action {
        "add" => {
            let Some(name) = body.get("name").and_then(Value::as_str) else {
                return bad_request("name is required");
            };
            let server = body
                .get("server")
                .or_else(|| body.get("config"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            servers.insert(name.to_string(), server);
        }
        "remove" => {
            let Some(name) = body.get("name").and_then(Value::as_str) else {
                return bad_request("name is required");
            };
            servers.remove(name);
        }
        "set-enabled" | "enable" | "disable" => {
            let enabled =
                action != "disable" && body.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            if let Some(names) = body.get("servers").and_then(Value::as_array) {
                for name in names.iter().filter_map(Value::as_str) {
                    if let Some(server) = servers.get_mut(name).and_then(Value::as_object_mut) {
                        server.insert("enabled".into(), Value::Bool(enabled));
                    }
                }
            } else if let Some(name) = body.get("name").and_then(Value::as_str) {
                if let Some(server) = servers.get_mut(name).and_then(Value::as_object_mut) {
                    server.insert("enabled".into(), Value::Bool(enabled));
                }
            }
        }
        "set-exposure" => {
            let Some(name) = body.get("name").and_then(Value::as_str) else {
                return bad_request("name is required");
            };
            if let Some(server) = servers.get_mut(name).and_then(Value::as_object_mut) {
                if let Some(exposure) = body.get("exposure").cloned() {
                    server.insert("exposure".into(), exposure);
                }
            }
        }
        "undo" | "set-in-project" | "sign-out" => {}
        _ => return bad_request("Invalid action"),
    }
    let write_path = path.clone();
    let write_config = config.clone();
    match blocking(move || settings::write_json_atomic(&write_path, &write_config, 0o600)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return internal(error),
        Err(response) => return response,
    }
    let state_for = state.clone();
    let overview_cwd = body.get("cwd").and_then(Value::as_str).map(str::to_owned);
    match blocking(move || mcp_overview(&state_for, overview_cwd.as_deref())).await {
        Ok(overview) => no_store(overview),
        Err(response) => response,
    }
}

#[derive(Debug, Deserialize)]
pub struct McpTestBody {
    scope: Option<String>,
    name: Option<String>,
    cwd: Option<String>,
}

pub async fn mcp_test(
    State(state): State<Arc<AppState>>,
    Json(body): Json<McpTestBody>,
) -> Response {
    let name = body.name.unwrap_or_default();
    let scope = body.scope.unwrap_or_else(|| "global".to_string());
    let test_cwd = body.cwd.clone();
    if name.is_empty() {
        return bad_request("name is required");
    }
    let path = if scope == "project" {
        let Some(cwd) = body.cwd else {
            return bad_request("cwd is required for a project server");
        };
        let cwd = PathBuf::from(cwd);
        if !state.roots.is_allowed_existing(&cwd) {
            return forbidden("Access denied");
        }
        let config = state.config.clone();
        let trust_cwd = cwd.clone();
        let trusted =
            match blocking(move || settings::project_trust(&config, &trust_cwd).trusted).await {
                Ok(trusted) => trusted,
                Err(response) => return response,
            };
        if !trusted {
            return forbidden("The project is not trusted");
        }
        cwd.join(".pi").join("mcp.json")
    } else {
        state.config.agent_dir.join("mcp.json")
    };
    let read_path = path.clone();
    let Ok(Ok(text)) = blocking(move || std::fs::read_to_string(&read_path)).await else {
        return not_found("MCP server not found");
    };
    let Some(config) = settings::parse_mcp_json(&text) else {
        return bad_request("mcp.json is not valid JSON");
    };
    let Some(entry) = config
        .get("mcpServers")
        .and_then(Value::as_object)
        .and_then(|servers| servers.get(&name))
        .cloned()
    else {
        return not_found("MCP server not found");
    };
    let config_key = hex::encode(Sha256::digest(
        serde_json::to_vec(&entry).unwrap_or_default(),
    ));
    let result = run_mcp_test(&entry, test_cwd.as_deref()).await;
    no_store(json!({
        "name": name,
        "scope": scope,
        "configKey": config_key,
        "result": result,
    }))
}

async fn run_mcp_test(entry: &Value, cwd: Option<&str>) -> Value {
    let started = std::time::Instant::now();
    let result = if let Some(url) = entry.get("url").and_then(Value::as_str) {
        mcp_test_http(entry, url).await
    } else {
        mcp_test_stdio(entry, cwd).await
    };
    match result {
        Ok(mut value) => {
            value["durationMs"] = json!(started.elapsed().as_millis() as u64);
            value["testedAt"] = json!(chrono::Utc::now().timestamp_millis());
            value
        }
        Err(error) => json!({
            "state": "failed",
            "error": error,
            "tools": [],
            "toolCount": 0,
            "durationMs": started.elapsed().as_millis() as u64,
            "testedAt": chrono::Utc::now().timestamp_millis(),
        }),
    }
}

/// The exposures pi knows. `default` is not one: the SDK writes `codemode`
/// when an entry names none.
const MCP_EXPOSURES: [&str; 4] = ["codemode", "deferred", "direct", "hidden"];

fn mcp_exposure(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|exposure| MCP_EXPOSURES.contains(exposure))
}

fn mcp_server_exposure(entry: &Value) -> &str {
    mcp_exposure(entry.get("exposure")).unwrap_or("codemode")
}

/// The exposure of one tool: an exact `toolExposure` name, else the first
/// matching `*` pattern, else the server's, as pi's `getMcpToolExposure()`
/// decides it. Anything but a known exposure falls through.
fn mcp_tool_exposure(entry: &Value, tool: &str) -> String {
    let server = mcp_server_exposure(entry);
    let Some(overrides) = entry.get("toolExposure").and_then(Value::as_object) else {
        return server.to_string();
    };
    if let Some(exposure) = mcp_exposure(overrides.get(tool)) {
        return exposure.to_string();
    }
    for (pattern, value) in overrides {
        if pattern.contains('*') && mcp_pattern_matches(pattern, tool) {
            if let Some(exposure) = mcp_exposure(Some(value)) {
                return exposure.to_string();
            }
        }
    }
    server.to_string()
}

/// Whether `*` in `pattern` matches any characters in `text`; everything else
/// is literal, and the pattern anchors both ends.
fn mcp_pattern_matches(pattern: &str, text: &str) -> bool {
    let mut parts = pattern.split('*');
    let first = parts.next().unwrap_or("");
    let Some(mut rest) = text.strip_prefix(first) else {
        return false;
    };
    let mut parts = parts.peekable();
    while let Some(part) = parts.next() {
        if part.is_empty() {
            continue;
        }
        if parts.peek().is_none() {
            return rest.ends_with(part);
        }
        let Some(index) = rest.find(part) else {
            return false;
        };
        rest = &rest[index + part.len()..];
    }
    true
}

fn mcp_headers(entry: &Value) -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(object) = entry.get("headers").and_then(Value::as_object) {
        for (name, value) in object {
            if let (Ok(name), Some(value)) = (
                reqwest::header::HeaderName::from_bytes(name.as_bytes()),
                expand_env(value.as_str().unwrap_or("")).as_str().into(),
            ) {
                if let Ok(value) = reqwest::header::HeaderValue::from_str(value) {
                    headers.insert(name, value);
                }
            }
        }
    }
    headers
}

async fn mcp_test_http(entry: &Value, url: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let headers = mcp_headers(entry);
    let initialize = json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "pi-star", "version": env!("CARGO_PKG_VERSION")}
        }
    });
    let response = client
        .post(url)
        .headers(headers.clone())
        .header("Accept", "application/json, text/event-stream")
        .json(&initialize)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let init = response_json(response).await?;
    let server_info = init
        .get("result")
        .and_then(|result| result.get("serverInfo"))
        .cloned();
    let initialized = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
    let _ = client
        .post(url)
        .headers(headers.clone())
        .json(&initialized)
        .send()
        .await;
    let tools = json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}});
    let response = client
        .post(url)
        .headers(headers)
        .header("Accept", "application/json, text/event-stream")
        .json(&tools)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let tools_value = response_json(response).await?;
    let tools = tools_value
        .pointer("/result/tools")
        .and_then(Value::as_array)
        .map(|tools| {
            tools
                .iter()
                .map(|tool| {
                    let read_only = tool
                        .pointer("/annotations/readOnlyHint")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
                    json!({
                        "name": name,
                        "description": tool.get("description").and_then(Value::as_str).map(|value| value.lines().next().unwrap_or("").chars().take(160).collect::<String>()),
                        "readOnly": read_only,
                        "exposure": mcp_tool_exposure(entry, name),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(json!({
        "state": "connected",
        "tools": tools,
        "toolCount": tools.len(),
        "serverInfo": server_info.map(|info| json!({
            "name": info.get("name").and_then(Value::as_str).unwrap_or(""),
            "version": info.get("version").and_then(Value::as_str).unwrap_or(""),
        })),
    }))
}

async fn response_json(response: reqwest::Response) -> Result<Value, String> {
    let text = response.text().await.map_err(|error| error.to_string())?;
    if let Ok(value) = serde_json::from_str::<Value>(&text) {
        return Ok(value);
    }
    for line in text.lines() {
        if let Some(data) = line.strip_prefix("data:") {
            if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                return Ok(value);
            }
        }
    }
    Err("MCP server returned an invalid response".to_string())
}

#[allow(unused_assignments)]
async fn mcp_test_stdio(entry: &Value, cwd: Option<&str>) -> Result<Value, String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let command = entry
        .get("command")
        .and_then(Value::as_str)
        .ok_or_else(|| "MCP server has no command".to_string())?;
    let args: Vec<String> = entry
        .get("args")
        .and_then(Value::as_array)
        .map(|args| {
            args.iter()
                .filter_map(Value::as_str)
                .map(expand_env)
                .collect()
        })
        .unwrap_or_default();
    let mut child = tokio::process::Command::new(command)
        .args(&args)
        .current_dir(cwd.unwrap_or("."))
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("HOME", std::env::var("HOME").unwrap_or_default())
        .env(
            "LANG",
            std::env::var("LANG").unwrap_or_else(|_| "C.UTF-8".into()),
        )
        .envs(
            entry
                .get("env")
                .and_then(Value::as_object)
                .map(|env| {
                    env.iter()
                        .map(|(name, value)| {
                            (name.clone(), expand_env(value.as_str().unwrap_or("")))
                        })
                        .collect::<std::collections::HashMap<_, _>>()
                })
                .unwrap_or_default(),
        )
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("could not start the server: {error}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "MCP server has no stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "MCP server has no stdout".to_string())?;
    let mut lines = BufReader::new(stdout).lines();
    let initialize = json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "pi-star", "version": env!("CARGO_PKG_VERSION")}
        }
    });
    let write = async {
        stdin.write_all(initialize.to_string().as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await
    };
    write.await.map_err(|error| error.to_string())?;
    let mut server_info = Value::Null;
    let mut tools = Vec::new();
    let mut initialized = false;
    let deadline = tokio::time::sleep(std::time::Duration::from_secs(15));
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            _ = &mut deadline => return Err("MCP server did not answer within 15 seconds".to_string()),
            line = lines.next_line() => {
                let Some(line) = line.map_err(|error| error.to_string())? else {
                    return Err("MCP server exited before answering".to_string());
                };
                let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
                match value.get("id").and_then(Value::as_i64) {
                    Some(1) => {
                        server_info = value.pointer("/result/serverInfo").cloned().unwrap_or(Value::Null);
                        if !initialized {
                            initialized = true;
                            let mut note = json!({"jsonrpc":"2.0","method":"notifications/initialized"}).to_string();
                            note.push('\n');
                            let _ = stdin.write_all(note.as_bytes()).await;
                            let _ = stdin.flush().await;
                            let mut request = json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}).to_string();
                            request.push('\n');
                            let _ = stdin.write_all(request.as_bytes()).await;
                            let _ = stdin.flush().await;
                        }
                    }
                    Some(2) => {
                        tools = value
                            .pointer("/result/tools")
                            .and_then(Value::as_array)
                            .map(|tools| {
                                tools.iter().map(|tool| {
                                    let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
                                    json!({
                                        "name": name,
                                        "description": tool.get("description").and_then(Value::as_str).map(|value| value.lines().next().unwrap_or("").chars().take(160).collect::<String>()),
                                        "readOnly": tool.pointer("/annotations/readOnlyHint").and_then(Value::as_bool).unwrap_or(false),
                                        "exposure": mcp_tool_exposure(entry, name),
                                    })
                                }).collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        break;
                    }
                    _ => {}
                }
            }
        }
    }
    let _ = child.kill().await;
    let mut result = json!({
        "state": "connected",
        "tools": tools,
        "toolCount": tools.len(),
        "serverInfo": server_info,
    });
    // Omitted rather than null when the test ran in the session's own folder:
    // the panel reads it as an optional string.
    if let Some(cwd) = cwd {
        result["cwd"] = Value::String(cwd.to_string());
    }
    Ok(result)
}

fn expand_env(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '$' {
            result.push(ch);
            continue;
        }
        if chars.peek() == Some(&'{') {
            chars.next();
            let mut name = String::new();
            for next in chars.by_ref() {
                if next == '}' {
                    break;
                }
                name.push(next);
            }
            result.push_str(&std::env::var(&name).unwrap_or_default());
        } else {
            let mut name = String::new();
            while let Some(next) = chars.peek() {
                if next.is_ascii_alphanumeric() || *next == '_' {
                    name.push(*next);
                    chars.next();
                } else {
                    break;
                }
            }
            if name.is_empty() {
                result.push('$');
            } else {
                result.push_str(&std::env::var(&name).unwrap_or_default());
            }
        }
    }
    result
}

pub async fn skills(State(state): State<Arc<AppState>>, Query(query): Query<CwdQuery>) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let state_for = state.clone();
    let skills_cwd = cwd.clone();
    let (skills, diagnostics, project_resources_loaded) =
        match blocking(move || skills_json(&state_for, &skills_cwd)).await {
            Ok(result) => result,
            Err(response) => return response,
        };
    no_store(json!({
        "skills": skills,
        "diagnostics": diagnostics,
        "projectResourcesLoaded": project_resources_loaded,
    }))
}

fn skills_json(state: &AppState, cwd: &Path) -> (Vec<Value>, Vec<Value>, bool) {
    let (skills, diagnostics, project_resources_loaded) =
        pi_star_core::resources::load_skills(&state.config, cwd);
    let skills = skills
        .into_iter()
        .map(|skill| {
            let scope = if skill.source_info.get("scope").and_then(Value::as_str) == Some("project")
            {
                "project"
            } else {
                "global"
            };
            let mut value = json!({
                "name": skill.name,
                "description": skill.description,
                "filePath": skill.file_path.to_string_lossy(),
                "baseDir": skill.base_dir.to_string_lossy(),
                "disableModelInvocation": skill.disable_model_invocation,
                "sourceInfo": skill.source_info,
            });
            if let Some(install) =
                crate::routes::skills_install::install_info(state, cwd, scope, &skill.name)
            {
                value["install"] = install;
            }
            value
        })
        .collect();
    (skills, diagnostics, project_resources_loaded)
}

fn skill_roots(state: &AppState, cwd: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = vec![
        state.config.agent_dir.join("skills"),
        state.config.agent_dir.join("npm"),
        state.config.agent_dir.join("git"),
        settings::home_dir()
            .unwrap_or_default()
            .join(".agents")
            .join("skills"),
    ];
    if let Some(cwd) = cwd {
        roots.push(cwd.join(".pi").join("skills"));
        roots.push(cwd.join(".pi").join("npm"));
        roots.push(cwd.join(".pi").join("git"));
        roots.push(cwd.join(".agents").join("skills"));
        let resolved = pi_star_core::resources::resolve_resources(&state.config, cwd);
        roots.extend(
            resolved
                .skills
                .iter()
                .filter_map(|resource| resource.path.parent().map(Path::to_path_buf)),
        );
    }
    roots.sort();
    roots.dedup();
    roots
}

pub async fn patch_skills(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let Some(disable) = body.get("disableModelInvocation").and_then(Value::as_bool) else {
        return bad_request("disableModelInvocation must be a boolean");
    };
    let Some(cwd) = body
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return bad_request("cwd is required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let single = body
        .get("filePath")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let batch: Option<Vec<String>> = body
        .get("filePaths")
        .and_then(Value::as_array)
        .map(|paths| {
            paths
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        });
    if single.is_none() && batch.is_none() {
        return bad_request("filePath required");
    }

    let state_for = state.clone();
    let outcome = blocking(move || -> Result<Response, Response> {
        // The resource loader is the allow-list, as for /api/skills/content: only a
        // file it loads as a skill for this cwd, whatever folder a link puts it in,
        // a link to the skill's folder or to its file alike: the write lands on the
        // file pi read the skill from.
        let (loaded, _, _) = pi_star_core::resources::load_skills(&state_for.config, &cwd);
        let loaded_paths: Vec<PathBuf> = loaded.into_iter().map(|skill| skill.file_path).collect();
        let toggle = |file: &str| -> Result<(), (StatusCode, &'static str, Option<&'static str>)> {
            let path = PathBuf::from(file);
            let known = loaded_paths.iter().any(|candidate| {
                pi_star_core::project::same_path(candidate, &path) || candidate == &path
            });
            if !known || !path.is_file() {
                return Err((StatusCode::NOT_FOUND, "Skill not found", None));
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                return Err((StatusCode::NOT_FOUND, "Skill not found", None));
            };
            let updated = set_skill_disabled(&text, disable);
            // A skill already in the requested state keeps its file and mtime.
            if updated != text
                && let Err(error) = std::fs::write(&path, updated)
            {
                let read_only = error.kind() == std::io::ErrorKind::PermissionDenied
                    || error.raw_os_error() == Some(30);
                if read_only {
                    return Err((
                        StatusCode::CONFLICT,
                        "Skill file is read-only",
                        Some("read_only"),
                    ));
                }
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not write the skill file",
                    None,
                ));
            }
            Ok(())
        };

        if let Some(paths) = batch {
            let mut results = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for file in paths {
                if !seen.insert(file.clone()) {
                    continue;
                }
                match toggle(&file) {
                    Ok(()) => results.push(json!({"filePath": file})),
                    Err((_, message, code)) => {
                        let mut result = json!({"filePath": file, "error": message});
                        if let Some(code) = code {
                            result["code"] = Value::String(code.to_string());
                        }
                        results.push(result);
                    }
                }
            }
            return Ok(no_store(json!({ "results": results })));
        }
        let file = single.unwrap_or_default();
        match toggle(&file) {
            Ok(()) => Ok(no_store(json!({ "success": true }))),
            Err((status, message, code)) => {
                let mut body = json!({ "error": message });
                if let Some(code) = code {
                    body["code"] = Value::String(code.to_string());
                }
                Ok((status, Json(body)).into_response())
            }
        }
    })
    .await;
    match outcome {
        Ok(Ok(response)) | Ok(Err(response)) => response,
        Err(response) => response,
    }
}

fn set_skill_disabled(text: &str, disabled: bool) -> String {
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    if lines.first().map(|line| line.trim()) != Some("---") {
        return text.to_string();
    }
    let end = lines
        .iter()
        .skip(1)
        .position(|line| line.trim() == "---")
        .map(|index| index + 1);
    let Some(end) = end else {
        return text.to_string();
    };
    lines.retain(|line| !line.trim_start().starts_with("disable-model-invocation:"));
    if disabled {
        lines.insert(end, "disable-model-invocation: true".to_string());
    }
    let mut result = lines.join("\n");
    result.push('\n');
    result
}

const SKILL_CONTENT_MAX_BYTES: u64 = 1024 * 1024;

fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")
        })
}

pub async fn skill_content(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SkillContentQuery>,
) -> Response {
    let state_for = state.clone();
    match blocking(move || skill_content_sync(&state_for, query)).await {
        Ok(response) => response,
        Err(response) => response,
    }
}

fn skill_content_sync(state: &AppState, query: SkillContentQuery) -> Response {
    let Some(file_path) = query.file_path else {
        return bad_request("filePath is required");
    };
    let path = PathBuf::from(file_path);
    let cwd = query.cwd.as_deref().map(Path::new);
    let in_skill_root = skill_roots(&state, cwd)
        .iter()
        .any(|root| path.starts_with(root));
    if !state.roots.is_allowed_existing(&path)
        && !path.starts_with(&state.config.agent_dir)
        && !in_skill_root
    {
        return forbidden("Access denied");
    }
    let target = if let Some(document) = query.document {
        let document_path = Path::new(&document);
        if document_path.is_absolute()
            || document.contains(['\\', ':', '\0'])
            || document.split('/').any(|segment| segment == "..")
        {
            return bad_request("Document path must stay inside the skill folder");
        }
        if !is_markdown_path(document_path) {
            return crate::routes::json_error(
                axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Only Markdown documents can be opened",
            );
        }
        let Some(base) = path.parent() else {
            return bad_request("Skill document is outside the skill folder");
        };
        let candidate = base.join(document_path);
        if !candidate.is_file() {
            return not_found("Skill document not found");
        }
        let (Ok(base), Ok(candidate)) = (base.canonicalize(), candidate.canonicalize()) else {
            return not_found("Skill document not found");
        };
        if !candidate.starts_with(&base) || !is_markdown_path(&candidate) {
            return forbidden("Document is outside the skill folder");
        }
        candidate
    } else {
        path
    };
    if !target.is_file() {
        return not_found("Skill file not found");
    }
    if std::fs::metadata(&target).is_ok_and(|metadata| metadata.len() > SKILL_CONTENT_MAX_BYTES) {
        return crate::routes::json_error(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
            "Skill file is larger than 1 MiB",
        );
    }
    match std::fs::read_to_string(&target) {
        Ok(text) => no_store(json!({"content": text})),
        Err(_) => not_found("Skill file not found"),
    }
}

#[derive(Debug, Deserialize)]
pub struct SkillContentQuery {
    #[serde(rename = "filePath")]
    file_path: Option<String>,
    cwd: Option<String>,
    document: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SkillSearchBody {
    query: Option<String>,
    limit: Option<u32>,
}

pub async fn skill_search(Json(body): Json<SkillSearchBody>) -> Response {
    let Some(query) = body.query.filter(|value| !value.trim().is_empty()) else {
        return bad_request("query required");
    };
    let limit = body.limit.unwrap_or(50).clamp(1, 50);
    let base = std::env::var("SKILLS_API_URL").unwrap_or_else(|_| "https://skills.sh".into());
    let url = format!(
        "{}/api/search?q={}&limit={limit}",
        base.trim_end_matches('/'),
        urlencoding(query.trim())
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_default();
    let response = match client.get(&url).send().await {
        Ok(response) => response,
        Err(error) => return internal(error),
    };
    if !response.status().is_success() {
        return crate::routes::json_error(
            axum::http::StatusCode::BAD_GATEWAY,
            format!("skills.sh search failed: HTTP {}", response.status()),
        );
    }
    let payload: Value = response.json().await.unwrap_or(Value::Null);
    let results = payload
        .get("skills")
        .and_then(Value::as_array)
        .map(|skills| {
            skills
                .iter()
                .filter_map(|skill| {
                    let name = skill.get("name").and_then(Value::as_str)?.trim();
                    let source = skill.get("source").and_then(Value::as_str).unwrap_or("").trim();
                    let slug = skill.get("id").and_then(Value::as_str).unwrap_or("").trim();
                    if name.is_empty() || (source.is_empty() && slug.is_empty()) {
                        return None;
                    }
                    let package = format!("{}@{name}", if source.is_empty() { slug } else { source });
                    let installs = format_installs(skill.get("installs").and_then(Value::as_u64).unwrap_or(0));
                    Some(json!({
                        "package": package,
                        "installs": installs,
                        "url": if slug.is_empty() { String::new() } else { format!("{base}/{slug}") },
                    }))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    no_store(json!({"results": results}))
}

fn format_installs(count: u64) -> String {
    if count == 0 {
        String::new()
    } else if count >= 1_000_000 {
        format!("{:.1}M installs", count as f64 / 1_000_000.0)
    } else if count >= 1_000 {
        format!("{:.1}K installs", count as f64 / 1_000.0)
    } else {
        format!("{count} install{}", if count == 1 { "" } else { "s" })
    }
}

fn urlencoding(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn api_scope(scope: &str) -> &str {
    if scope == "project" {
        "project"
    } else {
        "global"
    }
}

fn resource_kind_name(kind: &str) -> &str {
    match kind {
        "extensions" => "extension",
        "skills" => "skill",
        "prompts" => "prompt",
        _ => "theme",
    }
}

fn plugin_resource_name(path: &Path, kind: &str) -> String {
    let file = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if kind == "skills" && file.eq_ignore_ascii_case("SKILL.md") {
        return path
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str())
            .unwrap_or(file)
            .to_string();
    }
    if kind == "extensions" && matches!(file, "index.ts" | "index.js") {
        return path
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str())
            .unwrap_or(file)
            .to_string();
    }
    path.file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(file)
        .to_string()
}

fn plugin_relative_path(path: &Path, base: &Path) -> String {
    path.strip_prefix(base)
        .ok()
        .map(|value| value.to_string_lossy().replace('\\', "/"))
        .filter(|value| !value.starts_with(".."))
        .unwrap_or_else(|| path.to_string_lossy().replace('\\', "/"))
}

fn is_disabled_package(filter: &Value) -> bool {
    ["extensions", "skills", "prompts", "themes"]
        .iter()
        .all(|key| {
            filter
                .get(*key)
                .and_then(Value::as_array)
                .is_some_and(|items| items.is_empty())
        })
}

fn configured_version(source: &str) -> Option<String> {
    let parsed = pi_star_core::resources::parse_package_source(source).ok()?;
    match parsed.kind {
        pi_star_core::resources::PackageSourceKind::Npm { spec, .. } => spec,
        pi_star_core::resources::PackageSourceKind::Git { .. } => {
            let last_at = source.rfind('@')?;
            let last_slash = source.rfind('/').unwrap_or(0);
            let last_colon = source.rfind(':').unwrap_or(0);
            (last_at > last_slash.max(last_colon))
                .then(|| source[last_at + 1..].to_string())
                .filter(|value| !value.is_empty())
        }
        pi_star_core::resources::PackageSourceKind::Local(_) => None,
    }
}

fn can_check_plugin_source(source: &str) -> bool {
    pi_star_core::resources::parse_package_source(source)
        .map(|parsed| {
            !matches!(
                parsed.kind,
                pi_star_core::resources::PackageSourceKind::Local(_)
            )
        })
        .unwrap_or(false)
}

fn package_metadata(path: Option<&Path>) -> (Option<String>, Option<String>, Option<String>) {
    let Some(path) = path else {
        return (None, None, None);
    };
    let manifest_path = if path.is_dir() {
        path.join("package.json")
    } else {
        path.parent()
            .map(|parent| parent.join("package.json"))
            .unwrap_or_default()
    };
    let manifest = std::fs::read_to_string(manifest_path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or(Value::Null);
    (
        manifest
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_owned),
        manifest
            .get("version")
            .and_then(Value::as_str)
            .map(str::to_owned),
        manifest
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_owned),
    )
}

fn plugin_view(state: &AppState, cwd: Option<&str>) -> Value {
    let cwd = cwd.map(PathBuf::from).unwrap_or_default();
    let resolved = pi_star_core::resources::resolve_resources(&state.config, &cwd);
    let packages = pi_star_core::resources::installed_packages(&state.config, &cwd);
    let mut counts_by_key: HashMap<(String, String), Value> = HashMap::new();
    let mut resources_by_key: HashMap<(String, String), Vec<Value>> = HashMap::new();
    let mut totals = json!({"extensions": 0, "skills": 0, "prompts": 0, "themes": 0});

    let mut collect = |list: &[pi_star_core::resources::ResourcePath], kind: &str| {
        for resource in list
            .iter()
            .filter(|resource| resource.enabled && resource.metadata.origin == "package")
        {
            let scope = api_scope(&resource.metadata.scope).to_string();
            let key = (scope, resource.metadata.source.clone());
            let counts = counts_by_key.entry(key.clone()).or_insert_with(
                || json!({"extensions": 0, "skills": 0, "prompts": 0, "themes": 0}),
            );
            if let Some(object) = counts.as_object_mut() {
                let count = object.get(kind).and_then(Value::as_u64).unwrap_or(0) + 1;
                object.insert(kind.into(), json!(count));
            }
            if let Some(object) = totals.as_object_mut() {
                let count = object.get(kind).and_then(Value::as_u64).unwrap_or(0) + 1;
                object.insert(kind.into(), json!(count));
            }
            resources_by_key.entry(key).or_default().push(json!({
                "kind": resource_kind_name(kind),
                "name": plugin_resource_name(&resource.path, kind),
                "path": resource.path.to_string_lossy(),
                "relativePath": plugin_relative_path(
                    &resource.path,
                    &resource.metadata.base_dir,
                ),
            }));
        }
    };
    collect(&resolved.extensions, "extensions");
    collect(&resolved.skills, "skills");
    collect(&resolved.prompts, "prompts");
    collect(&resolved.themes, "themes");

    let mut standalone_extensions: Vec<Value> = resolved
        .extensions
        .iter()
        .filter(|resource| resource.metadata.origin == "top-level")
        .map(|resource| {
            json!({
                "kind": "extension",
                "name": plugin_resource_name(&resource.path, "extensions"),
                "path": resource.path.to_string_lossy(),
                "relativePath": plugin_relative_path(
                    &resource.path,
                    &resource.metadata.base_dir,
                ),
                "scope": api_scope(&resource.metadata.scope),
                "enabled": resource.enabled,
            })
        })
        .collect();
    standalone_extensions.sort_by(|a, b| {
        a.get("name")
            .and_then(Value::as_str)
            .cmp(&b.get("name").and_then(Value::as_str))
    });
    let enabled_standalone = standalone_extensions
        .iter()
        .filter(|extension| extension.get("enabled").and_then(Value::as_bool) == Some(true))
        .count() as u64;
    if let Some(object) = totals.as_object_mut() {
        let count = object
            .get("extensions")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        object.insert("extensions".into(), json!(count + enabled_standalone));
    }

    let mut diagnostics = resolved.diagnostics.clone();
    let mut out_packages = Vec::new();
    // pi-web lists global packages first, then project ones.
    for package in packages
        .iter()
        .filter(|package| package.scope != "project")
        .chain(packages.iter().filter(|package| package.scope == "project"))
    {
        let scope = api_scope(&package.scope).to_string();
        let key = (scope.clone(), package.source.clone());
        let disabled = package.filter.as_ref().is_some_and(is_disabled_package);
        let counts = counts_by_key
            .get(&key)
            .cloned()
            .unwrap_or_else(|| json!({"extensions": 0, "skills": 0, "prompts": 0, "themes": 0}));
        let resources = resources_by_key.get(&key).cloned().unwrap_or_default();
        let resource_count: u64 = ["extensions", "skills", "prompts", "themes"]
            .iter()
            .map(|kind| counts.get(*kind).and_then(Value::as_u64).unwrap_or(0))
            .sum();
        let (package_name, version, description) = package_metadata(
            package
                .installed_path
                .as_deref()
                .or(package.legacy_path.as_deref()),
        );
        if !package
            .installed_path
            .as_ref()
            .is_some_and(|path| path.exists())
            && !package
                .legacy_path
                .as_ref()
                .is_some_and(|path| path.exists())
        {
            diagnostics.push(json!({
                "type": "warning",
                "source": package.source,
                "message": "Configured package path was not found.",
            }));
        }
        let path_exists = package
            .installed_path
            .as_ref()
            .is_some_and(|path| path.exists())
            || package
                .legacy_path
                .as_ref()
                .is_some_and(|path| path.exists());
        out_packages.push(json!({
            "source": package.source,
            "scope": scope,
            "canCheckForUpdates": can_check_plugin_source(&package.source),
            "filtered": package.filter.is_some(),
            "disabled": disabled,
            "installedPath": package
                .installed_path
                .as_ref()
                .filter(|path| path.exists())
                .or(package.legacy_path.as_ref())
                .map(|path| path.to_string_lossy()),
            "packageName": package_name,
            "version": version,
            "configuredVersion": configured_version(&package.source),
            "description": description,
            "counts": counts,
            "resources": resources,
            "status": if disabled {
                "disabled"
            } else if resource_count > 0 {
                "loaded"
            } else if path_exists {
                "installed"
            } else {
                "missing"
            },
        }));
    }

    json!({
        "packages": out_packages,
        "standaloneExtensions": standalone_extensions,
        "totals": totals,
        "diagnostics": diagnostics,
        "projectResourcesLoaded": resolved.project_resources_loaded,
    })
}

pub async fn plugins(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CwdQuery>,
) -> Response {
    let Some(cwd) = query.cwd else {
        return bad_request("cwd required");
    };
    let cwd_path = PathBuf::from(&cwd);
    if !state.roots.is_allowed_existing(&cwd_path) {
        return forbidden("Access denied");
    }
    let state_for = state.clone();
    let view_cwd = cwd.clone();
    let view = match blocking(move || plugin_view(&state_for, Some(&view_cwd))).await {
        Ok(view) => view,
        Err(response) => return response,
    };
    no_store(view)
}

fn settings_path_for_scope(
    state: &AppState,
    cwd: Option<&Path>,
    scope: &str,
) -> Result<PathBuf, String> {
    if scope == "project" {
        cwd.map(|cwd| cwd.join(".pi").join("settings.json"))
            .ok_or_else(|| "cwd is required for a project package".to_string())
    } else {
        Ok(state.config.settings_path())
    }
}

fn toggle_package_entry(
    state: &AppState,
    cwd: Option<&Path>,
    source: &str,
    scope: &str,
    disabled: bool,
) -> Result<(), String> {
    let path = settings_path_for_scope(state, cwd, scope)?;
    let mut config = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({}));
    let object = config
        .as_object_mut()
        .ok_or_else(|| "settings.json is not an object".to_string())?;
    let packages = object
        .entry("packages".to_string())
        .or_insert_with(|| json!([]));
    let packages = packages
        .as_array_mut()
        .ok_or_else(|| "packages is not an array".to_string())?;
    let Some(entry) = packages
        .iter_mut()
        .find(|entry| plugin_source(entry) == Some(source))
    else {
        return Err("Package is not configured".to_string());
    };
    if disabled {
        let mut next = entry.as_object().cloned().unwrap_or_else(|| {
            let mut map = serde_json::Map::new();
            map.insert("source".into(), json!(source));
            map
        });
        next.insert("extensions".into(), json!([]));
        next.insert("skills".into(), json!([]));
        next.insert("prompts".into(), json!([]));
        next.insert("themes".into(), json!([]));
        *entry = Value::Object(next);
    } else {
        if let Some(next) = entry.as_object_mut() {
            for key in ["extensions", "skills", "prompts", "themes"] {
                next.remove(key);
            }
        }
        if entry.as_object().is_some_and(|object| object.len() <= 1) {
            *entry = Value::String(source.to_string());
        }
    }
    settings::write_json_atomic(&path, &config, 0o600).map_err(|error| error.to_string())
}

#[derive(Debug, Deserialize)]
struct PackageToggle {
    source: String,
    scope: String,
}

/// The override pattern pi's `pi config` records for one top-level extension:
/// its path relative to the scope's base directory when inside it, else the
/// absolute path (which pi-star's resolver matches by its path spelling).
fn standalone_extension_pattern(resource: &pi_star_core::resources::ResourcePath) -> String {
    if resource.metadata.source == "builtin" {
        return resource.path.to_string_lossy().replace('\\', "/");
    }
    resource
        .path
        .strip_prefix(&resource.metadata.base_dir)
        .ok()
        .map(|relative| relative.to_string_lossy().replace('\\', "/"))
        .filter(|relative| !relative.is_empty())
        .unwrap_or_else(|| resource.path.to_string_lossy().replace('\\', "/"))
}

/// Replace earlier `+`/`-`/`!` overrides of one extension with a single
/// `+pattern` or `-pattern`. Plain entries stay: a plain settings path is what
/// lists an extension, so dropping it would leave nothing to switch back on.
fn set_extension_override(
    settings: &mut Value,
    pattern: &str,
    enabled: bool,
) -> Result<(), String> {
    let object = settings
        .as_object_mut()
        .ok_or_else(|| "settings.json is not an object".to_string())?;
    let mut entries: Vec<Value> = object
        .remove("extensions")
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default();
    entries.retain(|entry| {
        let Some(value) = entry.as_str() else {
            return false;
        };
        let override_target = value
            .strip_prefix('!')
            .or_else(|| value.strip_prefix('+'))
            .or_else(|| value.strip_prefix('-'));
        override_target != Some(pattern)
    });
    entries.push(Value::String(format!(
        "{}{}",
        if enabled { "+" } else { "-" },
        pattern
    )));
    object.insert("extensions".to_string(), Value::Array(entries));
    Ok(())
}

/// Switch one standalone extension listed for `scope` the way pi's config UI
/// does. Returns false when the scope does not list that path.
fn set_standalone_extension_enabled(
    state: &AppState,
    cwd: Option<&Path>,
    path: &str,
    scope: &str,
    enabled: bool,
) -> Result<bool, String> {
    let resolved_cwd = cwd.unwrap_or_else(|| Path::new(""));
    let resolved = pi_star_core::resources::resolve_resources(&state.config, resolved_cwd);
    let Some(resource) = resolved.extensions.iter().find(|resource| {
        resource.metadata.origin == "top-level"
            && api_scope(&resource.metadata.scope) == scope
            && resource.path == Path::new(path)
    }) else {
        return Ok(false);
    };
    let pattern = standalone_extension_pattern(resource);
    let settings_path = settings_path_for_scope(state, cwd, scope)?;
    let _guard = pi_star_core::settings::settings_lock();
    pi_star_core::file_lock::with_lock(&settings_path, false, || {
        let mut settings: Value = std::fs::read_to_string(&settings_path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_else(|| json!({}));
        set_extension_override(&mut settings, &pattern, enabled).map_err(anyhow::Error::msg)?;
        pi_star_core::settings::write_json_atomic(&settings_path, &settings, 0o600)
    })
    .map_err(|error| error.to_string())?;
    Ok(true)
}

pub async fn plugins_post(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    let scope = body
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("global");
    let source = body.get("source").and_then(Value::as_str).unwrap_or("");
    let cwd = body.get("cwd").and_then(Value::as_str).map(PathBuf::from);
    if matches!(action, "enable-extension" | "disable-extension") {
        let Some(extension_path) = body
            .get("path")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
        else {
            return bad_request("path is required");
        };
        let target_scope = if scope == "project" {
            "project"
        } else {
            "global"
        };
        if target_scope == "project" {
            let Some(cwd_path) = cwd.as_deref() else {
                return bad_request("cwd is required for a project extension");
            };
            let config = state.config.clone();
            let trust_cwd = cwd_path.to_path_buf();
            let trusted = match blocking(move || {
                pi_star_core::settings::project_trust(&config, &trust_cwd).trusted
            })
            .await
            {
                Ok(trusted) => trusted,
                Err(response) => return response,
            };
            if !trusted {
                return forbidden(
                    "Project resources must be trusted before modifying project plugins",
                );
            }
        }
        let state_for = state.clone();
        let toggle_cwd = cwd.clone();
        let toggle_path = extension_path.to_string();
        let toggle_scope = target_scope.to_string();
        let enabled = action == "enable-extension";
        let found = match blocking(move || {
            set_standalone_extension_enabled(
                &state_for,
                toggle_cwd.as_deref(),
                &toggle_path,
                &toggle_scope,
                enabled,
            )
        })
        .await
        {
            Ok(Ok(found)) => found,
            Ok(Err(error)) => return internal(error),
            Err(response) => return response,
        };
        if !found {
            return not_found(&format!(
                "No matching extension found for {}",
                extension_path
            ));
        }
        state.invalidate_models();
        let state_for = state.clone();
        let view_cwd = cwd.clone();
        let view = match blocking(move || {
            plugin_view(
                &state_for,
                view_cwd.as_deref().and_then(|path| path.to_str()),
            )
        })
        .await
        {
            Ok(view) => view,
            Err(response) => return response,
        };
        return no_store(view);
    }
    if matches!(action, "install" | "update") {
        if scope == "project" {
            let Some(cwd_path) = cwd.as_deref() else {
                return bad_request("cwd is required for a project package");
            };
            let config = state.config.clone();
            let trust_cwd = cwd_path.to_path_buf();
            let trusted = match blocking(move || {
                pi_star_core::settings::project_trust(&config, &trust_cwd).trusted
            })
            .await
            {
                Ok(trusted) => trusted,
                Err(response) => return response,
            };
            if !trusted {
                return forbidden(
                    "Project resources must be trusted before modifying project plugins",
                );
            }
        }
        if action == "install" {
            if source.is_empty() {
                return bad_request("source is required");
            }
            if let Err(error) =
                crate::routes::plugins_ops::install(&state, source, scope, cwd.as_deref()).await
            {
                return internal(error);
            }
        } else if source.is_empty() {
            let state_for = state.clone();
            let packages_cwd = cwd.clone();
            let configured =
                match blocking(move || configured_packages(&state_for, packages_cwd.as_deref()))
                    .await
                {
                    Ok(configured) => configured,
                    Err(response) => return response,
                };
            for (item_source, item_scope) in configured {
                if item_scope != scope {
                    continue;
                }
                if let Err(error) = crate::routes::plugins_ops::update(
                    &state,
                    &item_source,
                    &item_scope,
                    cwd.as_deref(),
                )
                .await
                {
                    return internal(error);
                }
            }
        } else if let Err(error) =
            crate::routes::plugins_ops::update(&state, source, scope, cwd.as_deref()).await
        {
            return internal(error);
        }
        state.invalidate_models();
        let state_for = state.clone();
        let view_cwd = cwd.clone();
        let view = match blocking(move || {
            plugin_view(
                &state_for,
                view_cwd.as_deref().and_then(|path| path.to_str()),
            )
        })
        .await
        {
            Ok(view) => view,
            Err(response) => return response,
        };
        return no_store(view);
    }

    if let Some(packages) = body.get("packages") {
        if !matches!(action, "enable" | "disable") {
            return bad_request("packages is only supported by enable and disable");
        }
        let Some(packages) = serde_json::from_value::<Vec<PackageToggle>>(packages.clone()).ok()
        else {
            return bad_request("packages must be a list of { source, scope }");
        };
        let trusted = match cwd.as_deref() {
            Some(cwd_path) => {
                let config = state.config.clone();
                let trust_cwd = cwd_path.to_path_buf();
                match blocking(move || {
                    pi_star_core::settings::project_trust(&config, &trust_cwd).trusted
                })
                .await
                {
                    Ok(trusted) => trusted,
                    Err(response) => return response,
                }
            }
            None => false,
        };
        let disabled = action == "disable";
        let mut results = Vec::new();
        let mut seen = HashSet::new();
        for package in packages {
            let scope = if package.scope == "project" {
                "project"
            } else {
                "global"
            };
            let key = format!("{scope}\0{}", package.source);
            if !seen.insert(key) {
                continue;
            }
            if scope == "project" && !trusted {
                results.push(json!({
                    "source": package.source,
                    "scope": scope,
                    "error": "Project resources must be trusted before modifying project plugins",
                }));
                continue;
            }
            let state_for = state.clone();
            let toggle_cwd = cwd.clone();
            let toggle_source = package.source.clone();
            let toggle_scope = scope.to_string();
            match blocking(move || {
                toggle_package_entry(
                    &state_for,
                    toggle_cwd.as_deref(),
                    &toggle_source,
                    &toggle_scope,
                    disabled,
                )
            })
            .await
            {
                Ok(Ok(())) => results.push(json!({"source": package.source, "scope": scope})),
                Ok(Err(error)) => results.push(json!({
                    "source": package.source,
                    "scope": scope,
                    "error": error,
                })),
                Err(response) => return response,
            }
        }
        state.invalidate_models();
        let state_for = state.clone();
        let view_cwd = cwd.clone();
        let mut view = match blocking(move || {
            plugin_view(
                &state_for,
                view_cwd.as_deref().and_then(|path| path.to_str()),
            )
        })
        .await
        {
            Ok(view) => view,
            Err(response) => return response,
        };
        if let Some(object) = view.as_object_mut() {
            object.insert("results".into(), Value::Array(results));
        }
        return no_store(view);
    }

    if source.is_empty() {
        return bad_request("source is required");
    }
    if scope == "project" {
        let Some(cwd_path) = cwd.as_deref() else {
            return bad_request("cwd is required for a project package");
        };
        let config = state.config.clone();
        let trust_cwd = cwd_path.to_path_buf();
        let trusted = match blocking(move || {
            pi_star_core::settings::project_trust(&config, &trust_cwd).trusted
        })
        .await
        {
            Ok(trusted) => trusted,
            Err(response) => return response,
        };
        if !trusted {
            return forbidden("Project resources must be trusted before modifying project plugins");
        }
    }
    if action == "remove" {
        let state_for = state.clone();
        let remove_cwd = cwd.clone();
        let remove_source = source.to_string();
        let remove_scope = scope.to_string();
        match blocking(move || {
            crate::routes::plugins_ops::remove(
                &state_for,
                &remove_source,
                &remove_scope,
                remove_cwd.as_deref(),
            )
        })
        .await
        {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => {
                return not_found(&format!("No matching package found for {source}"));
            }
            Ok(Err(error)) => return internal(error),
            Err(response) => return response,
        }
    } else if matches!(action, "disable" | "enable") {
        let state_for = state.clone();
        let toggle_cwd = cwd.clone();
        let toggle_source = source.to_string();
        let toggle_scope = scope.to_string();
        let disable_action = action == "disable";
        match blocking(move || {
            toggle_package_entry(
                &state_for,
                toggle_cwd.as_deref(),
                &toggle_source,
                &toggle_scope,
                disable_action,
            )
        })
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return bad_request(error),
            Err(response) => return response,
        }
    } else {
        return bad_request("Invalid action");
    }
    state.invalidate_models();
    let state_for = state.clone();
    let view_cwd = cwd.clone();
    let view = match blocking(move || {
        plugin_view(
            &state_for,
            view_cwd.as_deref().and_then(|path| path.to_str()),
        )
    })
    .await
    {
        Ok(view) => view,
        Err(response) => return response,
    };
    no_store(view)
}

fn configured_packages(state: &AppState, cwd: Option<&Path>) -> Vec<(String, String)> {
    let Some(cwd) = cwd else {
        return Vec::new();
    };
    pi_star_core::resources::configured_packages(&state.config, cwd)
        .into_iter()
        .map(|package| (package.source, api_scope(&package.scope).to_string()))
        .collect()
}

fn plugin_source(entry: &Value) -> Option<&str> {
    entry
        .as_str()
        .or_else(|| entry.get("source").and_then(Value::as_str))
}

pub async fn plugins_check(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let Some(cwd) = body.get("cwd").and_then(Value::as_str) else {
        return bad_request("cwd required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let requested = body.get("source").and_then(Value::as_str);
    let requested_scope = body.get("scope").and_then(Value::as_str);
    let state_for = state.clone();
    let sources_cwd = cwd.clone();
    let mut sources =
        match blocking(move || configured_packages(&state_for, Some(&sources_cwd))).await {
            Ok(sources) => sources,
            Err(response) => return response,
        };
    if let (Some(source), Some(scope)) = (requested, requested_scope) {
        sources = vec![(source.to_string(), scope.to_string())];
    }
    let mut updates = Vec::new();
    for (source, scope) in sources {
        let parsed = match crate::routes::plugins_ops::parse_source(&source) {
            Ok(parsed) => parsed,
            Err(_) => continue,
        };
        let (kind, name) = match &parsed.kind {
            crate::routes::plugins_ops::SourceKind::Npm(name) => ("npm", name.clone()),
            _ => ("git", source.clone()),
        };
        let state_for = state.clone();
        let installed_source = source.clone();
        let installed_scope = scope.clone();
        let installed_cwd = cwd.clone();
        let installed = match blocking(move || {
            crate::routes::plugins_ops::install_path(
                &state_for,
                &installed_source,
                &installed_scope,
                Some(&installed_cwd),
            )
            .and_then(|path| std::fs::read_to_string(path.join("package.json")).ok())
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        })
        .await
        {
            Ok(installed) => installed,
            Err(response) => return response,
        };
        let version = installed
            .as_ref()
            .and_then(|manifest| manifest.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        if kind == "npm" {
            let mut command = tokio::process::Command::new("npm");
            command.args(["view", &name, "version"]);
            pi_star_core::sanitize_tokio_command(&mut command);
            let output = command.output().await;
            let latest = output
                .ok()
                .filter(|output| output.status.success())
                .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
            let state_label = match latest.as_deref() {
                Some(latest) if latest != version => "update-available",
                Some(_) => "up-to-date",
                None => "unsupported",
            };
            updates.push(json!({
                "source": source,
                "scope": scope,
                "displayName": name,
                "type": "npm",
                "state": state_label,
                "message": latest.clone(),
            }));
        } else {
            updates.push(json!({
                "source": source,
                "scope": scope,
                "displayName": name,
                "type": "git",
                "state": "unsupported",
            }));
        }
    }
    if requested.is_some() && updates.is_empty() {
        return not_found("Configured package not found");
    }
    no_store(json!({"updates": updates}))
}

#[derive(Debug, Deserialize)]
pub struct ProviderUsageBody {
    #[serde(rename = "providerId")]
    provider_id: Option<String>,
}

pub async fn provider_usage(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ProviderUsageBody>,
) -> Response {
    let provider_id = body.provider_id.unwrap_or_default();
    let endpoint = match provider_id.as_str() {
        "deepseek" => "https://api.deepseek.com/user/balance",
        "openrouter" => "https://openrouter.ai/api/v1/key",
        "moonshotai" => "https://api.moonshot.ai/v1/users/me/balance",
        "moonshotai-cn" => "https://api.moonshot.cn/v1/users/me/balance",
        "vercel-ai-gateway" => "https://ai-gateway.vercel.sh/v1/credits",
        "opencode-go" => "https://opencode.ai/zen/go/v1/usage",
        "kimi-coding" => "https://api.kimi.com/coding/v1/usages",
        "minimax" => "https://api.minimax.io/v1/token_plan/remains",
        "minimax-cn" => "https://api.minimaxi.com/v1/token_plan/remains",
        "openai-codex" => "https://chatgpt.com/backend-api/wham/usage",
        _ => return bad_request("Unsupported provider"),
    };
    let auth_path = state.config.agent_dir.join("auth.json");
    let auth = match blocking(move || read_json(&auth_path)).await {
        Ok(auth) => auth.unwrap_or(Value::Null),
        Err(response) => return response,
    };
    let Some(key) = auth
        .get(&provider_id)
        .and_then(|entry| entry.get("key"))
        .and_then(Value::as_str)
    else {
        return no_store(json!({
            "providerId": provider_id,
            "status": "auth-unavailable",
            "message": "Connect this provider before querying usage.",
        }));
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_default();
    let response = match client.get(endpoint).bearer_auth(key).send().await {
        Ok(response) => response,
        Err(_) => {
            return no_store(json!({
                "providerId": provider_id,
                "status": "query-failed",
                "message": "The provider usage query failed.",
            }));
        }
    };
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() || text.len() > 65_536 {
        return no_store(json!({
            "providerId": provider_id,
            "status": "query-failed",
            "message": "The provider usage query failed.",
        }));
    }
    let payload: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let captured_at = chrono::Utc::now().timestamp_millis();
    let (buckets, metrics) = usage_report(&provider_id, &payload);
    no_store(json!({
        "providerId": provider_id,
        "status": "ready",
        "report": {
            "providerId": provider_id,
            "providerName": provider_display_name(&provider_id),
            "capturedAt": captured_at,
            "buckets": buckets,
            "metrics": metrics,
        }
    }))
}

fn provider_display_name(id: &str) -> &'static str {
    match id {
        "deepseek" => "DeepSeek",
        "openrouter" => "OpenRouter",
        "moonshotai" => "Moonshot AI",
        "moonshotai-cn" => "Moonshot AI CN",
        "vercel-ai-gateway" => "Vercel AI Gateway",
        "opencode-go" => "OpenCode Go",
        "kimi-coding" => "Kimi For Coding",
        "minimax" => "MiniMax",
        "minimax-cn" => "MiniMax CN",
        "openai-codex" => "OpenAI Codex",
        _ => "Provider",
    }
}

fn usage_report(provider_id: &str, payload: &Value) -> (Vec<Value>, Vec<Value>) {
    let mut buckets = Vec::new();
    let mut metrics = Vec::new();
    match provider_id {
        "deepseek" => {
            if let Some(infos) = payload.get("balance_infos").and_then(Value::as_array) {
                for info in infos {
                    let currency = info
                        .get("currency")
                        .and_then(Value::as_str)
                        .unwrap_or("CNY");
                    let remaining = info
                        .get("total_balance")
                        .and_then(Value::as_str)
                        .and_then(|value| value.parse::<f64>().ok());
                    buckets.push(json!({
                        "id": format!("balance-{currency}"),
                        "label": "Balance",
                        "remaining": remaining,
                        "unit": "currency",
                        "currency": currency,
                    }));
                }
            }
        }
        "openrouter" => {
            let data = payload.get("data").unwrap_or(payload);
            if let Some(usage) = data.get("usage").and_then(Value::as_f64) {
                metrics.push(json!({"id":"usage","label":"Usage","value":usage,"unit":"currency","currency":"USD"}));
            }
            if let Some(limit) = data.get("limit").and_then(Value::as_f64) {
                metrics.push(json!({"id":"limit","label":"Limit","value":limit,"unit":"currency","currency":"USD"}));
            }
        }
        "moonshotai" | "moonshotai-cn" => {
            let data = payload.get("data").unwrap_or(payload);
            let currency = if provider_id.ends_with("-cn") {
                "CNY"
            } else {
                "USD"
            };
            for (key, label) in [
                ("available_balance", "Available balance"),
                ("voucher_balance", "Voucher balance"),
                ("cash_balance", "Cash balance"),
            ] {
                if let Some(value) = data.get(key).and_then(Value::as_f64) {
                    metrics.push(json!({"id":key,"label":label,"value":value,"unit":"currency","currency":currency}));
                }
            }
        }
        "opencode-go" => {
            // Go reports only the used percentage of each fixed window plus a
            // reset timestamp. Turn them into buckets so the panel shows named
            // windows with reset times instead of three unlabeled "percent"
            // numbers from the generic fallback.
            let usage = payload
                .get("usage")
                .filter(|value| value.is_object())
                .unwrap_or(payload);
            let Some(windows) = usage.as_object() else {
                return (buckets, metrics);
            };
            for (id, raw) in windows {
                let Some(window) = raw.as_object() else {
                    continue;
                };
                let percent = ["percent", "usagePercent", "usage_percent"]
                    .iter()
                    .find_map(|key| window.get(*key).and_then(Value::as_f64))
                    .filter(|value| *value >= 0.0);
                let Some(percent) = percent else {
                    continue;
                };
                let used = percent.clamp(0.0, 100.0);
                let label = match id.as_str() {
                    "rolling" => "Rolling",
                    "weekly" => "Weekly",
                    "monthly" => "Monthly",
                    _ => id.as_str(),
                };
                let mut bucket = json!({
                    "id": id,
                    "label": label,
                    "used": used,
                    "remaining": 100.0 - used,
                    "limit": 100,
                    "unit": "percent",
                });
                let resets_at = ["resetsAt", "resetAt", "resets_at", "reset_at"]
                    .iter()
                    .find_map(|key| window.get(*key).and_then(usage_epoch_seconds));
                if let Some(resets_at) = resets_at {
                    bucket["resetsAt"] = json!(resets_at);
                }
                buckets.push(bucket);
            }
        }
        _ => {
            collect_usage_numbers(payload, "", &mut metrics);
        }
    }
    (buckets, metrics)
}

fn usage_epoch_seconds(value: &Value) -> Option<i64> {
    if let Some(number) = value.as_f64() {
        return Some(if number >= 1_000_000_000_000.0 {
            (number / 1_000.0) as i64
        } else {
            number as i64
        });
    }
    let text = value.as_str()?.trim();
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|time| time.timestamp())
}

fn collect_usage_numbers(value: &Value, prefix: &str, metrics: &mut Vec<Value>) {
    if metrics.len() >= 20 {
        return;
    }
    if let Some(object) = value.as_object() {
        for (key, value) in object {
            let path = if prefix.is_empty() {
                key.clone()
            } else {
                format!("{prefix}.{key}")
            };
            if let Some(number) = value.as_f64() {
                metrics.push(json!({"id": path, "label": key, "value": number}));
            } else if value.is_object() || value.is_array() {
                collect_usage_numbers(value, &path, metrics);
            }
        }
    } else if let Some(array) = value.as_array() {
        for (index, value) in array.iter().take(5).enumerate() {
            collect_usage_numbers(value, &format!("{prefix}.{index}"), metrics);
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct SkillCheckBody {
    cwd: Option<String>,
    package: Option<String>,
    scope: Option<String>,
}

pub async fn skill_check(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SkillCheckBody>,
) -> Response {
    let Some(cwd) = body.cwd.filter(|value| !value.trim().is_empty()) else {
        return bad_request("cwd required");
    };
    let cwd = PathBuf::from(cwd);
    if !state.roots.is_allowed_existing(&cwd) {
        return forbidden("Access denied");
    }
    let package = body.package.filter(|value| !value.trim().is_empty());
    let scope = body
        .scope
        .filter(|value| value == "global" || value == "project");
    if package.is_some() != scope.is_some() {
        return bad_request("package and scope must be provided together");
    }
    let state_for = state.clone();
    let skills_cwd = cwd.clone();
    let (skills, _, _) = match blocking(move || skills_json(&state_for, &skills_cwd)).await {
        Ok(result) => result,
        Err(response) => return response,
    };
    let installs: Vec<Value> = skills
        .iter()
        .filter_map(|skill| skill.get("install").cloned())
        .filter(|install| {
            if let (Some(package), Some(scope)) = (package.as_deref(), scope.as_deref()) {
                install.get("package").and_then(Value::as_str) == Some(package)
                    && install.get("scope").and_then(Value::as_str) == Some(scope)
            } else {
                true
            }
        })
        .collect();
    if package.is_some() && installs.is_empty() {
        return not_found("Installed skill not found");
    }
    let mut updates = Vec::new();
    for install in installs {
        updates.push(check_skill_update(&install).await);
    }
    no_store(json!({"updates": updates}))
}

async fn check_skill_update(install: &Value) -> Value {
    let package = install
        .get("package")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let scope = install
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("global");
    let current = install.get("versionHash").and_then(Value::as_str);
    let skill_path = install.get("skillPath").and_then(Value::as_str);
    let can_check = install
        .get("canCheckForUpdates")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut result = json!({
        "package": package,
        "scope": scope,
        "state": "unsupported",
        "currentVersion": current,
    });
    if !can_check || current.is_none() || skill_path.is_none() {
        result["message"] =
            Value::String("This lock entry cannot be checked automatically.".into());
        return result;
    }
    let source = install
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let reference = install.get("ref").and_then(Value::as_str).unwrap_or("HEAD");
    let skill_path = skill_path.unwrap_or_default();
    let folder = skill_folder(skill_path);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_default();
    let latest = if scope == "global" {
        let url = format!(
            "https://api.github.com/repos/{source}/git/trees/{}?recursive=1",
            urlencoding(reference)
        );
        let mut request = client
            .get(url)
            .header("Accept", "application/vnd.github.v3+json")
            .header("User-Agent", "pi-star");
        if let Ok(token) = std::env::var("GITHUB_TOKEN").or_else(|_| std::env::var("GH_TOKEN")) {
            request = request.bearer_auth(token);
        }
        match request.send().await {
            Ok(response) if response.status().is_success() => {
                let payload: Value = response.json().await.unwrap_or(Value::Null);
                if folder.is_empty() {
                    payload
                        .get("sha")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                } else {
                    payload
                        .get("tree")
                        .and_then(Value::as_array)
                        .and_then(|tree| {
                            tree.iter().find(|entry| {
                                entry.get("type").and_then(Value::as_str) == Some("tree")
                                    && entry.get("path").and_then(Value::as_str)
                                        == Some(folder.as_str())
                            })
                        })
                        .and_then(|entry| entry.get("sha").and_then(Value::as_str))
                        .map(str::to_owned)
                }
            }
            Ok(response) => {
                result["state"] = Value::String("error".into());
                result["message"] = Value::String(format!("HTTP {}", response.status()));
                return result;
            }
            Err(error) => {
                result["state"] = Value::String("error".into());
                result["message"] = Value::String(error.to_string());
                return result;
            }
        }
    } else {
        let skill_name = package
            .rsplit_once('@')
            .map(|(_, name)| name)
            .unwrap_or(package);
        let parts: Vec<&str> = source.split('/').collect();
        if parts.len() != 2 {
            result["state"] = Value::String("error".into());
            result["message"] = Value::String("Invalid skill source".into());
            return result;
        }
        let base = std::env::var("SKILLS_API_URL").unwrap_or_else(|_| "https://skills.sh".into());
        let url = format!(
            "{}/api/download/{}/{}/{}",
            base.trim_end_matches('/'),
            urlencoding(parts[0]),
            urlencoding(parts[1]),
            urlencoding(&skill_slug(skill_name))
        );
        match client.get(url).send().await {
            Ok(response) if response.status().is_success() => {
                let payload: Value = response.json().await.unwrap_or(Value::Null);
                payload
                    .get("hash")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            }
            Ok(response) => {
                result["state"] = Value::String("error".into());
                result["message"] = Value::String(format!("HTTP {}", response.status()));
                return result;
            }
            Err(error) => {
                result["state"] = Value::String("error".into());
                result["message"] = Value::String(error.to_string());
                return result;
            }
        }
    };
    let Some(latest) = latest else {
        result["state"] = Value::String("error".into());
        result["message"] = Value::String("Remote skill path was not found.".into());
        return result;
    };
    result["latestVersion"] = Value::String(latest.clone());
    result["state"] = Value::String(if Some(latest.as_str()) == current {
        "up-to-date".into()
    } else {
        "update-available".into()
    });
    result
}

fn skill_folder(skill_path: &str) -> String {
    let normalized = skill_path.replace('\\', "/");
    normalized
        .strip_suffix("/SKILL.md")
        .or_else(|| normalized.strip_suffix("SKILL.md"))
        .unwrap_or(&normalized)
        .trim_end_matches('/')
        .to_string()
}

fn skill_slug(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
        } else if ch.is_whitespace() || ch == '_' || ch == '-' {
            if !slug.ends_with('-') {
                slug.push('-');
            }
        }
    }
    slug.trim_matches('-').to_string()
}

#[cfg(test)]
mod catalog_tests {
    use super::*;

    #[test]
    fn a_body_that_is_not_json_names_what_arrived() {
        // What a proxy or a blocked network answers with: a page, not a catalog.
        let body = b"<html><body>Blocked</body></html>";
        let error = serde_json::from_slice::<Value>(body).unwrap_err();
        let message =
            catalog_decode_error("https://models.dev/api.json", "text/html", body, &error);
        assert!(message.contains("https://models.dev/api.json"), "{message}");
        assert!(
            message.contains(&format!("{} bytes", body.len())),
            "{message}"
        );
        assert!(message.contains("text/html"), "{message}");
        assert!(message.contains("Blocked"), "{message}");
    }

    #[test]
    fn a_truncated_body_says_how_much_arrived() {
        let body = br#"{"deepseek":{"models":[{"id":"deepseek-flash""#;
        let error = serde_json::from_slice::<Value>(body).unwrap_err();
        let message = catalog_decode_error("https://x/api.json", "application/json", body, &error);
        assert!(
            message.contains(&format!("{} bytes", body.len())),
            "{message}"
        );
        assert!(message.contains("deepseek-flash"), "{message}");
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;

    #[test]
    fn opencode_usage_windows_become_remaining_percent_buckets() {
        let payload = json!({
            "usage": {
                "rolling": {"status": "ok", "percent": 3, "resetsAt": "2026-09-14T05:53:50.774Z"},
                "weekly": {"status": "ok", "percent": 1, "resetsAt": "2026-09-21T00:00:00.774Z"},
                "monthly": {"status": "ok", "percent": 98, "resetsAt": "2026-09-19T02:38:27.774Z"},
            }
        });
        let (buckets, metrics) = usage_report("opencode-go", &payload);
        assert!(metrics.is_empty());
        assert_eq!(buckets.len(), 3);
        assert_eq!(buckets[0]["id"], "rolling");
        assert_eq!(buckets[0]["label"], "Rolling");
        assert_eq!(buckets[0]["used"], 3.0);
        assert_eq!(buckets[0]["remaining"], 97.0);
        assert_eq!(buckets[0]["unit"], "percent");
        assert_eq!(
            buckets[0]["resetsAt"],
            json!(
                chrono::DateTime::parse_from_rfc3339("2026-09-14T05:53:50.774Z")
                    .unwrap()
                    .timestamp()
            )
        );
        assert_eq!(buckets[1]["remaining"], 99.0);
        assert_eq!(buckets[2]["remaining"], 2.0);
    }
}

// ---------------------------------------------------------------------------
// Global HTTP proxy (pi's settings.json `httpProxy`)
// ---------------------------------------------------------------------------

pub async fn http_proxy(State(state): State<Arc<AppState>>) -> Response {
    let config = state.config.clone();
    match blocking(move || settings::http_proxy_settings(&config)).await {
        Ok(value) => no_store(value),
        Err(response) => response,
    }
}

pub async fn set_http_proxy(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let Some(enabled) = body.get("enabled").and_then(Value::as_bool) else {
        return bad_request("enabled must be a boolean");
    };
    let proxy = if enabled {
        let value = body.get("httpProxy").and_then(Value::as_str).unwrap_or("");
        if value.trim().is_empty() {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                Json(json!({"reason": "proxy-required", "error": "A proxy URL is required"})),
            )
                .into_response();
        }
        let Some(parsed) = settings::parse_proxy_url(value) else {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                Json(json!({"reason": "invalid-proxy", "error": "Invalid proxy URL"})),
            )
                .into_response();
        };
        Some(parsed)
    } else {
        None
    };
    let config = state.config.clone();
    match blocking(move || settings::write_http_proxy(&config, proxy.as_deref())).await {
        Ok(Ok(value)) => {
            // New sessions get the proxy; a running one keeps the client it
            // opened with, as a running pi keeps its dispatcher.
            state.agents.refresh_http_client();
            no_store(value)
        }
        Ok(Err(error)) => internal(error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod plugin_override_tests {
    use super::*;

    #[test]
    fn replaces_overrides_for_one_pattern_and_keeps_plain_entries() {
        let mut settings = json!({
            "packages": ["npm:demo"],
            "extensions": [
                "extensions/foo.ts",
                "!extensions/foo.ts",
                "+extensions/foo.ts",
                "-extensions/other.ts"
            ]
        });
        set_extension_override(&mut settings, "extensions/foo.ts", false).unwrap();
        assert_eq!(
            settings["extensions"],
            json!([
                "extensions/foo.ts",
                "-extensions/other.ts",
                "-extensions/foo.ts"
            ])
        );
        set_extension_override(&mut settings, "extensions/foo.ts", true).unwrap();
        assert_eq!(
            settings["extensions"],
            json!([
                "extensions/foo.ts",
                "-extensions/other.ts",
                "+extensions/foo.ts"
            ])
        );
        assert_eq!(settings["packages"], json!(["npm:demo"]));
    }
}

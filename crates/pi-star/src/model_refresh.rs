//! Per-provider model-list freshness.
//!
//! `models-store.json` is the list every read path serves, but a provider's
//! `/models` changes without notice. This module decides when a provider is
//! due for another fetch, keeps one fetch in flight per provider, and spaces
//! repeated failures out with an exponential backoff. The freshness metadata
//! lives in pi-star's own data directory, never in `models-store.json`, which
//! pi itself also writes.

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use pi_star_core::models::{self, FetchedModel, ProviderEndpoint};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::state::AppState;

const REFRESH_STATE_FILE: &str = "model-refresh.json";
const REFRESH_STATE_VERSION: u32 = 2;
const LOCAL_TTL_MS: u64 = 5 * 60 * 1000;
const CUSTOM_TTL_MS: u64 = 60 * 60 * 1000;
const GATEWAY_TTL_MS: u64 = 3 * 60 * 60 * 1000;
const BUILTIN_TTL_MS: u64 = 12 * 60 * 60 * 1000;
const FAILURE_BASE_MS: u64 = 5 * 60 * 1000;
const FAILURE_MAX_MS: u64 = 6 * 60 * 60 * 1000;
const AUTO_REFRESH_CONCURRENCY: usize = 2;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProviderRefreshMeta {
    #[serde(default)]
    last_success_at: Option<u64>,
    #[serde(default)]
    last_attempt_at: Option<u64>,
    #[serde(default)]
    failures: u32,
    #[serde(default)]
    backoff_until: Option<u64>,
    #[serde(default)]
    last_error: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RefreshState {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    providers: HashMap<String, ProviderRefreshMeta>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn refresh_state_path(state: &AppState) -> PathBuf {
    state.config.state_dir().join(REFRESH_STATE_FILE)
}

fn read_refresh_state(state: &AppState) -> RefreshState {
    let parsed: Option<RefreshState> = std::fs::read_to_string(refresh_state_path(state))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
    parsed
        .filter(|value| value.version == REFRESH_STATE_VERSION)
        .unwrap_or_default()
}

fn write_refresh_state(state: &AppState, value: &RefreshState) {
    let Ok(path) =
        std::fs::create_dir_all(state.config.state_dir()).map(|_| refresh_state_path(state))
    else {
        return;
    };
    let value = RefreshState {
        version: REFRESH_STATE_VERSION,
        providers: value.providers.clone(),
    };
    let Ok(json) = serde_json::to_value(&value) else {
        return;
    };
    if let Err(error) = pi_star_core::settings::write_json_atomic(&path, &json, 0o600) {
        tracing::warn!(%error, "could not persist model refresh state");
    }
}

fn is_loopback_url(base_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(base_url) else {
        return false;
    };
    match url.host_str() {
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]") => true,
        Some(host) => host.starts_with("127."),
        None => false,
    }
}

fn provider_ttl_ms(provider: &str, base_url: &str) -> u64 {
    if is_loopback_url(base_url) {
        return LOCAL_TTL_MS;
    }
    match provider {
        "openrouter" | "vercel-ai-gateway" | "opencode" | "opencode-go" | "commandcode"
        | "ant-ling" => GATEWAY_TTL_MS,
        _ if models::builtin_provider(provider).is_some() => BUILTIN_TTL_MS,
        _ => CUSTOM_TTL_MS,
    }
}

fn is_due_with(root: &RefreshState, provider: &str, base_url: &str, now: u64) -> bool {
    let Some(meta) = root.providers.get(provider) else {
        return true;
    };
    if meta.backoff_until.is_some_and(|until| until > now) {
        return false;
    }
    match meta.last_success_at {
        Some(at) => now.saturating_sub(at) >= provider_ttl_ms(provider, base_url),
        None => true,
    }
}

fn is_due(state: &AppState, provider: &str, base_url: &str) -> bool {
    is_due_with(&read_refresh_state(state), provider, base_url, now_ms())
}

fn record_success(state: &AppState, provider: &str) {
    let mut root = read_refresh_state(state);
    let now = now_ms();
    let meta = root.providers.entry(provider.to_string()).or_default();
    meta.last_success_at = Some(now);
    meta.last_attempt_at = Some(now);
    meta.failures = 0;
    meta.backoff_until = None;
    meta.last_error = None;
    write_refresh_state(state, &root);
}

fn record_failure(state: &AppState, provider: &str, error: &str) {
    let mut root = read_refresh_state(state);
    let now = now_ms();
    let meta = root.providers.entry(provider.to_string()).or_default();
    meta.last_attempt_at = Some(now);
    meta.failures = meta.failures.saturating_add(1);
    meta.last_error = Some(error.chars().take(300).collect());
    let shift = meta.failures.saturating_sub(1).min(6);
    let backoff = FAILURE_BASE_MS
        .saturating_mul(1u64 << shift)
        .min(FAILURE_MAX_MS);
    meta.backoff_until = Some(now.saturating_add(backoff));
    write_refresh_state(state, &root);
}

/// Drop the freshness of one provider, or of every provider, so the next
/// opportunity fetches its list again instead of trusting an old snapshot.
pub fn invalidate_provider(state: &AppState, provider: Option<&str>) {
    let mut root = read_refresh_state(state);
    let removed = match provider {
        Some(provider) => root.providers.remove(provider).is_some(),
        None => {
            let had = !root.providers.is_empty();
            root.providers.clear();
            had
        }
    };
    if removed {
        write_refresh_state(state, &root);
    }
}

enum FetchFailure {
    /// The provider has no list endpoint pi-star can speak to (Bedrock,
    /// Vertex, or no stored credential); models.dev remains the fallback.
    Unavailable(String),
    /// The endpoint exists but the request failed or returned nothing usable.
    /// Keep the previous list rather than replacing it with a catalog guess.
    Failed(String),
}

impl FetchFailure {
    fn message(&self) -> &str {
        match self {
            Self::Unavailable(message) | Self::Failed(message) => message,
        }
    }
}

/// Ask the provider itself, with the credential the user just gave it, which
/// models its key can use.
async fn fetch_provider_models(
    state: &Arc<AppState>,
    provider: &str,
) -> Result<(Vec<FetchedModel>, ProviderEndpoint), FetchFailure> {
    let config = state.config.clone();
    let provider_owned = provider.to_string();
    let endpoint = match tokio::task::spawn_blocking(move || {
        models::provider_endpoint(&config, &provider_owned)
    })
    .await
    {
        Ok(Some(endpoint)) => endpoint,
        Ok(None) => {
            return Err(FetchFailure::Unavailable(
                "no credential or model endpoint for this provider".to_string(),
            ));
        }
        Err(error) => {
            return Err(FetchFailure::Unavailable(format!(
                "could not read the provider's configuration ({error})"
            )));
        }
    };
    let url = format!("{}/models", endpoint.base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .read_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap_or_default();
    let request = match endpoint.api.as_str() {
        "anthropic-messages" => client
            .get(&url)
            .header("x-api-key", &endpoint.key)
            .header("anthropic-version", "2023-06-01"),
        "google-generative-ai" => client.get(&url).header("x-goog-api-key", &endpoint.key),
        _ => client.get(&url).bearer_auth(&endpoint.key),
    };
    let response = request
        .header("Accept", "application/json")
        .header("User-Agent", concat!("pi-star/", env!("CARGO_PKG_VERSION")))
        .send()
        .await
        .map_err(|error| FetchFailure::Failed(format!("cannot reach {url}: {error}")))?;
    let status = response.status();
    let body = response
        .bytes()
        .await
        .map_err(|error| FetchFailure::Failed(format!("cannot read {url}: {error}")))?;
    if !status.is_success() {
        let detail = String::from_utf8_lossy(&body[..body.len().min(200)])
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let message = format!("{url} returned HTTP {status}: {detail}");
        return Err(if matches!(status.as_u16(), 404 | 405) {
            FetchFailure::Unavailable(message)
        } else {
            FetchFailure::Failed(message)
        });
    }
    let payload: Value = serde_json::from_slice(&body).map_err(|error| {
        FetchFailure::Failed(format!("{url} did not answer with JSON: {error}"))
    })?;
    let models = models::parse_models_response(&endpoint.api, &payload);
    if models.is_empty() {
        return Err(FetchFailure::Failed(format!("{url} listed no models")));
    }
    Ok((models, endpoint))
}

fn provider_lock(state: &AppState, provider: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = state.model_refresh_locks.lock();
    locks
        .entry(provider.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

async fn store_provider_list(
    state: &Arc<AppState>,
    provider: &str,
    endpoint: ProviderEndpoint,
    fetched: Vec<FetchedModel>,
) -> anyhow::Result<bool> {
    let config = state.config.clone();
    let provider_owned = provider.to_string();
    tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let known = models::base_model_defs(&config)?;
        let mut changed = false;
        models::update_models_store(&config, |store| {
            changed =
                models::store_provider_models(store, &provider_owned, &endpoint, &fetched, &known);
            Ok(())
        })?;
        Ok(changed)
    })
    .await
    .map_err(|error| anyhow::anyhow!("storing provider models failed: {error}"))?
}

async fn apply_catalog_fallback(state: &Arc<AppState>, provider: Option<&str>) -> Value {
    let entries = match crate::routes::settings::load_model_catalog(state).await {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!(%error, "model catalog refresh failed");
            return json!({
                "completed": false,
                "changed": false,
                "reason": "runtime",
            });
        }
    };
    let config = state.config.clone();
    let provider_owned = provider.map(str::to_owned);
    let outcome = tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let mut changed = false;
        models::update_models_store(&config, |store| {
            changed = models::apply_catalog_to_store(store, &entries, provider_owned.as_deref());
            Ok(())
        })?;
        Ok(changed)
    })
    .await;
    match outcome {
        Ok(Ok(changed)) => {
            state.invalidate_models();
            json!({
                "completed": true,
                "changed": changed,
                "source": "catalog",
            })
        }
        Ok(Err(error)) => json!({
            "completed": false,
            "changed": false,
            "reason": "runtime",
            "error": error.to_string(),
        }),
        Err(error) => json!({
            "completed": false,
            "changed": false,
            "reason": "runtime",
            "error": error.to_string(),
        }),
    }
}

/// Fetch one provider's `/models`, update `models-store.json`, and record its
/// freshness. `force` bypasses TTL and failure backoff (an explicit refresh).
pub async fn refresh_provider(state: &Arc<AppState>, provider: &str, force: bool) -> Value {
    if crate::routes::misc::offline() {
        return json!({
            "completed": false,
            "changed": false,
            "reason": "offline",
        });
    }
    let lock = provider_lock(state, provider);
    let _guard = lock.lock().await;

    if !force {
        let state_for = state.clone();
        let provider_owned = provider.to_string();
        let due = tokio::task::spawn_blocking(move || {
            let Some(endpoint) = models::provider_endpoint(&state_for.config, &provider_owned)
            else {
                return false;
            };
            is_due(&state_for, &provider_owned, &endpoint.base_url)
        })
        .await
        .unwrap_or(false);
        if !due {
            return json!({
                "completed": true,
                "changed": false,
                "skipped": "fresh",
            });
        }
    }

    let failure = match fetch_provider_models(state, provider).await {
        Ok((fetched, endpoint)) => {
            let model_count = fetched.len();
            match store_provider_list(state, provider, endpoint, fetched).await {
                Ok(changed) => {
                    record_success(state, provider);
                    state.invalidate_models();
                    return json!({
                        "completed": true,
                        "changed": changed,
                        "source": "provider",
                        "models": model_count,
                    });
                }
                Err(error) => {
                    tracing::warn!(%error, %provider, "storing the provider's models failed");
                    FetchFailure::Failed(error.to_string())
                }
            }
        }
        Err(failure) => failure,
    };

    let live_error = failure.message().to_string();
    record_failure(state, provider, &live_error);
    tracing::warn!(%provider, %live_error, "provider model list failed");
    if matches!(failure, FetchFailure::Failed(_)) {
        // A provider that has a list route but failed to answer keeps its last
        // good list; replacing it with models.dev would turn a temporary
        // network or auth error into a silently different model list.
        return json!({
            "completed": false,
            "changed": false,
            "reason": "provider",
            "providerError": live_error,
        });
    }
    let fallback = apply_catalog_fallback(state, Some(provider)).await;
    if fallback.get("completed").and_then(Value::as_bool) == Some(true) {
        let mut result = fallback;
        if let Some(object) = result.as_object_mut() {
            object.insert("providerError".into(), Value::String(live_error));
        }
        return result;
    }
    fallback
}

async fn stale_providers(state: &Arc<AppState>) -> Vec<String> {
    let state_for = state.clone();
    tokio::task::spawn_blocking(move || -> Vec<String> {
        let Ok(data) = state_for.models_all() else {
            return Vec::new();
        };
        let providers: BTreeSet<String> = data
            .model_list
            .into_iter()
            .map(|model| model.provider)
            .collect();
        let root = read_refresh_state(&state_for);
        let now = now_ms();
        providers
            .into_iter()
            .filter(|provider| {
                let Some(endpoint) = models::provider_endpoint(&state_for.config, provider) else {
                    return false;
                };
                is_due_with(&root, provider, &endpoint.base_url, now)
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// Refresh every stale provider with credentials, at most a couple at a time.
/// Only one sweep runs; another trigger while it is active is a no-op.
pub async fn refresh_stale(state: &Arc<AppState>) -> Value {
    if crate::routes::misc::offline() {
        return json!({
            "completed": false,
            "changed": false,
            "reason": "offline",
        });
    }
    if state
        .model_stale_refresh_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return json!({
            "completed": true,
            "changed": false,
            "skipped": "in-flight",
        });
    }

    struct ResetGuard<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for ResetGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _reset = ResetGuard(&state.model_stale_refresh_running);

    let providers = stale_providers(state).await;
    if providers.is_empty() {
        return json!({
            "completed": true,
            "changed": false,
            "refreshed": [],
        });
    }

    let mut results: Vec<(String, Value)> = Vec::new();
    // Small batches keep one slow gateway from holding up every other one.
    for chunk in providers.chunks(AUTO_REFRESH_CONCURRENCY) {
        let futures = chunk.iter().cloned().map(|provider| {
            let state = state.clone();
            async move {
                let value = refresh_provider(&state, &provider, false).await;
                (provider, value)
            }
        });
        let batch: Vec<(String, Value)> = futures_util::future::join_all(futures).await;
        results.extend(batch);
    }

    let mut changed = false;
    let mut refreshed = Vec::new();
    let mut failed = Vec::new();
    for (provider, result) in results {
        if result.get("changed").and_then(Value::as_bool) == Some(true) {
            changed = true;
        }
        if result.get("completed").and_then(Value::as_bool) == Some(true) {
            refreshed.push(provider);
        } else {
            failed.push(json!({
                "provider": provider,
                "reason": result.get("reason").cloned().unwrap_or(Value::Null),
            }));
        }
    }
    json!({
        "completed": true,
        "changed": changed,
        "refreshed": refreshed,
        "failed": failed,
    })
}

/// The `POST /api/models/refresh` entry point.
///
/// - explicit provider without `stale`: force-fetch that provider;
/// - `stale: true` with a provider: fetch only if due;
/// - `stale: true` without a provider: sweep every stale available provider;
/// - no provider, not stale: refresh the models.dev catalog as before.
pub async fn refresh_request(
    state: &Arc<AppState>,
    provider: Option<String>,
    stale: bool,
) -> Value {
    if crate::routes::misc::offline() {
        return json!({
            "completed": false,
            "changed": false,
            "reason": "offline",
        });
    }
    let provider = provider
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if stale {
        if let Some(provider) = provider {
            return refresh_provider(state, &provider, false).await;
        }
        return refresh_stale(state).await;
    }
    if let Some(provider) = provider {
        return refresh_provider(state, &provider, true).await;
    }
    apply_catalog_fallback(state, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state_with(meta: Option<ProviderRefreshMeta>) -> RefreshState {
        let mut state = RefreshState::default();
        if let Some(meta) = meta {
            state.providers.insert("demo".to_string(), meta);
        }
        state
    }

    #[test]
    fn never_refreshed_is_due_and_recent_success_is_fresh() {
        let empty = state_with(None);
        assert!(is_due_with(
            &empty,
            "demo",
            "https://api.demo.test",
            1_000_000
        ));

        let fresh = state_with(Some(ProviderRefreshMeta {
            last_success_at: Some(1_000_000),
            ..Default::default()
        }));
        assert!(!is_due_with(
            &fresh,
            "demo",
            "https://api.demo.test",
            1_000_000 + CUSTOM_TTL_MS - 1
        ));
        assert!(is_due_with(
            &fresh,
            "demo",
            "https://api.demo.test",
            1_000_000 + CUSTOM_TTL_MS
        ));
    }

    #[test]
    fn loopback_providers_expire_sooner_and_backoff_blocks() {
        let meta = ProviderRefreshMeta {
            last_success_at: Some(1_000),
            backoff_until: Some(400_000),
            ..Default::default()
        };
        let state = state_with(Some(meta));
        // Loopback TTL has elapsed, but the failure backoff still blocks it.
        assert!(!is_due_with(
            &state,
            "demo",
            "http://127.0.0.1:11434",
            1_000 + LOCAL_TTL_MS
        ));
        assert!(is_due_with(
            &state,
            "demo",
            "http://127.0.0.1:11434",
            400_000
        ));
        // The same metadata on a cloud endpoint is still fresh by its longer TTL.
        assert!(!is_due_with(
            &state,
            "demo",
            "https://api.demo.test",
            400_000
        ));
    }
}

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use parking_lot::Mutex;

use anyhow::{Result, anyhow};
use pi_star_core::Config;
use pi_star_core::agent::AgentRegistry;
use pi_star_core::agent::backend::{self, BackendKind};
use pi_star_core::checkpoints::CheckpointManager;
use pi_star_core::file_access::AllowedRoots;
use pi_star_core::model_catalog::CatalogEntry;
use pi_star_core::models::{ModelsData, load_models_pair};
use pi_star_core::project_settings::ProjectSettingsStore;
use pi_star_core::session_index::SessionIndex;
use pi_star_core::terminal::TerminalManager;
use pi_star_core::ui_state::UiStateStore;
use pi_star_core::workspace_state::WorkspaceStore;

use crate::pi_rpc::PiRpcRegistry;
use crate::web_assets::WebAssets;

#[derive(Default)]
pub struct AuthThrottle {
    failures: u32,
    blocked_until: Option<Instant>,
}

impl AuthThrottle {
    /// Seconds a caller must wait, or None when it may try.
    pub fn retry_after(&self) -> Option<u64> {
        let until = self.blocked_until?;
        let now = Instant::now();
        if until <= now {
            None
        } else {
            Some((until - now).as_secs().max(1))
        }
    }

    pub fn fail(&mut self) -> u64 {
        self.failures = self.failures.saturating_add(1);
        let delay = Duration::from_secs((1u64 << self.failures.min(5)).min(60));
        self.blocked_until = Some(Instant::now() + delay);
        delay.as_secs()
    }

    pub fn succeed(&mut self) {
        self.failures = 0;
        self.blocked_until = None;
    }
}

pub(crate) struct PendingOAuth {
    pub sender: Option<tokio::sync::oneshot::Sender<String>>,
}

type FileStamp = Option<(u64, u128)>;
type ModelsFingerprint = [FileStamp; 4];

fn file_stamp(path: &Path) -> FileStamp {
    let metadata = std::fs::metadata(path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    Some((metadata.len(), modified))
}

fn models_fingerprint(config: &Config) -> ModelsFingerprint {
    [
        file_stamp(&config.settings_path()),
        file_stamp(&config.models_path()),
        file_stamp(&config.agent_dir.join("auth.json")),
        file_stamp(&config.agent_dir.join("models-store.json")),
    ]
}

pub struct AppState {
    pub config: Config,
    /// 前端静态资源来源（release 内置 / debug 磁盘 / `--ui-dir` 覆盖）。
    pub web_assets: WebAssets,
    pub roots: Arc<AllowedRoots>,
    pub agents: Arc<AgentRegistry>,
    /// Standard pi sessions run through `pi --mode rpc`; QuickPI sessions stay
    /// in `agents`. The per-session choice lives in the session file.
    pub pi_rpc: Arc<PiRpcRegistry>,
    pub terminals: Arc<TerminalManager>,
    pub ui_state: Arc<UiStateStore>,
    pub project_settings: Arc<ProjectSettingsStore>,
    pub workspaces: Arc<WorkspaceStore>,
    pub session_index: Arc<SessionIndex>,
    pub checkpoints: Arc<CheckpointManager>,
    /// Last artifact response per `sessionId:leafId`, keyed by file revision.
    pub artifacts_cache: Mutex<HashMap<String, (String, serde_json::Value)>>,
    /// Immutable checkpoint status/diff responses, keyed by store revisions.
    pub checkpoint_cache: Mutex<HashMap<String, serde_json::Value>>,
    pub models_cache: Mutex<Option<(ModelsFingerprint, ModelsData, ModelsData)>>,
    /// One async lock per provider, so concurrent refresh requests for the
    /// same provider share one fetch instead of racing on models-store.json.
    pub model_refresh_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Only one stale-refresh sweep runs at a time.
    pub model_stale_refresh_running: AtomicBool,
    pub catalog_cache: Mutex<Option<(Instant, Vec<CatalogEntry>)>>,
    pub update_cache: Mutex<Option<(Instant, serde_json::Value)>>,
    pub started: Instant,
    /// Process start on the wall clock, for the Debug panel (epoch ms).
    pub started_epoch_ms: i64,
    /// `PI_WEB_IDLE_TIMEOUT_MS` in effect; 0 means disabled.
    pub idle_timeout_ms: u64,
    /// The multiplexed live-stream transport (one WebSocket per browser).
    pub hub: Arc<crate::stream::Hub>,
    /// Preview targets and the per-target proxy listeners framing them.
    pub previews: Arc<crate::preview::PreviewRegistry>,
    /// Project-scoped process-port discovery cache and single-flight.
    pub port_discovery: Arc<crate::preview::ports::PortDiscovery>,
    /// Read-only database connections the preview workspace has opened.
    pub sqlite: Arc<crate::sqlite::SqliteRegistry>,
    /// Read-only data file handles the preview/file viewer have opened.
    pub datasets: Arc<crate::dataset::registry::DatasetRegistry>,
    pub password: Option<String>,
    pub auth_token: String,
    pub allowed_hosts: Vec<String>,
    pub auth_throttle: Mutex<AuthThrottle>,
    /// Last renderer heartbeat per desktop webview (`routes::desktop`).
    pub desktop_beats: Mutex<HashMap<String, crate::routes::desktop::Beat>>,
    pub(crate) oauth_flows: Mutex<HashMap<String, PendingOAuth>>,
    pub(crate) mcp_signins: Mutex<HashMap<String, crate::routes::mcp_oauth::McpSignInFlow>>,
    /// Ids deleted in this process (newest last, bounded): a page still on one
    /// is told `session_ended` instead of retrying a missing session.
    deleted_sessions: Mutex<VecDeque<String>>,
    server_port: AtomicU16,
}

impl AppState {
    pub async fn new_with_paths(
        agent_dir: Option<PathBuf>,
        data_dir: Option<PathBuf>,
        ui_dir: Option<PathBuf>,
        hostname: &str,
        password: Option<String>,
    ) -> Result<Arc<Self>> {
        let web_assets = WebAssets::resolve(ui_dir.as_deref()).map_err(anyhow::Error::msg)?;
        let config = Config::with_data_dir(agent_dir, data_dir, ui_dir)?;
        std::fs::create_dir_all(&config.agent_dir).ok();
        if let Err(error) = config.ensure_data_dirs() {
            tracing::warn!(%error, "could not create pi-star data directories");
        }
        let preview_captures_dir = config.preview_captures_dir();
        match tokio::task::spawn_blocking(move || {
            pi_star_core::preview_captures::cleanup_preview_captures(&preview_captures_dir)
        })
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                tracing::warn!(%error, "could not clean temporary preview captures");
            }
            Err(error) => {
                tracing::warn!(%error, "preview capture cleanup task failed");
            }
        }
        if let Err(error) = pi_star_core::ui_state::migrate_legacy_state(
            &config.ui_state_path(),
            &config.legacy_ui_state_path(),
        ) {
            tracing::warn!(%error, "could not migrate legacy session UI state; using the old path as fallback");
        }
        let roots = Arc::new(AllowedRoots::new());
        let session_index = Arc::new(SessionIndex::new(&config));
        for session in session_index.scan(&config, true) {
            roots.add(&session.cwd);
            if let Some(project_root) = &session.project_root {
                roots.add(project_root);
            }
        }
        // Before any client exists: the global proxy the settings file names,
        // which an environment variable still overrides per protocol.
        pi_star_core::settings::apply_http_proxy(&config);
        let agents = Arc::new(AgentRegistry::new(config.clone(), roots.clone()));
        let pi_rpc = Arc::new(PiRpcRegistry::new(config.clone()));
        let subagent_settings = pi_star_core::settings::subagent_settings(&config);
        agents.set_max_subagents(subagent_settings.max_concurrent as usize);
        // QuickPI's subagent runtime: one per server, attached to the registry
        // so every agent backend opens its children through the same controller.
        let subagent_controller = pi_star_core::subagent_runtime::SubagentController::new(
            agents.clone(),
            config.clone(),
            subagent_settings.max_concurrent as usize,
        );
        agents.set_subagent_controller(subagent_controller);
        let ui_state = Arc::new(UiStateStore::with_legacy_fallback(
            config.ui_state_path(),
            Some(config.legacy_ui_state_path()),
        ));
        let project_settings = Arc::new(ProjectSettingsStore::new(&config));
        let ui_state_source = if config.ui_state_path().exists() {
            config.ui_state_path()
        } else {
            config.legacy_ui_state_path()
        };
        if let Err(error) = project_settings.import_legacy_project_names(&ui_state_source) {
            tracing::warn!(%error, "could not migrate legacy project names into project settings");
        }
        let workspaces = Arc::new(WorkspaceStore::new(&config));
        let terminals = Arc::new(TerminalManager::new());
        let password = password
            .or_else(|| std::env::var("PI_WEB_PASSWORD").ok())
            .filter(|value| !value.is_empty());
        let mut allowed_hosts = vec![
            "127.0.0.1".to_string(),
            "localhost".to_string(),
            "::1".to_string(),
            "[::1]".to_string(),
        ];
        if let Ok(extra) = std::env::var("PI_WEB_ALLOWED_HOSTS") {
            allowed_hosts.extend(
                extra
                    .split(',')
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned),
            );
        }
        let hub = crate::stream::Hub::new(crate::stream::HubConfig::default());
        hub.start_maintenance();
        let auth_token = uuid::Uuid::new_v4().to_string();
        let previews = Arc::new(crate::preview::PreviewRegistry::new(
            hostname,
            password.clone(),
            auth_token.clone(),
        ));
        let idle_timeout_ms = std::env::var("PI_WEB_IDLE_TIMEOUT_MS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(600_000);
        let state = Arc::new(Self {
            config,
            web_assets,
            roots,
            agents,
            pi_rpc,
            terminals,
            ui_state,
            project_settings,
            workspaces,
            session_index,
            checkpoints: Arc::new(CheckpointManager::new()),
            artifacts_cache: Mutex::new(HashMap::new()),
            checkpoint_cache: Mutex::new(HashMap::new()),
            models_cache: Mutex::new(None),
            model_refresh_locks: Mutex::new(HashMap::new()),
            model_stale_refresh_running: AtomicBool::new(false),
            catalog_cache: Mutex::new(None),
            update_cache: Mutex::new(None),
            started: Instant::now(),
            started_epoch_ms: crate::debug_streams::now_ms(),
            idle_timeout_ms,
            hub,
            previews,
            port_discovery: Arc::new(crate::preview::ports::PortDiscovery::new()),
            sqlite: Arc::new(crate::sqlite::SqliteRegistry::new()),
            datasets: Arc::new(crate::dataset::registry::DatasetRegistry::new()),
            password,
            auth_token,
            allowed_hosts,
            auth_throttle: Mutex::new(AuthThrottle::default()),
            desktop_beats: Mutex::new(HashMap::new()),
            oauth_flows: Mutex::new(HashMap::new()),
            mcp_signins: Mutex::new(HashMap::new()),
            deleted_sessions: Mutex::new(VecDeque::new()),
            server_port: AtomicU16::new(
                std::env::var("PORT")
                    .ok()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(crate::DEFAULT_PORT),
            ),
        });
        let callback = checkpoint_callback(&state);
        state.agents.set_completion_callback(callback.clone());
        state.pi_rpc.set_completion_callback(callback);
        Ok(state)
    }

    /// The backend persisted for `id`; missing sessions and missing entries
    /// both mean the standard Node.js pi backend.
    pub fn backend_for(&self, id: &str) -> BackendKind {
        self.session_path(id)
            .map(|path| backend::session_backend(&path))
            .unwrap_or_default()
    }

    pub fn session_path(&self, id: &str) -> Option<PathBuf> {
        pi_star_core::session::resolve_session_path(&self.config, id)
    }

    /// Remember a deleted session id for the life of this server process.
    /// Bounded to the newest 1000, as pi-web's in-process record is.
    pub fn remember_session_deleted(&self, id: &str) {
        let mut ids = self.deleted_sessions.lock();
        if ids.iter().any(|existing| existing == id) {
            return;
        }
        ids.push_back(id.to_string());
        while ids.len() > 1000 {
            ids.pop_front();
        }
    }

    /// Whether this process deleted `id`. A missing file alone is not proof:
    /// a restored backup or a new session before its file exists is not deleted.
    pub fn was_session_deleted(&self, id: &str) -> bool {
        self.deleted_sessions
            .lock()
            .iter()
            .any(|existing| existing == id)
    }

    /// The registry a live wrapper belongs to, if one exists. Subagent
    /// sessions have no persisted choice of their own, so the live runtime is
    /// what says which backend owns them.
    pub fn active_backend(&self, id: &str) -> Option<BackendKind> {
        if self.pi_rpc.get(id).is_some() {
            Some(BackendKind::Rpc)
        } else if self.agents.get(id).is_some() {
            Some(BackendKind::Quick)
        } else {
            None
        }
    }

    /// The backend that owns this session now: a live wrapper first, then the
    /// persisted choice, then the standard pi default.
    pub fn route_backend(&self, id: &str) -> BackendKind {
        self.active_backend(id)
            .unwrap_or_else(|| self.backend_for(id))
    }

    /// Async form of [`Self::route_backend`] for HTTP handlers: resolving the
    /// persisted backend reads the session file, so it belongs on the blocking
    /// pool rather than an async worker thread.
    pub async fn route_backend_async(self: &Arc<Self>, id: &str) -> BackendKind {
        let state = self.clone();
        let id = id.to_string();
        match crate::routes::blocking(move || state.route_backend(&id)).await {
            Ok(kind) => kind,
            Err(_) => BackendKind::default(),
        }
    }

    pub async fn running_snapshot_async(self: &Arc<Self>) -> serde_json::Value {
        let config = self.config.clone();
        let locks =
            match crate::routes::blocking(move || pi_star_core::session::subagent_locks(&config))
                .await
            {
                Ok(locks) => locks,
                Err(_) => Vec::new(),
            };
        self.running_snapshot_with_locks(&locks)
    }

    /// The cross-session state the sidebar needs: what is running or waiting
    /// for input, which subagent families still have live children, and the
    /// list/UI revisions. Shared by `GET /api/agent/running` and the
    /// `sessions:status` stream channel so its push snapshot has one shape.
    fn running_snapshot_with_locks(
        &self,
        locks: &[pi_star_core::session::SubagentLock],
    ) -> serde_json::Value {
        use serde_json::json;
        let mut running = self.agents.running_ids();
        let mut awaiting = self.agents.awaiting_input_ids();
        running.extend(self.pi_rpc.running_ids());
        awaiting.extend(self.pi_rpc.awaiting_input_ids());
        let mut subagents_active: Vec<String> = Vec::new();
        let mut running_set: std::collections::HashSet<String> = running.iter().cloned().collect();
        if let Some(controller) = self.agents.subagent_controller() {
            for id in controller.live_ids() {
                if running_set.insert(id.clone()) {
                    running.push(id.clone());
                }
                if let Some(info) = controller.live_run(&id)
                    && !info.parent_session_id.is_empty()
                    && !subagents_active.contains(&info.parent_session_id)
                {
                    subagents_active.push(info.parent_session_id);
                }
            }
        }
        // Standard PI children run in their own pi processes, outside both
        // registries; their lock markers are the server's only live signal.
        for lock in locks {
            if running_set.insert(lock.id.clone()) {
                running.push(lock.id.clone());
            }
            if let Some(parent) = &lock.parent_session_id
                && !subagents_active.contains(parent)
            {
                subagents_active.push(parent.clone());
            }
        }
        running.sort();
        awaiting.sort();
        subagents_active.sort();
        json!({
            "sessionListVersion": self.session_index.version(),
            "runningSessionIds": running,
            "awaitingInputSessionIds": awaiting,
            "completionNotificationSuppressedSessionIds": [],
            "subagentsActiveSessionIds": subagents_active,
            "sessionUiStateRevision": self.ui_state.revision(),
        })
    }

    /// Whether either registry has work under way for this session.
    pub fn session_running(&self, id: &str) -> bool {
        self.agents
            .get(id)
            .is_some_and(|runtime| runtime.is_running())
            || self
                .pi_rpc
                .get(id)
                .is_some_and(|session| session.is_running())
    }

    /// Persist a new backend for a session that is not running, dropping any
    /// idle wrapper so the next command starts in the selected registry.
    pub fn set_backend(&self, id: &str, kind: BackendKind) -> Result<BackendKind> {
        if self.session_running(id) {
            return Err(anyhow!(
                "Cannot change the agent backend while the session is running"
            ));
        }
        let path = self
            .session_path(id)
            .ok_or_else(|| anyhow!("Session not found"))?;
        backend::set_session_backend(&path, kind)?;
        self.agents.remove(id);
        self.pi_rpc.remove(id);
        Ok(kind)
    }

    pub fn set_server_port(&self, port: u16) {
        self.server_port.store(port, Ordering::Relaxed);
    }

    pub fn server_port(&self) -> u16 {
        self.server_port.load(Ordering::Relaxed)
    }

    pub fn models(&self) -> anyhow::Result<ModelsData> {
        self.models_for(false)
    }

    /// Every available model, ignoring `enabledModels` (the selector's "all" scope).
    pub fn models_all(&self) -> anyhow::Result<ModelsData> {
        self.models_for(true)
    }

    fn models_for(&self, scope_all: bool) -> anyhow::Result<ModelsData> {
        // Cache until a model-bearing file changes: settings.json, models.json,
        // auth.json or models-store.json. Writes also invalidate explicitly, so
        // repeated /api/models calls stay fast without waiting for a short TTL.
        let fingerprint = models_fingerprint(&self.config);
        {
            let cache = self.models_cache.lock();
            if let Some((cached, scoped, all)) = cache.as_ref() {
                if *cached == fingerprint {
                    return Ok(if scope_all {
                        all.clone()
                    } else {
                        scoped.clone()
                    });
                }
            }
        }
        let (scoped, all) = load_models_pair(&self.config)?;
        *self.models_cache.lock() = Some((fingerprint, scoped.clone(), all.clone()));
        Ok(if scope_all { all } else { scoped })
    }

    pub fn invalidate_models(&self) {
        *self.models_cache.lock() = None;
    }

    pub fn shutdown(&self) {
        self.previews.shutdown();
        self.hub.shutdown();
        self.agents.shutdown();
        self.pi_rpc.shutdown();
        self.terminals.kill_all();
        // A task started by the agent (a dev server, a watcher) is a child of
        // this process; quitting must not leave it running.
        pi_star_core::tasks::runner().stop_all();
    }
}

/// A settled run commits the turn's worktree changes. The callback is only a
/// trigger; the session file supplies the final assistant entry, so a delayed
/// callback cannot attach the commit to a newer answer.
fn checkpoint_callback(state: &Arc<AppState>) -> Arc<dyn Fn(&str, Option<&str>) + Send + Sync> {
    let weak = Arc::downgrade(state);
    Arc::new(move |id, _| {
        let Some(state) = weak.upgrade() else {
            return;
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let id = id.to_string();
        handle.spawn(async move {
            let prepared_state = state.clone();
            let prepared_id = id.clone();
            let prepared = tokio::task::spawn_blocking(move || {
                let path = prepared_state.session_path(&prepared_id)?;
                let session = pi_star_core::session::read_session(&path).ok()?;
                let cwd = session.header.cwd.clone();
                let leaf = pi_star_core::session::last_assistant_entry_id(&session)
                    .or_else(|| session.leaf_id());
                Some((path, cwd, leaf))
            })
            .await
            .ok()
            .flatten();
            let Some((path, cwd, leaf)) = prepared else {
                return;
            };
            let manager = state.checkpoints.clone();
            let commit_id = id.clone();
            let result = tokio::task::spawn_blocking(move || {
                manager.commit_turn(&path, std::path::Path::new(&cwd), &commit_id, leaf)
            })
            .await;
            match result {
                Ok(Ok(Some(record))) => emit_turn_checkpoint(&state, &id, &record),
                Ok(Ok(None)) => {}
                Ok(Err(error)) => {
                    tracing::warn!(session = %id, %error, "could not commit a session checkpoint");
                }
                Err(error) => {
                    tracing::warn!(session = %id, %error, "checkpoint task failed");
                }
            }
        });
    })
}

/// Tell the session's agent stream that a turn's checkpoint is durable. The
/// payload is also part of the session read (`turnCheckpoints`), so a client
/// that missed this event still gets it on the next reload.
fn emit_turn_checkpoint(
    state: &AppState,
    id: &str,
    record: &pi_star_core::checkpoints::CheckpointRecord,
) {
    let Ok(mut event) = serde_json::to_value(record) else {
        return;
    };
    if let Some(object) = event.as_object_mut() {
        object.insert(
            "type".into(),
            serde_json::Value::String("turn_checkpoint".into()),
        );
        object.insert(
            "sessionId".into(),
            serde_json::Value::String(id.to_string()),
        );
    }
    if let Some(session) = state.pi_rpc.get(id) {
        session.emit_event(event.clone());
    }
    if let Some(runtime) = state.agents.get(id) {
        runtime.emit_event(event);
    }
}

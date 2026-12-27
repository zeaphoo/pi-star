//! Pi CLI RPC backend: one long-lived `pi --mode rpc` child per active session.
//! The Rust server keeps the web/control plane; pi owns the Agent and extension
//! host. The boundary is pi's official JSONL RPC protocol.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, oneshot};

use pi_star_core::Config;
use pi_star_core::session::{
    append_lines, create_session_file, is_tool_selection_type, new_entry, read_session,
    repair_interrupted_tool_calls, resolve_session_path,
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_RPC_LINE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Default)]
pub struct PiSpawnOptions {
    pub provider: Option<String>,
    pub model_id: Option<String>,
    pub thinking_level: Option<String>,
    pub tool_names: Option<Vec<String>>,
    pub name: Option<String>,
}

struct PiIdentity {
    id: String,
    path: PathBuf,
}

struct PiState {
    running: bool,
    compacting: bool,
    state: Value,
    pending_ui: HashSet<String>,
}

/// A prompt submitted while pi is compacting. pi refuses prompts then
/// ("Cannot submit a prompt while compaction is in progress"), so the wrapper
/// holds the submission and flushes it FIFO when `compaction_end` arrives.
#[derive(Clone)]
struct ParkedPrompt {
    command: Value,
    text: String,
    streaming_behavior: Option<String>,
    images: Vec<Value>,
}

struct Pending {
    sender: oneshot::Sender<Result<Value, String>>,
    command: String,
}

struct PiControlState {
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>,
    writer: tokio::sync::Mutex<Option<tokio::net::tcp::OwnedWriteHalf>>,
    next_id: AtomicU64,
}

pub struct PiControl {
    state: Arc<PiControlState>,
    token: String,
}

impl PiControl {
    async fn start(token: String) -> Result<(Arc<Self>, std::net::SocketAddr)> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let control = Arc::new(Self {
            state: Arc::new(PiControlState {
                pending: Mutex::new(HashMap::new()),
                writer: tokio::sync::Mutex::new(None),
                next_id: AtomicU64::new(1),
            }),
            token,
        });
        let accepted = control.clone();
        tokio::spawn(async move {
            let _ = accepted.accept_loop(listener).await;
        });
        Ok((control, addr))
    }

    async fn accept_loop(self: Arc<Self>, listener: TcpListener) -> Result<()> {
        loop {
            let (stream, _) = listener.accept().await?;
            let (read, write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            let Some(hello) = lines.next_line().await? else {
                continue;
            };
            let hello: Value = serde_json::from_str(&hello).unwrap_or(Value::Null);
            if hello.get("token").and_then(Value::as_str) != Some(self.token.as_str()) {
                continue;
            }
            *self.state.writer.lock().await = Some(write);
            while let Some(line) = lines.next_line().await? {
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if value.get("type").and_then(Value::as_str) != Some("response") {
                    continue;
                }
                let Some(id) = value.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let Some(sender) = self.state.pending.lock().remove(id) else {
                    continue;
                };
                if value.get("success").and_then(Value::as_bool) == Some(true) {
                    let _ = sender.send(Ok(value.get("data").cloned().unwrap_or(Value::Null)));
                } else {
                    let _ = sender.send(Err(value
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("pi-star agent extension command failed")
                        .to_string()));
                }
            }
            *self.state.writer.lock().await = None;
        }
    }

    fn next_id(&self) -> String {
        format!(
            "control-{}",
            self.state.next_id.fetch_add(1, Ordering::Relaxed)
        )
    }

    fn register(&self, id: &str) -> oneshot::Receiver<Result<Value, String>> {
        let (sender, receiver) = oneshot::channel();
        self.state.pending.lock().insert(id.to_string(), sender);
        receiver
    }

    fn cancel(&self, id: &str) {
        self.state.pending.lock().remove(id);
    }
}

/// Whether an extension UI request parks the run until a person answers it.
///
/// `notify`, `setStatus`, `setWidget` and `setTitle` are fire-and-forget: pi
/// never waits for a response and never sends a close for them. Counting
/// them as pending left every session that used one marked awaiting forever.
fn is_blocking_extension_ui_request(event: &Value) -> bool {
    match event.get("method").and_then(Value::as_str) {
        Some("select" | "confirm" | "input" | "editor") => true,
        Some("custom") => event.get("closed").and_then(Value::as_bool) != Some(true),
        _ => false,
    }
}

fn is_compaction_in_progress_error(error: &str) -> bool {
    error
        .to_ascii_lowercase()
        .contains("compaction is in progress")
}

/// Commands that only read or answer the page: they append nothing to the
/// session file and branch from nothing, so they never need the stale-wrapper
/// check. Anything else is treated as a write and checked first.
fn is_read_only_command(kind: &str) -> bool {
    matches!(
        kind,
        "get_commands"
            | "get_state"
            | "get_session_stats"
            | "get_last_assistant_text"
            | "get_tools"
            | "get_entries"
            | "get_tree"
            | "get_messages"
            | "get_available_models"
            | "get_available_thinking_levels"
            | "get_fork_messages"
            | "extension_ui_response"
            | "extension_ui_input"
            | "abort"
            | "abort_bash"
    )
}

fn prompt_message_text(command: &Value) -> String {
    match command.get("message") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|block| {
                (block.get("type").and_then(Value::as_str) == Some("text"))
                    .then(|| block.get("text").and_then(Value::as_str))
                    .flatten()
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn prompt_recall_images(command: &Value) -> Vec<Value> {
    let mut images = Vec::new();
    if let Some(items) = command.get("images").and_then(Value::as_array) {
        for item in items {
            if let (Some(data), Some(mime)) = (
                item.get("data").and_then(Value::as_str),
                item.get("mimeType").and_then(Value::as_str),
            ) {
                images.push(json!({"data": data, "mimeType": mime}));
            }
        }
    }
    if let Some(blocks) = command.get("message").and_then(Value::as_array) {
        for block in blocks {
            if block.get("type").and_then(Value::as_str) != Some("image") {
                continue;
            }
            let source = block.get("source").cloned().unwrap_or(Value::Null);
            if let (Some(data), Some(mime)) = (
                source.get("data").and_then(Value::as_str),
                source.get("media_type").and_then(Value::as_str),
            ) {
                images.push(json!({"data": data, "mimeType": mime}));
            }
        }
    }
    images
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn parked_queue_messages(parked: &[ParkedPrompt]) -> (Vec<String>, Vec<String>) {
    let mut steering = Vec::new();
    let mut follow_up = Vec::new();
    for entry in parked {
        if entry.streaming_behavior.as_deref() == Some("followUp") {
            follow_up.push(entry.text.clone());
        } else {
            steering.push(entry.text.clone());
        }
    }
    (steering, follow_up)
}

fn merged_queue(base: Option<&Value>, parked: &[ParkedPrompt]) -> Value {
    let mut steering = string_array(base.and_then(|value| value.get("steering")));
    let mut follow_up = string_array(base.and_then(|value| value.get("followUp")));
    let (parked_steering, parked_follow_up) = parked_queue_messages(parked);
    steering.extend(parked_steering);
    follow_up.extend(parked_follow_up);
    json!({"steering": steering, "followUp": follow_up})
}

impl ParkedPrompt {
    fn new(command: &Value) -> Self {
        Self {
            command: command.clone(),
            text: prompt_message_text(command),
            streaming_behavior: command
                .get("streamingBehavior")
                .and_then(Value::as_str)
                .map(str::to_owned),
            images: prompt_recall_images(command),
        }
    }
}

/// A prompt pi accepted into its native steer/follow-up queue. pi's RPC
/// `clear_queue` returns only their texts, so keep their images here until the
/// text leaves the queue (reconciled from `queue_update`) or is recalled.
#[derive(Clone)]
struct QueuedPrompt {
    text: String,
    follow_up: bool,
    images: Vec<Value>,
}

pub struct PiRpcSession {
    identity: Mutex<PiIdentity>,
    pub cwd: PathBuf,
    child: Mutex<Option<Child>>,
    stdin: tokio::sync::Mutex<Option<tokio::process::ChildStdin>>,
    pending: Mutex<HashMap<String, Pending>>,
    next_id: AtomicU64,
    aborted: AtomicBool,
    last_run_failed: AtomicBool,
    events: broadcast::Sender<Value>,
    state: Mutex<PiState>,
    /// Serializes host reads of `contextUsage` so a slow reply can never
    /// overwrite a newer one.
    context_usage_refresh: tokio::sync::Mutex<()>,
    last_activity: Mutex<Instant>,
    control: Arc<PiControl>,
    extension_available: bool,
    parked_prompts: Mutex<Vec<ParkedPrompt>>,
    queued_prompts: Mutex<Vec<QueuedPrompt>>,
    flush_parked_lock: tokio::sync::Mutex<()>,
    /// Whether a tool selection keeps the session's own tools (code mode, the
    /// built-in subagent). A subagent's profile decides its tools, so its child
    /// session does not.
    carries_session_tools: AtomicBool,
    completion: Mutex<Option<Arc<dyn Fn(&str, Option<&str>) + Send + Sync>>>,
    rekey: Mutex<Option<Arc<dyn Fn(&str, &str, &Path) + Send + Sync>>>,
    started_at: Instant,
    config: Config,
}

impl PiRpcSession {
    fn new(
        id: String,
        path: PathBuf,
        cwd: PathBuf,
        child: Child,
        stdin: tokio::process::ChildStdin,
        stdout: tokio::process::ChildStdout,
        stderr: tokio::process::ChildStderr,
        control: Arc<PiControl>,
        extension_available: bool,
        config: Config,
    ) -> Arc<Self> {
        let (events, _) = broadcast::channel(2048);
        let session = Arc::new(Self {
            identity: Mutex::new(PiIdentity { id, path }),
            cwd,
            child: Mutex::new(Some(child)),
            stdin: tokio::sync::Mutex::new(Some(stdin)),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            aborted: AtomicBool::new(false),
            last_run_failed: AtomicBool::new(false),
            events,
            state: Mutex::new(PiState {
                running: false,
                compacting: false,
                state: json!({}),
                pending_ui: HashSet::new(),
            }),
            context_usage_refresh: tokio::sync::Mutex::new(()),
            last_activity: Mutex::new(Instant::now()),
            control,
            extension_available,
            parked_prompts: Mutex::new(Vec::new()),
            queued_prompts: Mutex::new(Vec::new()),
            flush_parked_lock: tokio::sync::Mutex::new(()),
            carries_session_tools: AtomicBool::new(true),
            completion: Mutex::new(None),
            rekey: Mutex::new(None),
            started_at: Instant::now(),
            config,
        });
        let reader_session = session.clone();
        tokio::spawn(async move { reader_session.read_loop(stdout).await });
        let stderr_session = session.clone();
        tokio::spawn(async move { stderr_session.stderr_loop(stderr).await });
        session
    }

    async fn stderr_loop(&self, stderr: tokio::process::ChildStderr) {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() {
                tracing::debug!(session = %self.id(), "pi rpc stderr: {line}");
            }
        }
    }

    async fn read_loop(self: &Arc<Self>, stdout: tokio::process::ChildStdout) {
        let mut lines = BufReader::new(stdout).lines();
        let mut bytes = 0usize;
        while let Ok(Some(line)) = lines.next_line().await {
            bytes = bytes.saturating_add(line.len() + 1);
            if bytes > MAX_RPC_LINE_BYTES {
                tracing::warn!(session = %self.id(), "pi rpc line limit exceeded");
                bytes = 0;
                continue;
            }
            let Ok(record) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            *self.last_activity.lock() = Instant::now();
            match record.get("type").and_then(Value::as_str) {
                Some("response") => self.handle_response(record),
                Some("extension_ui_request") => {
                    if is_blocking_extension_ui_request(&record)
                        && let Some(id) = record.get("id").and_then(Value::as_str)
                    {
                        self.state.lock().pending_ui.insert(id.to_string());
                    }
                    let _ = self.events.send(record);
                }
                Some("extension_ui_closed") => {
                    if let Some(id) = record.get("id").and_then(Value::as_str) {
                        self.state.lock().pending_ui.remove(id);
                    }
                    let _ = self.events.send(record);
                }
                _ => self.handle_event(record),
            }
        }
        self.fail_all("pi rpc process exited");
        {
            let mut state = self.state.lock();
            state.running = false;
            state.pending_ui.clear();
        }
        let _ = self.events.send(json!({"type":"session_shutdown"}));
    }

    fn handle_response(&self, record: Value) {
        let id = record.get("id").and_then(Value::as_str).map(str::to_owned);
        let Some(id) = id else { return };
        let Some(pending) = self.pending.lock().remove(&id) else {
            return;
        };
        if record.get("success").and_then(Value::as_bool) == Some(true) {
            let data = record.get("data").cloned().unwrap_or(Value::Null);
            if pending.command == "get_state" {
                self.set_state(data.clone());
            }
            // A `prompt` answered as `handled` was a command, not an agent
            // run: its handler is done, so any dialog it opened is gone even
            // when pi resolved it internally on a timeout and sent no close.
            if pending.command == "prompt"
                && data.get("disposition").and_then(Value::as_str) == Some("handled")
            {
                self.state.lock().pending_ui.clear();
            }
            let _ = pending.sender.send(Ok(data));
        } else {
            let error = record
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("pi RPC command failed")
                .to_string();
            let _ = pending.sender.send(Err(error));
        }
    }

    fn handle_event(self: &Arc<Self>, mut event: Value) {
        let mut flush_after_event = false;
        match event.get("type").and_then(Value::as_str) {
            Some("agent_start") | Some("turn_start") => {
                if event.get("type").and_then(Value::as_str) == Some("agent_start") {
                    self.last_run_failed.store(false, Ordering::SeqCst);
                }
                let mut state = self.state.lock();
                state.running = true;
                if let Some(object) = state.state.as_object_mut() {
                    object.insert("isStreaming".into(), Value::Bool(true));
                    object.insert("isPromptRunning".into(), Value::Bool(true));
                }
            }
            Some("compaction_start") | Some("auto_compaction_start") => {
                let mut state = self.state.lock();
                state.compacting = true;
                if let Some(object) = state.state.as_object_mut() {
                    object.insert("isCompacting".into(), Value::Bool(true));
                }
            }
            Some("compaction_end") | Some("auto_compaction_end") => {
                {
                    let mut state = self.state.lock();
                    state.compacting = false;
                    if let Some(object) = state.state.as_object_mut() {
                        object.insert("isCompacting".into(), Value::Bool(false));
                    }
                }
                flush_after_event = true;
            }
            Some("agent_settled") => {
                let aborted = event
                    .get("aborted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    || self.aborted.swap(false, Ordering::SeqCst);
                let failed = !aborted && self.last_run_failed.load(Ordering::SeqCst);
                if let Some(object) = event.as_object_mut() {
                    object.insert("aborted".into(), Value::Bool(aborted));
                    if failed {
                        object.insert("failed".into(), Value::Bool(true));
                    }
                }
                {
                    let mut state = self.state.lock();
                    state.running = false;
                    // A settled run cannot still be compacting; an auto-compaction
                    // that ended without its own event must not keep the session
                    // reported as running forever.
                    state.compacting = false;
                    // A settled run cannot still be parked on a dialog. This
                    // also drops a blocking request pi resolved on its own
                    // timeout without emitting `extension_ui_closed`.
                    state.pending_ui.clear();
                    if let Some(object) = state.state.as_object_mut() {
                        object.insert("isStreaming".into(), Value::Bool(false));
                        object.insert("isPromptRunning".into(), Value::Bool(false));
                        object.insert("isCompacting".into(), Value::Bool(false));
                    }
                }
                if !self.parked_prompts.lock().is_empty() {
                    // Prompts parked behind a compaction that did not announce
                    // its own end still get delivered once the run settles.
                    flush_after_event = true;
                }
                {
                    let callback = self.completion.lock().clone();
                    if let Some(callback) = callback {
                        let name = self
                            .state
                            .lock()
                            .state
                            .get("sessionName")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        // Aborted runs still changed files; the checkpoint
                        // manager must commit them too.
                        callback(&self.id(), name.as_deref());
                    }
                }
                let mut done = json!({
                    "type": "prompt_done",
                    "aborted": aborted,
                });
                if failed {
                    done["failed"] = Value::Bool(true);
                }
                let _ = self.events.send(done);
            }
            Some("message_end") => {
                if event.pointer("/message/role").and_then(Value::as_str) == Some("assistant") {
                    let failed = event
                        .pointer("/message/stopReason")
                        .and_then(Value::as_str)
                        == Some("error");
                    self.last_run_failed.store(failed, Ordering::SeqCst);
                }
            }
            Some("queue_update") => {
                let native_steering = string_array(event.get("steering"));
                let native_follow_up = string_array(event.get("followUp"));
                self.reconcile_queued_prompts(&native_steering, &native_follow_up);
                let base = json!({
                    "steering": event.get("steering").cloned().unwrap_or_else(|| json!([])),
                    "followUp": event.get("followUp").cloned().unwrap_or_else(|| json!([])),
                });
                let parked = self.parked_prompts.lock().clone();
                {
                    let mut state = self.state.lock();
                    if let Some(object) = state.state.as_object_mut() {
                        object.insert("queuedMessages".into(), base.clone());
                    }
                }
                let queued = merged_queue(Some(&base), &parked);
                if let Some(object) = event.as_object_mut() {
                    object.insert("steering".into(), queued["steering"].clone());
                    object.insert("followUp".into(), queued["followUp"].clone());
                }
            }
            Some("session_info_changed") => {
                let mut state = self.state.lock();
                if let Some(object) = state.state.as_object_mut() {
                    match event.get("name").and_then(Value::as_str) {
                        Some(name) => {
                            object.insert("sessionName".into(), Value::String(name.to_string()));
                        }
                        None => {
                            object.remove("sessionName");
                        }
                    }
                }
            }
            _ => {}
        }
        let _ = self.events.send(event);
        if flush_after_event {
            let session = self.clone();
            tokio::spawn(async move { session.flush_parked_prompts().await });
        }
    }

    fn fail_all(&self, message: &str) {
        let pending = std::mem::take(&mut *self.pending.lock());
        for (_, pending) in pending {
            let _ = pending.sender.send(Err(message.to_string()));
        }
    }

    fn set_state(&self, data: Value) {
        let identity_change = {
            let session_id = data.get("sessionId").and_then(Value::as_str);
            let session_file = data.get("sessionFile").and_then(Value::as_str);
            if let (Some(session_id), Some(session_file)) = (session_id, session_file) {
                let mut identity = self.identity.lock();
                if identity.id != session_id || identity.path != PathBuf::from(session_file) {
                    let old = identity.id.clone();
                    identity.id = session_id.to_string();
                    identity.path = PathBuf::from(session_file);
                    Some((old, session_id.to_string(), PathBuf::from(session_file)))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((old, new, path)) = identity_change {
            let callback = self.rekey.lock().clone();
            if let Some(callback) = callback {
                callback(&old, &new, &path);
            }
        }
        let mut state = self.state.lock();
        let previous_queue = state.state.get("queuedMessages").cloned();
        let mut mapped = data.clone();
        let streaming = data
            .get("isStreaming")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let compacting = data
            .get("isCompacting")
            .and_then(Value::as_bool)
            .unwrap_or(state.compacting);
        state.running = streaming;
        state.compacting = compacting;
        if let Some(object) = mapped.as_object_mut() {
            object.insert("running".into(), Value::Bool(true));
            object.insert("isPromptRunning".into(), Value::Bool(streaming));
            object.insert("isBashRunning".into(), Value::Bool(false));
            object.insert("isCompacting".into(), Value::Bool(compacting));
            object
                .entry("extensionStatuses")
                .or_insert_with(|| json!([]));
            object
                .entry("extensionWidgets")
                .or_insert_with(|| json!([]));
            if !object.contains_key("queuedMessages") {
                object.insert(
                    "queuedMessages".into(),
                    previous_queue.unwrap_or_else(|| json!({"steering":[],"followUp":[]})),
                );
            }
            object
                .entry("contextUsage")
                .or_insert_with(|| json!({"percent":null,"contextWindow":0,"tokens":null}));
        }
        state.state = mapped;
    }

    pub fn id(&self) -> String {
        self.identity.lock().id.clone()
    }

    pub fn path(&self) -> PathBuf {
        self.identity.lock().path.clone()
    }

    /// A subagent's session keeps its profile's tool grant: a selection applied
    /// to it does not add the session-wide tools back.
    fn set_carries_session_tools(&self, value: bool) {
        self.carries_session_tools.store(value, Ordering::Relaxed);
    }

    /// The host `set_tools` request for a selection. `carry` is only sent when it
    /// is off, so the extension's default (carry) stays the common case.
    fn set_tools_request(&self, names: &[String]) -> Value {
        if self.carries_session_tools.load(Ordering::Relaxed) {
            json!({"toolNames": names})
        } else {
            json!({"toolNames": names, "carry": false})
        }
    }

    /// pi's RPC `get_state` omits the context usage pi-web reads from the
    /// in-process SDK; the host extension exposes the same reading.
    async fn host_context_usage(&self) -> Option<Value> {
        self.host_command("get_context_usage", json!({}))
            .await
            .ok()
            .and_then(|data| data.get("contextUsage").cloned())
    }

    /// Re-read the live context usage (tokens and window) and cache it in the
    /// session state, so status reads and the toolbar can show it while idle.
    pub async fn refresh_context_usage(&self) {
        if !self.extension_available {
            return;
        }
        // A status read must never wait behind a slow host command: it returns
        // the cached value instead, and the next read refreshes it.
        let Ok(_guard) = self.context_usage_refresh.try_lock() else {
            return;
        };
        let Some(usage) = self.host_context_usage().await else {
            return;
        };
        if let Some(object) = self.state.lock().state.as_object_mut() {
            object.insert("contextUsage".into(), usage);
        }
    }

    /// Read `get_state` from pi and fill in the fields its RPC response does
    /// not carry (notably `systemPrompt`, which pi-web's wrapper computes).
    async fn refresh_state(&self) {
        let Ok(mut state) = self
            .request(json!({"type": "get_state"}), REQUEST_TIMEOUT)
            .await
        else {
            return;
        };
        let host_prompt = self
            .host_command("get_system_prompt", json!({}))
            .await
            .ok()
            .and_then(|data| {
                data.get("systemPrompt")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .filter(|prompt| !prompt.is_empty());
        let prompt = match host_prompt {
            Some(prompt) => prompt,
            None => {
                // Without the host extension pi's RPC state has no prompt at
                // all; render the same sections QuickPI uses instead of showing
                // an empty System panel. Reading the session and context files
                // is blocking, so it runs on the blocking pool.
                let config = self.config.clone();
                let cwd = self.cwd.clone();
                match crate::routes::blocking(move || {
                    let tools = persisted_tool_selection(&cwd)
                        .unwrap_or_else(|| pi_star_core::prompt::default_tool_names(&config, &cwd));
                    // No model identity is known here: this fallback renders the
                    // sections only, for a session whose extension never answered.
                    pi_star_core::prompt::build_system_prompt(&config, &cwd, &tools, None)
                })
                .await
                {
                    Ok(prompt) => prompt,
                    Err(_) => String::new(),
                }
            }
        };
        let context_usage = self.host_context_usage().await;
        if let Some(object) = state.as_object_mut() {
            object.insert("systemPrompt".into(), Value::String(prompt));
            if let Some(usage) = context_usage {
                object.insert("contextUsage".into(), usage);
            }
        }
        self.set_state(state);
    }

    /// Re-read the fields pi applies as part of a turn selection (the model
    /// and its adjusted thinking level) without replacing the cached prompt
    /// or context usage. A command's response can omit the adjusted level
    /// (set_model applies the model's default), so ask pi's get_state.
    async fn refresh_live_turn_state(&self) {
        let Ok(state) = self
            .request(json!({"type": "get_state"}), REQUEST_TIMEOUT)
            .await
        else {
            return;
        };
        let mut current = self.state.lock();
        let Some(object) = current.state.as_object_mut() else {
            return;
        };
        for key in ["model", "thinkingLevel"] {
            if let Some(value) = state.get(key) {
                object.insert(key.to_string(), value.clone());
            }
        }
    }

    pub fn set_rekey(&self, callback: Arc<dyn Fn(&str, &str, &Path) + Send + Sync>) {
        *self.rekey.lock() = Some(callback);
    }

    pub fn is_running(&self) -> bool {
        // Parked prompts wait behind compaction (or a failed flush); they are
        // queued input, not a live run. Counting them here left a session that
        // could not flush them reported as running forever.
        let state = self.state.lock();
        state.running || state.compacting
    }

    pub fn state_json(&self) -> Value {
        let path = self.path();
        let total_active_ms = pi_star_core::session_stats::active_ms_for_path(&path);
        let parked = self.parked_prompts.lock().clone();
        let state = self.state.lock();
        let mut value = state.state.clone();
        if let Some(object) = value.as_object_mut() {
            object.insert("totalActiveMs".into(), json!(total_active_ms));
            object.insert("activeMs".into(), json!(total_active_ms));
            let base = object.get("queuedMessages").cloned();
            object.insert(
                "queuedMessages".into(),
                merged_queue(base.as_ref(), &parked),
            );
            object.insert("isCompacting".into(), Value::Bool(state.compacting));
        }
        value
    }

    /// `state_json` reads and parses the session file's usage summary, so async
    /// callers (status routes, stream snapshots, event replies) run it on the
    /// blocking pool instead of pinning an async worker thread.
    pub async fn state_json_async(self: &Arc<Self>) -> Value {
        let session = self.clone();
        match crate::routes::blocking(move || session.state_json()).await {
            Ok(value) => value,
            Err(_) => json!({}),
        }
    }

    fn emit_queue_update(&self) {
        let parked = self.parked_prompts.lock().clone();
        let base = self.state.lock().state.get("queuedMessages").cloned();
        let queued = merged_queue(base.as_ref(), &parked);
        let _ = self.events.send(json!({
            "type": "queue_update",
            "steering": queued["steering"].clone(),
            "followUp": queued["followUp"].clone(),
        }));
    }

    fn park_prompt(self: &Arc<Self>, command: &Value) {
        let entry = ParkedPrompt::new(command);
        self.parked_prompts.lock().push(entry);
        self.emit_queue_update();
        let compacting = self.state.lock().compacting;
        if !compacting {
            let session = self.clone();
            tokio::spawn(async move { session.flush_parked_prompts().await });
        }
    }

    /// Deliver prompts parked behind a compaction, FIFO, one at a time. A plain
    /// parked prompt is sent as `steer` (as pi's TUI parks Enter); a delivery
    /// refused by another compaction goes back to the front of the queue.
    async fn flush_parked_prompts(self: &Arc<Self>) {
        let _guard = self.flush_parked_lock.lock().await;
        loop {
            if self.state.lock().compacting {
                return;
            }
            let entry = {
                let mut parked = self.parked_prompts.lock();
                if parked.is_empty() {
                    return;
                }
                parked.remove(0)
            };
            self.emit_queue_update();
            let mut command = entry.command.clone();
            if command
                .get("streamingBehavior")
                .and_then(Value::as_str)
                .is_none()
                && let Some(object) = command.as_object_mut()
            {
                object.insert("streamingBehavior".into(), Value::String("steer".into()));
            }
            match self.request(command.clone(), REQUEST_TIMEOUT).await {
                Ok(data) => {
                    self.remember_queued_prompt(&command, &data);
                }
                Err(error) if is_compaction_in_progress_error(&error) => {
                    self.parked_prompts.lock().insert(0, entry);
                    self.emit_queue_update();
                    return;
                }
                Err(error) => {
                    self.parked_prompts.lock().insert(0, entry);
                    self.emit_queue_update();
                    let _ = self.events.send(json!({
                        "type": "prompt_error",
                        "errorMessage": error,
                    }));
                    return;
                }
            }
        }
    }

    fn remember_queued_prompt(&self, command: &Value, response: &Value) {
        let queued = response.get("disposition").and_then(Value::as_str) == Some("queued")
            || response.get("queued").and_then(Value::as_bool) == Some(true);
        if !queued {
            return;
        }
        let images = prompt_recall_images(command);
        let entry = QueuedPrompt {
            text: prompt_message_text(command),
            follow_up: command.get("streamingBehavior").and_then(Value::as_str) == Some("followUp"),
            images,
        };
        let mut records = self.queued_prompts.lock();
        records.push(entry);
        if records.len() > 256 {
            let excess = records.len() - 256;
            records.drain(..excess);
        }
    }

    /// Keep the queued-prompt image records in step with pi's native queue
    /// texts after a `queue_update` (some were consumed, recalled or cleared).
    fn reconcile_queued_prompts(&self, steering: &[String], follow_up: &[String]) {
        let mut records = self.queued_prompts.lock();
        if records.is_empty() {
            return;
        }
        let old = std::mem::take(&mut *records);
        let mut used = vec![false; old.len()];
        let mut next = Vec::new();
        for (is_follow_up, texts) in [(false, steering), (true, follow_up)] {
            let candidates: Vec<usize> = old
                .iter()
                .enumerate()
                .filter(|(_, record)| record.follow_up == is_follow_up)
                .map(|(index, _)| index)
                .collect();
            let mut cursor = 0usize;
            for text in texts {
                let Some(position) = (cursor..candidates.len())
                    .find(|&position| old[candidates[position]].text == *text)
                else {
                    continue;
                };
                let index = candidates[position];
                if !used[index] {
                    used[index] = true;
                    next.push(old[index].clone());
                }
                cursor = position + 1;
            }
        }
        *records = next;
    }

    fn take_queued_prompt_images(&self) -> Vec<Value> {
        std::mem::take(&mut *self.queued_prompts.lock())
            .into_iter()
            .flat_map(|record| record.images)
            .collect()
    }

    fn take_parked_recalled(&self) -> (Option<Value>, bool) {
        let parked = std::mem::take(&mut *self.parked_prompts.lock());
        if parked.is_empty() {
            return (None, false);
        }
        if let Some(object) = self.state.lock().state.as_object_mut() {
            object.insert(
                "queuedMessages".into(),
                json!({"steering": [], "followUp": []}),
            );
        }
        self.emit_queue_update();
        let (steering, follow_up) = parked_queue_messages(&parked);
        let images: Vec<Value> = parked
            .iter()
            .flat_map(|entry| entry.images.iter().cloned())
            .collect();
        let mut value = json!({"steering": steering, "followUp": follow_up});
        if !images.is_empty() {
            value["images"] = Value::Array(images);
        }
        (
            Some(value),
            parked
                .iter()
                .any(|entry| entry.streaming_behavior.is_none()),
        )
    }

    pub fn touch(&self) {
        *self.last_activity.lock() = Instant::now();
    }

    pub fn idle_for(&self) -> Duration {
        self.last_activity.lock().elapsed()
    }

    pub fn pending_extension_ui_ids(&self) -> Vec<String> {
        self.state.lock().pending_ui.iter().cloned().collect()
    }

    /// A blocking dialog is open. Non-blocking extension UI requests never
    /// reach `pending_ui`; see [`is_blocking_extension_ui_request`].
    pub fn is_awaiting_input(&self) -> bool {
        !self.state.lock().pending_ui.is_empty()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Value> {
        self.events.subscribe()
    }

    /// Publish a host-generated event on the session's agent stream.
    pub fn emit_event(&self, event: Value) {
        let _ = self.events.send(event);
    }

    /// Whether the session file has an entry the long-lived pi process never
    /// saw, as when the `pi` CLI appended to the same session while the page
    /// was open. `get_entries` with `since` answers cheaply whether the newest
    /// on-disk entry is already known in memory; a miss means the live process
    /// is behind and a write from it would branch off a stale leaf.
    async fn disk_ahead_of_memory(&self) -> bool {
        if self.is_running() || self.is_awaiting_input() {
            return false;
        }
        let path = self.path();
        let latest = match crate::routes::blocking(move || latest_session_entry_id(&path)).await {
            Ok(Some(id)) => id,
            _ => return false,
        };
        match self
            .request(
                json!({"type": "get_entries", "since": latest}),
                REQUEST_TIMEOUT,
            )
            .await
        {
            Ok(_) => false,
            Err(error) if error.to_ascii_lowercase().contains("entry not found") => true,
            Err(_) => false,
        }
    }

    /// Reload the same session file in place, keeping the child process and its
    /// event subscribers alive. Returns false when the switch was refused.
    async fn reload_from_disk(&self) -> bool {
        let path = self.path().to_string_lossy().to_string();
        let result = self
            .request(
                json!({"type": "switch_session", "sessionPath": path}),
                REQUEST_TIMEOUT,
            )
            .await;
        let Ok(data) = result else {
            return false;
        };
        if data.get("cancelled").and_then(Value::as_bool) == Some(true) {
            return false;
        }
        let _ = self
            .request(json!({"type": "get_state"}), REQUEST_TIMEOUT)
            .await;
        true
    }

    pub async fn request(&self, mut command: Value, timeout: Duration) -> Result<Value, String> {
        self.touch();
        if command.get("id").is_none() {
            let id = format!("pi-star-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
            command["id"] = Value::String(id);
        }
        let id = command
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let command_name = command
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().insert(
            id.clone(),
            Pending {
                sender,
                command: command_name.clone(),
            },
        );
        let mut line = command.to_string();
        line.push('\n');
        {
            let mut stdin = self.stdin.lock().await;
            let Some(stdin) = stdin.as_mut() else {
                self.pending.lock().remove(&id);
                return Err("pi RPC stdin is closed".into());
            };
            if let Err(error) = stdin.write_all(line.as_bytes()).await {
                self.pending.lock().remove(&id);
                return Err(error.to_string());
            }
            if let Err(error) = stdin.flush().await {
                self.pending.lock().remove(&id);
                return Err(error.to_string());
            }
        }
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("pi RPC process exited".into()),
            Err(_) => {
                self.pending.lock().remove(&id);
                Err("pi RPC command timed out".into())
            }
        }
    }

    pub async fn send(self: &Arc<Self>, command: &Value) -> Result<Value, String> {
        let kind = command.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "prompt" {
            self.aborted.store(false, Ordering::SeqCst);
            if command.get("streamingBehavior").is_none() {
                self.last_run_failed.store(false, Ordering::SeqCst);
            }
        } else if kind == "abort" {
            self.aborted.store(true, Ordering::SeqCst);
        }
        let result = match kind {
            "prompt" => match self.request(command.clone(), REQUEST_TIMEOUT).await {
                Ok(data) => {
                    self.remember_queued_prompt(command, &data);
                    Ok(data)
                }
                Err(error) if is_compaction_in_progress_error(&error) => {
                    self.park_prompt(command);
                    Ok(json!({ "queued": true }))
                }
                Err(error) => Err(error),
            },
            "clear_queue" => {
                // Take the image records before pi processes the command: its
                // queue_update can arrive before the response and clear them.
                let native_records = std::mem::take(&mut *self.queued_prompts.lock());
                let cleared_result = self.request(command.clone(), REQUEST_TIMEOUT).await;
                if cleared_result.is_err() {
                    *self.queued_prompts.lock() = native_records.clone();
                }
                let native_images: Vec<Value> = native_records
                    .into_iter()
                    .flat_map(|record| record.images)
                    .collect();
                let cleared = cleared_result.unwrap_or(Value::Null);
                let parked = std::mem::take(&mut *self.parked_prompts.lock());
                if parked.is_empty() && native_images.is_empty() {
                    Ok(cleared)
                } else {
                    let mut steering = string_array(cleared.get("steering"));
                    let mut follow_up = string_array(cleared.get("followUp"));
                    let (parked_steering, parked_follow_up) = parked_queue_messages(&parked);
                    steering.extend(parked_steering);
                    follow_up.extend(parked_follow_up);
                    let mut images = native_images;
                    images.extend(parked.iter().flat_map(|entry| entry.images.iter().cloned()));
                    if let Some(object) = self.state.lock().state.as_object_mut() {
                        object.insert(
                            "queuedMessages".into(),
                            json!({"steering": [], "followUp": []}),
                        );
                    }
                    self.emit_queue_update();
                    let mut value = json!({"steering": steering, "followUp": follow_up});
                    if !images.is_empty() {
                        value["images"] = Value::Array(images);
                    }
                    Ok(value)
                }
            }
            "abort" => {
                // pi's abort continues any queued messages still in the session;
                // interactive Stop recalls its native and parked queue first.
                let native_images = self.take_queued_prompt_images();
                let cleared = self
                    .request(json!({"type": "clear_queue"}), REQUEST_TIMEOUT)
                    .await
                    .unwrap_or(Value::Null);
                let (parked, _) = self.take_parked_recalled();
                let mut steering = string_array(cleared.get("steering"));
                let mut follow_up = string_array(cleared.get("followUp"));
                if let Some(parked) = parked.as_ref() {
                    steering.extend(string_array(parked.get("steering")));
                    follow_up.extend(string_array(parked.get("followUp")));
                }
                let mut images = native_images;
                if let Some(parked_images) = parked.as_ref().and_then(|value| value.get("images")).and_then(Value::as_array) {
                    images.extend(parked_images.iter().cloned());
                }
                match self.request(command.clone(), REQUEST_TIMEOUT).await {
                    Ok(_) if steering.is_empty() && follow_up.is_empty() && images.is_empty() => Ok(Value::Null),
                    Ok(_) => {
                        let mut value = json!({"steering": steering, "followUp": follow_up});
                        if !images.is_empty() {
                            value["images"] = Value::Array(images);
                        }
                        Ok(value)
                    }
                    Err(error) => Err(error),
                }
            }
            "extension_ui_response" => self.send_extension_ui_response(command.clone()).await,
            "get_state" => {
                self.refresh_state().await;
                Ok(self.state_json_async().await)
            }
            "get_session_stats" => {
                let mut value = self.request(command.clone(), REQUEST_TIMEOUT).await?;
                let path = self.path();
                if let Ok(Some(summary)) = crate::routes::blocking(move || {
                    pi_star_core::session_stats::summary_for_path(&path)
                })
                .await
                {
                    if let Some(object) = value.as_object_mut() {
                        for key in ["totalActiveMs", "activeMs", "activeSpans"] {
                            if let Some(field) = summary.get(key) {
                                object.insert(key.to_string(), field.clone());
                            }
                        }
                    }
                }
                Ok(value)
            }
            "get_tools" => self.host_command("get_tools", json!({})).await,
            "set_tools" => {
                let requested = command.get("toolNames").and_then(Value::as_array);
                let names: Vec<String> = match requested {
                    Some(items) => items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect(),
                    // No selection means "back to settings.json defaults", not
                    // "turn every tool off": resolve the same default loadout
                    // pi does and record a cleared marker for future opens.
                    None => {
                        let config = self.config.clone();
                        let cwd = self.cwd.clone();
                        crate::routes::blocking(move || {
                            pi_star_core::prompt::default_tool_names(&config, &cwd)
                        })
                        .await
                        .unwrap_or_default()
                    }
                };
                // The host extension applies this as a coding-tool selection: it
                // keeps the tools pi activated on registration (code mode, the
                // built-in subagent tools) and leaves an empty list Chat only,
                // so clearing a pin comes back to the defaults instead of
                // turning the session's own tools off.
                let request = self.set_tools_request(&names);
                let result = self.host_command("set_tools", request).await;
                if result.is_ok() {
                    let path = self.path();
                    let selection = requested.map(|_| names.clone());
                    let _ = crate::routes::blocking_result(move || {
                        append_tool_selection_at(&path, selection.as_deref());
                        Ok::<_, anyhow::Error>(())
                    })
                    .await;
                    // The prompt's tools/rules sections change with the loadout.
                    self.refresh_state().await;
                }
                result
            }
            "set_model" => {
                let result = self.request(command.clone(), REQUEST_TIMEOUT).await;
                if let Ok(selected) = &result {
                    // pi answers with the chosen model but pushes no state event;
                    // status reads serve the cached get_state. Update the cache
                    // now so a status poll after a mid-run switch does not snap
                    // the picker back to the previous model.
                    if let (Some(provider), Some(id)) = (
                        selected.get("provider").and_then(Value::as_str),
                        selected.get("id").and_then(Value::as_str),
                    ) {
                        if let Some(object) = self.state.lock().state.as_object_mut() {
                            object.insert(
                                "model".into(),
                                json!({"provider": provider, "id": id}),
                            );
                        }
                    }
                    self.refresh_live_turn_state().await;
                    // The window this percentage divides by changed with the model.
                    self.refresh_context_usage().await;
                }
                result
            }
            "set_thinking_level" => {
                let result = self.request(command.clone(), REQUEST_TIMEOUT).await;
                if result.is_ok() {
                    self.refresh_live_turn_state().await;
                }
                result
            }
            "navigate_tree" => self.host_command("navigate_tree", command.clone()).await,
            "fork_branch" => self.host_command("fork_branch", command.clone()).await,
            "reload" => {
                let result = self.host_command("reload", json!({})).await;
                if result.is_ok() {
                    self.refresh_state().await;
                }
                result
            }
            "abort_compaction" => self.host_command("abort_compaction", json!({})).await,
            _ => self.request(command.clone(), REQUEST_TIMEOUT).await,
        }?;
        if matches!(
            kind,
            "fork" | "fork_branch" | "clone" | "new_session" | "switch_session"
        ) {
            let _ = self
                .request(json!({"type": "get_state"}), REQUEST_TIMEOUT)
                .await;
            if matches!(kind, "fork" | "fork_branch") {
                let mut result = result;
                if let Some(object) = result.as_object_mut() {
                    object.insert("newSessionId".into(), Value::String(self.id()));
                }
                return Ok(result);
            }
        }
        Ok(result)
    }

    async fn host_command(&self, method: &str, params: Value) -> Result<Value, String> {
        if !self.extension_available {
            return Err(format!(
                "pi-star agent extension is required for {method}; set PI_STAR_AGENT_EXTENSION"
            ));
        }
        let id = self.control.next_id();
        let receiver = self.control.register(&id);
        let request = json!({"id": id, "method": method, "params": params});
        let prompt = format!("/pi-star-host {}", request);
        let response = self
            .request(
                json!({"type": "prompt", "message": prompt}),
                REQUEST_TIMEOUT,
            )
            .await;
        if let Err(error) = response {
            self.control.cancel(&id);
            return Err(error);
        }
        match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("pi-star agent extension disconnected".into()),
            Err(_) => {
                self.control.cancel(&id);
                Err(format!("{method} timed out"))
            }
        }
    }

    async fn send_extension_ui_response(&self, mut response: Value) -> Result<Value, String> {
        response["type"] = Value::String("extension_ui_response".into());
        if let Some(id) = response.get("id").and_then(Value::as_str) {
            self.state.lock().pending_ui.remove(id);
        }
        let mut line = response.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        let Some(stdin) = stdin.as_mut() else {
            return Err("pi RPC stdin is closed".into());
        };
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|error| error.to_string())?;
        stdin.flush().await.map_err(|error| error.to_string())?;
        Ok(Value::Null)
    }

    pub fn set_completion_callback(&self, callback: Arc<dyn Fn(&str, Option<&str>) + Send + Sync>) {
        *self.completion.lock() = Some(callback);
    }

    pub fn debug_snapshot(&self) -> Value {
        json!({
            "sessionId": self.id(),
            "sessionFile": self.path().to_string_lossy(),
            "cwd": self.cwd.to_string_lossy(),
            "running": self.is_running(),
            "backend": "pi-rpc",
            "uptimeMs": self.started_at.elapsed().as_millis() as u64,
        })
    }

    /// Ask pi to abort an in-flight run and wait up to `grace` for its error
    /// tool results and `agent_settled` to be written. A hard kill here would
    /// leave the assistant's tool calls dangling in the session file.
    pub async fn abort_for_shutdown(&self, grace: Duration) -> bool {
        if !self.is_running() {
            return true;
        }
        if grace.is_zero() {
            return false;
        }
        let mut events = self.subscribe();
        self.aborted.store(true, Ordering::SeqCst);
        let abort_timeout = Duration::from_secs(2).min(grace);
        let _ = tokio::time::timeout(
            abort_timeout,
            self.request(json!({"type": "abort"}), abort_timeout),
        )
        .await;
        let deadline = tokio::time::Instant::now() + grace;
        while self.is_running() {
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return false;
            }
            let remaining = deadline - now;
            match tokio::time::timeout(remaining.min(Duration::from_millis(100)), events.recv())
                .await
            {
                Ok(Ok(_)) => {}
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => {}
                Ok(Err(broadcast::error::RecvError::Closed)) => break,
                Err(_) => {}
            }
        }
        !self.is_running()
    }

    pub fn shutdown(&self) {
        if let Some(mut child) = self.child.lock().take() {
            let _ = child.start_kill();
        }
        let _ = self.stdin.try_lock().map(|mut stdin| stdin.take());
    }
}

fn agent_extension_path() -> Option<PathBuf> {
    if let Some(path) = crate::pi_runtime::extension_path() {
        return Some(path);
    }
    let mut candidates = Vec::new();
    let roots = [
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
        std::env::current_dir().ok(),
        option_env!("CARGO_MANIFEST_DIR")
            .map(|manifest| PathBuf::from(manifest).join("..").join("..")),
    ];
    for root in roots.into_iter().flatten() {
        for name in ["index.js", "index.ts"] {
            candidates.push(root.join("agent-extension").join(name));
        }
    }
    candidates.into_iter().find(|path| path.exists())
}

/// Persist a tool-selection entry without borrowing the live session.
fn append_tool_selection_at(path: &Path, tools: Option<&[String]>) {
    let Ok(session) = read_session(path) else {
        return;
    };
    let data = match tools {
        Some(tools) => json!({"version": 1, "tools": tools}),
        None => json!({"version": 1, "cleared": true}),
    };
    let entry = new_entry(
        "custom",
        session.leaf_id().as_deref(),
        [
            (
                "customType".to_string(),
                Value::String("pi-star:tool-selection".into()),
            ),
            ("data".to_string(), data),
        ]
        .into_iter()
        .collect(),
    );
    let _ = append_lines(path, &[entry]);
}

/// The id of the last entry in a session JSONL file, read from its tail so a
/// large transcript is not materialized just to compare leaves. The session
/// header has no entry semantics and returns `None`.
fn latest_session_entry_id(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    const CHUNK: u64 = 64 * 1024;
    let mut window: Vec<u8> = Vec::new();
    let mut end = len;
    loop {
        let start = end.saturating_sub(CHUNK);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut chunk = vec![0u8; (end - start) as usize];
        file.read_exact(&mut chunk).ok()?;
        chunk.extend_from_slice(&window);
        window = chunk;
        let mut line_end = window.len();
        while line_end > 0 && window[line_end - 1].is_ascii_whitespace() {
            line_end -= 1;
        }
        let line = if line_end == 0 {
            if start == 0 {
                return None;
            }
            end = start;
            continue;
        } else if let Some(newline) = window[..line_end].iter().rposition(|&b| b == b'\n') {
            &window[newline + 1..line_end]
        } else if start == 0 {
            &window[..line_end]
        } else {
            end = start;
            continue;
        };
        let value: Value = serde_json::from_slice(line).ok()?;
        if value.get("type").and_then(Value::as_str) == Some("session") {
            return None;
        }
        return value.get("id").and_then(Value::as_str).map(str::to_owned);
    }
}

/// The newest valid `pi-star:tool-selection` entry, or `None` when the session
/// follows settings.json defaults (no entry, or a later cleared marker).
fn persisted_tool_selection(path: &Path) -> Option<Vec<String>> {
    let session = read_session(path).ok()?;
    for entry in session.entries.iter().rev() {
        if entry.get("type").and_then(Value::as_str) != Some("custom")
            || !is_tool_selection_type(entry.get("customType").and_then(Value::as_str))
        {
            continue;
        }
        let Some(data) = entry.get("data") else {
            continue;
        };
        if data.get("version").and_then(Value::as_u64) != Some(1) {
            continue;
        }
        if data.get("cleared").and_then(Value::as_bool) == Some(true) {
            return None;
        }
        let Some(tools) = data.get("tools").and_then(Value::as_array) else {
            continue;
        };
        if !tools.iter().all(Value::is_string) {
            continue;
        }
        return Some(
            tools
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        );
    }
    None
}

pub struct PiRpcRegistry {
    pub config: Config,
    sessions: Arc<Mutex<HashMap<String, Arc<PiRpcSession>>>>,
    command: crate::pi_runtime::PiCommand,
    extension: Option<PathBuf>,
    /// Extra environment for the pi child: the control endpoint, and the
    /// server's own address so the task tool can reach its API. Set a second
    /// time once the server knows which port it bound.
    extra_env: parking_lot::RwLock<Vec<(String, String)>>,
    max_sessions: usize,
    completion: Mutex<Option<Arc<dyn Fn(&str, Option<&str>) + Send + Sync>>>,
}

impl PiRpcRegistry {
    pub fn new(config: Config) -> Self {
        let max_sessions = std::env::var("PI_STAR_PI_RPC_MAX_SESSIONS")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|value| *value > 0)
            .unwrap_or(8);
        Self {
            config,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            command: crate::pi_runtime::command(),
            extension: agent_extension_path(),
            extra_env: parking_lot::RwLock::new(Vec::new()),
            max_sessions,
            completion: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn new_with_cli(config: Config, cli: impl Into<String>) -> Self {
        Self {
            config,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            command: crate::pi_runtime::PiCommand {
                program: PathBuf::from(cli.into()),
                prefix: Vec::new(),
            },
            extension: agent_extension_path(),
            extra_env: parking_lot::RwLock::new(Vec::new()),
            max_sessions: 8,
            completion: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn new_with_options(
        config: Config,
        cli: impl Into<String>,
        extension: Option<PathBuf>,
        extra_env: Vec<(String, String)>,
        max_sessions: usize,
    ) -> Self {
        Self {
            config,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            command: crate::pi_runtime::PiCommand {
                program: PathBuf::from(cli.into()),
                prefix: Vec::new(),
            },
            extension,
            extra_env: parking_lot::RwLock::new(extra_env),
            max_sessions,
            completion: Mutex::new(None),
        }
    }

    /// Give the pi child a way back to this server: the RPC backend's `task`
    /// tool is a thin client of the same API the UI uses.
    pub fn set_server_env(&self, port: u16, auth_token: &str) {
        *self.extra_env.write() = vec![
            (
                "PI_STAR_SERVER_URL".to_string(),
                format!("http://127.0.0.1:{port}"),
            ),
            ("PI_STAR_SERVER_TOKEN".to_string(), auth_token.to_string()),
        ];
    }

    pub fn get(&self, id: &str) -> Option<Arc<PiRpcSession>> {
        self.sessions.lock().get(id).cloned()
    }

    pub fn ids(&self) -> Vec<String> {
        self.sessions.lock().keys().cloned().collect()
    }

    pub fn running_ids(&self) -> Vec<String> {
        self.sessions
            .lock()
            .values()
            .filter(|session| session.is_running())
            .map(|session| session.id())
            .collect()
    }

    pub fn awaiting_input_ids(&self) -> Vec<String> {
        self.sessions
            .lock()
            .values()
            .filter(|session| session.is_awaiting_input())
            .map(|session| session.id())
            .collect()
    }

    pub fn remove(&self, id: &str) {
        if let Some(session) = self.sessions.lock().remove(id) {
            session.shutdown();
        }
    }

    /// Before a mutating command, reload a live RPC session whose process has
    /// fallen behind the session file, or reopen it when an in-place reload is
    /// refused. Read-only commands and a busy session keep their wrapper.
    pub async fn fresh_for_write(
        &self,
        session: Arc<PiRpcSession>,
        command_type: &str,
    ) -> Result<Arc<PiRpcSession>> {
        if is_read_only_command(command_type) || session.is_running() || session.is_awaiting_input()
        {
            return Ok(session);
        }
        if !session.disk_ahead_of_memory().await {
            return Ok(session);
        }
        if session.reload_from_disk().await {
            tracing::info!(
                session = %session.id(),
                command = command_type,
                "reloaded stale pi rpc session from disk"
            );
            return Ok(session);
        }
        let id = session.id();
        tracing::warn!(
            session = %id,
            command = command_type,
            "could not reload stale pi rpc session in place; reopening process"
        );
        self.remove(&id);
        self.open(&id, PiSpawnOptions::default()).await
    }

    #[allow(dead_code)] // exercised by integration tests; no production push caller now
    pub fn set_completion_callback(&self, callback: Arc<dyn Fn(&str, Option<&str>) + Send + Sync>) {
        *self.completion.lock() = Some(callback.clone());
        let sessions: Vec<Arc<PiRpcSession>> = self.sessions.lock().values().cloned().collect();
        for session in sessions {
            session.set_completion_callback(callback.clone());
        }
    }

    fn make_room(&self) -> Result<()> {
        if self.sessions.lock().len() < self.max_sessions {
            return Ok(());
        }
        let mut idle: Vec<(String, Duration)> = self
            .sessions
            .lock()
            .iter()
            .filter(|(_, session)| {
                !session.is_running() && session.pending_extension_ui_ids().is_empty()
            })
            .map(|(id, session)| (id.clone(), session.idle_for()))
            .collect();
        idle.sort_by(|a, b| b.1.cmp(&a.1));
        for (id, _) in idle {
            if self.sessions.lock().len() < self.max_sessions {
                break;
            }
            self.remove(&id);
        }
        if self.sessions.lock().len() >= self.max_sessions {
            return Err(anyhow!(
                "pi RPC session limit reached ({}); close idle sessions or raise PI_STAR_PI_RPC_MAX_SESSIONS",
                self.max_sessions
            ));
        }
        Ok(())
    }

    /// Give every running pi child a chance to abort and persist its tool
    /// results before the process is torn down. Returns the ids that were
    /// running when shutdown began.
    pub async fn shutdown_gracefully(&self, grace: Duration) -> Vec<String> {
        let sessions: Vec<Arc<PiRpcSession>> = self
            .sessions
            .lock()
            .values()
            .filter(|session| session.is_running())
            .cloned()
            .collect();
        let ids: Vec<String> = sessions.iter().map(|session| session.id()).collect();
        let settled = futures_util::future::join_all(
            sessions
                .into_iter()
                .map(|session| async move { session.abort_for_shutdown(grace).await }),
        )
        .await;
        for (id, settled) in ids.iter().zip(settled) {
            if !settled {
                tracing::warn!(
                    session = %id,
                    "pi rpc run did not settle before shutdown; killing it"
                );
            }
        }
        ids
    }

    pub fn shutdown(&self) {
        let sessions: Vec<Arc<PiRpcSession>> = self.sessions.lock().values().cloned().collect();
        for session in sessions {
            session.shutdown();
        }
    }

    pub fn reap_idle(&self, timeout: Duration) -> Vec<String> {
        if timeout.is_zero() {
            return Vec::new();
        }
        let idle: Vec<String> = self
            .sessions
            .lock()
            .iter()
            .filter(|(_, session)| !session.is_running() && session.idle_for() >= timeout)
            .map(|(id, _)| id.clone())
            .collect();
        for id in &idle {
            self.remove(id);
        }
        idle
    }

    #[allow(dead_code)] // used by the RPC integration tests
    pub async fn create(&self, cwd: &Path, options: PiSpawnOptions) -> Result<Arc<PiRpcSession>> {
        let config = self.config.clone();
        let cwd = cwd.to_path_buf();
        let path =
            crate::routes::blocking_result(move || create_session_file(&config, &cwd)).await?;
        self.open_path(&path, options).await
    }

    pub async fn open(&self, id: &str, options: PiSpawnOptions) -> Result<Arc<PiRpcSession>> {
        let config = self.config.clone();
        let id = id.to_string();
        let path = crate::routes::blocking_result(move || {
            resolve_session_path(&config, &id).ok_or_else(|| anyhow!("Session not found"))
        })
        .await?;
        self.open_path(&path, options).await
    }

    pub async fn open_or_create(&self, id: &str) -> Result<Arc<PiRpcSession>> {
        if let Some(session) = self.get(id) {
            return Ok(session);
        }
        self.open(id, PiSpawnOptions::default()).await
    }

    pub(crate) async fn open_path(
        &self,
        path: &Path,
        options: PiSpawnOptions,
    ) -> Result<Arc<PiRpcSession>> {
        let requested_tools = options.tool_names.clone();
        self.make_room()?;
        let read_path = path.to_path_buf();
        let lock_config = self.config.clone();
        let mut session = crate::routes::blocking_result(move || {
            let session = read_session(&read_path)?;
            let lock = lock_config
                .subagent_locks_dir()
                .join(format!("{}.json", session.id()));
            if lock.is_file() {
                return Err(anyhow!(
                    "Session {} is owned by a running subagent process",
                    session.id()
                ));
            }
            Ok(session)
        })
        .await?;
        let id = session.id().to_string();
        let child_session = session.entries.iter().any(|entry| {
            entry.get("type").and_then(Value::as_str) == Some("custom")
                && pi_star_core::session::is_subagent_meta_type(
                    entry.get("customType").and_then(Value::as_str),
                )
        });
        if let Some(existing) = self.get(&id) {
            return Ok(existing);
        }
        let repair_path = path.to_path_buf();
        let trust_config = self.config.clone();
        let trust_cwd = pi_star_core::config::simplify_path(&PathBuf::from(session.cwd()));
        let trust_cwd_for_blocking = trust_cwd.clone();
        let repair_id = id.clone();
        let trusted = crate::routes::blocking_result(move || {
            if let Err(error) = repair_interrupted_tool_calls(&repair_path, &mut session.entries) {
                tracing::warn!(
                    session = %repair_id,
                    %error,
                    "could not repair interrupted tool calls before opening pi rpc"
                );
            }
            let trusted =
                pi_star_core::settings::project_trust(&trust_config, &trust_cwd_for_blocking)
                    .trusted;
            Ok::<_, anyhow::Error>(trusted)
        })
        .await?;
        // A session recorded on Windows may spell its folder `\\?\C:\...`,
        // and CreateProcess refuses that as a working directory.
        let cwd = trust_cwd;
        let control_token = uuid::Uuid::new_v4().to_string();
        let (control, control_addr) = PiControl::start(control_token.clone())
            .await
            .map_err(|error| anyhow!("start pi-star control channel: {error}"))?;
        let extension = self.extension.clone();
        let mut command = Command::new(&self.command.program);
        command
            .args(&self.command.prefix)
            .arg("--mode")
            .arg("rpc")
            .arg("--session")
            .arg(path)
            .current_dir(&cwd)
            .env("PI_STAR_CONTROL_ADDR", control_addr.to_string())
            .env("PI_STAR_CONTROL_TOKEN", control_token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (key, value) in self.extra_env.read().iter() {
            command.env(key, value);
        }
        // Project/workspace subagent profiles are the project's own prompt and
        // tool grant: the extension reads them only when this folder is trusted.
        command.env("PI_STAR_PROJECT_TRUSTED", if trusted { "1" } else { "0" });
        if let Some(extension) = &extension {
            command.arg("--extension").arg(extension);
        }
        if let Some(name) = &options.name {
            command.arg("--name").arg(name);
        }
        // A tool preset is applied through the host extension once pi starts, not
        // as `--tools`: that flag filters the registry itself, so it would drop
        // the tools pi activates on registration (`codemode`, `tool_search`, the
        // built-in subagent tools) and let a preset switch them off. Without the
        // extension there is nothing to carry them, so pi's own allowlist stays
        // the fallback.
        let host_tools = extension.is_some();
        if !host_tools {
            if let Some(tools) = &requested_tools {
                if tools.is_empty() {
                    // A Chat-only composer sends an empty list, not "use the default".
                    command.arg("--no-tools");
                } else {
                    command.arg("--tools").arg(tools.join(","));
                }
            }
        }
        let mut child = command.spawn().map_err(|error| {
            // The program, its arguments and the working directory are the whole
            // diagnosis on Windows (a missing runtime, an npm `.cmd` shim, a
            // folder that no longer exists); the OS error alone does not say.
            anyhow!(
                "start pi rpc: {error} (program {}, cwd {})",
                self.command.program.display(),
                cwd.display()
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("pi rpc stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("pi rpc stdout unavailable"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| anyhow!("pi rpc stderr unavailable"))?;
        let session = PiRpcSession::new(
            id.clone(),
            path.to_path_buf(),
            cwd,
            child,
            stdin,
            stdout,
            stderr,
            control,
            extension.is_some(),
            self.config.clone(),
        );
        if child_session {
            session.set_carries_session_tools(false);
        }
        if let Some(provider) = options.provider {
            if let Some(model_id) = options.model_id {
                let _ = session
                    .request(
                        json!({"type":"set_model","provider":provider,"modelId":model_id}),
                        REQUEST_TIMEOUT,
                    )
                    .await;
            }
        }
        if let Some(level) = options.thinking_level {
            let _ = session
                .request(
                    json!({"type":"set_thinking_level","level":level}),
                    REQUEST_TIMEOUT,
                )
                .await;
        }
        if let Some(callback) = self.completion.lock().clone() {
            session.set_completion_callback(callback);
        }
        let sessions = self.sessions.clone();
        session.set_rekey(Arc::new(move |old, new, _path| {
            let mut sessions = sessions.lock();
            if let Some(session) = sessions.remove(old) {
                sessions.insert(new.to_string(), session);
            }
        }));
        // Apply the session's loadout before the first state read, so the prompt
        // and the tool list the interface gets match what the model will see. The
        // extension keeps the tools that are not part of the selection and an
        // empty list stays Chat only.
        let applied: Option<Vec<String>> = match &requested_tools {
            Some(tools) => Some(tools.clone()),
            None => {
                let tools_path = path.to_path_buf();
                crate::routes::blocking(move || persisted_tool_selection(&tools_path))
                    .await
                    .ok()
                    .flatten()
            }
        };
        if host_tools {
            if let Some(selection) = applied {
                let request = session.set_tools_request(&selection);
                let _ = session.host_command("set_tools", request).await;
            }
        }
        if let Some(tools) = requested_tools {
            let tools_path = path.to_path_buf();
            let _ = crate::routes::blocking_result(move || {
                append_tool_selection_at(&tools_path, Some(&tools));
                Ok::<_, anyhow::Error>(())
            })
            .await;
        }
        session.refresh_state().await;
        let id = session.id();
        self.sessions.lock().insert(id, session.clone());
        Ok(session)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_dialogs_that_wait_for_a_person_are_blocking() {
        for method in ["select", "confirm", "input", "editor"] {
            assert!(
                is_blocking_extension_ui_request(&json!({"method": method})),
                "{method} waits for an answer"
            );
        }
        assert!(is_blocking_extension_ui_request(
            &json!({"method": "custom"})
        ));
        assert!(!is_blocking_extension_ui_request(
            &json!({"method": "custom", "closed": true})
        ));
        for method in [
            "notify",
            "setStatus",
            "setWidget",
            "setTitle",
            "set_editor_text",
        ] {
            assert!(
                !is_blocking_extension_ui_request(&json!({"method": method})),
                "{method} is fire-and-forget"
            );
        }
    }
}

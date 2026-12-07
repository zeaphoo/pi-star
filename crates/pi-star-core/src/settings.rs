use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::config::Config;
use crate::models::read_json;

/// Serializes this process's read-modify-write cycles on `settings.json` and
/// the files beside it.
///
/// It is process-local; the other process (pi, or a second pi-star) is held off
/// by [`crate::file_lock`], which takes the same `<file>.lock` pi takes. This
/// lock stays because ordering our own requests costs no syscall.
static SETTINGS_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodemodeModeSetting {
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalid: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodemodeInlineBudgetSetting {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalid: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSettings {
    pub is_windows: bool,
    pub power_shell_enabled: bool,
    /// The built-in tools the global `defaultTools` starts sessions with.
    pub builtin_tools: Vec<String>,
    pub codemode: String,
    pub codemode_mode: CodemodeModeSetting,
    pub codemode_inline_budget: CodemodeInlineBudgetSetting,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentSettings {
    pub built_in_enabled: bool,
    pub disabled_built_ins: Vec<String>,
    pub max_concurrent: u32,
}

impl Default for SubagentSettings {
    fn default() -> Self {
        Self {
            // Matches pi-web: file profiles are always available; enabling the
            // built-in general-purpose/explore/plan profiles is opt-in.
            built_in_enabled: false,
            disabled_built_ins: Vec::new(),
            max_concurrent: 10,
        }
    }
}

pub fn read_settings(config: &Config) -> Value {
    read_json(&config.settings_path()).unwrap_or_else(|| json!({}))
}

pub fn settings_lock() -> parking_lot::MutexGuard<'static, ()> {
    SETTINGS_LOCK.lock()
}

pub fn write_settings(config: &Config, value: &Value) -> Result<()> {
    write_json_atomic(&config.settings_path(), value, 0o600)
}

pub fn update_settings<F>(config: &Config, edit: F) -> Result<Value>
where
    F: FnOnce(&mut Map<String, Value>) -> Result<()>,
{
    let _guard = settings_lock();
    // pi edits the same file, and takes this lock around its own edit.
    crate::file_lock::with_lock(&config.settings_path(), false, || {
        let mut value = read_settings(config);
        let object = value
            .as_object_mut()
            .ok_or_else(|| anyhow!("settings.json is not an object"))?;
        edit(object)?;
        write_settings(config, &value)?;
        Ok(value)
    })
}

// ---------------------------------------------------------------------------
// pi's `notices.*` transcript notices (one `showCacheMissNotices` before pi
// 1.6.1) and its `steeringMode` / `followUpMode` queue modes.
// ---------------------------------------------------------------------------

/// pi's `notices` settings: one switch per kind of transcript notice, in the
/// order `/settings` lists them. All default to off.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Notices {
    pub cache_misses: bool,
    pub cache_warming: bool,
    pub compaction_costs: bool,
    pub reasoning_drops: bool,
}

impl Notices {
    /// Whether any notice at all is shown; a cheap skip for the entry scan.
    pub fn any(self) -> bool {
        self.cache_misses || self.cache_warming || self.compaction_costs || self.reasoning_drops
    }
}

/// The `notices` keys one settings object sets (absent ones are not defaulted).
fn notices_of(settings: &Value) -> Notices {
    let read = |key: &str| {
        settings
            .get("notices")
            .and_then(|notices| notices.get(key))
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    Notices {
        cache_misses: read("cacheMisses"),
        cache_warming: read("cacheWarming"),
        compaction_costs: read("compactionCosts"),
        reasoning_drops: read("reasoningDrops"),
    }
}

/// The global file's notices, for Settings › General.
pub fn notices_settings(config: &Config) -> Notices {
    notices_of(&read_settings(config))
}

/// Global `notices`, with a project's `.pi/settings.json` overriding per switch.
pub fn effective_notices(config: &Config, cwd: &Path) -> Notices {
    let global = read_settings(config);
    let project = read_json(&cwd.join(".pi").join("settings.json"));
    effective_notices_of(&global, project.as_ref())
}

pub fn effective_notices_of(global: &Value, project: Option<&Value>) -> Notices {
    let mut notices = notices_of(global);
    let Some(project) = project else {
        return notices;
    };
    let switches = [
        ("cacheMisses", &mut notices.cache_misses),
        ("cacheWarming", &mut notices.cache_warming),
        ("compactionCosts", &mut notices.compaction_costs),
        ("reasoningDrops", &mut notices.reasoning_drops),
    ];
    for (key, slot) in switches {
        if let Some(value) = project
            .get("notices")
            .and_then(|notices| notices.get(key))
            .and_then(Value::as_bool)
        {
            *slot = value;
        }
    }
    notices
}

/// Write the switches present in `body` into the global `notices` object.
/// pi's defaults are all off, so a `false` writes the key explicitly (a project
/// file may set it to true and Settings › General must be able to say no).
pub fn update_notices_settings(config: &Config, body: &Value) -> Result<Notices> {
    let pick = |key: &str| body.get(key).and_then(Value::as_bool);
    let given = [
        ("cacheMisses", pick("cacheMisses")),
        ("cacheWarming", pick("cacheWarming")),
        ("compactionCosts", pick("compactionCosts")),
        ("reasoningDrops", pick("reasoningDrops")),
    ];
    if given.iter().all(|(_, value)| value.is_none()) {
        return Err(anyhow!(
            "Nothing to change: give cacheMisses, cacheWarming, compactionCosts or reasoningDrops"
        ));
    }
    update_settings(config, |settings| {
        let entry = settings
            .entry("notices".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        let object = entry
            .as_object_mut()
            .ok_or_else(|| anyhow!("settings.json's notices is not an object"))?;
        for (key, value) in given {
            if let Some(value) = value {
                object.insert(key.to_string(), Value::Bool(value));
            }
        }
        Ok(())
    })?;
    Ok(notices_settings(config))
}

/// pi's `steeringMode` / `followUpMode`: how many queued messages a drain takes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum QueueModeSetting {
    #[default]
    OneAtATime,
    All,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QueueModes {
    pub steering_mode: QueueModeSetting,
    pub follow_up_mode: QueueModeSetting,
}

/// pi reads an older file's `queueMode` as `steeringMode`.
fn queue_mode_of(settings: &Value, key: &str) -> QueueModeSetting {
    let value = settings.get(key).or_else(|| {
        (key == "steeringMode")
            .then(|| settings.get("queueMode"))
            .flatten()
    });
    match value.and_then(Value::as_str) {
        Some("all") => QueueModeSetting::All,
        _ => QueueModeSetting::OneAtATime,
    }
}

fn queue_modes_of(settings: &Value) -> QueueModes {
    QueueModes {
        steering_mode: queue_mode_of(settings, "steeringMode"),
        follow_up_mode: queue_mode_of(settings, "followUpMode"),
    }
}

pub fn queue_modes(config: &Config) -> QueueModes {
    queue_modes_of(&read_settings(config))
}

/// A project's `.pi/settings.json` wins, as it does in pi.
pub fn effective_queue_modes(config: &Config, cwd: &Path) -> QueueModes {
    let project = read_json(&cwd.join(".pi").join("settings.json"));
    let Some(project) = project else {
        return queue_modes(config);
    };
    let global = queue_modes(config);
    let has = |key: &str| {
        project.get(key).and_then(Value::as_str).is_some()
            || (key == "steeringMode" && project.get("queueMode").and_then(Value::as_str).is_some())
    };
    QueueModes {
        steering_mode: if has("steeringMode") {
            queue_mode_of(&project, "steeringMode")
        } else {
            global.steering_mode
        },
        follow_up_mode: if has("followUpMode") {
            queue_mode_of(&project, "followUpMode")
        } else {
            global.follow_up_mode
        },
    }
}

/// Write the modes present in `body` into the global settings file.
/// `one-at-a-time` is pi's default, so choosing it removes the key.
pub fn update_queue_modes(config: &Config, body: &Value) -> Result<QueueModes> {
    let parse = |key: &str| -> Result<Option<QueueModeSetting>> {
        let Some(value) = body.get(key) else {
            return Ok(None);
        };
        match value.as_str() {
            Some("one-at-a-time") => Ok(Some(QueueModeSetting::OneAtATime)),
            Some("all") => Ok(Some(QueueModeSetting::All)),
            _ => Err(anyhow!("{key} must be \"one-at-a-time\" or \"all\"")),
        }
    };
    let steering = parse("steeringMode")?;
    let follow_up = parse("followUpMode")?;
    if steering.is_none() && follow_up.is_none() {
        return Err(anyhow!(
            "Nothing to change: give steeringMode or followUpMode"
        ));
    }
    update_settings(config, |settings| {
        if let Some(mode) = steering {
            // pi migrates the older `queueMode` into `steeringMode` and drops it.
            settings.remove("queueMode");
            if mode == QueueModeSetting::All {
                settings.insert("steeringMode".into(), Value::String("all".into()));
            } else {
                settings.remove("steeringMode");
            }
        }
        if let Some(mode) = follow_up {
            if mode == QueueModeSetting::All {
                settings.insert("followUpMode".into(), Value::String("all".into()));
            } else {
                settings.remove("followUpMode");
            }
        }
        Ok(())
    })?;
    Ok(queue_modes(config))
}

/// pi's `retry.*` settings: the agent-level retry budget and the provider's
/// own request-retry budget. Defaults mirror pi's `settings-defaults.js`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetrySettings {
    pub enabled: bool,
    pub max_retries: u32,
    pub base_delay_ms: u64,
    pub max_agent_delay_ms: u64,
    pub provider_max_retries: u32,
    pub provider_max_retry_delay_ms: u64,
}

impl Default for RetrySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            max_retries: 3,
            base_delay_ms: 2_000,
            max_agent_delay_ms: 60_000,
            provider_max_retries: 0,
            provider_max_retry_delay_ms: 60_000,
        }
    }
}

/// A numeric setting, accepting the whole numbers JSON carries and ignoring
/// negative, non-finite values.
fn retry_number(value: Option<&Value>) -> Option<u64> {
    let number = value.and_then(Value::as_f64)?;
    (number.is_finite() && number >= 0.0).then(|| number.round() as u64)
}

impl RetrySettings {
    /// The keys `settings` sets, over this policy; absent keys keep the
    /// defaults or the values an earlier layer gave them.
    fn with_overrides(mut self, settings: &Value) -> Self {
        let Some(retry) = settings.get("retry") else {
            return self;
        };
        if let Some(enabled) = retry.get("enabled").and_then(Value::as_bool) {
            self.enabled = enabled;
        }
        if let Some(value) = retry_number(retry.get("maxRetries")) {
            self.max_retries = value.min(u32::MAX as u64) as u32;
        }
        if let Some(value) = retry_number(retry.get("baseDelayMs")) {
            self.base_delay_ms = value;
        }
        if let Some(value) = retry_number(retry.get("maxAgentDelayMs")) {
            self.max_agent_delay_ms = value;
        }
        if let Some(provider) = retry.get("provider") {
            if let Some(value) = retry_number(provider.get("maxRetries")) {
                self.provider_max_retries = value.min(u32::MAX as u64) as u32;
            }
            if let Some(value) = retry_number(provider.get("maxRetryDelayMs")) {
                self.provider_max_retry_delay_ms = value;
            }
        }
        self
    }
}

/// The global `retry.*` settings.
pub fn retry_settings(config: &Config) -> RetrySettings {
    RetrySettings::default().with_overrides(&read_settings(config))
}

/// The global `retry.*`, with a project's `.pi/settings.json` overriding the
/// keys it sets, as it does for pi.
pub fn effective_retry_settings(config: &Config, cwd: &Path) -> RetrySettings {
    let retry = retry_settings(config);
    match read_json(&cwd.join(".pi").join("settings.json")) {
        Some(project) => retry.with_overrides(&project),
        None => retry,
    }
}

/// pi's built-in tools, in the order Settings lists them.
pub const SETTINGS_BUILTIN_TOOLS: [&str; 7] =
    ["read", "grep", "find", "ls", "edit", "write", "bash"];
/// The tools a session starts with when `defaultTools` is absent.
const DEFAULT_BUILTIN_TOOLS: [&str; 4] = ["read", "bash", "edit", "write"];
const SHELL_TOOLS: [&str; 2] = ["bash", "powershell"];

/// A `+name` / `-name` entry of `defaultTools`, which adjusts the defaults
/// instead of replacing them.
fn is_tool_modifier(entry: &str) -> bool {
    entry.starts_with('+') || entry.starts_with('-')
}

fn default_tool_entries(settings: &Map<String, Value>) -> Option<Vec<String>> {
    settings
        .get("defaultTools")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
}

/// The tools a `defaultTools` list selects, by pi's rule: plain names replace
/// the defaults, then each `+name` adds and each `-name` removes a tool, in
/// list order. An empty list selects no tools.
fn resolve_default_tool_entries(entries: &[String]) -> Vec<String> {
    let plain: Vec<String> = entries
        .iter()
        .filter(|entry| !is_tool_modifier(entry))
        .cloned()
        .collect();
    let mut tools = if !plain.is_empty() || entries.is_empty() {
        plain
    } else {
        DEFAULT_BUILTIN_TOOLS
            .iter()
            .map(|name| name.to_string())
            .collect()
    };
    for entry in entries {
        if !is_tool_modifier(entry) {
            continue;
        }
        let name = &entry[1..];
        if name.is_empty() {
            continue;
        }
        let index = tools.iter().position(|tool| tool == name);
        if entry.starts_with('+') {
            if index.is_none() {
                tools.push(name.to_string());
            }
        } else if let Some(index) = index {
            tools.remove(index);
        }
    }
    tools
}

fn resolved_default_tools(entries: Option<&[String]>) -> Vec<String> {
    match entries {
        Some(entries) => resolve_default_tool_entries(entries),
        None => DEFAULT_BUILTIN_TOOLS
            .iter()
            .map(|name| name.to_string())
            .collect(),
    }
}

/// The built-in tools a resolved `defaultTools` list selects, with `bash` as
/// the shell slot on Windows whichever shell name the list uses.
pub fn builtin_tools_of(entries: Option<&[String]>, is_windows: bool) -> Vec<String> {
    let tools = resolved_default_tools(entries);
    let shells: &[&str] = if is_windows { &SHELL_TOOLS } else { &["bash"] };
    SETTINGS_BUILTIN_TOOLS
        .iter()
        .filter(|name| {
            if **name == "bash" {
                shells
                    .iter()
                    .any(|shell| tools.iter().any(|tool| tool.as_str() == *shell))
            } else {
                tools.iter().any(|tool| tool == *name)
            }
        })
        .map(|name| name.to_string())
        .collect()
}

/// The `defaultTools` entries that start sessions with exactly `selected` of
/// the built-in tools, every other entry kept: beside another plain name the
/// built-ins are plain names too, else they are `-name` / `+name` against pi's
/// defaults. `None` means pi's defaults alone select this, so the key goes.
fn with_builtin_tools(
    entries: Option<&[String]>,
    selected: &[String],
    is_windows: bool,
) -> Option<Vec<String>> {
    let resolved = resolved_default_tools(entries);
    let shell = if resolved.iter().any(|tool| tool == "powershell") {
        "powershell"
    } else {
        "bash"
    };
    let mut managed: Vec<&str> = SETTINGS_BUILTIN_TOOLS.to_vec();
    if is_windows {
        managed.extend(SHELL_TOOLS);
    }
    let kept: Vec<String> = entries
        .unwrap_or(&[])
        .iter()
        .filter(|entry| {
            let name = if is_tool_modifier(entry) {
                &entry[1..]
            } else {
                entry.as_str()
            };
            !managed.contains(&name)
        })
        .cloned()
        .collect();
    let wanted: Vec<String> = SETTINGS_BUILTIN_TOOLS
        .iter()
        .filter(|name| selected.iter().any(|tool| tool == *name))
        .map(|name| {
            if *name == "bash" {
                shell.to_string()
            } else {
                (*name).to_string()
            }
        })
        .collect();
    if kept.iter().any(|entry| !is_tool_modifier(entry)) {
        let mut next = wanted;
        next.extend(kept);
        return Some(next);
    }
    let mut next = kept;
    next.extend(
        DEFAULT_BUILTIN_TOOLS
            .iter()
            .filter(|name| !wanted.iter().any(|tool| tool == *name))
            .map(|name| format!("-{name}")),
    );
    next.extend(
        wanted
            .iter()
            .filter(|name| !DEFAULT_BUILTIN_TOOLS.contains(&name.as_str()))
            .map(|name| format!("+{name}")),
    );
    (!next.is_empty()).then_some(next)
}

pub fn tools_settings(config: &Config) -> ToolSettings {
    let value = read_settings(config);
    let settings = value.as_object();
    let default_tools = settings.and_then(default_tool_entries);
    let resolved = resolved_default_tools(default_tools.as_deref());
    let codemode = if resolved
        .iter()
        .any(|tool| tool == "+codemode" || tool == "codemode")
    {
        "always".to_string()
    } else {
        "automatic".to_string()
    };
    let codemode_mode = settings
        .and_then(|settings| settings.get("codemode"))
        .and_then(|value| value.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("on");
    let codemode_inline_budget = settings
        .and_then(|settings| settings.get("codemode"))
        .and_then(|value| value.get("inlineBudget"))
        .and_then(Value::as_u64);
    ToolSettings {
        is_windows: cfg!(windows),
        power_shell_enabled: settings
            .and_then(|settings| settings.get("powershell"))
            .and_then(Value::as_bool)
            .unwrap_or(cfg!(windows)),
        builtin_tools: builtin_tools_of(default_tools.as_deref(), cfg!(windows)),
        codemode,
        codemode_mode: CodemodeModeSetting {
            value: if codemode_mode == "only" {
                "only"
            } else {
                "on"
            }
            .to_string(),
            invalid: None,
        },
        codemode_inline_budget: CodemodeInlineBudgetSetting {
            value: codemode_inline_budget,
            invalid: None,
        },
    }
}

pub fn update_tools_settings(config: &Config, body: &Value) -> Result<ToolSettings> {
    update_settings(config, |settings| {
        // The UI sends `enabled` (as upstream does); `powerShellEnabled` is
        // kept for callers that name the field in full.
        if let Some(enabled) = body
            .get("enabled")
            .or_else(|| body.get("powerShellEnabled"))
            .and_then(Value::as_bool)
        {
            settings.insert("powershell".into(), Value::Bool(enabled));
        }
        if let Some(selected) = body.get("builtinTools").and_then(Value::as_array) {
            let selected: Vec<String> = selected
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect();
            match with_builtin_tools(
                default_tool_entries(settings).as_deref(),
                &selected,
                cfg!(windows),
            ) {
                Some(next) => {
                    settings.insert("defaultTools".into(), json!(next));
                }
                None => {
                    settings.remove("defaultTools");
                }
            }
        }
        if let Some(codemode) = body.get("codemode").and_then(Value::as_str) {
            let mut tools = settings
                .get("defaultTools")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            tools.retain(|tool| tool.as_str() != Some("+codemode"));
            if codemode == "always" {
                tools.push(Value::String("+codemode".into()));
            }
            settings.insert("defaultTools".into(), Value::Array(tools));
        }
        if let Some(mode) = body.get("codemodeMode").and_then(Value::as_str) {
            let entry = settings
                .entry("codemode".to_string())
                .or_insert_with(|| json!({}));
            if let Some(object) = entry.as_object_mut() {
                object.insert(
                    "mode".into(),
                    Value::String(if mode == "only" { "only" } else { "on" }.into()),
                );
            }
        }
        if let Some(budget) = body.get("codemodeInlineBudget").and_then(Value::as_u64) {
            let entry = settings
                .entry("codemode".to_string())
                .or_insert_with(|| json!({}));
            if let Some(object) = entry.as_object_mut() {
                object.insert("inlineBudget".into(), Value::Number(budget.into()));
            }
        }
        Ok(())
    })?;
    Ok(tools_settings(config))
}

pub fn set_enabled_models(config: &Config, patterns: Vec<String>) -> Result<()> {
    update_settings(config, |settings| {
        settings.insert(
            "enabledModels".into(),
            Value::Array(patterns.into_iter().map(Value::String).collect()),
        );
        Ok(())
    })?;
    Ok(())
}

pub fn set_default_model(
    config: &Config,
    provider: &str,
    model_id: &str,
    thinking_level: Option<&str>,
) -> Result<()> {
    update_settings(config, |settings| {
        settings.insert("defaultProvider".into(), Value::String(provider.into()));
        settings.insert("defaultModel".into(), Value::String(model_id.into()));
        if let Some(level) = thinking_level {
            settings.insert("defaultThinkingLevel".into(), Value::String(level.into()));
        }
        Ok(())
    })?;
    Ok(())
}

pub fn set_default_thinking_level(config: &Config, level: &str) -> Result<()> {
    update_settings(config, |settings| {
        settings.insert("defaultThinkingLevel".into(), Value::String(level.into()));
        Ok(())
    })?;
    Ok(())
}

pub fn subagent_settings(config: &Config) -> SubagentSettings {
    let path = config.agent_dir.join("agents").join("settings.json");
    let value = read_json(&path).unwrap_or(Value::Null);
    SubagentSettings {
        built_in_enabled: value
            .get("builtInEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        disabled_built_ins: value
            .get("disabledBuiltIns")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        max_concurrent: value
            .get("maxConcurrent")
            .and_then(Value::as_u64)
            .map(|n| n.clamp(1, 32) as u32)
            .unwrap_or(10),
    }
}

pub fn set_subagent_settings(config: &Config, body: &Value) -> Result<SubagentSettings> {
    let path = config.agent_dir.join("agents").join("settings.json");
    crate::file_lock::with_lock(&path, false, || {
        let mut current = read_json(&path).unwrap_or_else(|| json!({"version": 1}));
        let object = current
            .as_object_mut()
            .ok_or_else(|| anyhow!("agents/settings.json is not an object"))?;
        if let Some(enabled) = body.get("builtInEnabled").and_then(Value::as_bool) {
            object.insert("builtInEnabled".into(), Value::Bool(enabled));
        }
        if let Some(max) = body.get("maxConcurrent").and_then(Value::as_u64) {
            object.insert(
                "maxConcurrent".into(),
                Value::Number(max.clamp(1, 32).into()),
            );
        }
        write_json_atomic(&path, &current, 0o600)?;
        Ok(subagent_settings(config))
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrustStatus {
    pub requires_trust: bool,
    pub trusted: bool,
    pub decision: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_path: Option<String>,
    pub inherited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_error: Option<String>,
}

/// Project-local resources the SDK gates behind trust.
const TRUST_REQUIRING_PROJECT_ENTRIES: [&str; 8] = [
    "settings.json",
    "mcp.json",
    "extensions",
    "skills",
    "prompts",
    "themes",
    "SYSTEM.md",
    "APPEND_SYSTEM.md",
];

/// Whether `cwd` has project-local resources the SDK gates behind trust:
/// trust-requiring entries under its `.pi`, or `.agents/skills` in the folder
/// or an ancestor. The user's own `~/.agents/skills` is global and never counts.
pub fn has_trust_requiring_project_resources(cwd: &Path) -> bool {
    let config_dir = cwd.join(".pi");
    if TRUST_REQUIRING_PROJECT_ENTRIES
        .iter()
        .any(|entry| config_dir.join(entry).exists())
    {
        return true;
    }
    let user_skills = crate::config::home_dir().map(|home| {
        crate::project::canonical(&home)
            .join(".agents")
            .join("skills")
    });
    let mut current = crate::project::canonical(cwd);
    loop {
        let skills = current.join(".agents").join("skills");
        if user_skills
            .as_ref()
            .is_none_or(|user_skills| !crate::project::same_path(user_skills, &skills))
            && skills.exists()
        {
            return true;
        }
        let Some(parent) = current.parent() else {
            return false;
        };
        if parent == current {
            return false;
        }
        current = parent.to_path_buf();
    }
}

/// The spelling `trust.json` keys are written in.
///
/// pi keys the file by what Node's `realpathSync` answers, which on Windows is
/// the plain drive-letter form; `canonicalize` answers `\\?\C:\...`. Writing
/// that made pi-star's decisions invisible to pi in the same agent directory.
fn trust_key(path: &Path) -> String {
    crate::config::simplify_path(path)
        .to_string_lossy()
        .into_owned()
}

/// `trust_key` after the comparison rules pi applies: Windows paths ignore case.
fn trust_comparison_key(path: &Path) -> String {
    let key = trust_key(path);
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

/// The entry that decides `candidate`, in whatever spelling it was written:
/// an older pi-star wrote the verbatim form.
fn trust_entry(trust: &Value, candidate: &Path) -> Option<(String, bool)> {
    let wanted = trust_comparison_key(candidate);
    trust.as_object()?.iter().find_map(|(key, value)| {
        let decision = value.as_bool()?;
        (trust_comparison_key(Path::new(key)) == wanted).then(|| (key.clone(), decision))
    })
}

pub fn project_trust(config: &Config, cwd: &Path) -> ProjectTrustStatus {
    let requires_trust = has_trust_requiring_project_resources(cwd);
    let trust = read_json(&config.agent_dir.join("trust.json")).unwrap_or_else(|| json!({}));
    let canonical = crate::project::canonical(cwd);
    let mut candidate = canonical.as_path();
    loop {
        if let Some((key, value)) = trust_entry(&trust, candidate) {
            return ProjectTrustStatus {
                requires_trust,
                trusted: value,
                decision: Some(value),
                decision_path: Some(key),
                inherited: candidate != canonical.as_path(),
                decision_error: None,
            };
        }
        let Some(parent) = candidate.parent() else {
            break;
        };
        if parent == candidate {
            break;
        }
        candidate = parent;
    }
    ProjectTrustStatus {
        requires_trust,
        trusted: !requires_trust,
        decision: None,
        decision_path: None,
        inherited: false,
        decision_error: None,
    }
}

pub fn set_project_trust(config: &Config, cwd: &Path, trusted: bool) -> Result<ProjectTrustStatus> {
    let path = config.agent_dir.join("trust.json");
    let _guard = settings_lock();
    // pi writes this file under the same lock.
    crate::file_lock::with_lock(&path, false, || {
        let mut trust = read_json(&path).unwrap_or_else(|| json!({}));
        let object = trust
            .as_object_mut()
            .ok_or_else(|| anyhow!("trust.json is not an object"))?;
        // One entry per folder: reuse the key that is already there, in whatever
        // spelling it was written, instead of adding a second one for the same path.
        let canonical = crate::project::canonical(cwd);
        let wanted = trust_comparison_key(&canonical);
        let key = object
            .keys()
            .find(|key| trust_comparison_key(Path::new(key)) == wanted)
            .cloned()
            .unwrap_or_else(|| trust_key(&canonical));
        object.insert(key, Value::Bool(trusted));
        write_json_atomic(&path, &trust, 0o600)?;
        Ok(project_trust(config, cwd))
    })
}

pub fn write_json_atomic(path: &Path, value: &Value, mode: u32) -> Result<()> {
    // Windows has no POSIX mode: the new file inherits the directory's ACL.
    #[cfg(not(unix))]
    let _ = mode;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let bytes = serde_json::to_vec_pretty(value)?;
    let temp = path.with_file_name(format!(
        ".{}-{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("settings"),
        uuid::Uuid::new_v4()
    ));
    {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(mode));
        }
        file.write_all(&bytes)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
    }
    // Windows refuses to replace a file another process has open, so this can
    // fail where POSIX replaces atomically; the temp file stays behind then.
    fs::rename(&temp, path)?;
    Ok(())
}

pub fn parse_jsonc(text: &str) -> Result<Value> {
    // Same entry as `read_json`: a BOM from a Windows editor parses too.
    crate::models::parse_json_text(text).ok_or_else(|| anyhow::anyhow!("invalid JSON"))
}

/// `mcp.json` is strict JSON, as pi's SDK reads it: only a single leading
/// byte-order mark is dropped, so a file a Windows editor saved still parses.
pub fn parse_mcp_json(text: &str) -> Option<Value> {
    serde_json::from_str(text.strip_prefix('\u{feff}').unwrap_or(text)).ok()
}

pub fn read_text(path: &Path) -> Result<String> {
    Ok(fs::read_to_string(path)?)
}

pub fn home_dir() -> Option<PathBuf> {
    crate::config::home_dir()
}

#[cfg(test)]
mod trust_tests {
    use super::*;

    fn trust_config(temp: &tempfile::TempDir) -> Config {
        Config::new(Some(temp.path().join("agent")), None).unwrap()
    }

    #[test]
    fn mcp_json_drops_one_leading_byte_order_mark() {
        assert!(parse_mcp_json("\u{feff}{\"mcpServers\":{}}").is_some());
        assert!(parse_mcp_json("{\"mcpServers\":{}}").is_some());
        // Only one: a second mark is a syntax error, as pi's SDK reads it.
        assert!(parse_mcp_json("\u{feff}\u{feff}{\"mcpServers\":{}}").is_none());
        // Strict JSON: a comment is not accepted.
        assert!(parse_mcp_json("{\"mcpServers\":{}} // x").is_none());
    }

    #[test]
    fn a_decision_is_keyed_the_way_pi_keys_it() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();
        let config = trust_config(&temp);

        let status = set_project_trust(&config, &cwd, true).unwrap();
        assert!(status.trusted);
        let trust = read_json(&config.agent_dir.join("trust.json")).unwrap();
        let keys: Vec<&String> = trust.as_object().unwrap().keys().collect();
        assert_eq!(keys, vec![&trust_key(&crate::project::canonical(&cwd))]);

        // The same folder again replaces the entry, it does not add one.
        set_project_trust(&config, &cwd, false).unwrap();
        let trust = read_json(&config.agent_dir.join("trust.json")).unwrap();
        assert_eq!(trust.as_object().unwrap().len(), 1);
        assert_eq!(project_trust(&config, &cwd).trusted, false);
    }

    /// An entry an older pi-star wrote in the extended-length form still decides.
    #[cfg(windows)]
    #[test]
    fn a_verbatim_entry_still_decides_and_is_replaced() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();
        let config = trust_config(&temp);
        fs::create_dir_all(&config.agent_dir).unwrap();
        let verbatim = crate::project::canonical(&cwd)
            .to_string_lossy()
            .into_owned();
        assert!(verbatim.starts_with("\\\\?\\"));
        fs::write(
            config.agent_dir.join("trust.json"),
            json!({ verbatim.clone(): true }).to_string(),
        )
        .unwrap();

        let status = project_trust(&config, &cwd);
        assert_eq!(status.trusted, true);
        assert_eq!(status.decision_path.as_deref(), Some(verbatim.as_str()));

        set_project_trust(&config, &cwd, false).unwrap();
        let trust = read_json(&config.agent_dir.join("trust.json")).unwrap();
        assert_eq!(trust.as_object().unwrap().len(), 1);
        assert_eq!(trust[verbatim], json!(false));
    }

    #[test]
    fn every_pi_resource_requires_trust() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();
        assert!(!has_trust_requiring_project_resources(&cwd));

        for entry in TRUST_REQUIRING_PROJECT_ENTRIES {
            let path = cwd.join(".pi").join(entry);
            if entry.contains('.') {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(&path, "").unwrap();
            } else {
                fs::create_dir_all(&path).unwrap();
            }
            assert!(
                has_trust_requiring_project_resources(&cwd),
                "{entry} must require trust"
            );
            if path.is_dir() {
                fs::remove_dir_all(&path).unwrap();
            } else {
                fs::remove_file(&path).unwrap();
            }
            assert!(!has_trust_requiring_project_resources(&cwd));
        }
    }

    #[test]
    fn agents_skills_in_the_folder_or_an_ancestor_requires_trust() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = temp.path().join("repo").join("nested");
        fs::create_dir_all(&cwd).unwrap();
        assert!(!has_trust_requiring_project_resources(&cwd));

        let project_skills = temp.path().join("repo").join(".agents").join("skills");
        fs::create_dir_all(&project_skills).unwrap();
        assert!(has_trust_requiring_project_resources(&cwd));
        fs::remove_dir_all(&project_skills).unwrap();
        assert!(!has_trust_requiring_project_resources(&cwd));

        let own_skills = cwd.join(".agents").join("skills");
        fs::create_dir_all(&own_skills).unwrap();
        assert!(has_trust_requiring_project_resources(&cwd));
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;

    fn config(dir: &Path) -> Config {
        Config::new(Some(dir.to_path_buf()), None).unwrap()
    }

    #[test]
    fn retry_defaults_match_pi() {
        let temp = tempfile::tempdir().unwrap();
        let retry = retry_settings(&config(temp.path()));
        assert!(retry.enabled);
        assert_eq!(retry.max_retries, 3);
        assert_eq!(retry.base_delay_ms, 2_000);
        assert_eq!(retry.max_agent_delay_ms, 60_000);
        // pi keeps provider retries off by default.
        assert_eq!(retry.provider_max_retries, 0);
        assert_eq!(retry.provider_max_retry_delay_ms, 60_000);
    }

    #[test]
    fn a_project_overrides_only_the_retry_keys_it_sets() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("settings.json"),
            json!({"retry": {
                "maxRetries": 5,
                "baseDelayMs": 1_000,
                "provider": {"maxRetries": 2}
            }})
            .to_string(),
        )
        .unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(cwd.join(".pi")).unwrap();
        fs::write(
            cwd.join(".pi").join("settings.json"),
            json!({"retry": {"enabled": false, "maxAgentDelayMs": 5_000}}).to_string(),
        )
        .unwrap();

        let retry = effective_retry_settings(&config(temp.path()), &cwd);
        assert!(!retry.enabled);
        assert_eq!(retry.max_retries, 5);
        assert_eq!(retry.base_delay_ms, 1_000);
        assert_eq!(retry.max_agent_delay_ms, 5_000);
        assert_eq!(retry.provider_max_retries, 2);
        assert_eq!(retry.provider_max_retry_delay_ms, 60_000);
    }

    #[test]
    fn invalid_retry_numbers_keep_the_default() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("settings.json"),
            json!({"retry": {
                "enabled": "yes",
                "maxRetries": -1,
                "baseDelayMs": "soon",
                "provider": {"maxRetries": 1.6}
            }})
            .to_string(),
        )
        .unwrap();
        let retry = retry_settings(&config(temp.path()));
        assert!(retry.enabled);
        assert_eq!(retry.max_retries, 3);
        assert_eq!(retry.base_delay_ms, 2_000);
        assert_eq!(retry.provider_max_retries, 2, "1.6 rounds to 2");
    }
}

#[cfg(test)]
mod tools_tests {
    use super::*;

    fn names(items: &[&str]) -> Vec<String> {
        items.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn builtin_tools_resolve_pi_defaults_and_modifiers() {
        assert_eq!(
            builtin_tools_of(None, false),
            names(&["read", "edit", "write", "bash"])
        );
        // An empty list is a choice: no tools, not pi's defaults.
        assert_eq!(builtin_tools_of(Some(&[]), false), Vec::<String>::new());
        let plain = names(&["read", "grep", "+codemode"]);
        assert_eq!(
            builtin_tools_of(Some(&plain), false),
            names(&["read", "grep"])
        );
        let modifiers = names(&["-edit", "-write", "+ls"]);
        assert_eq!(
            builtin_tools_of(Some(&modifiers), false),
            names(&["read", "ls", "bash"])
        );
        // Windows counts either shell name for the one bash slot.
        let powershell = names(&["read", "powershell"]);
        assert_eq!(
            builtin_tools_of(Some(&powershell), true),
            names(&["read", "bash"])
        );
    }

    #[test]
    fn writing_builtin_tools_keeps_other_entries_and_pi_defaults() {
        // Selecting pi's defaults alone removes the key.
        assert_eq!(
            with_builtin_tools(None, &names(&["read", "bash", "edit", "write"]), false),
            None
        );
        // A subset is written against the defaults, with +codemode kept.
        let entries = names(&["+codemode"]);
        assert_eq!(
            with_builtin_tools(Some(&entries), &names(&["read"]), false),
            Some(names(&["+codemode", "-bash", "-edit", "-write"]))
        );
        // Beside another plain name, the built-ins are plain names too.
        let entries = names(&["mcp__docs__search"]);
        assert_eq!(
            with_builtin_tools(Some(&entries), &names(&["read", "grep"]), false),
            Some(names(&["read", "grep", "mcp__docs__search"]))
        );
        // A Windows list with powershell keeps that shell when bash is selected.
        let entries = names(&["read", "powershell", "edit", "write"]);
        assert_eq!(
            with_builtin_tools(Some(&entries), &names(&["read", "bash"]), true),
            Some(names(&["-bash", "-edit", "-write", "+powershell"]))
        );
    }
}

// ---------------------------------------------------------------------------
// pi's global `httpProxy` (Settings › Network proxy)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProxySources {
    /// Where the HTTP proxy comes from: an environment variable's name,
    /// `settings`, or `direct`.
    pub http: String,
    pub https: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProxySettings {
    pub enabled: bool,
    /// The saved address without credentials, which never leave the server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_address: Option<String>,
    pub sources: HttpProxySources,
}

/// A proxy URL the HTTP clients accept, normalized (`socks:` → `socks5:`).
pub fn parse_proxy_url(value: &str) -> Option<String> {
    pi_star_ai::http::parse_proxy_url(value)
}

/// The saved `httpProxy`, when it is a URL the HTTP clients accept.
pub fn http_proxy(config: &Config) -> Option<String> {
    read_settings(config)
        .get("httpProxy")
        .and_then(Value::as_str)
        .and_then(pi_star_ai::http::parse_proxy_url)
}

/// Apply the saved proxy to new HTTP clients. Called at startup and after a
/// save; an environment variable still wins per protocol.
pub fn apply_http_proxy(config: &Config) {
    pi_star_ai::http::set_settings_http_proxy(http_proxy(config));
}

/// Whether a proxy environment variable names a proxy. Those win over the
/// settings file, as they do for pi.
pub fn proxy_environment_set() -> bool {
    [
        "http_proxy",
        "HTTP_PROXY",
        "https_proxy",
        "HTTPS_PROXY",
        "all_proxy",
        "ALL_PROXY",
    ]
    .iter()
    .any(|key| std::env::var_os(key).is_some())
}

fn proxy_env_source(protocol: &str) -> Option<String> {
    let upper = format!("{}_PROXY", protocol.to_uppercase());
    let lower = format!("{protocol}_proxy");
    [lower, upper]
        .into_iter()
        .find(|key| std::env::var_os(key).is_some())
}

fn proxy_source(protocol: &str, from_settings: bool) -> String {
    match proxy_env_source(protocol) {
        Some(key) => key,
        None if from_settings => "settings".to_string(),
        None => "direct".to_string(),
    }
}

pub fn http_proxy_settings(config: &Config) -> HttpProxySettings {
    let saved = http_proxy(config);
    let display_address = saved.as_deref().and_then(|value| {
        let url = pi_star_ai::http::Url::parse(value).ok()?;
        let host = url.host_str()?;
        let port = url
            .port()
            .map(|port| format!(":{port}"))
            .unwrap_or_default();
        Some(format!("{}://{host}{port}", url.scheme()))
    });
    HttpProxySettings {
        enabled: saved.is_some(),
        display_address,
        sources: HttpProxySources {
            http: proxy_source("http", saved.is_some()),
            https: proxy_source("https", saved.is_some()),
        },
    }
}

/// Save or remove the global `httpProxy` and apply it to new clients.
pub fn write_http_proxy(config: &Config, proxy: Option<&str>) -> Result<HttpProxySettings> {
    let normalized = match proxy {
        Some(value) => Some(
            pi_star_ai::http::parse_proxy_url(value).ok_or_else(|| anyhow!("Invalid proxy URL"))?,
        ),
        None => None,
    };
    update_settings(config, |settings| {
        match &normalized {
            Some(value) => {
                settings.insert("httpProxy".into(), Value::String(value.clone()));
            }
            None => {
                settings.remove("httpProxy");
            }
        }
        Ok(())
    })?;
    pi_star_ai::http::set_settings_http_proxy(normalized);
    Ok(http_proxy_settings(config))
}

#[cfg(test)]
mod proxy_tests {
    use super::*;

    fn config(dir: &Path) -> Config {
        Config::new(Some(dir.to_path_buf()), None).unwrap()
    }

    #[test]
    fn http_proxy_settings_read_the_global_key_without_credentials() {
        let temp = tempfile::tempdir().unwrap();
        let config = config(temp.path());
        write_http_proxy(&config, Some("socks://user:secret@127.0.0.1:1080")).unwrap();
        let settings = http_proxy_settings(&config);
        assert!(settings.enabled);
        // The display address drops the credentials; the saved URL keeps them.
        assert_eq!(
            settings.display_address.as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
        assert_eq!(
            read_settings(&config)["httpProxy"],
            "socks5://user:secret@127.0.0.1:1080"
        );
        // Switching off removes the key.
        write_http_proxy(&config, None).unwrap();
        assert!(!http_proxy_settings(&config).enabled);
        assert!(read_settings(&config).get("httpProxy").is_none());
    }

    #[test]
    fn an_invalid_proxy_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let config = config(temp.path());
        assert!(write_http_proxy(&config, Some("ftp://proxy:21")).is_err());
        assert!(write_http_proxy(&config, Some("http://proxy:8080/pac.js")).is_err());
        assert!(read_settings(&config).get("httpProxy").is_none());
    }
}

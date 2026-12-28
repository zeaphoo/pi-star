use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use anyhow::Result;
use globset::Glob;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::Config;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDef {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub api: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    pub reasoning: bool,
    #[serde(default)]
    pub input: Vec<String>,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub max_tokens: Option<u64>,
    #[serde(default)]
    pub cost: Value,
    #[serde(default)]
    pub thinking_level_map: BTreeMap<String, Value>,
    #[serde(default)]
    pub compat: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelListItem {
    pub id: String,
    pub name: String,
    pub provider: String,
    /// The provider's display name, as the selector labels its group.
    pub provider_name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub input: Vec<String>,
    /// The context window pi resolves for this model, catalog plus models.json.
    /// Absent when nothing declares one; the Models panel then leaves its
    /// override box blank.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsData {
    pub models: BTreeMap<String, String>,
    pub model_list: Vec<ModelListItem>,
    pub default_model: Option<DefaultModel>,
    pub default_thinking_level: Option<String>,
    pub saved_default_thinking_level: Option<String>,
    pub thinking_levels: BTreeMap<String, Vec<String>>,
    pub thinking_level_maps: BTreeMap<String, BTreeMap<String, Value>>,
    pub thinking_level_pins: BTreeMap<String, Value>,
    /// True when `enabledModels` narrows the list.
    pub is_scoped: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultModel {
    pub provider: String,
    pub model_id: String,
}

/// pi's `getSupportedThinkingLevels`: what the selected model actually offers.
/// A reasoning model takes off…high unless the catalog maps one to `null`;
/// xhigh and max are opt-in, offered only when `thinkingLevelMap` names them.
fn supported_thinking_levels(def: &ModelDef) -> Vec<String> {
    if !def.reasoning {
        return vec!["off".to_string()];
    }
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|level| match def.thinking_level_map.get(*level) {
            Some(Value::Null) => false,
            Some(_) => true,
            None => !matches!(*level, "xhigh" | "max"),
        })
        .map(str::to_owned)
        .collect()
}

pub fn load_models(config: &Config, scope_all: bool) -> Result<ModelsData> {
    let settings = read_json(&config.settings_path()).unwrap_or(Value::Null);
    let custom_names = custom_provider_names(config);
    let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
    let defs = model_defs(config)?;
    Ok(load_models_with(
        scope_all,
        &settings,
        &auth,
        &custom_names,
        &defs,
    ))
}

/// Both the scoped and all-models views from one parse of the model files.
pub fn load_models_pair(config: &Config) -> Result<(ModelsData, ModelsData)> {
    let settings = read_json(&config.settings_path()).unwrap_or(Value::Null);
    let custom_names = custom_provider_names(config);
    let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
    let defs = model_defs(config)?;
    let scoped = load_models_with(false, &settings, &auth, &custom_names, &defs);
    let all = load_models_with(true, &settings, &auth, &custom_names, &defs);
    Ok((scoped, all))
}

fn load_models_with(
    scope_all: bool,
    settings: &Value,
    auth: &Value,
    custom_names: &BTreeMap<String, String>,
    defs: &HashMap<String, ModelDef>,
) -> ModelsData {
    let enabled = settings
        .get("enabledModels")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .filter(|patterns| !patterns.is_empty())
        .filter(|_| !scope_all);
    let refs = defs
        .values()
        .map(|def| format!("{}/{}", def.provider, def.id))
        .collect::<Vec<_>>();
    let scope = enabled
        .as_deref()
        .filter(|patterns| !patterns.is_empty())
        .map(|patterns| enabled_model_refs(patterns, &refs));
    let mut list = Vec::new();
    let mut models = BTreeMap::new();
    let mut thinking_levels = BTreeMap::new();
    let mut thinking_level_maps = BTreeMap::new();
    // The references a scope matches (`provider/model`) and the keys the client
    // looks names and levels up by (`provider:model`) are spelled differently;
    // pi's own models endpoint uses both, so pi-star must too.
    let mut visible_refs: Vec<String> = Vec::new();
    for def in defs.values() {
        // pi only lists models of providers it can authenticate; pi-star must
        // match, or the selector offers catalog models whose requests fail.
        if !provider_available(def, auth) {
            continue;
        }
        let reference = format!("{}/{}", def.provider, def.id);
        if let Some(scope) = &scope {
            if !scope.contains(&reference) {
                continue;
            }
        }
        let key = format!("{}:{}", def.provider, def.id);
        models.insert(key.clone(), def.name.clone());
        thinking_levels.insert(key.clone(), supported_thinking_levels(def));
        if !def.thinking_level_map.is_empty() {
            thinking_level_maps.insert(key, def.thinking_level_map.clone());
        }
        visible_refs.push(reference);
        list.push(ModelListItem {
            id: def.id.clone(),
            name: def.name.clone(),
            provider: def.provider.clone(),
            provider_name: custom_names
                .get(&def.provider)
                .cloned()
                .unwrap_or_else(|| provider_display_name(&def.provider)),
            input: def.input.clone(),
            context_window: def.context_window,
        });
    }
    list.sort_by(|a, b| {
        a.provider
            .cmp(&b.provider)
            .then_with(|| a.name.cmp(&b.name))
    });
    let default_provider = settings.get("defaultProvider").and_then(Value::as_str);
    let default_model_id = settings.get("defaultModel").and_then(Value::as_str);
    let default_model = default_provider
        .zip(default_model_id)
        .and_then(|(provider, model_id)| {
            let key = format!("{provider}:{model_id}");
            models.contains_key(&key).then(|| DefaultModel {
                provider: provider.to_string(),
                model_id: model_id.to_string(),
            })
        })
        .or_else(|| {
            list.first().map(|model| DefaultModel {
                provider: model.provider.clone(),
                model_id: model.id.clone(),
            })
        });
    let saved_default = settings
        .get("defaultThinkingLevel")
        .and_then(Value::as_str)
        .map(str::to_owned);
    // A missing key is not "off": pi falls back to medium, and the UI shows the
    // level new chats will actually start at. The star still marks only a saved pick.
    let default_thinking_level = saved_default
        .clone()
        .unwrap_or_else(|| "medium".to_string());
    let thinking_level_pins = thinking_pins(enabled.as_deref(), &visible_refs);
    ModelsData {
        models,
        model_list: list,
        default_model,
        default_thinking_level: Some(default_thinking_level),
        saved_default_thinking_level: saved_default,
        thinking_levels,
        thinking_level_maps,
        thinking_level_pins,
        is_scoped: enabled.is_some() && !scope_all,
    }
}

/// A `:level` suffix on an `enabledModels` pattern pins that reasoning level.
fn split_thinking_pin(pattern: &str) -> (&str, Option<&str>) {
    match pattern.rsplit_once(':') {
        Some((base, level))
            if matches!(
                level,
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ) =>
        {
            (base, Some(level))
        }
        _ => (pattern, None),
    }
}

fn thinking_pins(patterns: Option<&[String]>, refs: &[String]) -> BTreeMap<String, Value> {
    let mut pins = BTreeMap::new();
    for pattern in patterns.unwrap_or_default() {
        let (base, level) = split_thinking_pin(pattern);
        let Some(level) = level else { continue };
        for reference in refs {
            if matches_pattern(base, reference) {
                pins.insert(reference.clone(), Value::String(level.to_string()));
            }
        }
    }
    pins
}

/// Whether a model's provider has a credential pi-star can send: one pi wrote
/// to auth.json (api key or OAuth), a key models.json carries, or the
/// provider's environment API key. Unauthenticated catalog providers stay out
/// of the selector, as they do in pi.
fn provider_available(def: &ModelDef, auth: &Value) -> bool {
    if def
        .api_key
        .as_deref()
        .is_some_and(|key| !key.trim().is_empty())
    {
        return true;
    }
    if auth.get(&def.provider).is_some() {
        return true;
    }
    provider_env_configured(&def.provider)
}

/// Environment variable names pi's runtime accepts for a provider API key.
/// Mirrors `getApiKeyEnvVars()` in `@earendil-works/pi-ai`; a provider absent
/// here has no environment-based credential.
pub fn provider_env_api_key_vars(id: &str) -> &'static [&'static str] {
    match id {
        "github-copilot" => &["COPILOT_GITHUB_TOKEN"],
        "anthropic" => &[
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_OAUTH_TOKEN",
            "ANTHROPIC_API_KEY",
        ],
        "ant-ling" => &["ANT_LING_API_KEY"],
        "qwen-token-plan" | "qwen-token-plan-individual" => &["QWEN_TOKEN_PLAN_API_KEY"],
        "qwen-token-plan-cn" => &["QWEN_TOKEN_PLAN_CN_API_KEY"],
        "qwen-token-plan-individual-cn" => &[
            "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
            "QWEN_TOKEN_PLAN_CN_API_KEY",
        ],
        "openai" => &["OPENAI_API_KEY"],
        "azure" => &["AZURE_OPENAI_API_KEY"],
        "nvidia" => &["NVIDIA_API_KEY"],
        "deepseek" => &["DEEPSEEK_API_KEY"],
        "google" => &["GEMINI_API_KEY"],
        "google-vertex" => &["GOOGLE_CLOUD_API_KEY"],
        "groq" => &["GROQ_API_KEY"],
        "cerebras" => &["CEREBRAS_API_KEY"],
        "xai" => &["XAI_API_KEY"],
        "typesafe" => &["TYPESAFE_API_KEY"],
        "radius" => &["RADIUS_API_KEY"],
        "openrouter" => &["OPENROUTER_API_KEY"],
        "vercel-ai-gateway" => &["AI_GATEWAY_API_KEY"],
        "zai" => &["ZAI_API_KEY"],
        "zai-coding-cn" => &["ZAI_CODING_CN_API_KEY"],
        "mistral" => &["MISTRAL_API_KEY"],
        "minimax" => &["MINIMAX_API_KEY"],
        "minimax-cn" => &["MINIMAX_CN_API_KEY"],
        "moonshotai" | "moonshotai-cn" => &["MOONSHOT_API_KEY"],
        "huggingface" => &["HF_TOKEN"],
        "fireworks" => &["FIREWORKS_API_KEY"],
        "together" => &["TOGETHER_API_KEY"],
        "baseten" => &["BASETEN_API_KEY"],
        "opencode" | "opencode-go" => &["OPENCODE_API_KEY"],
        "kimi-coding" => &["KIMI_API_KEY"],
        "meta" => &["META_API_KEY"],
        "cloudflare-workers-ai" | "cloudflare-ai-gateway" => &["CLOUDFLARE_API_KEY"],
        "xiaomi" => &["XIAOMI_API_KEY"],
        "xiaomi-token-plan-cn" => &["XIAOMI_TOKEN_PLAN_CN_API_KEY"],
        "xiaomi-token-plan-ams" => &["XIAOMI_TOKEN_PLAN_AMS_API_KEY"],
        "xiaomi-token-plan-sgp" => &["XIAOMI_TOKEN_PLAN_SGP_API_KEY"],
        _ => &[],
    }
}

/// Whether the provider has an ambient credential in this process's
/// environment. Bedrock's IAM selectors count as a credential, as they do in
/// pi; Vertex ADC files are left to pi itself.
pub fn provider_env_configured(id: &str) -> bool {
    if provider_env_api_key_vars(id)
        .iter()
        .any(|name| std::env::var_os(name).is_some())
    {
        return true;
    }
    id == "amazon-bedrock"
        && [
            "AWS_PROFILE",
            "AWS_ACCESS_KEY_ID",
            "AWS_BEARER_TOKEN_BEDROCK",
            "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
            "AWS_CONTAINER_CREDENTIALS_FULL_URI",
            "AWS_WEB_IDENTITY_TOKEN_FILE",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
}

/// Whether an `auth.json` entry's key resolves to a value a request could send.
///
/// pi reads `key` as pi's own config value: a `!command` runs through the
/// shell and uses its first line of stdout, `$VAR` / `${VAR}` references read
/// the environment, and anything else is a literal. A `!command` that fails,
/// prints nothing, or a reference to an unset variable leaves the provider
/// unconfigured — requests fail with its own "No API key found" (pi #12164) —
/// but the stored credential is still there to be found and disconnected.
///
/// Command results are cached for this process's lifetime, as pi's
/// `resolve-config-value` does: the panel asks on every open, and a key
/// command that reads a password manager is not free.
pub fn stored_key_resolves(entry: &Value) -> Option<bool> {
    if entry.get("type").and_then(Value::as_str) != Some("api_key") {
        // An OAuth credential resolves through its token fields, not a key.
        return Some(true);
    }
    let key = entry.get("key").and_then(Value::as_str)?;
    Some(resolve_config_value(key).is_some())
}

/// A stored credential as a request needs it: `!command` runs and its stdout is
/// the key, `$VAR`/`${VAR}` are read from the environment (`$$` and `$!` escape
/// a literal), anything else is the key itself. This is pi's
/// `resolveConfigValue`, and the Rust engine has to do it too — sending the
/// template itself gets the provider's 401.
pub fn resolve_config_value(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if let Some(command) = raw.strip_prefix('!') {
        return key_command_output_cached(command);
    }
    expand_env_template(raw)
}

static KEY_COMMAND_CACHE: Lazy<parking_lot::Mutex<HashMap<String, Option<String>>>> =
    Lazy::new(|| parking_lot::Mutex::new(HashMap::new()));

fn key_command_output_cached(command: &str) -> Option<String> {
    if let Some(cached) = KEY_COMMAND_CACHE.lock().get(command) {
        return cached.clone();
    }
    let resolved = key_command_output(command);
    KEY_COMMAND_CACHE
        .lock()
        .insert(command.to_string(), resolved.clone());
    resolved
}

/// `sh -c command`, or `cmd /C` on Windows, with pi's 10 second deadline.
fn key_command_output(command: &str) -> Option<String> {
    let mut process = if cfg!(windows) {
        let mut process = std::process::Command::new("cmd");
        process.arg("/C").arg(command);
        process
    } else {
        let mut process = std::process::Command::new("sh");
        process.arg("-c").arg(command);
        process
    };
    process.env("LC_ALL", "C");
    crate::sanitize_std_command(&mut process);
    let output = pi_star_tools::utils::process::output_with_timeout(
        &mut process,
        std::time::Duration::from_secs(10),
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!value.is_empty()).then_some(value)
}

/// `$VAR` / `${VAR}` interpolation, as pi's `parseConfigValueTemplate` reads it.
fn expand_env_template(raw: &str) -> Option<String> {
    let chars = raw.chars().collect::<Vec<_>>();
    let mut out = String::with_capacity(raw.len());
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch != '$' {
            out.push(ch);
            index += 1;
            continue;
        }
        match chars.get(index + 1) {
            Some('$') | Some('!') => {
                out.push(chars[index + 1]);
                index += 2;
            }
            Some('{') => {
                let Some(end) = chars[index + 2..].iter().position(|ch| *ch == '}') else {
                    out.push('$');
                    index += 1;
                    continue;
                };
                let end = index + 2 + end;
                let name = chars[index + 2..end].iter().collect::<String>();
                if is_env_name(&name) {
                    out.push_str(&std::env::var(&name).ok()?);
                } else {
                    out.extend(&chars[index..=end]);
                }
                index = end + 1;
            }
            _ => {
                // The longest name pi accepts: a letter or `_`, then word chars.
                let mut end = index + 1;
                while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_')
                {
                    end += 1;
                }
                let name = chars[index + 1..end].iter().collect::<String>();
                if is_env_name(&name) {
                    out.push_str(&std::env::var(&name).ok()?);
                    index = end;
                } else {
                    out.push('$');
                    index += 1;
                }
            }
        }
    }
    Some(out)
}

fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

/// `name` of each models.json provider: what the panel and selector show instead
/// of the id.
pub fn custom_provider_names(config: &Config) -> BTreeMap<String, String> {
    read_json(&config.models_path())
        .and_then(|value| {
            value
                .get("providers")
                .and_then(Value::as_object)
                .map(|providers| {
                    providers
                        .iter()
                        .filter_map(|(id, provider)| {
                            provider
                                .get("name")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|name| !name.is_empty())
                                .map(|name| (id.clone(), name.to_string()))
                        })
                        .collect()
                })
        })
        .unwrap_or_default()
}

/// One of pi's built-in providers, in the order its runtime lists them.
/// Mirrors `@earendil-works/pi-ai` 1.5.0's `builtinProviders()` (the version
/// pi-web v0.15.0 pins). `api_key_login` and `oauth_name` come from the
/// provider's declared `auth`, never from a hardcoded id list; `model_count`
/// is its static chat-model count.
#[derive(Debug, Clone, Copy)]
pub struct BuiltinProvider {
    pub id: &'static str,
    pub name: &'static str,
    pub api_key_login: bool,
    pub oauth_name: Option<&'static str>,
    pub model_count: usize,
}

pub const BUILTIN_PROVIDERS: &[BuiltinProvider] = &[
    BuiltinProvider {
        id: "amazon-bedrock",
        name: "Amazon Bedrock",
        api_key_login: true,
        oauth_name: None,
        model_count: 197,
    },
    BuiltinProvider {
        id: "ant-ling",
        name: "Ant Ling",
        api_key_login: true,
        oauth_name: None,
        model_count: 3,
    },
    BuiltinProvider {
        id: "anthropic",
        name: "Anthropic",
        api_key_login: true,
        oauth_name: Some("Anthropic (Claude Pro/Max)"),
        model_count: 17,
    },
    BuiltinProvider {
        id: "azure",
        name: "Azure",
        api_key_login: true,
        oauth_name: None,
        model_count: 45,
    },
    BuiltinProvider {
        id: "baseten",
        name: "Baseten",
        api_key_login: true,
        oauth_name: None,
        model_count: 14,
    },
    BuiltinProvider {
        id: "cerebras",
        name: "Cerebras",
        api_key_login: true,
        oauth_name: None,
        model_count: 2,
    },
    BuiltinProvider {
        id: "cloudflare-ai-gateway",
        name: "Cloudflare AI Gateway",
        api_key_login: true,
        oauth_name: None,
        model_count: 59,
    },
    BuiltinProvider {
        id: "cloudflare-workers-ai",
        name: "Cloudflare Workers AI",
        api_key_login: true,
        oauth_name: None,
        model_count: 19,
    },
    BuiltinProvider {
        id: "deepseek",
        name: "DeepSeek",
        api_key_login: true,
        oauth_name: None,
        model_count: 2,
    },
    BuiltinProvider {
        id: "fireworks",
        name: "Fireworks",
        api_key_login: true,
        oauth_name: None,
        model_count: 29,
    },
    BuiltinProvider {
        id: "github-copilot",
        name: "GitHub Copilot",
        api_key_login: true,
        oauth_name: Some("GitHub Copilot"),
        model_count: 27,
    },
    BuiltinProvider {
        id: "google",
        name: "Google",
        api_key_login: true,
        oauth_name: None,
        model_count: 23,
    },
    BuiltinProvider {
        id: "google-vertex",
        name: "Google Vertex AI",
        api_key_login: true,
        oauth_name: None,
        model_count: 13,
    },
    BuiltinProvider {
        id: "groq",
        name: "Groq",
        api_key_login: true,
        oauth_name: None,
        model_count: 7,
    },
    BuiltinProvider {
        id: "huggingface",
        name: "Hugging Face",
        api_key_login: true,
        oauth_name: None,
        model_count: 78,
    },
    BuiltinProvider {
        id: "kimi-coding",
        name: "Kimi For Coding",
        api_key_login: true,
        oauth_name: Some("Kimi Code (subscription)"),
        model_count: 6,
    },
    BuiltinProvider {
        id: "meta",
        name: "Meta",
        api_key_login: true,
        oauth_name: Some("Meta (Muse subscription)"),
        model_count: 6,
    },
    BuiltinProvider {
        id: "minimax",
        name: "MiniMax",
        api_key_login: true,
        oauth_name: None,
        model_count: 4,
    },
    BuiltinProvider {
        id: "minimax-cn",
        name: "MiniMax CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 4,
    },
    BuiltinProvider {
        id: "mistral",
        name: "Mistral",
        api_key_login: true,
        oauth_name: None,
        model_count: 34,
    },
    BuiltinProvider {
        id: "moonshotai",
        name: "Moonshot AI",
        api_key_login: true,
        oauth_name: None,
        model_count: 6,
    },
    BuiltinProvider {
        id: "moonshotai-cn",
        name: "Moonshot AI CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 6,
    },
    BuiltinProvider {
        id: "nvidia",
        name: "NVIDIA",
        api_key_login: true,
        oauth_name: None,
        model_count: 21,
    },
    BuiltinProvider {
        id: "openai",
        name: "OpenAI",
        api_key_login: true,
        oauth_name: Some("OpenAI (ChatGPT subscription)"),
        model_count: 44,
    },
    BuiltinProvider {
        id: "openai-codex",
        name: "OpenAI Codex (legacy)",
        api_key_login: false,
        oauth_name: Some("ChatGPT Plus/Pro (legacy)"),
        model_count: 8,
    },
    BuiltinProvider {
        id: "opencode",
        name: "OpenCode Zen",
        api_key_login: true,
        oauth_name: None,
        model_count: 79,
    },
    BuiltinProvider {
        id: "opencode-go",
        name: "OpenCode Go",
        api_key_login: true,
        oauth_name: None,
        model_count: 30,
    },
    BuiltinProvider {
        id: "openrouter",
        name: "OpenRouter",
        api_key_login: true,
        oauth_name: Some("OpenRouter OAuth"),
        model_count: 388,
    },
    BuiltinProvider {
        id: "qwen-token-plan",
        name: "Qwen Token Plan",
        api_key_login: true,
        oauth_name: None,
        model_count: 21,
    },
    BuiltinProvider {
        id: "qwen-token-plan-cn",
        name: "Qwen Token Plan CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 21,
    },
    BuiltinProvider {
        id: "qwen-token-plan-individual",
        name: "Qwen Token Plan Individual",
        api_key_login: true,
        oauth_name: None,
        model_count: 9,
    },
    BuiltinProvider {
        id: "qwen-token-plan-individual-cn",
        name: "Qwen Token Plan Individual CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 13,
    },
    BuiltinProvider {
        id: "radius",
        name: "Radius",
        api_key_login: true,
        oauth_name: Some("Radius"),
        model_count: 28,
    },
    BuiltinProvider {
        id: "together",
        name: "Together",
        api_key_login: true,
        oauth_name: None,
        model_count: 15,
    },
    BuiltinProvider {
        id: "typesafe",
        name: "TypeSafe",
        api_key_login: true,
        oauth_name: None,
        model_count: 0,
    },
    BuiltinProvider {
        id: "vercel-ai-gateway",
        name: "Vercel AI Gateway",
        api_key_login: true,
        oauth_name: None,
        model_count: 303,
    },
    BuiltinProvider {
        id: "xai",
        name: "xAI",
        api_key_login: true,
        oauth_name: Some("xAI (Grok/X subscription)"),
        model_count: 4,
    },
    BuiltinProvider {
        id: "xiaomi",
        name: "Xiaomi",
        api_key_login: true,
        oauth_name: None,
        model_count: 3,
    },
    BuiltinProvider {
        id: "xiaomi-token-plan-ams",
        name: "Xiaomi Token Plan AMS",
        api_key_login: true,
        oauth_name: None,
        model_count: 2,
    },
    BuiltinProvider {
        id: "xiaomi-token-plan-cn",
        name: "Xiaomi Token Plan CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 2,
    },
    BuiltinProvider {
        id: "xiaomi-token-plan-sgp",
        name: "Xiaomi Token Plan SGP",
        api_key_login: true,
        oauth_name: None,
        model_count: 2,
    },
    BuiltinProvider {
        id: "zai",
        name: "Z.AI",
        api_key_login: true,
        oauth_name: None,
        model_count: 7,
    },
    BuiltinProvider {
        id: "zai-coding-cn",
        name: "Z.AI Coding CN",
        api_key_login: true,
        oauth_name: None,
        model_count: 4,
    },
];

pub fn builtin_provider(id: &str) -> Option<&'static BuiltinProvider> {
    BUILTIN_PROVIDERS.iter().find(|provider| provider.id == id)
}

/// pi's provider display names, as its runtime reports them; a provider
/// models.json added without a `name` falls back to its id.
pub fn provider_display_name(id: &str) -> String {
    builtin_provider(id)
        .map(|provider| provider.name.to_string())
        .unwrap_or_else(|| id.to_string())
}

/// pi-ai's catalog, committed as pi-star's own copy by
/// `scripts/generate-model-catalog.mjs`: every provider's chat models, so a
/// provider that has a key lists its models with no network call and without a
/// pi runtime on disk. A refreshed store and models.json override it below.
static BUILTIN_CATALOG: Lazy<HashMap<String, ModelDef>> = Lazy::new(|| {
    let payload: Value = serde_json::from_str(include_str!("../assets/pi-model-catalog.json"))
        .expect("pi-model-catalog.json is generated by scripts/generate-model-catalog.mjs");
    let mut defs = HashMap::new();
    let Some(providers) = payload.get("providers").and_then(Value::as_object) else {
        return defs;
    };
    for (provider, models) in providers {
        let Some(models) = models.as_array() else {
            continue;
        };
        for model in models {
            if let Some(def) = model_from_catalog(provider, model, &Value::Null) {
                defs.insert(format!("{}/{}", def.provider, def.id), def);
            }
        }
    }
    defs
});

/// How to ask a provider which models its credential can use. Only APIs whose
/// list endpoint pi-star can speak are described: Bedrock and Vertex sign their
/// requests, and Azure lists deployments rather than models.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderEndpoint {
    pub api: String,
    pub base_url: String,
    pub key: String,
}

/// The models endpoint a provider answers for a stored credential, if any.
pub fn provider_endpoint(config: &Config, provider: &str) -> Option<ProviderEndpoint> {
    let models_config = read_json(&config.models_path()).unwrap_or(Value::Null);
    let entry = models_config
        .get("providers")
        .and_then(|providers| providers.get(provider));
    let from_config = |name: &str| {
        entry
            .and_then(|entry| entry.get(name))
            .and_then(Value::as_str)
    };
    let key = from_config("apiKey")
        .and_then(resolve_config_value)
        .or_else(|| credential_key(config, provider))?;
    // A custom provider names its own api and baseUrl; otherwise the catalog's
    // definition of one of its models says how it is spoken to.
    let (api, base_url) = match (from_config("api"), from_config("baseUrl")) {
        (Some(api), Some(base_url)) => (api.to_string(), base_url.to_string()),
        _ => {
            let defs = model_defs(config).ok()?;
            defs.values()
                .find(|def| def.provider == provider && !def.base_url.is_empty())
                .map(|def| (def.api.clone(), def.base_url.clone()))?
        }
    };
    // Only APIs with a list endpoint pi-star can call; Bedrock and Vertex sign
    // their requests, and Azure lists deployments rather than models.
    if !matches!(
        api.as_str(),
        "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai"
    ) {
        return None;
    }
    Some(ProviderEndpoint { api, base_url, key })
}

/// The key a request for `provider` uses right now: models.json's `apiKey` for
/// a custom provider, else the stored credential in auth.json, else an
/// environment variable pi accepts. Read at request time so a key saved while a
/// session is open applies to its next message.
pub fn provider_api_key(config: &Config, provider: &str) -> Option<String> {
    let configured = read_json(&config.models_path())
        .and_then(|models| {
            models
                .get("providers")
                .and_then(|providers| providers.get(provider))
                .and_then(|entry| entry.get("apiKey"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .and_then(|key| resolve_config_value(&key));
    configured.or_else(|| credential_key(config, provider))
}

/// A provider's key, as a request can use it: the stored key or OAuth access
/// token, else an environment variable pi accepts for that provider. A key that
/// is a `!command` or a `$VAR` template is not resolved here — the request would
/// need the same machinery pi's own runtime has, and the catalog still answers.
fn credential_key(config: &Config, provider: &str) -> Option<String> {
    let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
    if let Some(entry) = auth.get(provider) {
        let raw = |value: Option<&Value>| {
            value
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        };
        // An OAuth access token is already the value; a stored key may be a
        // template or a command.
        if let Some(token) = raw(entry.get("access"))
            && entry.get("type").and_then(Value::as_str) == Some("oauth")
        {
            return Some(token);
        }
        if let Some(key) = raw(entry.get("key")).and_then(|key| resolve_config_value(&key)) {
            return Some(key);
        }
    }
    // An environment variable already holds the value; resolving it again would
    // misread a key that contains a `$`.
    provider_env_api_key_vars(provider)
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// One model a provider listed, with the metadata it published alongside the
/// id. Unknown fields are dropped at parse time; the ones pi understands are
/// carried into `models-store.json` so a refresh never loses live limits.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct FetchedModel {
    pub id: String,
    pub name: Option<String>,
    pub context_window: Option<u64>,
    pub max_tokens: Option<u64>,
    pub reasoning: Option<bool>,
    pub input: Option<Vec<String>>,
    pub thinking_level_map: BTreeMap<String, Value>,
    pub cost: Option<Value>,
}

fn positive_u64(value: &Value) -> Option<u64> {
    if let Some(number) = value.as_u64() {
        return (number > 0).then_some(number);
    }
    value
        .as_str()
        .and_then(|text| text.trim().parse::<u64>().ok())
        .filter(|number| *number > 0)
}

fn pointer_u64(value: &Value, pointers: &[&str]) -> Option<u64> {
    pointers
        .iter()
        .find_map(|pointer| value.pointer(pointer).and_then(positive_u64))
}

fn pointer_array<'a>(value: &'a Value, pointers: &[&str]) -> Option<&'a Vec<Value>> {
    pointers
        .iter()
        .find_map(|pointer| value.pointer(pointer).and_then(Value::as_array))
}

fn input_modalities(value: &Value) -> Option<Vec<String>> {
    let raw = pointer_array(
        value,
        &[
            "/modalities/input",
            "/input_modalities",
            "/architecture/input_modalities",
            "/input",
        ],
    )?;
    let mut input = Vec::new();
    for entry in raw {
        let Some(entry) = entry.as_str() else {
            continue;
        };
        let normalized = match entry.trim().to_ascii_lowercase().as_str() {
            "text" => "text",
            other if other.starts_with("image") => "image",
            _ => continue,
        };
        if !input.iter().any(|existing| existing == normalized) {
            input.push(normalized.to_string());
        }
    }
    (!input.is_empty()).then_some(input)
}

fn thinking_level_map_from_effort(value: &Value) -> BTreeMap<String, Value> {
    let Some(efforts) = pointer_array(
        value,
        &[
            "/capabilities/reasoning/effort",
            "/effort/supported_levels",
            "/supported_efforts",
            "/supportedEfforts",
            "/reasoning_levels",
        ],
    ) else {
        return BTreeMap::new();
    };
    let advertised: std::collections::HashSet<&str> = efforts
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .collect();
    const LEVELS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];
    if !LEVELS.iter().any(|level| advertised.contains(level)) {
        return BTreeMap::new();
    }
    let mut map = BTreeMap::new();
    for level in LEVELS {
        if advertised.contains(level) {
            map.insert(level.to_string(), Value::String(level.to_string()));
        } else {
            map.insert(level.to_string(), Value::Null);
        }
    }
    map
}

fn provider_cost(value: &Value) -> Option<Value> {
    let number = |pointer: &str| value.pointer(pointer).and_then(Value::as_f64);
    let input = number("/cost/text/input/price")
        .or_else(|| number("/cost/input"))
        .or_else(|| number("/cost/text/input"));
    let output = number("/cost/text/output/price")
        .or_else(|| number("/cost/output"))
        .or_else(|| number("/cost/text/output"));
    let cache_read = number("/cost/text/input/cache/read")
        .or_else(|| number("/cost/text/cache/read"))
        .or_else(|| number("/cost/cache_read"))
        .or_else(|| number("/cost/cacheRead"));
    let cache_write = number("/cost/text/input/cache/write")
        .or_else(|| number("/cost/text/cache/write"))
        .or_else(|| number("/cost/cache_write"))
        .or_else(|| number("/cost/cacheWrite"));
    let mut cost = serde_json::Map::new();
    if let Some(input) = input {
        cost.insert("input".into(), Value::from(input));
    }
    if let Some(output) = output {
        cost.insert("output".into(), Value::from(output));
    }
    if let Some(cache_read) = cache_read {
        cost.insert("cacheRead".into(), Value::from(cache_read));
    }
    if let Some(cache_write) = cache_write {
        cost.insert("cacheWrite".into(), Value::from(cache_write));
    }
    (!cost.is_empty()).then_some(Value::Object(cost))
}

fn parse_model_capabilities(model: &Value, fetched: &mut FetchedModel) {
    fetched.context_window = pointer_u64(
        model,
        &[
            "/limit/context",
            "/context_length",
            "/contextLength",
            "/context_window",
            "/contextWindow",
            "/max_model_len",
            "/max_input_tokens",
            "/inputTokenLimit",
        ],
    );
    fetched.max_tokens = pointer_u64(
        model,
        &[
            "/limit/output",
            "/max_output_tokens",
            "/maxOutputTokens",
            "/max_completion_tokens",
            "/outputTokenLimit",
        ],
    );
    fetched.reasoning = model
        .pointer("/capabilities/reasoning/supported")
        .and_then(Value::as_bool)
        .or_else(|| {
            model.pointer("/capabilities/reasoning").map(|reasoning| {
                if let Some(flag) = reasoning.as_bool() {
                    flag
                } else if let Some(flag) = reasoning.get("supported").and_then(Value::as_bool) {
                    flag
                } else {
                    reasoning.get("effort").is_some()
                }
            })
        })
        .or_else(|| model.get("reasoning").and_then(Value::as_bool))
        .or_else(|| model.get("supports_reasoning").and_then(Value::as_bool));
    fetched.input = input_modalities(model);
    fetched.thinking_level_map = thinking_level_map_from_effort(model);
    fetched.cost = provider_cost(model);
}

/// Ids and capabilities from a provider's `/models` body. OpenAI and Anthropic
/// answer with `data[]`, Gemini with `models[]` whose names carry a `models/`
/// prefix. Listings that publish limits, reasoning effort and prices (such as
/// OpenCode or OpenRouter) keep them; gateways that return only ids still work.
pub fn parse_models_response(api: &str, payload: &Value) -> Vec<FetchedModel> {
    let mut models = Vec::new();
    if api == "google-generative-ai" {
        for model in payload
            .get("models")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(name) = model.get("name").and_then(Value::as_str) else {
                continue;
            };
            let id = name.strip_prefix("models/").unwrap_or(name);
            if id.is_empty() {
                continue;
            }
            let mut fetched = FetchedModel {
                id: id.to_string(),
                name: model
                    .get("displayName")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                ..FetchedModel::default()
            };
            parse_model_capabilities(model, &mut fetched);
            models.push(fetched);
        }
        return models;
    }
    let items: Vec<&Value> = payload
        .as_array()
        .map(|items| items.iter().collect())
        .unwrap_or_else(|| {
            payload
                .get("data")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .collect()
        });
    for model in items {
        let Some(id) = model
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        if let Some(kind) = model.get("type").and_then(Value::as_str) {
            if matches!(
                kind.trim().to_ascii_lowercase().as_str(),
                "embedding"
                    | "image"
                    | "audio"
                    | "video"
                    | "tts"
                    | "rerank"
                    | "moderation"
                    | "decision"
            ) {
                continue;
            }
        }
        let mut fetched = FetchedModel {
            id: id.to_string(),
            name: model
                .get("display_name")
                .or_else(|| model.get("displayName"))
                .or_else(|| model.get("name"))
                .and_then(Value::as_str)
                .map(str::to_owned),
            ..FetchedModel::default()
        };
        parse_model_capabilities(model, &mut fetched);
        models.push(fetched);
    }
    models
}

/// Whether a listed id is clearly not a chat model. Only applied to ids the
/// catalog does not know, so a provider's own naming decides when we have its
/// metadata.
fn looks_non_chat(id: &str) -> bool {
    const NON_CHAT: [&str; 14] = [
        "embedding",
        "embed-",
        "tts",
        "whisper",
        "dall-e",
        "moderation",
        "rerank",
        "transcribe",
        "realtime",
        "-image",
        "image-",
        "audio",
        "sora",
        "veo",
    ];
    let id = id.to_ascii_lowercase();
    NON_CHAT.iter().any(|marker| id.contains(marker))
}

/// Write a provider's fetched list into `models-store.json`, which then answers
/// for that provider instead of the embedded catalog. Metadata published by the
/// live endpoint wins, then what the previous store entry carried, then the
/// bundled catalog (which still supplies compat and thinking maps when the
/// provider publishes none). Unknown non-chat ids are dropped.
pub fn store_provider_models(
    store: &mut Value,
    provider: &str,
    endpoint: &ProviderEndpoint,
    fetched: &[FetchedModel],
    known: &HashMap<String, ModelDef>,
) -> bool {
    if fetched.is_empty() {
        return false;
    }
    let previous: HashMap<String, Value> = store
        .get(provider)
        .and_then(|value| value.get("models"))
        .and_then(Value::as_array)
        .map(|models| {
            models
                .iter()
                .filter_map(|model| {
                    let id = model.get("id").and_then(Value::as_str)?.to_string();
                    Some((id, model.clone()))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut models = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for model in fetched {
        if !seen.insert(model.id.as_str()) {
            continue;
        }
        let key = format!("{provider}/{}", model.id);
        let known_value = known
            .get(&key)
            .and_then(|def| serde_json::to_value(def).ok());
        let previous_entry = previous.get(&model.id);
        if known_value.is_none() && previous_entry.is_none() && looks_non_chat(&model.id) {
            continue;
        }
        let mut entry = match (known_value, previous_entry) {
            (Some(Value::Object(mut base)), Some(Value::Object(prev))) => {
                for (key, value) in prev {
                    if key != "apiKey" {
                        base.insert(key.clone(), value.clone());
                    }
                }
                Value::Object(base)
            }
            (Some(value), _) => value,
            (None, Some(previous)) => {
                let mut value = previous.clone();
                if let Some(object) = value.as_object_mut() {
                    object.remove("apiKey");
                }
                value
            }
            (None, None) => json!({
                "id": model.id,
                "name": model.name.clone().unwrap_or_else(|| model.id.clone()),
                "provider": provider,
                "api": endpoint.api,
            }),
        };
        let Some(object) = entry.as_object_mut() else {
            continue;
        };
        object.insert("id".into(), Value::String(model.id.clone()));
        object.insert("provider".into(), Value::String(provider.to_string()));
        object.insert("api".into(), Value::String(endpoint.api.clone()));
        if !endpoint.base_url.is_empty() {
            object.insert("baseUrl".into(), Value::String(endpoint.base_url.clone()));
        }
        object.remove("apiKey");
        if let Some(name) = &model.name {
            object.insert("name".into(), Value::String(name.clone()));
        } else if object
            .get("name")
            .and_then(Value::as_str)
            .is_none_or(|name| name.trim().is_empty())
        {
            object.insert("name".into(), Value::String(model.id.clone()));
        }
        if let Some(context_window) = model.context_window {
            object.insert("contextWindow".into(), Value::from(context_window));
        }
        if let Some(max_tokens) = model.max_tokens {
            object.insert("maxTokens".into(), Value::from(max_tokens));
        }
        if let Some(reasoning) = model.reasoning {
            object.insert("reasoning".into(), Value::Bool(reasoning));
        }
        if let Some(input) = &model.input {
            if !input.is_empty() {
                object.insert(
                    "input".into(),
                    Value::Array(input.iter().cloned().map(Value::String).collect()),
                );
            }
        }
        if !model.thinking_level_map.is_empty() {
            let map = object
                .entry("thinkingLevelMap")
                .or_insert_with(|| json!({}));
            if let Some(object) = map.as_object_mut() {
                for (level, value) in &model.thinking_level_map {
                    object.insert(level.clone(), value.clone());
                }
            } else {
                *map = Value::Object(
                    model
                        .thinking_level_map
                        .iter()
                        .map(|(key, value)| (key.clone(), value.clone()))
                        .collect(),
                );
            }
        }
        if let Some(cost) = &model.cost {
            object.insert("cost".into(), cost.clone());
        }
        models.push(entry);
    }
    if models.is_empty() {
        return false;
    }
    if !store.is_object() {
        *store = json!({});
    }
    let object = store.as_object_mut().expect("store is an object");
    let next = json!({ "models": models });
    let changed = object.get(provider) != Some(&next);
    object.insert(provider.to_string(), next);
    changed
}

/// The models pi-star knows without reading a refresh: the catalog it ships
/// plus models.json's providers, with the credentials and endpoints each needs.
/// A fetched list is enriched from this, never from the store, so storing the
/// same list twice changes nothing.
pub fn base_model_defs(config: &Config) -> Result<HashMap<String, ModelDef>> {
    let mut defs: HashMap<String, ModelDef> = HashMap::new();
    for (key, def) in BUILTIN_CATALOG.iter() {
        defs.insert(key.clone(), def.clone());
    }
    let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
    apply_models_config(&mut defs, config, &auth);
    apply_auth_keys(&mut defs, &auth);
    Ok(defs)
}

/// A custom provider that lists its own models in models.json is authoritative
/// for that provider's model ids. A refreshed store entry can contain the
/// endpoint's whole `/models` listing; showing those extra ids would make the
/// Models panel count models the custom provider never configured. Built-in
/// providers keep their refreshed catalogs and models.json only adds/overrides
/// entries on top.
fn explicit_custom_model_ids(
    provider: &str,
    entry: &Value,
) -> Option<std::collections::HashSet<String>> {
    if builtin_provider(provider).is_some()
        || BUILTIN_CATALOG.keys().any(|key| {
            key.strip_prefix(provider)
                .is_some_and(|rest| rest.starts_with('/'))
        })
    {
        return None;
    }
    let models = entry.get("models").and_then(Value::as_array)?;
    // A provider entry without its own endpoint is an override block for a
    // catalog/store provider, not a standalone custom endpoint.
    let has_endpoint = entry
        .get("baseUrl")
        .and_then(Value::as_str)
        .is_some_and(|url| !url.trim().is_empty())
        || models.iter().any(|model| {
            model
                .get("baseUrl")
                .and_then(Value::as_str)
                .is_some_and(|url| !url.trim().is_empty())
        });
    if !has_endpoint {
        return None;
    }
    let ids: std::collections::HashSet<String> = models
        .iter()
        .filter_map(|model| model.get("id").and_then(Value::as_str))
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect();
    (!ids.is_empty()).then_some(ids)
}

pub fn model_defs(config: &Config) -> Result<HashMap<String, ModelDef>> {
    let mut defs = base_model_defs(config)?;
    let auth = read_json(&config.agent_dir.join("auth.json")).unwrap_or(Value::Null);
    let models_config = read_json(&config.models_path()).unwrap_or(Value::Null);
    let custom_models = models_config.get("providers").and_then(Value::as_object);
    if let Some(store) = read_json(&config.agent_dir.join("models-store.json")) {
        if let Some(providers) = store.as_object() {
            for (provider, value) in providers {
                let Some(models) = value.get("models").and_then(Value::as_array) else {
                    continue;
                };
                // A store entry is that provider's whole refreshed catalog, so it
                // replaces the bundled list instead of adding to it.
                defs.retain(|_, def| def.provider != *provider);
                let explicit = custom_models
                    .and_then(|providers| providers.get(provider))
                    .and_then(|entry| explicit_custom_model_ids(provider, entry));
                for model in models {
                    if let Some(explicit) = &explicit {
                        let keep = model
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .is_some_and(|id| explicit.contains(id));
                        if !keep {
                            continue;
                        }
                    }
                    let model = with_known_metadata(provider, model);
                    if let Some(def) = model_from_catalog(provider, &model, &auth) {
                        defs.insert(format!("{}/{}", def.provider, def.id), def);
                    }
                }
            }
        }
    }
    // A models.json entry wins over the refreshed list, and store entries need
    // the provider's credentials too or they stay unlisted.
    apply_models_config(&mut defs, config, &auth);
    apply_auth_keys(&mut defs, &auth);
    Ok(defs)
}

/// The catalogs pi persists to `models-store.json` come from pi.dev, whose model
/// entries carry only the data its server publishes: name, api, cost, context
/// window, input, reasoning. pi's own per-model quirks — `thinkingLevelMap`
/// above all, and `compat` — are not part of them, so restoring such an entry
/// blind would drop them: a reasoning model then falls back to pi's plain
/// off…high ladder (opencode-go's DeepSeek V4.1 Flash only offers low/high/max)
/// and its requests lose the compat flags it needs. For a model the bundled
/// catalog also lists, carry those fields over when the stored entry leaves them
/// out; the store still wins for every field it does carry.
fn with_known_metadata(provider: &str, model: &Value) -> Value {
    let Some(known) = model
        .get("id")
        .and_then(Value::as_str)
        .and_then(|id| BUILTIN_CATALOG.get(&format!("{provider}/{id}")))
    else {
        return model.clone();
    };
    let Ok(known) = serde_json::to_value(known) else {
        return model.clone();
    };
    let mut merged = model.clone();
    let Some(entry) = merged.as_object_mut() else {
        return merged;
    };
    for key in [
        "reasoning",
        "input",
        "contextWindow",
        "maxTokens",
        "cost",
        "thinkingLevelMap",
        "compat",
    ] {
        let missing = matches!(entry.get(key), None | Some(Value::Null));
        let Some(value) = known.get(key).filter(|value| !value.is_null()) else {
            continue;
        };
        if missing {
            entry.insert(key.to_string(), value.clone());
        }
    }
    merged
}

/// models.json: its providers' models, then the provider's own api, base URL
/// and key for models a refresh added under the same id.
fn apply_models_config(defs: &mut HashMap<String, ModelDef>, config: &Config, auth: &Value) {
    let models_config = read_json(&config.models_path()).unwrap_or(Value::Null);
    let Some(providers) = models_config.get("providers").and_then(Value::as_object) else {
        return;
    };
    for (provider, value) in providers {
        let Some(models) = value.get("models").and_then(Value::as_array) else {
            continue;
        };
        for model in models {
            if let Some(mut def) = model_from_catalog(provider, model, auth) {
                if let Some(api) = value.get("api").and_then(Value::as_str) {
                    def.api = api.to_string();
                }
                if let Some(base_url) = value.get("baseUrl").and_then(Value::as_str) {
                    def.base_url = base_url.to_string();
                }
                if let Some(api_key) = value.get("apiKey").and_then(Value::as_str) {
                    def.api_key = Some(api_key.to_string());
                }
                defs.insert(format!("{}/{}", def.provider, def.id), def);
            }
        }
    }
    for (provider, entry) in providers {
        let api = entry.get("api").and_then(Value::as_str);
        let base_url = entry.get("baseUrl").and_then(Value::as_str);
        let api_key = entry.get("apiKey").and_then(Value::as_str);
        for def in defs.values_mut().filter(|def| def.provider == *provider) {
            if def.api_key.is_none()
                && let Some(api_key) = api_key
            {
                def.api_key = Some(api_key.to_string());
            }
            if def.base_url.is_empty()
                && let Some(base_url) = base_url
            {
                def.base_url = base_url.to_string();
            }
            if let Some(api) = api {
                def.api = api.to_string();
            }
        }
    }
}

/// A provider's auth key applies to its models that did not name one.
fn apply_auth_keys(defs: &mut HashMap<String, ModelDef>, auth: &Value) {
    for def in defs.values_mut() {
        if def.api_key.is_none() {
            def.api_key = auth
                .get(&def.provider)
                .and_then(|entry| {
                    if entry.get("type").and_then(Value::as_str) == Some("oauth") {
                        entry.get("access").and_then(Value::as_str)
                    } else {
                        entry.get("key").and_then(Value::as_str)
                    }
                })
                .map(str::to_owned);
        }
    }
}

fn model_from_catalog(provider: &str, model: &Value, _auth: &Value) -> Option<ModelDef> {
    let id = model.get("id").and_then(Value::as_str)?.to_string();
    let name = model
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&id)
        .to_string();
    let api = model
        .get("api")
        .and_then(Value::as_str)
        .unwrap_or("openai-completions")
        .to_string();
    let base_url = model
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let reasoning = model
        .get("reasoning")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let input = model
        .get("input")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_else(|| vec!["text".to_string()]);
    Some(ModelDef {
        id,
        name,
        provider: model
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or(provider)
            .to_string(),
        api,
        base_url,
        api_key: model
            .get("apiKey")
            .and_then(Value::as_str)
            .map(str::to_owned),
        reasoning,
        input,
        context_window: model.get("contextWindow").and_then(Value::as_u64),
        max_tokens: model.get("maxTokens").and_then(Value::as_u64),
        cost: model.get("cost").cloned().unwrap_or(Value::Null),
        thinking_level_map: model
            .get("thinkingLevelMap")
            .and_then(Value::as_object)
            .map(|map| map.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default(),
        compat: model.get("compat").cloned().unwrap_or(Value::Null),
    })
}

pub fn find_model(config: &Config, provider: &str, model_id: &str) -> Result<Option<ModelDef>> {
    Ok(model_defs(config)?.remove(&format!("{provider}/{model_id}")))
}

/// `enabledModels` patterns resolved against the available model references.
pub fn resolve_patterns(
    patterns: &[String],
    refs: &[String],
) -> Vec<(String, Vec<String>, Option<String>)> {
    patterns
        .iter()
        .map(|pattern| {
            let (base, pin) = split_thinking_pin(pattern.trim_start_matches('!'));
            // Compile once per pattern instead of once per reference: the
            // panel resolves dozens of exact entries against every model, and
            // a debug build would otherwise spend seconds compiling the same
            // regexes over and over.
            let matcher = if base == "*" || !has_glob_meta(base) {
                None
            } else {
                Glob::new(base).ok().map(|glob| glob.compile_matcher())
            };
            let matched = refs
                .iter()
                .filter(|reference| {
                    base == "*"
                        || base == reference.as_str()
                        || matcher
                            .as_ref()
                            .is_some_and(|matcher| matcher.is_match(reference))
                })
                .cloned()
                .collect();
            (pattern.clone(), matched, pin.map(str::to_owned))
        })
        .collect()
}

/// The model references the scope enables: all of them when no pattern narrows.
pub fn enabled_model_refs(
    patterns: &[String],
    refs: &[String],
) -> std::collections::BTreeSet<String> {
    // `!ref` is the exclusion an earlier pi-star wrote; pi itself only reads
    // positive patterns, so a later edit normalizes it away (patterns_for).
    let positives = patterns.iter().any(|pattern| !pattern.starts_with('!'));
    let resolutions = resolve_patterns(patterns, refs);
    let mut enabled = if patterns.is_empty() || !positives {
        refs.iter().cloned().collect()
    } else {
        let mut set = std::collections::BTreeSet::new();
        for (pattern, matched, _) in &resolutions {
            if !pattern.starts_with('!') {
                set.extend(matched.iter().cloned());
            }
        }
        set
    };
    for (pattern, matched, _) in &resolutions {
        if pattern.starts_with('!') {
            for reference in matched {
                enabled.remove(reference);
            }
        }
    }
    enabled
}

/// The thinking level each enabled model is pinned to by a `:level` pattern.
pub fn thinking_pins_for(patterns: &[String], refs: &[String]) -> BTreeMap<String, String> {
    let mut pins = BTreeMap::new();
    for (pattern, matched, pin) in resolve_patterns(patterns, refs) {
        if pattern.starts_with('!') {
            continue;
        }
        if let Some(pin) = pin {
            for reference in matched {
                pins.insert(reference, pin.clone());
            }
        }
    }
    pins
}

/// The patterns that spell out `enabled`, keeping pinned thinking levels.
pub fn patterns_for(
    enabled: &std::collections::BTreeSet<String>,
    refs: &[String],
    pins: &BTreeMap<String, String>,
) -> Vec<String> {
    if enabled.len() == refs.len() {
        return Vec::new();
    }
    enabled
        .iter()
        .map(|reference| match pins.get(reference) {
            Some(level) => format!("{reference}:{level}"),
            None => reference.clone(),
        })
        .collect()
}

fn has_glob_meta(pattern: &str) -> bool {
    pattern
        .bytes()
        .any(|byte| matches!(byte, b'*' | b'?' | b'[' | b'{'))
}

fn matches_pattern(pattern: &str, key: &str) -> bool {
    let (pattern, _) = split_thinking_pin(pattern);
    if pattern == "*" || pattern == key {
        return true;
    }
    if !has_glob_meta(pattern) {
        return false;
    }
    Glob::new(pattern)
        .ok()
        .map(|glob| glob.compile_matcher().is_match(key))
        .unwrap_or(false)
}

/// `auth.json`, shared with pi: it reads and writes it through a credential
/// store that holds the file's lock.
pub fn auth_path(config: &Config) -> std::path::PathBuf {
    config.agent_dir.join("auth.json")
}

/// Read-modify-write `auth.json` while holding the lock pi takes on it.
pub fn update_auth<F>(config: &Config, edit: F) -> anyhow::Result<Value>
where
    F: FnOnce(&mut serde_json::Map<String, Value>) -> anyhow::Result<()>,
{
    let path = auth_path(config);
    crate::file_lock::with_lock(&path, true, || {
        let mut auth = read_json(&path).unwrap_or_else(|| serde_json::json!({}));
        let object = auth
            .as_object_mut()
            .ok_or_else(|| anyhow::anyhow!("auth.json is not an object"))?;
        edit(object)?;
        crate::settings::write_json_atomic(&path, &auth, 0o600)?;
        Ok(auth)
    })
}

/// `models-store.json`, which pi writes through proper-lockfile as well.
pub fn models_store_path(config: &Config) -> std::path::PathBuf {
    config.agent_dir.join("models-store.json")
}

/// Read-modify-write the model store while holding pi's lock on it.
pub fn update_models_store<F>(config: &Config, edit: F) -> anyhow::Result<Value>
where
    F: FnOnce(&mut Value) -> anyhow::Result<()>,
{
    let path = models_store_path(config);
    crate::file_lock::with_lock(&path, true, || {
        let mut store = read_json(&path).unwrap_or_else(|| serde_json::json!({}));
        edit(&mut store)?;
        crate::settings::write_json_atomic(&path, &store, 0o600)?;
        Ok(store)
    })
}

pub fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    parse_json_text(&text)
}

/// pi parses its JSON through `stripBom` + JSONC: a Windows editor that saves
/// "UTF-8 with BOM" is as ordinary as a trailing comma, and a plain `from_str`
/// rejects both.
pub fn parse_json_text(text: &str) -> Option<Value> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // Most files are plain JSON (models-store.json in particular can be many
    // megabytes): skip the char-by-char comment strip on that common path.
    if let Ok(value) = serde_json::from_str(text) {
        return Some(value);
    }
    // models/settings are JSONC in practice.
    serde_json::from_str(&strip_json_comments(text)).ok()
}

pub fn strip_json_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    let mut escaped = false;
    while let Some(ch) = chars.next() {
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            continue;
        }
        if ch == '/' {
            match chars.peek() {
                Some('/') => {
                    for next in chars.by_ref() {
                        if next == '\n' {
                            out.push('\n');
                            break;
                        }
                    }
                }
                Some('*') => {
                    chars.next();
                    let mut previous = '\0';
                    for next in chars.by_ref() {
                        if previous == '*' && next == '/' {
                            break;
                        }
                        previous = next;
                    }
                }
                _ => out.push(ch),
            }
        } else {
            out.push(ch);
        }
    }
    // Trailing commas.
    let mut result = String::with_capacity(out.len());
    let chars: Vec<char> = out.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '}' || chars[j] == ']') {
                i += 1;
                continue;
            }
        }
        result.push(chars[i]);
        i += 1;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(reasoning: bool, map: &[(&str, Value)]) -> ModelDef {
        ModelDef {
            id: "m".into(),
            name: "M".into(),
            provider: "p".into(),
            reasoning,
            thinking_level_map: map
                .iter()
                .map(|(level, value)| (level.to_string(), value.clone()))
                .collect(),
            ..ModelDef::default()
        }
    }

    #[test]
    fn thinking_levels_follow_what_the_model_offers() {
        // No reasoning: off is the only level.
        assert_eq!(supported_thinking_levels(&model(false, &[])), vec!["off"]);
        // Reasoning without a map stops at high, as pi does.
        assert_eq!(
            supported_thinking_levels(&model(true, &[])),
            vec!["off", "minimal", "low", "medium", "high"]
        );
        // xhigh and max are opt-in through the model's map.
        assert_eq!(
            supported_thinking_levels(&model(
                true,
                &[("xhigh", json!("xhigh")), ("max", json!("max"))]
            )),
            vec!["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        );
        // A base level the model maps to null is hidden.
        assert_eq!(
            supported_thinking_levels(&model(true, &[("minimal", Value::Null)])),
            vec!["off", "low", "medium", "high"]
        );
        // So is an xhigh the model explicitly turns off.
        assert_eq!(
            supported_thinking_levels(&model(true, &[("xhigh", Value::Null)])),
            vec!["off", "minimal", "low", "medium", "high"]
        );
    }

    #[test]
    fn enabled_patterns_resolve_to_refs_and_pins() {
        let refs = vec![
            "anthropic/claude".to_string(),
            "openai/gpt".to_string(),
            "openai/o3".to_string(),
        ];
        let patterns = vec!["openai/*".to_string(), "anthropic/claude:high".to_string()];
        let resolutions = resolve_patterns(&patterns, &refs);
        assert_eq!(resolutions[0].1, vec!["openai/gpt", "openai/o3"]);
        assert_eq!(resolutions[1].1, vec!["anthropic/claude"]);
        assert_eq!(resolutions[1].2.as_deref(), Some("high"));
        let pins = thinking_pins_for(&patterns, &refs);
        assert_eq!(
            pins.get("anthropic/claude").map(String::as_str),
            Some("high")
        );
    }

    #[test]
    fn a_stored_key_must_resolve_to_count_as_configured() {
        // A literal key resolves.
        assert_eq!(
            stored_key_resolves(&json!({"type": "api_key", "key": "sk-live"})),
            Some(true)
        );
        // A `!command` that prints something resolves...
        let prints = if cfg!(windows) {
            "!echo sk-from-vault"
        } else {
            "!printf 'sk-from-vault\\n'"
        };
        assert_eq!(
            stored_key_resolves(&json!({"type": "api_key", "key": prints})),
            Some(true)
        );
        // ...and one that fails or prints nothing does not (#12164). Requests
        // fail with it, so the provider must not read as configured.
        let empty = if cfg!(windows) { "!exit 1" } else { "!exit 1" };
        assert_eq!(
            stored_key_resolves(&json!({"type": "api_key", "key": empty})),
            Some(false)
        );
        let silence = if cfg!(windows) { "!echo off" } else { "!true" };
        assert_eq!(
            stored_key_resolves(&json!({"type": "api_key", "key": silence})),
            Some(false)
        );
        // An OAuth credential is not a key.
        assert_eq!(
            stored_key_resolves(&json!({"type": "oauth", "refresh": "x"})),
            Some(true)
        );
        assert_eq!(stored_key_resolves(&json!({"type": "api_key"})), None);
    }

    #[test]
    fn the_request_key_comes_from_config_before_anything_ambient() {
        let dir = tempfile::tempdir().unwrap();
        // SAFETY: the test owns this variable's name while it runs.
        unsafe { std::env::set_var("PI_STAR_TEST_CFG_KEY", "sk-from-env") };
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "mock": { "type": "api_key", "key": "sk-stored" } }).to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        // A stored credential is the value, with no environment involved.
        assert_eq!(
            provider_api_key(&config, "mock").as_deref(),
            Some("sk-stored")
        );
        // A models.json entry is the user's explicit configuration, and its
        // template reads the environment the user named.
        std::fs::write(
            dir.path().join("models.json"),
            json!({ "providers": { "mock": { "apiKey": "$PI_STAR_TEST_CFG_KEY" } } }).to_string(),
        )
        .unwrap();
        assert_eq!(
            provider_api_key(&config, "mock").as_deref(),
            Some("sk-from-env")
        );
        // Nothing stored or configured, but pi accepts an env key: pi parity.
        unsafe { std::env::set_var("DEEPSEEK_API_KEY", "sk-ambient") };
        assert_eq!(
            provider_api_key(&config, "deepseek").as_deref(),
            Some("sk-ambient")
        );
        unsafe { std::env::remove_var("DEEPSEEK_API_KEY") };
        assert_eq!(provider_api_key(&config, "deepseek"), None);
    }

    #[test]
    fn a_stored_key_resolves_templates_and_commands() {
        // SAFETY: the test owns these variable names while it runs.
        unsafe {
            std::env::set_var("PI_STAR_TEST_KEY", "sk-from-env");
            std::env::remove_var("PI_STAR_TEST_UNSET");
        }
        assert_eq!(
            resolve_config_value("sk-literal").as_deref(),
            Some("sk-literal")
        );
        assert_eq!(
            resolve_config_value("$PI_STAR_TEST_KEY").as_deref(),
            Some("sk-from-env")
        );
        assert_eq!(
            resolve_config_value("${PI_STAR_TEST_KEY}").as_deref(),
            Some("sk-from-env")
        );
        assert_eq!(
            resolve_config_value("prefix-$PI_STAR_TEST_KEY-suffix").as_deref(),
            Some("prefix-sk-from-env-suffix")
        );
        // Escapes are literals; an unset reference resolves to nothing, and
        // sending the template itself is what earns a provider's 401.
        assert_eq!(
            resolve_config_value("$$escaped $!also").as_deref(),
            Some("$escaped !also")
        );
        assert_eq!(resolve_config_value("$PI_STAR_TEST_UNSET"), None);
        assert_eq!(resolve_config_value("${PI_STAR_TEST_UNSET}"), None);
        // pi runs a `!command` and takes its stdout.
        assert_eq!(
            resolve_config_value("!echo sk-from-command").as_deref(),
            Some("sk-from-command")
        );
        // A bare `echo` prints "ECHO is on." in cmd, not an empty key.
        #[cfg(not(windows))]
        assert_eq!(resolve_config_value("!echo"), None);
        #[cfg(windows)]
        assert_eq!(resolve_config_value("!rem"), None);
    }

    #[test]
    fn unauthenticated_catalog_providers_stay_out_of_the_list() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({
                "configured-one": { "models": [{ "id": "chat", "name": "Chat" }] },
                "unconfigured-one": { "models": [{ "id": "glm", "name": "GLM" }] }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "configured-one": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("models.json"),
            json!({
                "providers": {
                    "custom-one": {
                        "apiKey": "test-key",
                        "models": [{ "id": "local", "name": "Local" }]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        let providers = data
            .model_list
            .iter()
            .map(|model| model.provider.as_str())
            .collect::<std::collections::BTreeSet<_>>();
        assert!(providers.contains("configured-one"));
        assert!(providers.contains("custom-one"));
        assert!(
            !providers.contains("unconfigured-one"),
            "the catalog alone must not list a provider"
        );
    }

    #[test]
    fn the_committed_catalog_lists_a_provider_once_it_has_a_key() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "deepseek": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        // The snapshot is regenerated with pi, so only the shape is asserted.
        assert!(
            data.model_list
                .iter()
                .any(|model| model.provider == "deepseek"),
            "deepseek is in pi's catalog"
        );
        assert!(
            data.models
                .iter()
                .any(|(key, _)| key.starts_with("deepseek:")),
            "a key alone puts the provider's models on the list"
        );
        assert!(
            data.model_list
                .iter()
                .filter(|model| model.provider == "deepseek")
                .any(|model| model.context_window.is_some()),
            "the snapshot carries the context window the panel shows"
        );
    }

    #[test]
    fn a_refreshed_store_replaces_a_providers_bundled_models() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "deepseek": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({ "deepseek": { "models": [
                { "id": "flash", "name": "Flash", "provider": "deepseek" },
                { "id": "pro", "name": "Pro", "provider": "deepseek" }
            ] } })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        let ids = data
            .model_list
            .iter()
            .filter(|model| model.provider == "deepseek")
            .map(|model| model.id.as_str())
            .collect::<std::collections::BTreeSet<_>>();
        // The refreshed list is the provider's whole catalog, not an addition.
        assert_eq!(ids, ["flash", "pro"].into_iter().collect());
    }

    #[test]
    fn a_refreshed_store_keeps_the_metadata_pi_dev_does_not_publish() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "opencode-go": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        // pi.dev's entry for a model the bundled catalog lists: no
        // thinkingLevelMap, no compat. The bundled entry maps low/high/max and
        // needs DeepSeek's thinking format.
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({ "opencode-go": {
                "models": [{
                    "id": "deepseek-v4.1-flash",
                    "name": "DeepSeek V4.1 Flash 1017",
                    "provider": "opencode-go",
                    "api": "openai-completions",
                    "baseUrl": "https://opencode.ai/inference/go/openai/v1",
                    "reasoning": true,
                    "input": ["text", "image"],
                    "cost": { "input": 0.15, "output": 0.6, "cacheRead": 0.003, "cacheWrite": 0 },
                    "contextWindow": 1000000,
                    "maxTokens": 384000
                }],
                "lastModified": 1,
                "checkedAt": 1
            } })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();

        let data = load_models(&config, false).unwrap();
        assert_eq!(
            data.thinking_levels
                .get("opencode-go:deepseek-v4.1-flash")
                .cloned(),
            Some(vec![
                "low".to_string(),
                "high".to_string(),
                "max".to_string()
            ]),
            "the level map the pi.dev catalog omits is restored"
        );
        let def = find_model(&config, "opencode-go", "deepseek-v4.1-flash")
            .unwrap()
            .expect("the stored model");
        assert_eq!(
            def.compat.get("thinkingFormat").and_then(Value::as_str),
            Some("deepseek"),
            "so is the compat blob the request needs"
        );
        assert_eq!(
            def.name, "DeepSeek V4.1 Flash 1017",
            "the store still wins for what it carries"
        );
    }

    #[test]
    fn the_bundled_catalog_never_bypasses_auth() {
        let dir = tempfile::tempdir().unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, true).unwrap();
        // With no auth.json, only a provider whose environment key is set here
        // may appear; the committed snapshot alone never lists one.
        for model in &data.model_list {
            assert!(
                provider_env_configured(&model.provider),
                "{} listed without a credential",
                model.provider
            );
        }
    }

    #[test]
    fn a_custom_provider_names_the_endpoint_its_models_come_from() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models.json"),
            json!({ "providers": { "mock": {
                "api": "openai-completions",
                "baseUrl": "http://127.0.0.1:9/v1",
                "apiKey": "literal-key",
                "models": [{ "id": "chat", "name": "Chat" }]
            } } })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let endpoint = provider_endpoint(&config, "mock").expect("endpoint");
        assert_eq!(endpoint.api, "openai-completions");
        assert_eq!(endpoint.base_url, "http://127.0.0.1:9/v1");
        assert_eq!(endpoint.key, "literal-key");
        // No credential and no endpoint: the catalog still answers the panel.
        assert_eq!(provider_endpoint(&config, "mock-two"), None);
    }

    #[test]
    fn a_builtin_provider_takes_its_endpoint_from_the_catalog() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "deepseek": { "type": "api_key", "key": "sk-literal" } }).to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let endpoint = provider_endpoint(&config, "deepseek").expect("endpoint");
        assert_eq!(endpoint.api, "openai-completions");
        assert!(endpoint.base_url.starts_with("https://api.deepseek.com"));
        assert_eq!(endpoint.key, "sk-literal");
        // AWS signs its requests; there is no URL pi-star could list.
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "amazon-bedrock": { "type": "api_key", "key": "literal" } }).to_string(),
        )
        .unwrap();
        assert_eq!(provider_endpoint(&config, "amazon-bedrock"), None);
    }

    #[test]
    fn each_api_shape_yields_its_model_ids() {
        let openai = json!({ "data": [{ "id": "gpt-5" }, { "id": "gpt-5-mini" }] });
        assert_eq!(
            parse_models_response("openai-completions", &openai),
            vec![
                FetchedModel {
                    id: "gpt-5".into(),
                    name: None,
                    ..FetchedModel::default()
                },
                FetchedModel {
                    id: "gpt-5-mini".into(),
                    name: None,
                    ..FetchedModel::default()
                },
            ]
        );
        let anthropic =
            json!({ "data": [{ "id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5" }] });
        assert_eq!(
            parse_models_response("anthropic-messages", &anthropic),
            vec![FetchedModel {
                id: "claude-sonnet-4-5".into(),
                name: Some("Claude Sonnet 4.5".into()),
                ..FetchedModel::default()
            }]
        );
        let google = json!({ "models": [{ "name": "models/gemini-2.5-pro", "displayName": "Gemini 2.5 Pro" }] });
        assert_eq!(
            parse_models_response("google-generative-ai", &google),
            vec![FetchedModel {
                id: "gemini-2.5-pro".into(),
                name: Some("Gemini 2.5 Pro".into()),
                ..FetchedModel::default()
            }]
        );
        assert!(parse_models_response("openai-completions", &json!({})).is_empty());
    }

    #[test]
    fn a_fetched_list_keeps_catalog_metadata_and_drops_non_chat_models() {
        let endpoint = ProviderEndpoint {
            api: "openai-completions".to_string(),
            base_url: "https://api.deepseek.com".to_string(),
            key: "sk-literal".to_string(),
        };
        let mut known = HashMap::new();
        let mut def = ModelDef {
            id: "deepseek-flash".to_string(),
            name: "DeepSeek Flash".to_string(),
            provider: "deepseek".to_string(),
            api: "openai-completions".to_string(),
            base_url: "https://api.deepseek.com".to_string(),
            context_window: Some(1_000_000),
            api_key: Some("sk-secret".to_string()),
            ..ModelDef::default()
        };
        def.input = vec!["text".to_string()];
        known.insert("deepseek/deepseek-flash".to_string(), def);

        let mut store = json!({});
        let changed = store_provider_models(
            &mut store,
            "deepseek",
            &endpoint,
            &[
                FetchedModel {
                    id: "deepseek-flash".into(),
                    name: None,
                    ..FetchedModel::default()
                },
                FetchedModel {
                    id: "deepseek-v9".into(),
                    name: Some("DeepSeek V9".into()),
                    ..FetchedModel::default()
                },
                FetchedModel {
                    id: "text-embedding-3".into(),
                    name: None,
                    ..FetchedModel::default()
                },
            ],
            &known,
        );
        assert!(changed);
        let models = store["deepseek"]["models"].as_array().unwrap();
        assert_eq!(models.len(), 2, "the embedding id is dropped");
        assert_eq!(
            models[0]["contextWindow"], 1_000_000,
            "catalog metadata wins"
        );
        assert_eq!(models[1]["name"], "DeepSeek V9");
        assert!(
            models[0].get("apiKey").is_none(),
            "no credential in the store"
        );

        // An identical list is not a change; an empty one is not written.
        let mut same = store.clone();
        assert!(!store_provider_models(
            &mut same,
            "deepseek",
            &endpoint,
            &[
                FetchedModel {
                    id: "deepseek-flash".into(),
                    name: None,
                    ..FetchedModel::default()
                },
                FetchedModel {
                    id: "deepseek-v9".into(),
                    name: Some("DeepSeek V9".into()),
                    ..FetchedModel::default()
                },
            ],
            &known,
        ));
        assert!(!store_provider_models(
            &mut store,
            "deepseek",
            &endpoint,
            &[],
            &known
        ));
    }

    #[test]
    fn live_model_metadata_wins_over_stale_catalog_and_old_store_values() {
        let payload = json!({
            "data": [{
                "id": "deepseek-v4.1-flash",
                "name": "DeepSeek V4.1 Flash 1214",
                "modalities": { "input": ["text", "image/jpeg"] },
                "capabilities": { "reasoning": { "supported": true, "effort": ["low", "high", "max"] } },
                "limit": { "context": 128000, "output": 32768 },
                "cost": { "text": { "input": { "price": 0.15, "cache": { "read": 0.003 } }, "output": { "price": 0.6 } } }
            }]
        });
        let fetched = parse_models_response("openai-completions", &payload);
        assert_eq!(fetched.len(), 1);
        assert_eq!(fetched[0].name.as_deref(), Some("DeepSeek V4.1 Flash 1214"));
        assert_eq!(fetched[0].context_window, Some(128_000));
        assert_eq!(fetched[0].max_tokens, Some(32_768));
        assert_eq!(fetched[0].reasoning, Some(true));
        assert_eq!(
            fetched[0].input,
            Some(vec!["text".to_string(), "image".to_string()])
        );
        assert_eq!(
            fetched[0].thinking_level_map.get("high"),
            Some(&json!("high"))
        );
        assert_eq!(fetched[0].cost.as_ref().unwrap()["input"], 0.15);

        let endpoint = ProviderEndpoint {
            api: "openai-completions".to_string(),
            base_url: "https://opencode.ai/inference/go/openai/v1".to_string(),
            key: "sk-literal".to_string(),
        };
        let mut known = HashMap::new();
        known.insert(
            "opencode-go/deepseek-v4.1-flash".to_string(),
            ModelDef {
                id: "deepseek-v4.1-flash".to_string(),
                name: "DeepSeek V4.1 Flash 1017".to_string(),
                provider: "opencode-go".to_string(),
                api: "openai-completions".to_string(),
                context_window: Some(1_000_000),
                ..ModelDef::default()
            },
        );
        let mut store = json!({
            "opencode-go": { "models": [{
                "id": "deepseek-v4.1-flash",
                "name": "Old Catalog Name",
                "contextWindow": 1000000,
                "maxTokens": 384000
            }] }
        });
        assert!(store_provider_models(
            &mut store,
            "opencode-go",
            &endpoint,
            &fetched,
            &known
        ));
        let model = &store["opencode-go"]["models"][0];
        assert_eq!(model["name"], "DeepSeek V4.1 Flash 1214");
        assert_eq!(model["contextWindow"], 128000);
        assert_eq!(model["maxTokens"], 32768);
        assert_eq!(model["thinkingLevelMap"]["high"], "high");
    }

    #[test]
    fn an_unset_reasoning_default_reports_pis_medium_fallback() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({ "catalog-one": { "models": [{ "id": "chat", "name": "Chat" }] } }).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "catalog-one": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();

        let data = load_models(&config, false).unwrap();
        assert_eq!(data.default_thinking_level.as_deref(), Some("medium"));
        assert_eq!(data.saved_default_thinking_level, None);

        std::fs::write(
            config.settings_path(),
            json!({ "defaultThinkingLevel": "high" }).to_string(),
        )
        .unwrap();
        let data = load_models(&config, false).unwrap();
        assert_eq!(data.default_thinking_level.as_deref(), Some("high"));
        assert_eq!(data.saved_default_thinking_level.as_deref(), Some("high"));
    }

    #[test]
    fn an_explicit_custom_provider_model_list_is_not_padded_from_the_store() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({
                "command-code": {
                    "models": [
                        { "id": "model-one", "name": "Fetched One" },
                        { "id": "model-two", "name": "Fetched Two" },
                        { "id": "fetched-only", "name": "Fetched Only" }
                    ]
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("models.json"),
            json!({
                "providers": {
                    "command-code": {
                        "name": "Command Code",
                        "api": "openai-completions",
                        "baseUrl": "https://example.test/v1",
                        "apiKey": "test-key",
                        "models": [
                            { "id": "model-one", "name": "One" },
                            { "id": "model-two", "name": "Two" }
                        ]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        let ids: Vec<&str> = data
            .model_list
            .iter()
            .filter(|model| model.provider == "command-code")
            .map(|model| model.id.as_str())
            .collect();
        assert_eq!(ids, ["model-one", "model-two"]);
    }

    #[test]
    fn a_builtin_provider_keeps_its_refreshed_catalog_with_models_json_overrides() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({
                "deepseek": {
                    "models": [
                        { "id": "flash", "name": "Flash" },
                        { "id": "pro", "name": "Pro" }
                    ]
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("models.json"),
            json!({
                "providers": {
                    "deepseek": {
                        "apiKey": "test-key",
                        "models": [{ "id": "flash", "name": "Flash Override" }]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        let ids: Vec<&str> = data
            .model_list
            .iter()
            .filter(|model| model.provider == "deepseek")
            .map(|model| model.id.as_str())
            .collect();
        assert_eq!(ids, ["flash", "pro"]);
    }

    #[test]
    fn the_model_list_carries_the_resolved_context_window() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("models-store.json"),
            json!({
                "catalog-one": {
                    "models": [
                        { "id": "with-window", "name": "With", "contextWindow": 128000 },
                        { "id": "no-window", "name": "Without" }
                    ]
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({ "catalog-one": { "type": "api_key", "key": "test-key" } }).to_string(),
        )
        .unwrap();
        // A models.json entry for the same model wins over the catalog's.
        std::fs::write(
            dir.path().join("models.json"),
            json!({
                "providers": {
                    "catalog-one": {
                        "apiKey": "test-key",
                        "models": [{ "id": "with-window", "name": "With", "contextWindow": 200000 }]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let config = crate::config::Config::new(Some(dir.path().to_path_buf()), None).unwrap();
        let data = load_models(&config, false).unwrap();
        let windows = |id: &str| {
            data.model_list
                .iter()
                .find(|model| model.id == id)
                .and_then(|model| model.context_window)
        };
        assert_eq!(windows("with-window"), Some(200000));
        assert_eq!(windows("no-window"), None);
        // The panel's placeholder must be able to tell "no window" from "not
        // reported": the field is omitted, never serialised as null.
        let serialized = serde_json::to_value(&data.model_list).unwrap();
        let entry = |id: &str| {
            serialized
                .as_array()
                .unwrap()
                .iter()
                .find(|model| model["id"] == json!(id))
                .unwrap()
                .clone()
        };
        assert_eq!(entry("with-window")["contextWindow"], json!(200000));
        assert!(entry("no-window").get("contextWindow").is_none());
    }

    #[test]
    fn a_legacy_exclusion_pattern_narrows_from_all() {
        let refs = vec!["a/x".to_string(), "a/y".to_string()];
        let enabled = enabled_model_refs(&["!a/y".to_string()], &refs);
        assert_eq!(enabled.into_iter().collect::<Vec<_>>(), vec!["a/x"]);
        let enabled = enabled_model_refs(&["a/x".to_string(), "!a/y".to_string()], &refs);
        assert_eq!(enabled.into_iter().collect::<Vec<_>>(), vec!["a/x"]);
    }

    #[test]
    fn enabling_every_model_writes_no_patterns() {
        let refs = vec!["a/x".to_string(), "a/y".to_string()];
        let all = enabled_model_refs(&[], &refs);
        assert_eq!(all.len(), 2);
        assert!(patterns_for(&all, &refs, &BTreeMap::new()).is_empty());
        let mut few = all.clone();
        few.remove("a/y");
        assert_eq!(patterns_for(&few, &refs, &BTreeMap::new()), vec!["a/x"]);
    }

    #[test]
    fn a_byte_order_mark_does_not_break_the_json() {
        // What a Windows editor writes for "UTF-8 with BOM".
        let text = "\u{feff}{\"a\": 1}";
        assert_eq!(parse_json_text(text), Some(json!({ "a": 1 })));
        assert_eq!(
            parse_json_text("\u{feff}{\"a\": 1, // note\n}"),
            Some(json!({ "a": 1 }))
        );
        assert_eq!(parse_json_text("not json"), None);
    }

    #[test]
    fn strips_comments_and_trailing_commas() {
        let text = r#"{"a": 1, // x
        "b": [1,2,],}"#;
        let value: Value = serde_json::from_str(&strip_json_comments(text)).unwrap();
        assert_eq!(value["a"], 1);
    }
}

// ── models.json image size limits ────────────────────────────────────────────
//
// pi's schema wants `inputLimits.images.resize.maxBytes` to be an integer of at
// least 1 and drops the whole models.json on anything else, so the save route
// checks every custom model that sets it. Mirrors pi-web's
// `lib/model-image-limits.ts` (`parseImageMaxBytes`, `checkImageMaxBytes`).

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// A whole number of bytes, at least 1; None for anything pi would refuse.
pub fn parse_image_max_bytes(value: &Value) -> Option<u64> {
    let parsed = match value {
        Value::String(text) => {
            let text = text.trim();
            if text.is_empty() || !text.chars().all(|ch| ch.is_ascii_digit()) {
                return None;
            }
            text.parse::<u64>().ok()?
        }
        Value::Number(number) => number.as_u64()?,
        _ => return None,
    };
    (parsed >= 1 && parsed <= MAX_SAFE_INTEGER).then_some(parsed)
}

fn image_max_bytes(model: &Value) -> Option<&Value> {
    (model.get("inputLimits")?.get("images")?.get("resize"))?.get("maxBytes")
}

/// The first custom model whose limit pi would refuse, as a message naming it.
pub fn check_image_max_bytes(config: &Value) -> Result<(), String> {
    let Some(providers) = config.get("providers").and_then(Value::as_object) else {
        return Ok(());
    };
    for (provider_id, provider) in providers {
        let Some(models) = provider.get("models").and_then(Value::as_array) else {
            continue;
        };
        for model in models {
            // The store drops models with a blank id before writing.
            if model
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.trim().is_empty())
            {
                continue;
            }
            let Some(value) = image_max_bytes(model) else {
                continue;
            };
            if parse_image_max_bytes(value).is_none() {
                let id = model.get("id").and_then(Value::as_str).unwrap_or("?");
                return Err(format!(
                    "Image size limit of {provider_id}/{id} must be a positive whole number of bytes"
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod image_limit_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_only_positive_safe_whole_bytes() {
        assert_eq!(parse_image_max_bytes(&json!(" 2048 ")), Some(2048));
        assert_eq!(parse_image_max_bytes(&json!(2048)), Some(2048));
        assert_eq!(parse_image_max_bytes(&json!(0)), None);
        assert_eq!(parse_image_max_bytes(&json!(-1)), None);
        assert_eq!(parse_image_max_bytes(&json!(2048.5)), None);
        assert_eq!(parse_image_max_bytes(&json!("1e6")), None);
        assert_eq!(parse_image_max_bytes(&json!("")), None);
        assert_eq!(parse_image_max_bytes(&json!(null)), None);
        assert_eq!(
            parse_image_max_bytes(&json!(9_007_199_254_740_992u64)),
            None
        );
    }

    #[test]
    fn checks_every_custom_model_and_names_the_first_bad_one() {
        let valid = json!({
            "providers": {
                "gateway": { "models": [
                    { "id": "a", "inputLimits": { "images": { "resize": { "maxBytes": 524288 } } } },
                    { "id": "b" },
                    { "id": " ", "inputLimits": { "images": { "resize": { "maxBytes": "x" } } } }
                ] },
                "managed": { "modelOverrides": { "c": { "contextWindow": 1 } } }
            }
        });
        assert!(check_image_max_bytes(&valid).is_ok());
        let invalid = json!({
            "providers": { "gateway": { "models": [
                { "id": "vision", "inputLimits": { "images": { "resize": { "maxBytes": "1.5" } } } }
            ] } }
        });
        assert_eq!(
            check_image_max_bytes(&invalid),
            Err(
                "Image size limit of gateway/vision must be a positive whole number of bytes"
                    .into()
            )
        );
        assert!(check_image_max_bytes(&json!({})).is_ok());
    }
}

/// Merge a models.dev catalog into pi's `models-store.json` shape. Providers
/// named by `only` (or every provider when empty) are replaced; other stored
/// providers stay untouched. Returns whether the visible model list changed.
pub fn apply_catalog_to_store(
    store: &mut Value,
    entries: &[crate::model_catalog::CatalogEntry],
    only: Option<&str>,
) -> bool {
    let before = store_signature(store);
    let mut grouped: BTreeMap<String, Vec<&crate::model_catalog::CatalogEntry>> = BTreeMap::new();
    for entry in entries {
        if let Some(provider) = only.filter(|provider| !provider.is_empty()) {
            if entry.provider_id != provider && entry.provider_name != provider {
                continue;
            }
        }
        grouped
            .entry(entry.provider_id.clone())
            .or_default()
            .push(entry);
    }
    if store.get("__proto__").is_some() {
        store
            .as_object_mut()
            .map(|object| object.remove("__proto__"));
    }
    if !store.is_object() {
        *store = json!({});
    }
    for (provider, models) in grouped {
        let object = store.as_object_mut().expect("store is an object");
        let provider_entry = object.entry(provider.clone()).or_insert_with(|| json!({}));
        if !provider_entry.is_object() {
            *provider_entry = json!({});
        }
        let api = if provider.contains("anthropic") {
            "anthropic-messages"
        } else {
            "openai-completions"
        };
        let models_json: Vec<Value> = models
            .iter()
            .map(|entry| {
                let mut model = json!({
                    "id": entry.id,
                    "name": entry.name,
                    "provider": entry.provider_id,
                    "api": api,
                    "reasoning": entry.reasoning.unwrap_or(false),
                    "input": entry.input.clone().unwrap_or_else(|| vec!["text".to_string()]),
                    "cost": {
                        "input": entry.cost.input.unwrap_or(0.0),
                        "output": entry.cost.output.unwrap_or(0.0),
                        "cacheRead": entry.cost.cache_read.unwrap_or(0.0),
                        "cacheWrite": entry.cost.cache_write.unwrap_or(0.0),
                    },
                });
                if let Some(base_url) = &entry.provider_base_url {
                    model["baseUrl"] = Value::String(base_url.clone());
                }
                if let Some(context) = entry.context_window {
                    model["contextWindow"] = Value::from(context);
                }
                if let Some(max_tokens) = entry.max_tokens {
                    model["maxTokens"] = Value::from(max_tokens);
                }
                model
            })
            .collect();
        provider_entry["models"] = Value::Array(models_json);
    }
    before != store_signature(store)
}

fn store_signature(store: &Value) -> String {
    let Some(providers) = store.as_object() else {
        return String::new();
    };
    let mut rows = Vec::new();
    for (provider, value) in providers {
        let Some(models) = value.get("models").and_then(Value::as_array) else {
            continue;
        };
        for model in models {
            rows.push(format!(
                "{provider}\u{0}{}\u{0}{}",
                model.get("id").and_then(Value::as_str).unwrap_or(""),
                model.get("name").and_then(Value::as_str).unwrap_or(""),
            ));
        }
    }
    rows.sort();
    rows.join("\n")
}

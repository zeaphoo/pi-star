//! The `codemode` tool for QuickPI: the model writes JavaScript that calls the
//! session's own tools, and only the script's output reaches the model.
//!
//! The sandbox lives in `pi-star-codemode` (an embedded QuickJS VM). This file
//! owns what pi's extension host owns on the standard engine: which tools are
//! callable, how a nested call runs, and the tool result the interface renders.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use pi_star_agent::agent_tool::AgentTool;
use pi_star_agent::error::AgentError;
use pi_star_agent::types::{AgentToolResult, TextContentOrImage, ToolResultPartial};
use pi_star_ai::types::{ImageContent, Schema, TextContent, Tool};
use pi_star_codemode::{
    CallRecord, ContentItem, DEFAULT_MEMORY_LIMIT_BYTES, ErrorKind, RunOptions, ScriptResult,
    ToolHost, ToolSpec,
};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

/// Tools a script may not reach: the subagent control tools are `model-only`
/// in pi-web, so a codemode script should not start or steer children either.
const MODEL_ONLY_TOOLS: [&str; 4] = [
    "subagent",
    "get_subagent_result",
    "steer_subagent",
    "stop_subagent",
];

const DESCRIPTION: &str = "Run JavaScript in a sandbox: the input is the raw body of an async function (not JSON, no code fence). Tools are `await tools.<name>(args)`: the tools you are offered. Calls resolve to JSON values, or text for tools without an output type, and reject on failure. Only what you `return` or `text()` comes back, so filter, join and count inside the script. Also: `console.log()`, `image(dataUrlOrImageBlock)`, `exit()`, `store(key, value)`/`load(key)` across calls, an optional first line `// @options: {\"max_output_tokens\": 10000, \"timeout_ms\": 60000}`.";

pub struct CodemodeTool {
    schema: Tool,
    /// The session's tools, by the name the model knows them by.
    tools: Arc<Vec<(String, Arc<dyn AgentTool>)>>,
    /// The session's active tool names; a script may only call what the model
    /// itself could call.
    active: Arc<parking_lot::RwLock<Vec<String>>>,
}

impl CodemodeTool {
    pub fn new(
        tools: Arc<Vec<(String, Arc<dyn AgentTool>)>>,
        active: Arc<parking_lot::RwLock<Vec<String>>>,
    ) -> Self {
        Self {
            schema: Tool {
                name: "codemode".into(),
                description: DESCRIPTION.into(),
                parameters: Schema::new(json!({
                    "type": "object",
                    "properties": {
                        "code": {
                            "type": "string",
                            "description": "Raw JavaScript source."
                        }
                    },
                    "required": ["code"]
                })),
                constrained_sampling: None,
            },
            tools,
            active,
        }
    }
}

#[async_trait::async_trait]
impl AgentTool for CodemodeTool {
    fn schema(&self) -> &Tool {
        &self.schema
    }

    fn label(&self) -> &str {
        "codemode"
    }

    async fn execute(
        &self,
        tool_call_id: &str,
        params: Value,
        signal: CancellationToken,
        _on_update: Arc<dyn Fn(ToolResultPartial) + Send + Sync>,
    ) -> Result<AgentToolResult, AgentError> {
        let code = params
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if code.trim().is_empty() {
            return Err(AgentError::tool(
                "code is required: write JavaScript source.",
            ));
        }

        let active = self.active.read().clone();
        let callable: Vec<(String, Arc<dyn AgentTool>)> = self
            .tools
            .iter()
            .filter(|(name, _)| active.iter().any(|active| active == name))
            .filter(|(name, _)| !MODEL_ONLY_TOOLS.contains(&name.as_str()))
            .filter(|(name, _)| name != "codemode")
            .cloned()
            .collect();

        let host = Arc::new(NestedHost {
            tools: callable.iter().cloned().collect(),
            specs: callable
                .iter()
                .map(|(name, tool)| ToolSpec {
                    name: name.clone(),
                    description: tool.schema().description.clone(),
                })
                .collect(),
            handle: tokio::runtime::Handle::current(),
            signal: signal.clone(),
            parent: tool_call_id.to_string(),
            calls: Arc::new(AtomicU64::new(0)),
        });

        let abort = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let abort_flag = abort.clone();
        let abort_signal = signal.clone();
        let watch = tokio::spawn(async move {
            abort_signal.cancelled().await;
            abort_flag.store(true, Ordering::Relaxed);
        });

        let result = tokio::task::spawn_blocking(move || {
            pi_star_codemode::run(
                host,
                &code,
                RunOptions {
                    memory_limit_bytes: DEFAULT_MEMORY_LIMIT_BYTES,
                    timeout: None,
                    max_output_tokens: pi_star_codemode::DEFAULT_MAX_OUTPUT_TOKENS,
                    abort,
                    store: Map::new(),
                },
            )
        })
        .await
        .map_err(|error| AgentError::tool(format!("codemode task failed: {error}")))?;
        watch.abort();

        into_result(result)
    }
}

/// A nested call for the sandbox: it runs the real tool through the same
/// pipeline a model call would, with the parent's cancellation signal.
struct NestedHost {
    tools: HashMap<String, Arc<dyn AgentTool>>,
    specs: Vec<ToolSpec>,
    handle: tokio::runtime::Handle,
    signal: CancellationToken,
    parent: String,
    calls: Arc<AtomicU64>,
}

impl ToolHost for NestedHost {
    fn tools(&self) -> Vec<ToolSpec> {
        self.specs.clone()
    }

    fn is_cancelled(&self) -> bool {
        self.signal.is_cancelled()
    }

    fn call(&self, name: &str, args: Value) -> Result<Value, String> {
        let tool = self
            .tools
            .get(name)
            .ok_or_else(|| format!("Unknown tool: {name}"))?;
        let id = format!(
            "{}/{}/{}",
            self.parent,
            name,
            self.calls.fetch_add(1, Ordering::Relaxed) + 1
        );
        let signal = self.signal.clone();
        let future = tool.execute(&id, args, signal, Arc::new(|_| {}));
        let result = self
            .handle
            .block_on(future)
            .map_err(|error| error.to_string())?;
        Ok(content_to_value(result.content))
    }
}

fn content_to_value(content: Vec<TextContentOrImage>) -> Value {
    let mut texts = Vec::new();
    let mut images = Vec::new();
    for block in content {
        match block {
            TextContentOrImage::Text(text) => texts.push(text.text),
            TextContentOrImage::Image(image) => images.push(json!({
                "type": "image",
                "data": image.data,
                "mimeType": image.mime_type,
            })),
        }
    }
    if images.is_empty() {
        return Value::String(texts.join("\n"));
    }
    if texts.is_empty() && images.len() == 1 {
        return images.remove(0);
    }
    let mut blocks: Vec<Value> = texts
        .into_iter()
        .map(|text| json!({ "type": "text", "text": text }))
        .collect();
    blocks.extend(images);
    Value::Array(blocks)
}

/// Turn a script result into the tool result the interface renders: the header
/// pi's codemode cards expect, the output blocks, and the nested calls.
fn into_result(result: ScriptResult) -> Result<AgentToolResult, AgentError> {
    let header = format!(
        "Script {}\nWall time {:.1} seconds\nOutput:\n",
        if result.ok { "completed" } else { "failed" },
        result.wall_time.as_secs_f64()
    );
    let mut content: Vec<TextContentOrImage> = vec![text_block(header)];
    for item in result.output {
        match item {
            ContentItem::Text(text) => content.push(text_block(text)),
            ContentItem::Image { data, mime_type } => {
                content.push(TextContentOrImage::Image(ImageContent {
                    kind: pi_star_ai::types::ImageContentType,
                    data,
                    mime_type,
                }));
            }
        }
    }
    let mut details = calls_details(&result.calls);
    if let Some(path) = &result.full_output_path {
        details["fullOutputPath"] = Value::String(path.clone());
    }
    match result.error {
        Some(error) => {
            let message = error_message(&error);
            content.push(text_block(format!("Script error:\n{message}")));
            Err(AgentError::tool(
                content
                    .into_iter()
                    .filter_map(|block| match block {
                        TextContentOrImage::Text(text) => Some(text.text),
                        TextContentOrImage::Image(_) => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ))
        }
        None => Ok(AgentToolResult {
            content,
            details,
            usage: None,
            added_tool_names: Vec::new(),
            terminate: false,
        }),
    }
}

fn calls_details(calls: &[CallRecord]) -> Value {
    json!({
        "calls": calls.iter().map(CallRecord::to_json).collect::<Vec<_>>(),
        "omittedCalls": 0,
    })
}

fn error_message(error: &pi_star_codemode::ScriptError) -> String {
    let head = match error.kind {
        ErrorKind::Script => match &error.stack {
            Some(stack) if stack.contains(&error.message) || error.message.is_empty() => {
                stack.clone()
            }
            Some(stack) => format!("{}\n{stack}", error.message),
            None => error.message.clone(),
        },
        ErrorKind::Timeout => format!("Script timed out: {}", error.message),
        ErrorKind::Aborted => format!("Script aborted: {}", error.message),
        ErrorKind::Sandbox => format!("Script sandbox failed: {}", error.message),
        ErrorKind::InvalidSource => error.message.clone(),
    };
    head
}

fn text_block(text: impl Into<String>) -> TextContentOrImage {
    TextContentOrImage::Text(TextContent {
        kind: pi_star_ai::types::TextContentType,
        text: text.into(),
        text_signature: None,
    })
}

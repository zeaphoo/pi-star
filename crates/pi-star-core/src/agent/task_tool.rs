//! The `task` tool: the agent's half of project tasks.
//!
//! The list comes from the project's files — the same list the terminal's Run
//! button shows — so "run the tests" means one known command instead of a guess
//! at how this repository does it. A run is server-owned: a dev server keeps
//! running after the turn ends, `output` reads its log, and running it again
//! restarts it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use pi_star_agent::agent_tool::AgentTool;
use pi_star_agent::error::AgentError;
use pi_star_agent::types::{AgentToolResult, TextContentOrImage, ToolResultPartial};
use pi_star_ai::types::Tool;
use schemars::JsonSchema;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use crate::tasks::{self, ProjectTask, TaskRunView};

const DEFAULT_WAIT_SECONDS: f64 = 120.0;
const MAX_WAIT_SECONDS: f64 = 600.0;
const DEFAULT_TAIL_LINES: usize = 200;

#[derive(Debug, Clone, JsonSchema, Deserialize)]
pub struct TaskInput {
    /// "list", "run", "output" or "stop".
    pub action: String,
    /// A task's label (or id) from "list".
    #[serde(default)]
    pub task: Option<String>,
    /// A run id from "list"; only needed when a task has run more than once.
    #[serde(default)]
    pub run: Option<String>,
    /// Keep the task running and return at once: use it for servers, watchers
    /// and anything that does not exit on its own.
    #[serde(default)]
    pub background: Option<bool>,
    /// For a foreground run, seconds to wait before returning (default 120).
    /// The run keeps going when the wait gives up.
    #[serde(default)]
    pub timeout: Option<f64>,
    /// For "output", how many trailing lines to return (default 200).
    #[serde(default)]
    pub tail: Option<u32>,
    /// "repo" (default) lists the checkout the project is in; "workspace"
    /// lists every folder scanned below the project root. Ignored when
    /// `project` names one.
    #[serde(default)]
    pub scope: Option<String>,
    /// A checkout to work in, by folder name or path (`api`, `apps/api`).
    /// This is the same list the terminal's project picker shows.
    #[serde(default)]
    pub project: Option<String>,
}

pub struct TaskTool {
    schema: Tool,
    cwd: PathBuf,
}

impl TaskTool {
    fn schema() -> Tool {
        let params = schemars::schema_for!(TaskInput);
        Tool {
            name: "task".to_string(),
            description: "Run a command this project declares, instead of guessing it: \
                `list` shows the tasks from .pi-star/tasks.json, package.json scripts, the Makefile \
                and the justfile; `run` starts one in the project (with background=true for \
                servers and watchers, which keeps running after the turn and is restarted by \
                running it again); `output` reads a run's recent log; `stop` ends it. Prefer this \
                over `bash` for anything the project already declares — the command, its \
                directory and its arguments are the project's own."
                .to_string(),
            parameters: pi_star_ai::types::Schema::new(
                serde_json::to_value(params).unwrap_or_default(),
            ),
            constrained_sampling: None,
        }
    }

    pub fn new(cwd: PathBuf) -> Self {
        Self {
            schema: Self::schema(),
            cwd,
        }
    }

    /// The scan the action works on: the whole project root, or one checkout.
    /// A named project filters the scan itself, so a large workspace cannot
    /// fill the task cap with other projects first.
    fn scan(&self, project: Option<&str>) -> Result<tasks::TaskScan, AgentError> {
        let scan = tasks::discover(&self.cwd);
        let Some(project) = project.map(str::trim).filter(|project| !project.is_empty()) else {
            return Ok(scan);
        };
        let root = tasks::find_repo(&scan, project)
            .map_err(|error| AgentError::Tool(format!("task: {error}")))?;
        Ok(tasks::discover_in(&self.cwd, Some(&root)))
    }

    fn visible(&self, scan: &tasks::TaskScan, scope: Option<&str>) -> Vec<ProjectTask> {
        match scope.map(str::trim).map(str::to_lowercase) {
            Some(scope) if scope == "workspace" => scan.tasks.clone(),
            _ => tasks::in_repo_scope(scan, &scan.tasks),
        }
    }

    /// A task is looked up in the checkout first, then in the whole scan: a
    /// workspace that holds several repositories should not make the agent
    /// qualify every name it means locally.
    fn resolve(&self, needle: &str, scan: &tasks::TaskScan) -> Result<ProjectTask, AgentError> {
        let local = tasks::in_repo_scope(scan, &scan.tasks);
        match tasks::find_task(&local, needle) {
            Ok(task) => Ok(task),
            Err(local_error) => {
                if scan.repo_root.is_none() || local.len() == scan.tasks.len() {
                    return Err(AgentError::Tool(format!("task: {local_error}")));
                }
                tasks::find_task(&scan.tasks, needle)
                    .map_err(|error| AgentError::Tool(format!("task: {error}")))
            }
        }
    }

    fn list(&self, input: &TaskInput) -> Result<AgentToolResult, AgentError> {
        let scan = self.scan(input.project.as_deref())?;
        let list = match input
            .project
            .as_deref()
            .map(str::trim)
            .filter(|project| !project.is_empty())
        {
            // A named project is already the only one in the scan.
            Some(_) => scan.tasks.clone(),
            None => self.visible(&scan, input.scope.as_deref()),
        };
        let runs = tasks::runner().runs_for(Some(&self.cwd), 0);
        let running = runs
            .iter()
            .filter(|run| run.running)
            .map(|run| (run.task_id.as_str(), run))
            .collect::<std::collections::HashMap<_, _>>();
        let scope = if list.len() == scan.tasks.len() && !scan.tasks.is_empty() {
            "workspace"
        } else {
            "repo"
        };
        let project = input
            .project
            .as_deref()
            .map(str::trim)
            .filter(|project| !project.is_empty());
        let mut lines = match project {
            Some(project) => vec![format!(
                "Tasks for project `{project}` in {}",
                self.cwd.display()
            )],
            None => vec![format!("Tasks for {} (scope: {scope})", self.cwd.display())],
        };
        if list.is_empty() {
            lines.push(
                "No tasks found. Projects declare them in package.json scripts, a Makefile or \
                 justfile, .vscode/tasks.json, Cargo.toml, deno.json or a Taskfile."
                    .to_string(),
            );
        }
        let mut current_dir = None;
        for task in &list {
            if current_dir.as_deref() != Some(task.dir.as_str()) {
                current_dir = Some(task.dir.clone());
                lines.push(if task.dir.is_empty() {
                    ".".to_string()
                } else {
                    format!("{}/", task.dir)
                });
            }
            let state = match running.get(task.id.as_str()) {
                Some(run) => format!("  [running {}, pid {}]", run.id, run.pid),
                None => String::new(),
            };
            lines.push(format!("- {}: `{}`{state}", task.label, task.command));
        }
        if !list.is_empty() {
            lines.push(
                "Run one with action=\"run\" and task=<label> (or \"dir/label\" when the label \
                 repeats). Use background=true for a server; starting it again restarts it."
                    .to_string(),
            );
        }
        if scope == "repo" && scan.tasks.len() > list.len() {
            lines.push(format!(
                "{} more task(s) are outside this checkout; pass scope=\"workspace\" to see them.",
                scan.tasks.len() - list.len()
            ));
        }
        Ok(text(lines.join("\n")))
    }

    fn render_run(&self, run: &TaskRunView, waited: Option<Duration>) -> String {
        let where_ = if run.dir.is_empty() {
            run.cwd.clone()
        } else {
            format!("{} ({})", run.dir, run.cwd)
        };
        let mut header = if run.running {
            format!(
                "`{}` is running in {where_} (run {}, pid {})",
                run.label, run.id, run.pid
            )
        } else {
            format!(
                "`{}` exited with code {} in {where_} (run {})",
                run.label,
                run.exit_code.unwrap_or(-1),
                run.id
            )
        };
        if let Some(waited) = waited {
            header.push_str(&format!(" after {:.1}s", waited.as_secs_f64()));
        }
        if run.running && waited.is_some() {
            header.push_str(&format!(
                "\nIt is still running; read it with action=\"output\" (run \"{}\") and end it with action=\"stop\".",
                run.id
            ));
        }
        let output = run.output.trim_end();
        if output.is_empty() {
            header
        } else {
            format!("{header}\n\n{output}")
        }
    }

    async fn run(
        &self,
        input: &TaskInput,
        signal: &CancellationToken,
    ) -> Result<AgentToolResult, AgentError> {
        let task = self.resolve(
            input.task.as_deref().unwrap_or_default(),
            &self.scan(input.project.as_deref())?,
        )?;
        let run = tasks::runner()
            .start(&self.cwd, &task)
            .await
            .map_err(|error| AgentError::Tool(format!("task: {error}")))?;
        if input.background.unwrap_or(false) {
            let view = run.view(DEFAULT_TAIL_LINES);
            return Ok(text(self.render_run(&view, None)));
        }
        let seconds = input
            .timeout
            .unwrap_or(DEFAULT_WAIT_SECONDS)
            .clamp(1.0, MAX_WAIT_SECONDS);
        let started = std::time::Instant::now();
        let waited = async {
            loop {
                if signal.is_cancelled() {
                    break;
                }
                if run.finished() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        };
        tokio::select! {
            _ = waited => {},
            _ = tokio::time::sleep(Duration::from_secs_f64(seconds)) => {},
        }
        let view = run.view(DEFAULT_TAIL_LINES);
        Ok(text(self.render_run(&view, Some(started.elapsed()))))
    }

    fn output(&self, input: &TaskInput) -> Result<AgentToolResult, AgentError> {
        let tail = input
            .tail
            .map(|value| value as usize)
            .unwrap_or(DEFAULT_TAIL_LINES)
            .max(1);
        let run = match input.run.as_deref().filter(|id| !id.trim().is_empty()) {
            Some(id) => tasks::runner().get(id.trim()),
            None => {
                let task = self.resolve(
                    input.task.as_deref().unwrap_or_default(),
                    &self.scan(input.project.as_deref())?,
                )?;
                tasks::runner()
                    .runs_for(Some(&self.cwd), 0)
                    .into_iter()
                    .filter(|run| run.task_id == task.id)
                    .next_back()
                    .and_then(|view| tasks::runner().get(&view.id))
            }
        };
        let Some(run) = run else {
            return Err(AgentError::Tool(
                "task: no run to read; start one with action=\"run\"".to_string(),
            ));
        };
        Ok(text(self.render_run(&run.view(tail), None)))
    }

    fn stop(&self, input: &TaskInput) -> Result<AgentToolResult, AgentError> {
        let run_id = input.run.as_deref().filter(|id| !id.trim().is_empty());
        let stopped = match run_id {
            Some(id) => tasks::runner().stop(id.trim()),
            None => {
                let task = self.resolve(
                    input.task.as_deref().unwrap_or_default(),
                    &self.scan(input.project.as_deref())?,
                )?;
                tasks::runner().stop_task(&self.cwd, &task.id)
            }
        };
        if !stopped {
            return Ok(text(
                "Nothing to stop: that task is not running in this project.".to_string(),
            ));
        }
        Ok(text("Stopped.".to_string()))
    }
}

fn text(body: String) -> AgentToolResult {
    AgentToolResult {
        content: vec![TextContentOrImage::text(body)],
        details: serde_json::Value::Null,
        ..Default::default()
    }
}

#[async_trait]
impl AgentTool for TaskTool {
    fn schema(&self) -> &Tool {
        &self.schema
    }

    fn label(&self) -> &str {
        "Task"
    }

    async fn execute(
        &self,
        _tool_call_id: &str,
        params: serde_json::Value,
        signal: CancellationToken,
        _on_update: Arc<dyn Fn(ToolResultPartial) + Send + Sync>,
    ) -> Result<AgentToolResult, AgentError> {
        let input: TaskInput = serde_json::from_value(params)
            .map_err(|error| AgentError::Validation(format!("task input invalid: {error}")))?;
        match input.action.trim().to_lowercase().as_str() {
            "list" => self.list(&input),
            "run" => self.run(&input, &signal).await,
            "output" => self.output(&input),
            "stop" => self.stop(&input),
            other => Err(AgentError::Validation(format!(
                "task: unknown action `{other}` (use list, run, output or stop)"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pi_star_agent::agent_tool::AgentTool;

    fn body(result: &AgentToolResult) -> String {
        match result.content.first() {
            Some(TextContentOrImage::Text(content)) => content.text.clone(),
            _ => String::new(),
        }
    }

    fn workspace() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for repo in ["web", "api"] {
            let path = dir.path().join(repo);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(
                path.join("package.json"),
                format!(r#"{{"scripts": {{"dev": "echo ran-in-{repo}"}}}}"#),
            )
            .unwrap();
            let status = std::process::Command::new("git")
                .arg("-C")
                .arg(&path)
                .args(["init", "-q"])
                .status()
                .expect("git init");
            assert!(status.success());
        }
        dir
    }

    async fn call(tool: &TaskTool, args: serde_json::Value) -> Result<AgentToolResult, AgentError> {
        tool.execute("call-1", args, CancellationToken::new(), Arc::new(|_| {}))
            .await
    }

    #[tokio::test]
    async fn list_narrows_to_a_named_project_and_names_one_it_does_not_know() {
        let dir = workspace();
        let tool = TaskTool::new(dir.path().to_path_buf());

        let api = call(
            &tool,
            serde_json::json!({"action": "list", "project": "api"}),
        )
        .await
        .unwrap();
        let api = body(&api);
        assert!(api.contains("project `api`"), "{api}");
        assert!(api.contains("- dev: `npm run dev`"), "{api}");
        assert!(
            !api.contains("web"),
            "another checkout's tasks leaked: {api}"
        );

        let all = call(
            &tool,
            serde_json::json!({"action": "list", "scope": "workspace"}),
        )
        .await
        .unwrap();
        let all = body(&all);
        assert!(all.contains("api/") && all.contains("web/"), "{all}");

        let unknown = call(
            &tool,
            serde_json::json!({"action": "list", "project": "nope"}),
        )
        .await
        .unwrap_err();
        let message = match unknown {
            AgentError::Tool(message) => message,
            other => panic!("expected a tool error, got {other:?}"),
        };
        assert!(message.contains("no project `nope`"), "{message}");
        assert!(
            message.contains("api") && message.contains("web"),
            "{message}"
        );
    }

    #[tokio::test]
    async fn run_uses_the_named_project_directory() {
        let dir = workspace();
        let tool = TaskTool::new(dir.path().to_path_buf());
        let result = call(
            &tool,
            serde_json::json!({
                "action": "run",
                "project": "api",
                "task": "dev",
                "timeout": 20
            }),
        )
        .await
        .unwrap();
        let text = body(&result);
        assert!(text.contains("ran-in-api"), "{text}");
        assert!(text.contains("in api ("), "wrong label: {text}");
        // The script that ran is the one in api's package.json, so the child
        // started in that directory; its spelling differs on Windows.
        assert!(text.contains("ran-in-api"), "{text}");
        assert!(!text.contains("ran-in-web"), "{text}");
    }
}

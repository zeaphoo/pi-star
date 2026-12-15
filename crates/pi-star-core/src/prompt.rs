//! QuickPI's system prompt, rendered the way pi's coding agent renders it.
//!
//! pi's `buildSystemPrompt` composes ordered, independently replaceable
//! sections (preamble, tools, rules, docs, addendum, project_context, skills,
//! cwd) and joins them with blank lines. The old pi-star prompt was a single
//! sentence plus skill bodies; this module restores the section format, the
//! project context files, `SYSTEM.md`/`APPEND_SYSTEM.md`, the docs paths and
//! the model-visible `<available_skills>` listing.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::Value;

use crate::config::Config;
use crate::resources;
use crate::settings;

const DEFAULT_PREAMBLE: &str = "You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.";

fn tool_snippet(name: &str) -> Option<&'static str> {
    match name {
        "read" => Some("Read file contents"),
        "bash" => Some("Execute bash commands (ls, grep, find, etc.)"),
        "powershell" => Some("Execute PowerShell commands"),
        "edit" => Some(
            "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
        ),
        "write" => Some("Create or overwrite files"),
        "grep" => Some("Search file contents for patterns (respects .gitignore)"),
        "find" => Some("Find files by glob pattern (respects .gitignore)"),
        "ls" => Some("List directory contents"),
        "codemode" => Some("Run JavaScript that calls other tools"),
        _ => None,
    }
}

pub fn tool_guidelines(name: &str) -> &'static [&'static str] {
    match name {
        "read" => &["Use read to examine files instead of cat or sed."],
        "bash" => {
            &["You can inspect PI_* environment variables for current model and session details."]
        }
        "powershell" => {
            &["You can inspect PI_* environment variables for current model and session details."]
        }
        "edit" => &[
            "Use edit for precise changes (edits[].oldText must match exactly)",
            "When changing multiple separate locations in one file, use one edit call with multiple entries in edits[] instead of multiple edit calls",
            "Each edits[].oldText is matched against the original file, not after earlier edits are applied. Do not emit overlapping or nested edits. Merge nearby changes into one edit.",
            "Keep edits[].oldText as small as possible while still being unique in the file. Do not pad with large unchanged regions.",
        ],
        "write" => &["Use write only for new files or complete rewrites."],
        "codemode" => &[
            "Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.",
        ],
        _ => &[],
    }
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// What a subagent's profile changes about the prompt.
#[derive(Debug, Clone)]
pub struct PromptResources {
    /// `prompt_mode: replace`: this text is the whole system prompt.
    pub replace: Option<String>,
    /// `prompt_mode: append`: sections appended after the default prompt.
    pub append: Vec<String>,
    /// `load_skills: false` hides the skill catalog and preloads.
    pub include_skills: bool,
    /// `skills: [...]`: preload these skills' bodies instead of the catalog.
    pub skills: Option<Vec<String>>,
}

impl Default for PromptResources {
    fn default() -> Self {
        Self {
            replace: None,
            append: Vec::new(),
            include_skills: true,
            skills: None,
        }
    }
}

fn section(name: &str, content: &str) -> String {
    format!("<{name}>\n{content}\n</{name}>")
}

/// Identity of the model a system prompt is sent to: pi names it in a `model`
/// section, which follows model switches. Some models (Qwen4) reason far less
/// on agent turns when the prompt does not name them.
#[derive(Debug, Clone)]
pub struct PromptModel<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub provider: &'a str,
}

/// pi's wording: the name, then how to identify it.
fn model_section(model: &PromptModel) -> String {
    let details = if model.name == model.id {
        format!("provider: {}", model.provider)
    } else {
        format!("id: {}, provider: {}", model.id, model.provider)
    };
    format!("You are powered by the model {} ({details}).", model.name)
}

fn build_rules(tools: &[String]) -> String {
    let has_bash = tools.iter().any(|tool| tool == "bash");
    let has_powershell = tools.iter().any(|tool| tool == "powershell");
    let has_grep = tools.iter().any(|tool| tool == "grep");
    let has_find = tools.iter().any(|tool| tool == "find");
    let has_ls = tools.iter().any(|tool| tool == "ls");
    let mut rules: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut add = |rule: &str| {
        let normalized = rule.trim();
        if !normalized.is_empty() && seen.insert(normalized.to_string()) {
            rules.push(normalized.to_string());
        }
    };
    if (has_bash || has_powershell) && !has_grep && !has_find && !has_ls {
        if has_bash && has_powershell {
            add(
                "Use bash or PowerShell for file operations like listing, searching, and finding files",
            );
        } else if has_powershell {
            add("Use PowerShell for file operations like listing, searching, and finding files");
        } else {
            add("Use bash for file operations like ls, rg, find");
        }
    }
    for tool in tools {
        for rule in tool_guidelines(tool) {
            add(rule);
        }
    }
    add("Be concise in your responses");
    add("Show file paths clearly when working with files");
    rules
        .into_iter()
        .map(|rule| format!("- {rule}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn pi_package_dir() -> Option<&'static PathBuf> {
    static CACHE: OnceLock<Option<PathBuf>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            if let Ok(dir) = std::env::var("PI_PACKAGE_DIR") {
                let path = PathBuf::from(dir);
                if path.is_dir() {
                    return Some(path);
                }
            }
            let cli = std::env::var("PI_STAR_PI_CLI").unwrap_or_else(|_| "pi".to_string());
            let candidate = if cli.contains('/') {
                Some(PathBuf::from(&cli))
            } else {
                std::env::var_os("PATH").and_then(|paths| {
                    std::env::split_paths(&paths)
                        .map(|dir| dir.join(&cli))
                        .find(|path| path.is_file())
                })
            }?;
            let resolved = std::fs::canonicalize(&candidate).ok()?;
            let mut current = resolved.parent()?;
            loop {
                if current.join("package.json").is_file() {
                    return Some(current.to_path_buf());
                }
                current = current.parent()?;
            }
        })
        .as_ref()
}

fn docs_section() -> Option<String> {
    let root = pi_package_dir()?;
    let readme = root.join("README.md");
    let docs = root.join("docs");
    let examples = root.join("examples");
    Some(format!(
        "Pi documentation (read only when the user asks about pi itself, its SDK, extensions, themes, skills, or TUI):\n- Main documentation: {}\n- Additional docs: {}\n- Examples: {} (extensions, custom tools, SDK)\n- When reading pi docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory\n- When asked about: extensions (docs/extensions.md, examples/extensions/), themes (docs/themes.md), skills (docs/skills.md), prompt templates (docs/prompt-templates.md), TUI components (docs/tui.md), keybindings (docs/keybindings.md), SDK integrations (docs/sdk.md), custom providers (docs/custom-provider.md), adding models (docs/models.md), pi packages (docs/packages.md), environment variables (docs/environment-variables.md), MCP servers (docs/mcp.md), codemode scripts and non-LLM models such as classifiers and image models (docs/codemode.md)\n- When working on pi topics, read the docs and examples, and follow .md cross-references before implementing\n- Always read pi .md files completely and follow links to related docs (e.g. tui.md for TUI API details)",
        readme.display(),
        docs.display(),
        examples.display(),
    ))
}

const CONTEXT_CANDIDATES: [&str; 5] = [
    "AGENTS.override.md",
    "AGENTS.md",
    "AGENTS.MD",
    "CLAUDE.md",
    "CLAUDE.MD",
];

fn context_file_in(dir: &Path) -> Option<(PathBuf, String)> {
    for name in CONTEXT_CANDIDATES {
        let path = dir.join(name);
        if path.is_file() {
            if let Ok(content) = std::fs::read_to_string(&path) {
                return Some((path, content));
            }
        }
    }
    None
}

fn project_context_files(config: &Config, cwd: &Path) -> Vec<(PathBuf, String)> {
    let mut files = Vec::new();
    // The same file reached twice through a symlink or different casing (the
    // agent dir and an ancestor, on Windows) is one context file, not two.
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut is_seen = |seen: &[PathBuf], path: &Path| {
        seen.iter()
            .any(|entry| entry == path || crate::project::same_path(entry, path))
    };
    if let Some(global) = context_file_in(&config.agent_dir) {
        seen.push(global.0.clone());
        files.push(global);
    }
    let mut ancestors = Vec::new();
    let mut current = cwd.to_path_buf();
    loop {
        if let Some(file) = context_file_in(&current) {
            if !is_seen(&seen, &file.0) {
                seen.push(file.0.clone());
                ancestors.insert(0, file);
            }
        }
        let Some(parent) = current.parent() else {
            break;
        };
        if parent == current {
            break;
        }
        current = parent.to_path_buf();
    }
    files.extend(ancestors);
    files
}

fn project_context_section(files: &[(PathBuf, String)]) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let mut parts = vec!["Project-specific instructions and guidelines:".to_string()];
    for (path, content) in files {
        parts.push(format!(
            "<project_instructions path=\"{}\">\n{}\n</project_instructions>",
            path.to_string_lossy(),
            content
        ));
    }
    Some(parts.join("\n\n"))
}

fn discover_system_prompt(config: &Config, cwd: &Path) -> Option<String> {
    let trusted = settings::project_trust(config, cwd).trusted;
    let project = cwd.join(resources::CONFIG_DIR_NAME).join("SYSTEM.md");
    if trusted && project.is_file() {
        return std::fs::read_to_string(project).ok();
    }
    let global = config.agent_dir.join("SYSTEM.md");
    global
        .is_file()
        .then(|| std::fs::read_to_string(global).ok())
        .flatten()
}

fn discover_append_system_prompt(config: &Config, cwd: &Path) -> Option<String> {
    let trusted = settings::project_trust(config, cwd).trusted;
    let project = cwd
        .join(resources::CONFIG_DIR_NAME)
        .join("APPEND_SYSTEM.md");
    if trusted && project.is_file() {
        return std::fs::read_to_string(project).ok();
    }
    let global = config.agent_dir.join("APPEND_SYSTEM.md");
    global
        .is_file()
        .then(|| std::fs::read_to_string(global).ok())
        .flatten()
}

fn skills_catalog_section(config: &Config, cwd: &Path, tools: &[String]) -> Option<String> {
    let reader = if tools.iter().any(|tool| tool == "read") {
        Some("read")
    } else if tools.iter().any(|tool| tool == "bash") {
        Some("bash")
    } else {
        None
    }?;
    let (skills, _, _) = resources::load_skills(config, cwd);
    let visible: Vec<_> = skills
        .into_iter()
        .filter(|skill| !skill.disable_model_invocation)
        .collect();
    if visible.is_empty() {
        return None;
    }
    let mut lines = vec![
        "The following skills provide specialized instructions for specific tasks.".to_string(),
        if reader == "read" {
            "Use the read tool to load a skill's file when the task matches its description."
                .to_string()
        } else {
            "Use bash to load a skill's file when the task matches its description.".to_string()
        },
        "When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.".to_string(),
        String::new(),
        "<available_skills>".to_string(),
    ];
    for skill in visible {
        lines.push("  <skill>".to_string());
        lines.push(format!("    <name>{}</name>", escape_xml(&skill.name)));
        lines.push(format!(
            "    <description>{}</description>",
            escape_xml(&skill.description)
        ));
        lines.push(format!(
            "    <location>{}</location>",
            escape_xml(&skill.file_path.to_string_lossy())
        ));
        lines.push("  </skill>".to_string());
    }
    lines.push("</available_skills>".to_string());
    Some(lines.join("\n"))
}

/// The bodies of the skills a profile names, frontmatter stripped, in the
/// profile's order. A missing or unreadable name becomes one warning line so
/// the rest still load, as pi-web's preload does.
fn preloaded_skills_section(config: &Config, cwd: &Path, names: &[String]) -> Option<String> {
    if names.is_empty() {
        return None;
    }
    let (skills, _, _) = resources::load_skills(config, cwd);
    let mut lines = vec![
        "The following skills were selected by this subagent's profile. Their instructions apply to this task.".to_string(),
        String::new(),
    ];
    for name in names {
        match skills.iter().find(|skill| &skill.name == name) {
            Some(skill) => {
                let content = std::fs::read_to_string(&skill.file_path).unwrap_or_default();
                let body = pi_star_harness::frontmatter::parse_frontmatter(&content)
                    .map(|(_, body)| body)
                    .unwrap_or(content);
                lines.push(format!("## {name}\n\n{}", body.trim()));
                lines.push(String::new());
            }
            None => {
                lines.push(format!("- Skill not found or unreadable: {name}"));
            }
        }
    }
    Some(lines.join("\n").trim_end().to_string())
}

const DEFAULT_TOOL_NAMES: [&str; 4] = ["read", "bash", "edit", "write"];

fn merge_default_tools(base: Option<&Value>, overrides: Option<&Value>) -> Option<Vec<String>> {
    let base = base.and_then(Value::as_array);
    let overrides = overrides.and_then(Value::as_array);
    match (base, overrides) {
        (_, None) => base.map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        }),
        (Some(base), Some(overrides))
            if overrides.iter().all(|entry| {
                entry
                    .as_str()
                    .is_some_and(|value| value.starts_with('+') || value.starts_with('-'))
            }) =>
        {
            let mut merged: Vec<String> = base
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            merged.extend(
                overrides
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned),
            );
            Some(merged)
        }
        (_, Some(overrides)) => Some(
            overrides
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        ),
    }
}

fn resolve_default_tools(entries: &[String]) -> Vec<String> {
    let plain: Vec<String> = entries
        .iter()
        .filter(|entry| !entry.starts_with('+') && !entry.starts_with('-'))
        .cloned()
        .collect();
    let mut tools = if !plain.is_empty() || entries.is_empty() {
        plain
    } else {
        DEFAULT_TOOL_NAMES
            .iter()
            .map(|name| name.to_string())
            .collect()
    };
    for entry in entries {
        let Some(name) = entry.get(1..).filter(|name| !name.is_empty()) else {
            continue;
        };
        if entry.starts_with('+') {
            if !tools.iter().any(|tool| tool == name) {
                tools.push(name.to_string());
            }
        } else if entry.starts_with('-') {
            tools.retain(|tool| tool != name);
        }
    }
    tools
}

/// The tool loadout a session starts with when it has no persisted
/// `pi-star:tool-selection`: settings.json `defaultTools`, merged across the
/// project and global layers, with pi's own read/bash/edit/write fallback.
pub fn default_tool_names(config: &Config, cwd: &Path) -> Vec<String> {
    let global = settings::read_settings(config);
    let project = if settings::project_trust(config, cwd).trusted {
        std::fs::read_to_string(cwd.join(resources::CONFIG_DIR_NAME).join("settings.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let merged = merge_default_tools(global.get("defaultTools"), project.get("defaultTools"));
    match merged {
        Some(entries) => resolve_default_tools(&entries),
        None => DEFAULT_TOOL_NAMES
            .iter()
            .map(|name| name.to_string())
            .collect(),
    }
}

/// Render the QuickPI system prompt for a session. `active_tools` is the
/// loadout after `pi-star:tool-selection` and `set_tools` are applied.
pub fn build_system_prompt(
    config: &Config,
    cwd: &Path,
    active_tools: &[String],
    model: Option<&PromptModel>,
) -> String {
    build_system_prompt_with(
        config,
        cwd,
        active_tools,
        &PromptResources::default(),
        model,
    )
}

/// The prompt for a subagent: a profile may replace it, append to it, hide the
/// skill catalog, or preload named skills' bodies.
pub fn build_system_prompt_with(
    config: &Config,
    cwd: &Path,
    active_tools: &[String],
    resources: &PromptResources,
    model: Option<&PromptModel>,
) -> String {
    if let Some(exact) = &resources.replace {
        return exact.trim().to_string();
    }
    let custom_prompt = discover_system_prompt(config, cwd)
        .map(|prompt| prompt.trim().to_string())
        .filter(|prompt| !prompt.is_empty());
    let mut sections: Vec<String> = Vec::new();
    match custom_prompt {
        Some(prompt) => sections.push(prompt),
        None => {
            sections.push(DEFAULT_PREAMBLE.to_string());
            let visible: Vec<(&String, &str)> = active_tools
                .iter()
                .filter_map(|tool| tool_snippet(tool).map(|snippet| (tool, snippet)))
                .collect();
            let tools = if visible.is_empty() {
                "(none)".to_string()
            } else {
                visible
                    .iter()
                    .map(|(name, snippet)| format!("- {name}: {snippet}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            sections.push(section(
                "tools",
                &format!(
                    "{tools}\n\nIn addition to the tools above, you may have access to other custom tools depending on the project."
                ),
            ));
            sections.push(section("rules", &build_rules(active_tools)));
            if let Some(docs) = docs_section() {
                sections.push(section("docs", &docs));
            }
        }
    }
    if let Some(append) = discover_append_system_prompt(config, cwd)
        .map(|prompt| prompt.trim().to_string())
        .filter(|prompt| !prompt.is_empty())
    {
        sections.push(section("addendum", &append));
    }
    if let Some(context) = project_context_section(&project_context_files(config, cwd)) {
        sections.push(section("project_context", &context));
    }
    for extra in &resources.append {
        let extra = extra.trim();
        if !extra.is_empty() {
            sections.push(extra.to_string());
        }
    }
    if resources.include_skills {
        match &resources.skills {
            Some(names) => {
                if let Some(skills) = preloaded_skills_section(config, cwd, names) {
                    sections.push(section("skills", &skills));
                }
            }
            None => {
                if let Some(skills) = skills_catalog_section(config, cwd, active_tools) {
                    sections.push(section("skills", &skills));
                }
            }
        }
    }
    // pi puts the model last before the cwd, so a switch rewrites one section.
    if let Some(model) = model {
        sections.push(section("model", &model_section(model)));
    }
    sections.push(section("cwd", &cwd.to_string_lossy().replace('\\', "/")));
    sections.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sections_follow_pi_order_and_include_cwd() {
        let temp = tempfile::tempdir().unwrap();
        let config = Config::new(Some(temp.path().join("agent")), None).unwrap();
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let prompt = build_system_prompt(
            &config,
            &cwd,
            &["read".to_string(), "bash".to_string()],
            None,
        );
        assert!(prompt.starts_with(DEFAULT_PREAMBLE));
        assert!(prompt.contains("<tools>"));
        assert!(prompt.contains("- read: Read file contents"));
        assert!(prompt.contains("<rules>"));
        assert!(prompt.contains("- Use read to examine files instead of cat or sed."));
        assert!(prompt.contains("<cwd>"));
        assert!(prompt.ends_with("</cwd>"));
        assert!(prompt.find("<tools>").unwrap() < prompt.find("<rules>").unwrap());
        assert!(prompt.find("<rules>").unwrap() < prompt.find("<cwd>").unwrap());
    }

    #[test]
    fn system_and_append_files_are_custom_and_addendum() {
        let temp = tempfile::tempdir().unwrap();
        let agent = temp.path().join("agent");
        let cwd = temp.path().join("project");
        std::fs::create_dir_all(&agent).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::write(agent.join("SYSTEM.md"), "CUSTOM PROMPT\n").unwrap();
        std::fs::write(agent.join("APPEND_SYSTEM.md"), "APPENDED\n").unwrap();
        std::fs::write(cwd.join("AGENTS.md"), "project notes\n").unwrap();
        let config = Config::new(Some(agent), None).unwrap();
        let prompt = build_system_prompt(&config, &cwd, &["read".to_string()], None);
        assert!(prompt.starts_with("CUSTOM PROMPT"));
        assert!(!prompt.contains("<tools>"));
        assert!(prompt.contains("<addendum>\nAPPENDED\n</addendum>"));
        assert!(prompt.contains("<project_context>"));
        assert!(prompt.contains("project notes"));
    }

    #[cfg(unix)]
    #[test]
    fn the_same_agents_file_through_a_symlink_is_not_added_twice() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        let project = real.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(real.join("AGENTS.md"), "shared notes\n").unwrap();
        let link = temp.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let config = Config::new(Some(real), None).unwrap();
        let files = project_context_files(&config, &link.join("project"));
        assert_eq!(files.len(), 1, "{files:?}");
        assert_eq!(files[0].1, "shared notes\n");
    }
}

#[cfg(test)]
mod subagent_prompt_tests {
    use super::*;

    fn config_for(dir: &Path) -> Config {
        Config::new(Some(dir.join("agent")), None).unwrap()
    }

    #[test]
    fn the_prompt_names_the_model_it_is_sent_to() {
        let dir = tempfile::tempdir().unwrap();
        let config = config_for(dir.path());
        let cwd = dir.path().join("proj");
        std::fs::create_dir_all(&cwd).unwrap();
        let tools = vec!["read".to_string()];
        let prompt = build_system_prompt(
            &config,
            &cwd,
            &tools,
            Some(&PromptModel {
                id: "claude-sonnet-4",
                name: "Claude Sonnet 4",
                provider: "anthropic",
            }),
        );
        // pi's wording: the name, then how to identify it.
        assert!(prompt.contains(
            "<model>\nYou are powered by the model Claude Sonnet 4 (id: claude-sonnet-4, provider: anthropic).\n</model>"
        ));
        // Last before the cwd, so a switch rewrites one section.
        assert!(prompt.find("<model>").unwrap() < prompt.find("<cwd>").unwrap());
        // An id that is its own name needs no repeat.
        let anonymous = build_system_prompt(
            &config,
            &cwd,
            &tools,
            Some(&PromptModel {
                id: "qwen3:8b",
                name: "qwen3:8b",
                provider: "local",
            }),
        );
        assert!(anonymous.contains("(provider: local)."));
        // A session that knows no model (a file opened before its first run)
        // renders no model section at all.
        let without = build_system_prompt(&config, &cwd, &tools, None);
        assert!(!without.contains("<model>"));
    }

    #[test]
    fn prompt_mode_replace_uses_only_the_profile_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let config = config_for(dir.path());
        let cwd = dir.path().join("proj");
        std::fs::create_dir_all(&cwd).unwrap();
        let prompt = build_system_prompt_with(
            &config,
            &cwd,
            &["read".to_string()],
            &PromptResources {
                replace: Some("Only this.".into()),
                ..PromptResources::default()
            },
            None,
        );
        assert_eq!(prompt, "Only this.");
    }

    #[test]
    fn prompt_mode_append_keeps_the_default_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let config = config_for(dir.path());
        let cwd = dir.path().join("proj");
        std::fs::create_dir_all(&cwd).unwrap();
        let prompt = build_system_prompt_with(
            &config,
            &cwd,
            &["read".to_string()],
            &PromptResources {
                append: vec!["Extra rules.".into()],
                ..PromptResources::default()
            },
            None,
        );
        assert!(prompt.contains(DEFAULT_PREAMBLE));
        assert!(prompt.contains("Extra rules."));
    }

    #[test]
    fn load_skills_off_hides_the_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let config = config_for(dir.path());
        let cwd = dir.path().join("proj");
        let skill = cwd.join(".pi").join("skills").join("review");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: review\ndescription: Review code\n---\n\nReview body.\n",
        )
        .unwrap();
        // `.pi/skills` needs the project's trust, as it does in pi and pi-web.
        // Without it this test passed only on a machine whose home directory
        // happens to hold skills, which the CI runner's does not.
        crate::settings::set_project_trust(&config, &cwd, true).unwrap();
        let tools = vec!["read".to_string()];
        let with_skills = build_system_prompt_with(
            &config,
            &cwd,
            &tools,
            &PromptResources {
                include_skills: true,
                ..PromptResources::default()
            },
            None,
        );
        assert!(with_skills.contains("<available_skills>"));
        let without = build_system_prompt_with(
            &config,
            &cwd,
            &tools,
            &PromptResources {
                include_skills: false,
                ..PromptResources::default()
            },
            None,
        );
        assert!(!without.contains("<available_skills>"));
    }

    #[test]
    fn a_skills_list_preloads_its_body_instead_of_the_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let config = config_for(dir.path());
        let cwd = dir.path().join("proj");
        let skill = cwd.join(".pi").join("skills").join("review");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: review\ndescription: Review code\n---\n\nReview body here.\n",
        )
        .unwrap();
        // .pi/skills now requires trust, as it does in pi and pi-web.
        crate::settings::set_project_trust(&config, &cwd, true).unwrap();
        let prompt = build_system_prompt_with(
            &config,
            &cwd,
            &["read".to_string()],
            &PromptResources {
                include_skills: true,
                skills: Some(vec!["review".into(), "missing".into()]),
                ..PromptResources::default()
            },
            None,
        );
        assert!(prompt.contains("Review body here."));
        assert!(!prompt.contains("<available_skills>"));
        assert!(prompt.contains("Skill not found or unreadable: missing"));
    }
}

//! Domain layer of pi-star: pi-compatible session files, settings, workspace
//! files, Git and the agent runtime. It intentionally has no HTTP dependency so
//! it can also be embedded in the Tauri shell.

pub mod agent;
pub mod artifacts;
pub mod checkpoints;
pub mod config;
pub mod file_access;
pub mod file_lock;
pub mod files;
pub mod git;
pub mod mcp_runtime;
pub mod model_catalog;
pub mod models;
pub mod preview_captures;
pub mod project;
pub mod project_settings;
pub mod prompt;
pub mod resources;
pub mod session;
pub mod session_index;
pub mod session_reference;
pub mod session_search;
pub mod session_stats;
pub mod session_title;
pub mod settings;
pub mod skills;
pub mod subagent_runtime;
pub mod subagents;
pub mod tasks;
pub mod terminal;
pub mod tool_result_display;
pub mod transcript_notices;
pub mod ui_state;
pub mod workspace_state;

pub use config::Config;
pub use pi_star_tools::utils::process;
pub use pi_star_tools::{sanitize_std_command, sanitize_tokio_command};

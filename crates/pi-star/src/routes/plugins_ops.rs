use std::path::{Path, PathBuf};

use anyhow::{Result, anyhow};
use pi_star_core::Config;
use serde_json::{Value, json};

use crate::state::AppState;

#[derive(Debug, Clone)]
pub struct ParsedSource {
    pub original: String,
    pub kind: SourceKind,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum SourceKind {
    Npm(String),
    Git {
        url: String,
        host: String,
        path: String,
    },
    Local(PathBuf),
}

pub fn parse_source(source: &str) -> Result<ParsedSource> {
    let parsed = pi_star_core::resources::parse_package_source(source)?;
    let kind = match parsed.kind {
        pi_star_core::resources::PackageSourceKind::Npm { name, spec } => {
            SourceKind::Npm(spec.map_or(name.clone(), |spec| format!("{name}@{spec}")))
        }
        pi_star_core::resources::PackageSourceKind::Git { url, host, path } => {
            SourceKind::Git { url, host, path }
        }
        pi_star_core::resources::PackageSourceKind::Local(path) => SourceKind::Local(path),
    };
    Ok(ParsedSource {
        original: parsed.original,
        kind,
    })
}

pub fn install_path(
    state: &AppState,
    source: &str,
    scope: &str,
    cwd: Option<&Path>,
) -> Option<PathBuf> {
    let cwd = cwd.unwrap_or_else(|| Path::new("."));
    pi_star_core::resources::install_path(&state.config, cwd, scope, source)
}

pub async fn install(
    state: &AppState,
    source: &str,
    scope: &str,
    cwd: Option<&Path>,
) -> Result<PathBuf> {
    let parsed = parse_source(source)?;
    let reference = serde_json::to_string(&json!({"source": parsed.original, "scope": scope, "cwd": cwd.map(|p| p.to_string_lossy())})).unwrap_or_default();
    if reference.is_empty() {
        return Err(anyhow!("could not record the package source"));
    }
    let target = install_path(state, source, scope, cwd)
        .ok_or_else(|| anyhow!("cwd is required for a project package"))?;
    if let Some(parent) = target.parent() {
        let parent = parent.to_path_buf();
        crate::routes::blocking_result(move || std::fs::create_dir_all(&parent)).await?;
    }
    match &parsed.kind {
        SourceKind::Npm(name) => {
            // target is <base>/npm/node_modules/<name>; npm runs in <base>/npm.
            let root = target
                .parent()
                .and_then(Path::parent)
                .ok_or_else(|| anyhow!("invalid npm install path"))?
                .to_path_buf();
            let root_for_npm = root.clone();
            crate::routes::blocking_result(move || ensure_npm_project(&root_for_npm)).await?;
            run(
                "npm",
                &["install", "--no-audit", "--no-fund", name],
                Some(&root),
            )
            .await?;
            // The package name may include a scope; npm still installs it under
            // <root>/node_modules/<name>, which is what target already names.
        }
        SourceKind::Git { url, .. } => {
            if target.exists() {
                let remove_target = target.clone();
                crate::routes::blocking_result(move || std::fs::remove_dir_all(&remove_target))
                    .await?;
            }
            let mut command = tokio::process::Command::new("git");
            command
                .args(["clone", "--depth", "1", url])
                .arg(&target)
                .env("GIT_TERMINAL_PROMPT", "0");
            pi_star_core::sanitize_tokio_command(&mut command);
            let output = command.output().await?;
            if !output.status.success() {
                return Err(anyhow!(
                    "{}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            if target.join("package.json").is_file() {
                let _ = run(
                    "npm",
                    &["install", "--omit=dev", "--no-audit", "--no-fund"],
                    Some(&target),
                )
                .await;
            }
        }
        SourceKind::Local(path) => {
            // pi references a local package in place; it does not copy it.
            if !path.exists() {
                return Err(anyhow!("local package path does not exist"));
            }
        }
    }
    let config = state.config.clone();
    let package_source = parsed.original.clone();
    let scope_owned = scope.to_string();
    let cwd_owned = cwd.map(Path::to_path_buf);
    crate::routes::blocking_result(move || {
        add_setting_package(&config, &package_source, &scope_owned, cwd_owned.as_deref())
    })
    .await?;
    Ok(target)
}

pub async fn update(
    state: &AppState,
    source: &str,
    scope: &str,
    cwd: Option<&Path>,
) -> Result<PathBuf> {
    let parsed = parse_source(source)?;
    if matches!(parsed.kind, SourceKind::Local(_)) {
        // A local package is used in place; there is nothing to update.
        return install_path(state, source, scope, cwd)
            .ok_or_else(|| anyhow!("cwd is required for a project package"));
    }
    if let Some(target) = install_path(state, source, scope, cwd) {
        if target.exists() {
            let _ = crate::routes::blocking_result(move || std::fs::remove_dir_all(&target)).await;
        }
    }
    install(state, source, scope, cwd).await
}

pub fn remove(state: &AppState, source: &str, scope: &str, cwd: Option<&Path>) -> Result<bool> {
    let parsed = parse_source(source)?;
    let local = matches!(parsed.kind, SourceKind::Local(_));
    if !local {
        if let Some(target) = install_path(state, source, scope, cwd) {
            if target.exists() {
                std::fs::remove_dir_all(&target)?;
            }
        }
    }
    // Old pi-star builds installed project packages under the project root
    // instead of `.pi`, and copied local packages there. Remove those copies
    // (never the local source itself) so a reinstall cannot resurrect them.
    if let Some(cwd) = cwd {
        if let Some(legacy) = pi_star_core::resources::installed_packages(&state.config, cwd)
            .into_iter()
            .find(|package| package.source == source && api_scope(&package.scope) == scope)
            .and_then(|package| package.legacy_path)
        {
            if legacy.exists() {
                std::fs::remove_dir_all(&legacy)?;
            }
        }
    }
    remove_setting_package(&state.config, source, scope, cwd)
}

fn api_scope(scope: &str) -> &str {
    if scope == "project" {
        "project"
    } else {
        "global"
    }
}

fn ensure_npm_project(root: &Path) -> Result<()> {
    std::fs::create_dir_all(root)?;
    let package_json = root.join("package.json");
    if !package_json.exists() {
        std::fs::write(
            &package_json,
            "{\n  \"name\": \"pi-extensions\",\n  \"private\": true\n}\n",
        )?;
    }
    Ok(())
}

async fn run(program: &str, args: &[&str], cwd: Option<&Path>) -> Result<()> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).env("GIT_TERMINAL_PROMPT", "0");
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    pi_star_core::sanitize_tokio_command(&mut command);
    let output = command.output().await?;
    if !output.status.success() {
        return Err(anyhow!(
            "{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn settings_path(config: &Config, scope: &str, cwd: Option<&Path>) -> Result<PathBuf> {
    if scope == "project" {
        Ok(cwd
            .ok_or_else(|| anyhow!("cwd is required for a project package"))?
            .join(".pi")
            .join("settings.json"))
    } else {
        Ok(config.settings_path())
    }
}

fn add_setting_package(
    config: &Config,
    source: &str,
    scope: &str,
    cwd: Option<&Path>,
) -> Result<()> {
    let path = settings_path(config, scope, cwd)?;
    let mut settings = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| pi_star_core::models::parse_json_text(&text))
        .unwrap_or_else(|| json!({}));
    let packages = settings
        .as_object_mut()
        .ok_or_else(|| anyhow!("settings.json is not an object"))?
        .entry("packages".to_string())
        .or_insert_with(|| json!([]));
    let packages = packages
        .as_array_mut()
        .ok_or_else(|| anyhow!("packages is not an array"))?;
    if !packages
        .iter()
        .any(|entry| package_source(entry) == Some(source))
    {
        packages.push(Value::String(source.to_string()));
    }
    pi_star_core::settings::write_json_atomic(&path, &settings, 0o600)
}

fn remove_setting_package(
    config: &Config,
    source: &str,
    scope: &str,
    cwd: Option<&Path>,
) -> Result<bool> {
    let path = settings_path(config, scope, cwd)?;
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(false);
    };
    let Some(mut settings) = pi_star_core::models::parse_json_text(&text) else {
        return Ok(false);
    };
    let mut removed = false;
    if let Some(packages) = settings.get_mut("packages").and_then(Value::as_array_mut) {
        let before = packages.len();
        packages.retain(|entry| package_source(entry) != Some(source));
        removed = packages.len() != before;
    }
    if removed {
        pi_star_core::settings::write_json_atomic(&path, &settings, 0o600)?;
    }
    Ok(removed)
}

fn package_source(entry: &Value) -> Option<&str> {
    entry
        .as_str()
        .or_else(|| entry.get("source").and_then(Value::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The installer and the resolver share one parser: the settings shorthand
    /// pi writes must also be installable/updatable from the same entry.
    #[test]
    fn git_shorthand_source_is_parsed_like_pi() {
        let parsed = parse_source("git:github.com/obra/superpowers").unwrap();
        assert_eq!(parsed.original, "git:github.com/obra/superpowers");
        match parsed.kind {
            SourceKind::Git { url, host, path } => {
                assert_eq!(url, "https://github.com/obra/superpowers");
                assert_eq!(host, "github.com");
                assert_eq!(path, "obra/superpowers");
            }
            other => panic!("expected a git source, got {other:?}"),
        }
    }

    #[test]
    fn npm_sources_keep_their_spec_for_the_installer() {
        let parsed = parse_source("npm:demo-package@1.2.3").unwrap();
        match parsed.kind {
            SourceKind::Npm(spec) => assert_eq!(spec, "demo-package@1.2.3"),
            other => panic!("expected an npm source, got {other:?}"),
        }
    }
}

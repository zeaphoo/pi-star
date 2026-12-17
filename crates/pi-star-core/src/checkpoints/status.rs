//! Parse fodelta's `diff --name-status -z` into the Git status shape the UI
//! already renders.

use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use crate::git::GitFileStatus;

use super::fodelta::FodeltaOutput;
use super::store::CheckpointStore;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFileChange {
    pub file_path: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CheckpointStatus {
    pub files: Vec<GitFileStatus>,
    pub truncated: bool,
}

pub fn changes(
    store: &CheckpointStore,
    base: &str,
    target: Option<&str>,
) -> Result<Vec<CheckpointFileChange>> {
    let status = read(store, base, target)?;
    Ok(status
        .files
        .into_iter()
        .map(|file| CheckpointFileChange {
            file_path: file.file_path,
            status: file.status,
            original_path: file.original_path,
        })
        .collect())
}

pub fn read(store: &CheckpointStore, base: &str, target: Option<&str>) -> Result<CheckpointStatus> {
    let output = store.diff_name_status(base, target)?;
    output.ensure_success("diff --name-status")?;
    Ok(parse(store.cwd(), &output))
}

pub fn parse(cwd: &Path, output: &FodeltaOutput) -> CheckpointStatus {
    let mut tokens: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    // A cut at the byte cap can leave a half record. A complete record ends
    // with NUL, so the last non-empty token is the fragment to drop.
    if output.truncated && tokens.last().is_some_and(|token| !token.is_empty()) {
        tokens.pop();
    }
    while tokens.last().is_some_and(|token| token.is_empty()) {
        tokens.pop();
    }

    let mut files = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        let code = String::from_utf8_lossy(tokens[index]).into_owned();
        index += 1;
        if code.starts_with('R') || code.starts_with('C') {
            if index + 1 >= tokens.len() {
                break;
            }
            let old = tokens[index];
            let new = tokens[index + 1];
            index += 2;
            files.push(file(cwd, new, Some(old), 'R'));
            continue;
        }
        let Some(path) = tokens.get(index) else {
            break;
        };
        index += 1;
        let Some(letter) = code.chars().next() else {
            continue;
        };
        files.push(file(cwd, path, None, letter));
    }
    files.sort_by(|left, right| left.file_path.cmp(&right.file_path));
    CheckpointStatus {
        files,
        truncated: output.truncated,
    }
}

/// A status path as the rest of the app spells it: `/`-separated, because the
/// paths fodelta prints and the ones the diff view compares come from git.
fn status_path(cwd: &Path, relative: &str) -> String {
    let text = cwd.join(relative).to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        // A Windows file name cannot contain a backslash, so this is lossless.
        text.replace('\\', "/")
    }
    #[cfg(not(windows))]
    {
        text
    }
}

fn file(cwd: &Path, path: &[u8], old: Option<&[u8]>, letter: char) -> GitFileStatus {
    let path = String::from_utf8_lossy(path).into_owned();
    let file_path = status_path(cwd, &path);
    let original_path = old.map(|old| status_path(cwd, &String::from_utf8_lossy(old)));
    let (status, code) = match letter {
        'A' => ("added", "A"),
        'D' => ("deleted", "D"),
        'R' => ("renamed", "R"),
        'T' => ("modified", "T"),
        _ => ("modified", "M"),
    };
    GitFileStatus {
        file_path,
        status: status.to_string(),
        code: code.to_string(),
        index_status: code.to_string(),
        worktree_status: code.to_string(),
        original_path,
        kind: "file".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use std::process::ExitStatus;

    use super::*;

    fn output(stdout: &[u8], truncated: bool) -> FodeltaOutput {
        FodeltaOutput {
            status: exit_status(0),
            stdout: stdout.to_vec(),
            stderr: String::new(),
            truncated,
        }
    }

    #[cfg(unix)]
    fn exit_status(code: i32) -> ExitStatus {
        use std::os::unix::process::ExitStatusExt;
        ExitStatus::from_raw(code)
    }

    #[cfg(windows)]
    fn exit_status(code: i32) -> ExitStatus {
        use std::os::windows::process::ExitStatusExt;
        ExitStatus::from_raw(code as u32)
    }

    #[test]
    fn parses_add_modify_delete_rename_and_type_change() {
        let cwd = Path::new("/repo");
        let status = parse(
            cwd,
            &output(
                b"A\0a.txt\0M\0b.txt\0D\0c.txt\0R66\0old.txt\0new.txt\0T\0link\0",
                false,
            ),
        );
        assert_eq!(status.files.len(), 5);
        assert_eq!(status.files[0].status, "added");
        assert_eq!(status.files[0].file_path, "/repo/a.txt");
        let renamed = status.files.iter().find(|file| file.code == "R").unwrap();
        assert_eq!(renamed.original_path.as_deref(), Some("/repo/old.txt"));
        assert_eq!(renamed.file_path, "/repo/new.txt");
        let type_change = status.files.iter().find(|file| file.code == "T").unwrap();
        assert_eq!(type_change.status, "modified");
    }

    #[test]
    fn a_truncated_tail_fragment_is_dropped() {
        let status = parse(Path::new("/repo"), &output(b"M\0a.txt\0M\0b.tx", true));
        assert_eq!(status.files.len(), 1);
        assert_eq!(status.files[0].file_path, "/repo/a.txt");
        assert!(status.truncated);
    }

    #[test]
    fn a_complete_record_at_the_cap_is_kept() {
        let status = parse(Path::new("/repo"), &output(b"M\0a.txt\0", true));
        assert_eq!(status.files.len(), 1);
    }

    #[test]
    fn an_empty_diff_is_empty() {
        let status = parse(Path::new("/repo"), &output(b"", false));
        assert!(status.files.is_empty());
        assert!(!status.truncated);
    }
}

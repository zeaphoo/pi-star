//! Read one file's turn patch through fodelta and map it to the Git diff shape.

use std::path::Path;

use anyhow::Result;

use crate::git::patch_stats;

use super::store::CheckpointStore;

#[derive(Debug, Clone)]
pub struct CheckpointDiff {
    pub kind: String,
    pub patch: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    pub truncated: bool,
}

pub fn read(
    store: &CheckpointStore,
    base: &str,
    target: Option<&str>,
    path: &Path,
    context: u32,
    whitespace: Option<&str>,
) -> Result<CheckpointDiff> {
    let output = store.diff_patch(base, target, &[path], context, whitespace)?;
    output.ensure_success("diff")?;
    let patch = String::from_utf8_lossy(&output.stdout).into_owned();
    if !patch.contains("\n@@ ") {
        let kind = if patch.contains("Binary files") || patch.contains("GIT binary patch") {
            "binary"
        } else {
            "no_changes"
        };
        return Ok(CheckpointDiff {
            kind: kind.to_string(),
            patch: None,
            additions: 0,
            deletions: 0,
            truncated: output.truncated,
        });
    }
    let (additions, deletions) = patch_stats(&patch);
    Ok(CheckpointDiff {
        kind: "text".to_string(),
        patch: Some(patch),
        additions,
        deletions,
        truncated: output.truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_stats_ignore_file_headers() {
        let (additions, deletions) =
            patch_stats("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\nextra\n");
        assert_eq!((additions, deletions), (1, 1));
    }
}

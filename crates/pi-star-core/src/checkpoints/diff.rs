//! Read one file's turn patch through fodelta and map it to the Git diff shape.

use std::path::Path;

use anyhow::Result;

use crate::git::patch_stats;

use super::store::CheckpointStore;

#[derive(Debug, Clone)]
pub struct CheckpointDiff {
    pub kind: String,
    /// The file's change kind, read off the patch header.
    pub status: String,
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
            status: status_of(&patch).to_string(),
            patch: None,
            additions: 0,
            deletions: 0,
            truncated: output.truncated,
        });
    }
    let (additions, deletions) = patch_stats(&patch);
    Ok(CheckpointDiff {
        kind: "text".to_string(),
        status: status_of(&patch).to_string(),
        patch: Some(patch),
        additions,
        deletions,
        truncated: output.truncated,
    })
}

/// The change kind a patch describes, from its own header.
///
/// Asking fodelta for the range's `--name-status` to learn one file's kind
/// doubled the wait for a diff: it is a second walk of the whole store for a
/// word the patch already carries.
fn status_of(patch: &str) -> &'static str {
    if patch.contains("deleted file mode") || patch.contains("+++ /dev/null") {
        return "deleted";
    }
    if patch.contains("new file mode") || patch.contains("--- /dev/null") {
        return "added";
    }
    if patch.contains("rename from ") || patch.contains("rename to ") {
        return "renamed";
    }
    "modified"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_is_read_off_the_patch_header() {
        let deleted = "diff --git a/a b/a\ndeleted file mode 100644\n--- a/a\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
        assert_eq!(status_of(deleted), "deleted");
        let added = "diff --git a/b b/b\nnew file mode 100644\n--- /dev/null\n+++ b/b\n@@ -0,0 +1 @@\n+new\n";
        assert_eq!(status_of(added), "added");
        let renamed =
            "diff --git a/old b/new\nsimilarity index 90%\nrename from old.ts\nrename to new.ts\n";
        assert_eq!(status_of(renamed), "renamed");
        let modified = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n";
        assert_eq!(status_of(modified), "modified");
    }

    #[test]
    fn patch_stats_ignore_file_headers() {
        let (additions, deletions) =
            patch_stats("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\nextra\n");
        assert_eq!((additions, deletions), (1, 1));
    }
}

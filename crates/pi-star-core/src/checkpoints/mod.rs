//! Session turn checkpoints backed by fodelta.
//!
//! The repository is the session cwd's own `.fodelta/`; pi-star only commits
//! and reads. It never restores or checks out a worktree file.

pub mod fodelta;

pub use fodelta::{Fodelta, FodeltaOutput};

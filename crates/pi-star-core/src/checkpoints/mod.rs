//! Session turn checkpoints backed by fodelta.
//!
//! The repository is the session cwd's own `.fodelta/`; pi-star only commits
//! and reads. It never restores or checks out a worktree file.

pub mod diff;
pub mod fodelta;
pub mod manager;
pub mod status;
pub mod store;
pub mod turns;

pub use diff::CheckpointDiff;
pub use fodelta::{Fodelta, FodeltaOutput};
pub use manager::{CheckpointAvailability, CheckpointManager};
pub use status::{CheckpointFileChange, CheckpointStatus, read as read_status};
pub use store::{CheckpointStore, OpenStore, StoreMarker, TurnCommit};
pub use turns::{CheckpointKind, CheckpointRecord};

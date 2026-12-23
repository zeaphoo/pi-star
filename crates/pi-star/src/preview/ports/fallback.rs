//! Platforms without a port inspection adapter return nothing; text URL
//! discovery and manual input keep working.

use super::{PlatformProbe, RawListener, RawProcess};

pub(crate) struct Probe;

impl PlatformProbe for Probe {
    fn processes(&self) -> Vec<RawProcess> {
        Vec::new()
    }

    fn listeners(&self, _pids: &[u32]) -> Vec<RawListener> {
        Vec::new()
    }
}

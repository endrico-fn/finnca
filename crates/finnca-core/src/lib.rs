//! Domain types, double-entry accounting invariants, and pure business logic for Finnca.

use serde::Serialize;
use specta::Type;

/// Basic diagnostic metadata for the core domain crate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct CrateInfo {
    /// Crate name.
    pub name: &'static str,
    /// Semantic version string.
    pub version: &'static str,
}

/// Returns diagnostic metadata for `finnca-core`.
#[must_use]
pub const fn crate_info() -> CrateInfo {
    CrateInfo {
        name: env!("CARGO_PKG_NAME"),
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[cfg(test)]
mod tests {
    use super::crate_info;

    #[test]
    fn crate_info_is_populated() {
        let info = crate_info();
        assert_eq!(info.name, "finnca-core");
        assert_ne!(info.version, "");
    }
}

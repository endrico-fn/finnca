//! Domain types, double-entry accounting invariants, and pure business logic for Finnca.

pub mod accounting;
pub mod accounts;
pub mod currency;
pub mod error;
pub mod expression;
pub mod reports;

pub use accounting::{
    CompiledJournal, CompiledPosting, FxRateDraft, FxRateType, JournalStatus, PostingDraft,
    QuickAccountRef, QuickCompileInput, QuickEntryKind, ReconcileState, ReversedPosting,
    StoredPostingRef, build_storno_reversal, compile_quick_entry, ensure_date_unlocked,
    ensure_entry_mutable, validate_iso_date, validate_split_postings,
};
pub use accounts::{
    AccountPath, AccountType, StarterAccountSpec, StarterTemplate, starter_accounts,
};
pub use currency::{
    CurrencyDef, allocate_minor, find_iso4217, format_minor_to_decimal, iso4217_catalog,
    parse_decimal_to_minor, validate_custom_exponent,
};
pub use error::FinncaError;
pub use expression::evaluate_expression;
pub use reports::{
    FxRatePoint, compute_delta_pct, compute_savings_rate_pct, fiscal_year_start_date,
    path_group_prefix, resolve_fx_conversion, resolve_fx_rate_decimal,
};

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

//! Domain types, double-entry accounting invariants, and pure business logic for Finnca.

pub mod accounting;
pub mod accounts;
pub mod currency;
pub mod error;
pub mod expression;
mod macros;
pub mod reports;

pub use accounting::{
    CompiledJournal, CompiledPosting, FxRateDraft, FxRateType, JournalStatus, PostingDraft,
    QuickAccountRef, QuickCompileInput, QuickEntryKind, ReconcileState, ReversedPosting,
    StoredPostingRef, build_storno_reversal, compile_quick_entry, ensure_date_unlocked,
    ensure_entry_mutable, validate_iso_date, validate_split_postings,
};
pub use accounts::{
    AccountClassification, AccountPath, AccountType, CashFlowActivity, StarterAccountSpec,
    StarterTemplate, starter_accounts,
};
pub use currency::{
    CurrencyDef, MAX_SAFE_JS_MINOR, allocate_minor, find_iso4217, format_minor_to_decimal,
    iso4217_catalog, parse_decimal_to_minor, validate_custom_exponent, validate_safe_js_minor,
};
pub use error::FinncaError;
pub use expression::evaluate_expression;
pub use reports::{
    FxGraph, FxRatePoint, FxRatePreference, compute_delta_pct, compute_savings_rate_pct,
    fiscal_year_start_date, path_group_prefix, resolve_fx_conversion,
    resolve_fx_conversion_with_pref, resolve_fx_rate_decimal,
};

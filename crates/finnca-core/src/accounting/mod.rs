//! Double-entry accounting invariants, Selinger FX clearing compiler, storno reversal,
//! and accounting policy guards.

mod policy;
mod quick;
mod reversal;
mod split;
mod types;

#[cfg(test)]
mod tests;

pub use policy::{ensure_date_unlocked, ensure_entry_mutable, validate_iso_date};
pub use quick::compile_quick_entry;
pub use reversal::build_storno_reversal;
pub use split::validate_split_postings;
pub use types::{
    CompiledJournal, CompiledPosting, FxRateDraft, FxRateType, JournalStatus, PostingDraft,
    QuickAccountRef, QuickCompileInput, QuickEntryKind, ReconcileState, ReversedPosting,
    StoredPostingRef,
};

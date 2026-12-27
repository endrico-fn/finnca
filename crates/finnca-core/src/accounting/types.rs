//! Core double-entry accounting types, lifecycle enums, and compiler DTOs.

use serde::{Deserialize, Serialize};

use crate::accounts::AccountType;

/// Lifecycle state of a persisted journal entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum JournalStatus {
    /// Editable unposted entry excluded from finalized ledger balances.
    Draft,
    /// Finalized double-entry journal entry included in ledger balances.
    Posted,
    /// Posted entry that has been offset by a storno reversal entry.
    Reversed,
}

crate::db_string_enum!(JournalStatus, "journal status" {
    Draft => "Draft",
    Posted => "Posted",
    Reversed => "Reversed",
});

/// Reconciliation state of a journal posting against an external statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ReconcileState {
    /// Posting has not been cleared against an external statement.
    Uncleared,
    /// Posting has been matched during an in-progress reconciliation.
    Cleared,
    /// Posting is locked as part of a completed statement reconciliation.
    Reconciled,
}

crate::db_string_enum!(ReconcileState, "reconcile state" {
    Uncleared => "Uncleared",
    Cleared => "Cleared",
    Reconciled => "Reconciled",
});

/// Classification for two-account quick journal entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum QuickEntryKind {
    /// Outflow from an asset/liability account to an expense account.
    Expense,
    /// Inflow from an income account to an asset/liability account.
    Income,
    /// Movement between asset/liability/equity accounts.
    Transfer,
}

impl QuickEntryKind {
    /// Returns whether this semantic kind permits postings between the two account types.
    ///
    /// `Expense` and `Income` require the matching P&L account on either posting side,
    /// while `Transfer` accepts only balance-sheet accounts.
    #[must_use]
    pub const fn allows(self, from: AccountType, to: AccountType) -> bool {
        let from_balance_sheet = matches!(
            from,
            AccountType::Asset | AccountType::Liability | AccountType::Equity
        );
        let to_balance_sheet = matches!(
            to,
            AccountType::Asset | AccountType::Liability | AccountType::Equity
        );
        match self {
            Self::Expense => {
                (from_balance_sheet && matches!(to, AccountType::Expense))
                    || (matches!(from, AccountType::Expense) && to_balance_sheet)
            }
            Self::Income => {
                (matches!(from, AccountType::Income) && to_balance_sheet)
                    || (from_balance_sheet && matches!(to, AccountType::Income))
            }
            Self::Transfer => from_balance_sheet && to_balance_sheet,
        }
    }
}

/// Provenance classification for a foreign-exchange conversion rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum FxRateType {
    /// Actual rate implied or recorded when a transaction executed.
    Executed,
    /// Point-in-time market spot rate.
    Spot,
    /// Period-end closing rate for balance sheet translation.
    Closing,
    /// Period average rate for income statement translation.
    Average,
}

crate::db_string_enum!(FxRateType, "FX rate type" {
    Executed => "Executed",
    Spot => "Spot",
    Closing => "Closing",
    Average => "Average",
});

/// Candidate split-mode posting validated for double-entry invariants.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PostingDraft {
    /// Target account identifier.
    pub account_id: String,
    /// Account path used in diagnostics and error reporting.
    pub account_path: String,
    /// Classification of the target account.
    pub account_type: AccountType,
    /// Fixed currency required by the target account, or `None` if multi-currency.
    pub account_currency: Option<String>,
    /// Currency code of this posting line.
    pub currency_code: String,
    /// Signed minor-unit posting amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Optional posting-level memo.
    pub memo: String,
}

/// Exchange rate record generated during cross-currency quick-entry compilation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FxRateDraft {
    /// Source currency code.
    pub from_currency: String,
    /// Destination currency code.
    pub to_currency: String,
    /// Exact normalized decimal string representation of the rate.
    pub rate_decimal: String,
    /// Provenance classification of the rate.
    pub rate_type: FxRateType,
}

/// Compiled posting ready for persistence, targeting either a user account or `Trading:FX:<CCY>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CompiledPosting {
    /// Concrete account ID for user accounts, or `None` for lazy `Trading:FX:<CCY>` clearing accounts.
    pub account_id: Option<String>,
    /// Currency code suffix when targeting a lazy `Trading:FX:<CCY>` clearing account.
    pub trading_currency: Option<String>,
    /// Posting currency code.
    pub currency_code: String,
    /// Signed minor-unit amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Posting-level memo.
    pub memo: String,
    /// Whether this posting should be linked to the compiled FX rate record.
    pub uses_fx_rate: bool,
}

/// Output of [`super::compile_quick_entry`] containing balanced postings and optional FX metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CompiledJournal {
    /// Compiled balanced postings (2 for same-currency, 4 for Selinger FX cross-currency).
    pub postings: Vec<CompiledPosting>,
    /// Executed FX rate metadata when source and target currencies differ.
    pub fx_rate: Option<FxRateDraft>,
}

/// Account metadata snapshot required to compile a quick entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct QuickAccountRef {
    /// Unique account identifier.
    pub id: String,
    /// Colon-delimited account path.
    pub path: String,
    /// Account classification.
    pub account_type: AccountType,
    /// Account currency constraint, or `None` for multi-currency accounts.
    pub currency_code: Option<String>,
    /// Whether the account has been archived.
    pub is_archived: bool,
}

/// Input parameters for compiling a two-account quick entry (same-currency or cross-currency).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct QuickCompileInput {
    /// Credited source account (`-src_minor`).
    pub from_account: QuickAccountRef,
    /// Debited destination account (`+dst_minor`).
    pub to_account: QuickAccountRef,
    /// Arithmetic or decimal expression for the source amount in major units.
    pub amount_expression: String,
    /// Currency code of the source leg.
    pub source_currency: String,
    /// Minor-unit decimal exponent of `source_currency` (`0..=8`).
    pub source_exponent: u8,
    /// Currency code of the destination leg.
    pub target_currency: String,
    /// Minor-unit decimal exponent of `target_currency` (`0..=8`).
    pub target_exponent: u8,
    /// Optional explicit destination amount expression in major units.
    pub target_amount_expression: Option<String>,
    /// Optional FX rate decimal string (`target = source * rate`).
    pub fx_rate_decimal: Option<String>,
    /// Memo propagated to generated postings.
    pub memo: String,
}

/// Stored posting summary passed into [`super::build_storno_reversal`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StoredPostingRef {
    /// Account identifier of the stored posting.
    pub account_id: String,
    /// Currency code of the stored posting.
    pub currency_code: String,
    /// Signed minor-unit amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Stored memo text.
    pub memo: String,
    /// Original line ordering index.
    pub sort_order: i32,
    /// Executed FX rate snapshot linked to this posting, if any.
    pub fx_rate_id: Option<String>,
}

/// Reversed posting produced by [`super::build_storno_reversal`] with negated `amount_minor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ReversedPosting {
    /// Account identifier preserved from the original posting.
    pub account_id: String,
    /// Currency code preserved from the original posting.
    pub currency_code: String,
    /// Negated minor-unit amount.
    pub amount_minor: i64,
    /// Memo preserved from the original posting.
    pub memo: String,
    /// Line ordering preserved from the original posting.
    pub sort_order: i32,
    /// FX rate snapshot preserved from the original posting.
    pub fx_rate_id: Option<String>,
}

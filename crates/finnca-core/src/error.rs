//! Domain, validation, and storage error definitions for Finnca.

use serde::{Deserialize, Serialize};

use crate::accounting::QuickEntryKind;
use crate::accounts::AccountType;

/// Unified error type returned across Finnca core logic, vault operations, and IPC boundaries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", content = "details")]
pub enum FinncaError {
    /// Operation requires an unlocked vault session.
    #[error("Vault is locked")]
    VaultLocked,
    /// Provided passphrase failed vault key verification.
    #[error("Invalid master passphrase")]
    InvalidPassphrase,
    /// Attempted to create a vault with a name that already exists.
    #[error("Vault already exists: {name}")]
    VaultAlreadyExists {
        /// Conflicting vault name.
        name: String,
    },
    /// Referenced vault identifier could not be located.
    #[error("Vault not found: {id}")]
    VaultNotFound {
        /// Missing vault identifier.
        id: String,
    },
    /// Passphrase or password does not meet policy requirements.
    #[error("Invalid password: {reason}")]
    InvalidPassword {
        /// Human-readable validation failure reason.
        reason: String,
    },
    /// Journal entry lines for a currency do not sum to zero.
    #[error("Unbalanced journal for currency {currency}: delta {delta_minor}")]
    UnbalancedJournal {
        /// ISO-4217 or custom currency code.
        currency: String,
        /// Non-zero net sum in minor units.
        delta_minor: i64,
    },
    /// Monetary amount string, exponent, or allocation input is invalid.
    #[error("Invalid amount '{input}': {reason}")]
    InvalidAmount {
        /// Original input value.
        input: String,
        /// Reason the amount was rejected.
        reason: String,
    },
    /// Account path failed structural or root validation.
    #[error("Invalid account path '{path}': {reason}")]
    InvalidAccountPath {
        /// Provided account path.
        path: String,
        /// Reason the path was rejected.
        reason: String,
    },
    /// Account path collides with an existing account in the ledger.
    #[error("Duplicate account path: {path}")]
    DuplicateAccountPath {
        /// Colliding account path.
        path: String,
    },
    /// Attempted to mutate an immutable posted journal entry.
    #[error("Entry is immutable: {entry_id}")]
    ImmutableEntry {
        /// Identifier of the immutable entry.
        entry_id: String,
    },
    /// Reconciliation statement date for an account must be strictly increasing.
    #[error(
        "Reconciliation date {statement_date} for '{account_path}' must be after last reconciled date {last_statement_date}"
    )]
    ReconciliationDateNotIncreasing {
        /// Account whose reconciliation sequence was violated.
        account_path: String,
        /// Most recent reconciled statement date (`YYYY-MM-DD`).
        last_statement_date: String,
        /// Attempted statement date (`YYYY-MM-DD`).
        statement_date: String,
    },
    /// Quick-entry kind is incompatible with the selected account classifications.
    #[error("Quick entry kind {kind:?} cannot post {from_account_type:?} -> {to_account_type:?}")]
    QuickEntryKindMismatch {
        /// Semantic quick-entry kind that was requested.
        kind: QuickEntryKind,
        /// Classification of the source account.
        from_account_type: AccountType,
        /// Classification of the destination account.
        to_account_type: AccountType,
    },
    /// Currency code was not found in the active catalog.
    #[error("Currency not found: {code}")]
    CurrencyNotFound {
        /// Requested currency code.
        code: String,
    },
    /// Arithmetic expression could not be parsed or evaluated safely.
    #[error("Invalid expression '{input}': {reason}")]
    InvalidExpression {
        /// Original expression text.
        input: String,
        /// Reason parsing or evaluation failed.
        reason: String,
    },
    /// Underlying persistence or I/O error.
    #[error("Storage error: {message}")]
    StorageError {
        /// Error detail message.
        message: String,
    },
    /// Journal entry date falls before the configured closed-period lock date.
    #[error("Period is locked: entry date {entry_date} is before lock date {lock_before_date}")]
    LockedPeriod {
        /// Attempted journal entry date (`YYYY-MM-DD`).
        entry_date: String,
        /// Configured closed-period cutoff date (`YYYY-MM-DD`).
        lock_before_date: String,
    },
    /// Referenced account identifier could not be located.
    #[error("Account not found: {id}")]
    AccountNotFound {
        /// Missing account identifier.
        id: String,
    },
    /// Referenced journal entry identifier could not be located.
    #[error("Journal entry not found: {id}")]
    EntryNotFound {
        /// Missing journal entry identifier.
        id: String,
    },
    /// Posting or operation currency does not match the account's currency constraint.
    #[error("Currency mismatch on account '{account_path}': expected {expected}, got {actual}")]
    CurrencyMismatch {
        /// Account path whose currency rule was violated.
        account_path: String,
        /// Expected currency code or constraint description.
        expected: String,
        /// Actual currency code or state provided.
        actual: String,
    },
    /// Cross-currency exchange rate is missing, malformed, or non-positive.
    #[error("Invalid FX rate: {reason}")]
    InvalidFxRate {
        /// Human-readable FX validation failure reason.
        reason: String,
    },
    /// Operation targeted an archived account.
    #[error("Account is archived: {path}")]
    AccountArchived {
        /// Path of the archived account.
        path: String,
    },
    /// Account cannot be deleted because it is still referenced by ledger records, schedules, or rules.
    #[error("Account is in use: {message}")]
    AccountInUse {
        /// Human-readable explanation of blocking references.
        message: String,
    },
}

#[cfg(test)]
mod tests {
    use super::FinncaError;

    #[cfg(feature = "specta")]
    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn finnca_error_implements_specta_and_display() {
        #[cfg(feature = "specta")]
        assert_specta_type::<FinncaError>();

        let locked = FinncaError::VaultLocked;
        assert_eq!(locked.to_string(), "Vault is locked");

        let unbalanced = FinncaError::UnbalancedJournal {
            currency: "USD".to_string(),
            delta_minor: -250,
        };
        assert_eq!(
            unbalanced.to_string(),
            "Unbalanced journal for currency USD: delta -250"
        );

        let locked_period = FinncaError::LockedPeriod {
            entry_date: "2026-01-15".to_string(),
            lock_before_date: "2026-02-01".to_string(),
        };
        assert_eq!(
            locked_period.to_string(),
            "Period is locked: entry date 2026-01-15 is before lock date 2026-02-01"
        );
        assert_eq!(
            FinncaError::ReconciliationDateNotIncreasing {
                account_path: "Assets:Bank:Checking".to_string(),
                last_statement_date: "2026-01-31".to_string(),
                statement_date: "2026-01-31".to_string(),
            }
            .to_string(),
            "Reconciliation date 2026-01-31 for 'Assets:Bank:Checking' must be after last reconciled date 2026-01-31"
        );
        assert_eq!(
            FinncaError::QuickEntryKindMismatch {
                kind: crate::accounting::QuickEntryKind::Transfer,
                from_account_type: crate::accounts::AccountType::Asset,
                to_account_type: crate::accounts::AccountType::Income,
            }
            .to_string(),
            "Quick entry kind Transfer cannot post Asset -> Income"
        );
        assert_eq!(
            FinncaError::AccountNotFound {
                id: "acc-1".to_string()
            }
            .to_string(),
            "Account not found: acc-1"
        );
        assert_eq!(
            FinncaError::EntryNotFound {
                id: "ent-1".to_string()
            }
            .to_string(),
            "Journal entry not found: ent-1"
        );
        assert_eq!(
            FinncaError::CurrencyMismatch {
                account_path: "Assets:Cash".to_string(),
                expected: "USD".to_string(),
                actual: "IDR".to_string(),
            }
            .to_string(),
            "Currency mismatch on account 'Assets:Cash': expected USD, got IDR"
        );
        assert_eq!(
            FinncaError::InvalidFxRate {
                reason: "rate must be positive".to_string(),
            }
            .to_string(),
            "Invalid FX rate: rate must be positive"
        );
        assert_eq!(
            FinncaError::AccountArchived {
                path: "Assets:OldBank".to_string(),
            }
            .to_string(),
            "Account is archived: Assets:OldBank"
        );
        assert_eq!(
            FinncaError::AccountInUse {
                message: "referenced by 2 postings".to_string(),
            }
            .to_string(),
            "Account is in use: referenced by 2 postings"
        );
    }
}

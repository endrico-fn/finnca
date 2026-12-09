//! Domain, validation, and storage error definitions for Finnca.

use serde::{Deserialize, Serialize};

/// Unified error type returned across Finnca core logic, vault operations, and IPC boundaries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, thiserror::Error)]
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
}

#[cfg(test)]
mod tests {
    use super::FinncaError;

    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn finnca_error_implements_specta_and_display() {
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
    }
}

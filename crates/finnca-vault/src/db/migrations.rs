//! Idempotent `SQLite` schema migrations and ISO-4217 reference catalog seeding.

use finnca_core::{FinncaError, iso4217_catalog};
use rusqlite::{Connection, TransactionBehavior, params};

/// Current `finnca-vault` schema version stored in `PRAGMA user_version`.
pub const CURRENT_SCHEMA_VERSION: u32 = 3;

const V1_SCHEMA_DDL: &str = r"
CREATE TABLE IF NOT EXISTS vault_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS currencies (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL,
    exponent INTEGER NOT NULL CHECK (exponent BETWEEN 0 AND 8),
    is_custom INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    canonical_path TEXT NOT NULL UNIQUE,
    account_type TEXT NOT NULL,
    currency_code TEXT REFERENCES currencies(code),
    description TEXT NOT NULL DEFAULT '',
    is_system INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_entries (
    id TEXT PRIMARY KEY,
    entry_date TEXT NOT NULL,
    description TEXT NOT NULL,
    payee TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Draft', 'Posted', 'Reversed')),
    entry_mode TEXT NOT NULL CHECK (entry_mode IN ('Quick', 'Split')),
    reference_no TEXT NOT NULL DEFAULT '',
    reversal_of_id TEXT REFERENCES journal_entries(id),
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fx_rates (
    id TEXT PRIMARY KEY,
    from_currency TEXT NOT NULL REFERENCES currencies(code),
    to_currency TEXT NOT NULL REFERENCES currencies(code),
    rate_decimal TEXT NOT NULL,
    rate_type TEXT NOT NULL CHECK (rate_type IN ('Executed', 'Spot', 'Closing', 'Average')),
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual'
);

CREATE TABLE IF NOT EXISTS reconciliations (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    statement_date TEXT NOT NULL,
    statement_balance_minor INTEGER NOT NULL,
    reconciled_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS postings (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    currency_code TEXT NOT NULL REFERENCES currencies(code),
    amount_minor INTEGER NOT NULL CHECK (amount_minor != 0),
    memo TEXT NOT NULL DEFAULT '',
    fx_rate_id TEXT REFERENCES fx_rates(id),
    reconcile_state TEXT NOT NULL DEFAULT 'Uncleared' CHECK (reconcile_state IN ('Uncleared', 'Cleared', 'Reconciled')),
    reconciliation_id TEXT REFERENCES reconciliations(id),
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color_token TEXT NOT NULL DEFAULT 'neutral'
);

CREATE TABLE IF NOT EXISTS entry_tags (
    entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, tag_id)
);

CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    account_path_prefix TEXT NOT NULL,
    currency_code TEXT NOT NULL REFERENCES currencies(code),
    limit_minor INTEGER NOT NULL CHECK (limit_minor > 0),
    period_type TEXT NOT NULL CHECK (period_type IN ('Monthly', 'Quarterly', 'Yearly')),
    rollover INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS scheduled_entries (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    recurrence_rule TEXT NOT NULL,
    next_due_date TEXT NOT NULL,
    template_json TEXT NOT NULL,
    auto_post INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS automation_rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    match_field TEXT NOT NULL,
    match_pattern TEXT NOT NULL,
    target_account_id TEXT NOT NULL REFERENCES accounts(id),
    tag_ids_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_accounts_path ON accounts(path);
CREATE INDEX IF NOT EXISTS idx_journal_entries_date_id ON journal_entries(entry_date DESC, id);
CREATE INDEX IF NOT EXISTS idx_postings_account_entry ON postings(account_id, entry_id);
CREATE INDEX IF NOT EXISTS idx_postings_entry ON postings(entry_id);
CREATE INDEX IF NOT EXISTS idx_fx_rates_pair_observed ON fx_rates(from_currency, to_currency, observed_at DESC);
";

/// Applies pending schema migrations up to [`CURRENT_SCHEMA_VERSION`] inside an atomic transaction.
///
/// Idempotent when `PRAGMA user_version` already equals [`CURRENT_SCHEMA_VERSION`].
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `PRAGMA user_version` exceeds
/// [`CURRENT_SCHEMA_VERSION`] or any DDL/seed statement fails.
pub fn apply_migrations(conn: &mut Connection) -> Result<u32, FinncaError> {
    let current_version: u32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read PRAGMA user_version: {err}"),
        })?;

    if current_version == CURRENT_SCHEMA_VERSION {
        return Ok(CURRENT_SCHEMA_VERSION);
    }

    if current_version > CURRENT_SCHEMA_VERSION {
        return Err(FinncaError::StorageError {
            message: format!(
                "unsupported vault schema version {current_version}; expected <= {CURRENT_SCHEMA_VERSION}"
            ),
        });
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to start migration transaction: {err}"),
        })?;

    if current_version < 1 {
        apply_v1_migration(&tx)?;
    }
    if current_version < 2 {
        apply_v2_migration(&tx)?;
    }
    if current_version < 3 {
        apply_v3_migration(&tx)?;
    }

    tx.execute_batch(&format!("PRAGMA user_version = {CURRENT_SCHEMA_VERSION};"))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to update PRAGMA user_version: {err}"),
        })?;

    tx.commit().map_err(|err| FinncaError::StorageError {
        message: format!("failed to commit migration transaction: {err}"),
    })?;

    Ok(CURRENT_SCHEMA_VERSION)
}

fn apply_v1_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    tx.execute_batch(V1_SCHEMA_DDL)
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to create v1 schema tables: {err}"),
        })?;

    let mut stmt = tx
        .prepare(
            "INSERT OR IGNORE INTO currencies (code, name, symbol, exponent, is_custom, is_active)
             VALUES (?1, ?2, ?3, ?4, ?5, 1)",
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to prepare currency seed statement: {err}"),
        })?;

    for currency in iso4217_catalog() {
        stmt.execute(params![
            currency.code,
            currency.name,
            currency.symbol,
            i64::from(currency.exponent),
            i64::from(currency.is_custom),
        ])
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to seed ISO-4217 currency: {err}"),
        })?;
    }

    Ok(())
}

fn apply_v2_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    ensure_column_exists(tx, "budgets", "start_date", "TEXT")?;
    ensure_column_exists(tx, "scheduled_entries", "anchor_day", "INTEGER")?;
    ensure_column_exists(tx, "scheduled_entries", "end_date", "TEXT")?;

    deduplicate_case_insensitive_tags(tx)?;

    tx.execute_batch(
        r"
        CREATE TABLE IF NOT EXISTS audit_log (
            id TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            summary TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_name_nocase
            ON tags(LOWER(TRIM(name)));
        CREATE INDEX IF NOT EXISTS idx_accounts_canonical_path
            ON accounts(canonical_path);
        CREATE INDEX IF NOT EXISTS idx_accounts_type_archived
            ON accounts(account_type, is_archived, path);
        CREATE INDEX IF NOT EXISTS idx_journal_entries_status_date
            ON journal_entries(status, entry_date DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_journal_entries_payee_nocase
            ON journal_entries(payee COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_postings_entry_sort
            ON postings(entry_id, sort_order ASC, id ASC);
        CREATE INDEX IF NOT EXISTS idx_postings_acct_ccy_rec
            ON postings(account_id, currency_code, reconcile_state);
        CREATE INDEX IF NOT EXISTS idx_postings_fx_rate
            ON postings(fx_rate_id);
        CREATE INDEX IF NOT EXISTS idx_postings_reconciliation
            ON postings(reconciliation_id);
        CREATE INDEX IF NOT EXISTS idx_entry_tags_tag
            ON entry_tags(tag_id, entry_id);
        CREATE INDEX IF NOT EXISTS idx_reconciliations_acct_date
            ON reconciliations(account_id, statement_date DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_scheduled_active_due
            ON scheduled_entries(is_active, next_due_date);
        CREATE INDEX IF NOT EXISTS idx_audit_log_created
            ON audit_log(created_at DESC, id DESC);
        ",
    )
    .map_err(|err| FinncaError::StorageError {
        message: format!("failed to apply v2 schema migration: {err}"),
    })?;

    Ok(())
}

fn apply_v3_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    ensure_column_exists(
        tx,
        "accounts",
        "is_placeholder",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    Ok(())
}

fn ensure_column_exists(
    tx: &rusqlite::Transaction<'_>,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to inspect columns for {table}: {err}"),
        })?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read columns for {table}: {err}"),
        })?;
    for col_res in cols {
        let existing = col_res.map_err(|err| FinncaError::StorageError {
            message: format!("failed to read column name for {table}: {err}"),
        })?;
        if existing == column {
            return Ok(());
        }
    }
    drop(stmt);

    tx.execute_batch(&format!(
        "ALTER TABLE {table} ADD COLUMN {column} {definition};"
    ))
    .map_err(|err| FinncaError::StorageError {
        message: format!("failed to add column {table}.{column}: {err}"),
    })?;
    Ok(())
}

fn deduplicate_case_insensitive_tags(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    use std::collections::HashMap;

    let rows = {
        let mut stmt = tx
            .prepare("SELECT id, name FROM tags ORDER BY id ASC")
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to read tags for normalization: {err}"),
            })?;
        let mapped = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to query tags for normalization: {err}"),
            })?;
        let mut collected = Vec::new();
        for item in mapped {
            collected.push(item.map_err(|err| FinncaError::StorageError {
                message: format!("failed to decode tag row: {err}"),
            })?);
        }
        collected
    };

    let mut canonical: HashMap<String, String> = HashMap::new();
    for (id, name) in rows {
        let trimmed = name.trim();
        let key = trimmed.to_lowercase();
        if let Some(canon_id) = canonical.get(&key) {
            tx.execute(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id)
                 SELECT entry_id, ?1 FROM entry_tags WHERE tag_id = ?2",
                params![canon_id, id],
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to merge duplicate tag entries: {err}"),
            })?;
            tx.execute("DELETE FROM entry_tags WHERE tag_id = ?1", params![id])
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to remove duplicate tag bindings: {err}"),
                })?;
            tx.execute("DELETE FROM tags WHERE id = ?1", params![id])
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to remove duplicate tag row: {err}"),
                })?;
        } else {
            if trimmed != name {
                tx.execute(
                    "UPDATE tags SET name = ?1 WHERE id = ?2",
                    params![trimmed, id],
                )
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to normalize tag whitespace: {err}"),
                })?;
            }
            canonical.insert(key, id);
        }
    }

    Ok(())
}

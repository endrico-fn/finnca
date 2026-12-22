//! Idempotent `SQLite` schema migrations and ISO-4217 reference catalog seeding.

use finnca_core::{AccountType, FinncaError, iso4217_catalog};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

/// Current `finnca-vault` schema version stored in `PRAGMA user_version`.
pub const CURRENT_SCHEMA_VERSION: u32 = 6;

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
    if current_version < 4 {
        apply_v4_migration(&tx)?;
    }
    if current_version < 5 {
        apply_v5_migration(&tx)?;
    }
    if current_version < 6 {
        apply_v6_migration(&tx)?;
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

fn apply_v4_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    ensure_column_exists(
        tx,
        "accounts",
        "cash_flow_activity",
        "TEXT NOT NULL DEFAULT 'Operating' CHECK (cash_flow_activity IN ('Operating', 'Investing', 'Financing'))",
    )?;
    ensure_column_exists(
        tx,
        "accounts",
        "is_cash_equivalent",
        "INTEGER NOT NULL DEFAULT 0 CHECK (is_cash_equivalent IN (0, 1))",
    )?;
    ensure_column_exists(
        tx,
        "postings",
        "pre_reconciliation_state",
        "TEXT CHECK (pre_reconciliation_state IS NULL OR pre_reconciliation_state IN ('Uncleared', 'Cleared'))",
    )?;

    let accounts: Vec<(String, String, String)> = {
        let mut stmt = tx
            .prepare("SELECT id, path, account_type FROM accounts ORDER BY id ASC")
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to prepare v4 account classification backfill: {err}"),
            })?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to query accounts for v4 backfill: {err}"),
            })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|err| FinncaError::StorageError {
                message: format!("failed to read account row for v4 backfill: {err}"),
            })?);
        }
        out
    };

    let mut update = tx
        .prepare(
            "UPDATE accounts
             SET cash_flow_activity = ?1, is_cash_equivalent = ?2
             WHERE id = ?3",
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to prepare v4 account classification update: {err}"),
        })?;

    for (account_id, path, account_type_raw) in accounts {
        let account_type = AccountType::from_str_db(&account_type_raw)?;
        let classification = account_type.infer_classification(&path);
        update
            .execute(params![
                classification.cash_flow_activity.as_str(),
                i64::from(classification.is_cash_equivalent),
                account_id
            ])
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to backfill account classification: {err}"),
            })?;
    }
    Ok(())
}

fn apply_v5_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    ensure_column_exists(tx, "journal_entries", "request_fingerprint", "TEXT")?;

    tx.execute_batch(
        r"
        CREATE INDEX IF NOT EXISTS idx_journal_entries_reversal_of
            ON journal_entries(reversal_of_id);

        DROP INDEX IF EXISTS idx_accounts_path;
        DROP INDEX IF EXISTS idx_accounts_canonical_path;

        CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
            BEFORE UPDATE ON audit_log
        BEGIN
            SELECT RAISE(ABORT, 'audit_log is append-only');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
            BEFORE DELETE ON audit_log
        BEGIN
            SELECT RAISE(ABORT, 'audit_log is append-only');
        END;
        ",
    )
    .map_err(|err| FinncaError::StorageError {
        message: format!("failed to apply v5 schema migration: {err}"),
    })?;

    Ok(())
}

fn apply_v6_migration(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    // Structured audit metadata.
    ensure_column_exists(tx, "audit_log", "before_json", "TEXT")?;
    ensure_column_exists(tx, "audit_log", "after_json", "TEXT")?;
    ensure_column_exists(tx, "audit_log", "reason", "TEXT")?;
    ensure_column_exists(tx, "audit_log", "correlation_id", "TEXT")?;

    // Reconciliation records are voided instead of deleted.
    ensure_column_exists(tx, "reconciliations", "voided_at", "TEXT")?;
    ensure_column_exists(tx, "reconciliations", "void_reason", "TEXT")?;

    // Stable budget creation boundary for rollover calculations.
    ensure_column_exists(tx, "budgets", "created_at", "TEXT")?;
    tx.execute(
        "UPDATE budgets
         SET created_at = COALESCE(created_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        [],
    )
    .map_err(|err| FinncaError::StorageError {
        message: format!("failed to backfill budget created_at: {err}"),
    })?;

    ensure_posting_valuation_columns(tx)?;
    backfill_posting_base_snapshots(tx)?;
    apply_v6_schema_objects(tx)
}

fn ensure_posting_valuation_columns(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    ensure_column_exists(tx, "postings", "base_amount_minor", "INTEGER")?;
    ensure_column_exists(
        tx,
        "postings",
        "base_currency_code",
        "TEXT REFERENCES currencies(code)",
    )?;
    ensure_column_exists(
        tx,
        "postings",
        "fx_rate_type",
        "TEXT CHECK (fx_rate_type IS NULL OR fx_rate_type IN ('Executed', 'Spot', 'Closing', 'Average'))",
    )?;
    ensure_column_exists(tx, "postings", "fx_rate_decimal", "TEXT")?;
    Ok(())
}

fn backfill_posting_base_snapshots(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    let base_currency: Option<String> = tx
        .query_row(
            "SELECT value FROM vault_meta WHERE key = 'settings.base_currency'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read base currency for v6 posting backfill: {err}"),
        })?;
    if let Some(base) = base_currency {
        tx.execute(
            "UPDATE postings
             SET base_amount_minor = amount_minor,
                 base_currency_code = ?1,
                 fx_rate_type = 'Executed',
                 fx_rate_decimal = '1'
             WHERE currency_code = ?1
               AND base_amount_minor IS NULL",
            params![base],
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to backfill same-currency posting base amounts: {err}"),
        })?;
    }
    Ok(())
}

fn apply_v6_schema_objects(tx: &rusqlite::Transaction<'_>) -> Result<(), FinncaError> {
    tx.execute_batch(V6_SCHEMA_OBJECTS_DDL)
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to apply v6 schema migration: {err}"),
        })
}

const V6_SCHEMA_OBJECTS_DDL: &str = r"

        CREATE TABLE IF NOT EXISTS scheduled_occurrences (
            id TEXT PRIMARY KEY,
            scheduled_entry_id TEXT NOT NULL REFERENCES scheduled_entries(id) ON DELETE CASCADE,
            due_date TEXT NOT NULL,
            entry_id TEXT REFERENCES journal_entries(id),
            status TEXT NOT NULL CHECK (status IN ('Posted', 'Failed')),
            error_message TEXT,
            posted_at TEXT NOT NULL,
            UNIQUE (scheduled_entry_id, due_date)
        );

        CREATE INDEX IF NOT EXISTS idx_scheduled_occurrences_schedule_due
            ON scheduled_occurrences(scheduled_entry_id, due_date DESC);

        DROP INDEX IF EXISTS idx_journal_entries_reversal_of;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_entries_reversal_of
            ON journal_entries(reversal_of_id)
            WHERE reversal_of_id IS NOT NULL;

       -- Journal entries are created as Draft and become immutable when Posted.
        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_insert_draft_only
            BEFORE INSERT ON journal_entries
            WHEN NEW.status != 'Draft'
        BEGIN
            SELECT RAISE(ABORT, 'journal entries must be created as Draft');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_posted_immutable
            BEFORE UPDATE ON journal_entries
            WHEN OLD.status IN ('Posted', 'Reversed')
              AND (
                  NEW.entry_date != OLD.entry_date
                  OR NEW.description != OLD.description
                  OR NEW.payee != OLD.payee
                  OR NEW.entry_mode != OLD.entry_mode
                  OR NEW.reference_no != OLD.reference_no
                  OR NEW.reversal_of_id IS NOT OLD.reversal_of_id
                  OR NEW.idempotency_key IS NOT OLD.idempotency_key
                  OR NEW.request_fingerprint IS NOT OLD.request_fingerprint
                  OR NEW.created_at != OLD.created_at
                  OR (OLD.status = 'Reversed' AND NEW.status != 'Reversed')
                  OR (OLD.status = 'Posted' AND NEW.status NOT IN ('Posted', 'Reversed'))
              )
        BEGIN
            SELECT RAISE(ABORT, 'posted journal entries are immutable');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_delete_draft_only
            BEFORE DELETE ON journal_entries
            WHEN OLD.status != 'Draft'
        BEGIN
            SELECT RAISE(ABORT, 'posted journal entries cannot be deleted');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_require_balanced_post
            BEFORE UPDATE OF status ON journal_entries
            WHEN OLD.status = 'Draft' AND NEW.status = 'Posted'
        BEGIN
            SELECT CASE
                WHEN (SELECT COUNT(*) FROM postings WHERE entry_id = NEW.id) < 2
                THEN RAISE(ABORT, 'posted journal entry requires at least two postings')
            END;
            SELECT CASE
                WHEN EXISTS (
                    SELECT 1 FROM postings
                    WHERE entry_id = NEW.id
                    GROUP BY currency_code
                    HAVING SUM(amount_minor) != 0
                )
                THEN RAISE(ABORT, 'posted journal entry must balance per currency')
            END;
            SELECT CASE
                WHEN EXISTS (
                    SELECT 1 FROM postings
                    WHERE entry_id = NEW.id AND amount_minor = 0
                )
                THEN RAISE(ABORT, 'posted journal entry cannot contain zero postings')
            END;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_postings_insert_draft_only
            BEFORE INSERT ON postings
            WHEN COALESCE((SELECT status FROM journal_entries WHERE id = NEW.entry_id), '') != 'Draft'
        BEGIN
            SELECT RAISE(ABORT, 'postings can only be inserted into Draft entries');
        END;

        DROP TRIGGER IF EXISTS trg_postings_financial_immutable;
        CREATE TRIGGER trg_postings_financial_immutable
            BEFORE UPDATE ON postings
            WHEN EXISTS (
                SELECT 1 FROM journal_entries
                WHERE id = OLD.entry_id AND status != 'Draft'
            )
              AND (
                  NEW.entry_id != OLD.entry_id
                  OR NEW.account_id != OLD.account_id
                  OR NEW.currency_code != OLD.currency_code
                  OR NEW.amount_minor != OLD.amount_minor
                  OR NEW.memo != OLD.memo
                  OR NEW.fx_rate_id IS NOT OLD.fx_rate_id
                  OR NEW.sort_order != OLD.sort_order
                  OR NEW.base_amount_minor IS NOT OLD.base_amount_minor
                  OR NEW.base_currency_code IS NOT OLD.base_currency_code
                  OR NEW.fx_rate_type IS NOT OLD.fx_rate_type
                  OR NEW.fx_rate_decimal IS NOT OLD.fx_rate_decimal
              )
        BEGIN
            SELECT RAISE(ABORT, 'posted posting financial fields are immutable');
        END;

        DROP TRIGGER IF EXISTS trg_postings_delete_draft_only;
        CREATE TRIGGER trg_postings_delete_draft_only
            BEFORE DELETE ON postings
            WHEN EXISTS (
                SELECT 1 FROM journal_entries
                WHERE id = OLD.entry_id AND status != 'Draft'
            )
        BEGIN
            SELECT RAISE(ABORT, 'postings of posted entries cannot be deleted');
        END;
        ";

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
            rewrite_rule_tag_references(tx, canon_id, &id)?;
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

fn rewrite_rule_tag_references(
    tx: &rusqlite::Transaction<'_>,
    canonical_tag_id: &str,
    removed_tag_id: &str,
) -> Result<(), FinncaError> {
    let rows = {
        let mut stmt = tx
            .prepare("SELECT id, tag_ids_json FROM automation_rules")
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to prepare rule tag rewrite: {err}"),
            })?;
        let mapped = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to query rule tag references: {err}"),
            })?;
        let mut collected = Vec::new();
        for item in mapped {
            collected.push(item.map_err(|err| FinncaError::StorageError {
                message: format!("failed to decode rule tag references: {err}"),
            })?);
        }
        collected
    };

    for (rule_id, raw_json) in rows {
        let Ok(original) = serde_json::from_str::<Vec<String>>(&raw_json) else {
            continue;
        };
        let mut rewritten: Vec<String> = Vec::with_capacity(original.len());
        for tag_id in &original {
            let mapped = if tag_id == removed_tag_id {
                canonical_tag_id.to_string()
            } else {
                tag_id.clone()
            };
            if !rewritten.contains(&mapped) {
                rewritten.push(mapped);
            }
        }
        if rewritten == original {
            continue;
        }
        let payload =
            serde_json::to_string(&rewritten).map_err(|err| FinncaError::StorageError {
                message: format!("failed to serialize rewritten rule tags: {err}"),
            })?;
        tx.execute(
            "UPDATE automation_rules SET tag_ids_json = ?1 WHERE id = ?2",
            params![payload, rule_id],
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to rewrite rule tag references: {err}"),
        })?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use rusqlite::{Connection, params};

    use super::{
        CURRENT_SCHEMA_VERSION, apply_migrations, apply_v1_migration, apply_v2_migration,
        apply_v3_migration,
    };
    use finnca_core::FinncaError;

    fn storage_err(context: &str, err: &rusqlite::Error) -> FinncaError {
        FinncaError::StorageError {
            message: format!("{context}: {err}"),
        }
    }

    fn v3_connection_with_accounts() -> Result<Connection, FinncaError> {
        let mut conn = Connection::open_in_memory()
            .map_err(|err| storage_err("failed to open in-memory database", &err))?;
        {
            let tx = conn
                .transaction()
                .map_err(|err| storage_err("failed to start v3 fixture transaction", &err))?;
            apply_v1_migration(&tx)?;
            apply_v2_migration(&tx)?;
            apply_v3_migration(&tx)?;
            for (id, path, account_type) in [
                ("a-checking", "Assets:Bank:Checking", "Asset"),
                ("a-invest", "Assets:Investments", "Asset"),
                ("a-card", "Liabilities:Credit-Card", "Liability"),
                ("a-loan", "Liabilities:Loans", "Liability"),
                ("a-capital", "Equity:Capital", "Equity"),
                ("a-salary", "Income:Salary", "Income"),
                ("a-food", "Expenses:Food", "Expense"),
            ] {
                tx.execute(
                    "INSERT INTO accounts (id, path, canonical_path, account_type, created_at)
                     VALUES (?1, ?2, ?3, ?4, '2026-01-01T00:00:00Z')",
                    params![id, path, path.to_ascii_lowercase(), account_type],
                )
                .map_err(|err| storage_err("failed to seed v3 account fixture", &err))?;
            }
            tx.commit()
                .map_err(|err| storage_err("failed to commit v3 fixture", &err))?;
        }
        conn.execute_batch("PRAGMA user_version = 3;")
            .map_err(|err| storage_err("failed to pin fixture schema version", &err))?;
        Ok(conn)
    }

    fn account_metadata(conn: &Connection, id: &str) -> Result<(String, i64), FinncaError> {
        conn.query_row(
            "SELECT cash_flow_activity, is_cash_equivalent FROM accounts WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|err| storage_err("failed to read account metadata", &err))
    }

    #[test]
    fn v2_tag_dedupe_rewrites_automation_rule_tag_references()
    -> Result<(), Box<dyn std::error::Error>> {
        let mut conn = Connection::open_in_memory()?;
        {
            let tx = conn.transaction()?;
            apply_v1_migration(&tx)?;
            tx.execute(
                "INSERT INTO accounts (id, path, canonical_path, account_type, created_at)
                 VALUES ('acc-x', 'Assets:Cash', 'assets:cash', 'Asset', '2026-01-01T00:00:00Z')",
                [],
            )?;
            tx.execute(
                "INSERT INTO tags (id, name, color_token) VALUES ('tag-a', 'Food', 'neutral')",
                [],
            )?;
            tx.execute(
                "INSERT INTO tags (id, name, color_token) VALUES ('tag-b', ' food ', 'accent')",
                [],
            )?;
            tx.execute(
                "INSERT INTO automation_rules
                    (id, name, priority, match_field, match_pattern, target_account_id, tag_ids_json, is_active)
                 VALUES ('rule-1', 'Food rule', 0, 'Payee', 'Cafe', 'acc-x', '[\"tag-a\",\"tag-b\"]', 1)",
                [],
            )?;
            tx.commit()?;
        }

        let tx = conn.transaction()?;
        apply_v2_migration(&tx)?;
        tx.commit()?;

        let remaining_tags: i64 =
            conn.query_row("SELECT COUNT(*) FROM tags", [], |row| row.get(0))?;
        assert_eq!(remaining_tags, 1);

        let raw_json: String = conn.query_row(
            "SELECT tag_ids_json FROM automation_rules WHERE id = 'rule-1'",
            [],
            |row| row.get(0),
        )?;
        let parsed: Vec<String> = serde_json::from_str(&raw_json)?;
        assert_eq!(parsed, vec!["tag-a".to_string()]);
        Ok(())
    }

    #[test]
    fn v4_migration_backfills_classifications_and_is_idempotent() -> Result<(), FinncaError> {
        let mut conn = v3_connection_with_accounts()?;

        assert_eq!(apply_migrations(&mut conn)?, CURRENT_SCHEMA_VERSION);

        assert_eq!(
            account_metadata(&conn, "a-checking")?,
            ("Operating".to_string(), 1)
        );
        assert_eq!(
            account_metadata(&conn, "a-invest")?,
            ("Investing".to_string(), 0)
        );
        assert_eq!(
            account_metadata(&conn, "a-card")?,
            ("Operating".to_string(), 0)
        );
        assert_eq!(
            account_metadata(&conn, "a-loan")?,
            ("Financing".to_string(), 0)
        );
        assert_eq!(
            account_metadata(&conn, "a-capital")?,
            ("Financing".to_string(), 0)
        );
        assert_eq!(
            account_metadata(&conn, "a-salary")?,
            ("Operating".to_string(), 0)
        );
        assert_eq!(
            account_metadata(&conn, "a-food")?,
            ("Operating".to_string(), 0)
        );

        let pre_state_column: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('postings') WHERE name = 'pre_reconciliation_state'",
                [],
                |row| row.get(0),
            )
            .map_err(|err| storage_err("failed to inspect postings columns", &err))?;
        assert_eq!(pre_state_column, 1);

        assert!(
            conn.execute(
                "UPDATE accounts SET cash_flow_activity = 'Unknown' WHERE id = 'a-checking'",
                [],
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "UPDATE accounts SET is_cash_equivalent = 2 WHERE id = 'a-checking'",
                [],
            )
            .is_err()
        );

        conn.execute(
            "UPDATE accounts SET cash_flow_activity = 'Financing' WHERE id = 'a-checking'",
            [],
        )
        .map_err(|err| storage_err("failed to override account metadata", &err))?;
        assert_eq!(apply_migrations(&mut conn)?, CURRENT_SCHEMA_VERSION);
        assert_eq!(
            account_metadata(&conn, "a-checking")?,
            ("Financing".to_string(), 1)
        );

        Ok(())
    }
}

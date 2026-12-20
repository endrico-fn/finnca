//! Append-only vault audit log persistence and queries.

use chrono::Utc;
use finnca_core::FinncaError;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{map_sqlite_error, parse_count_u32};

const DEFAULT_AUDIT_LIMIT: u32 = 100;
const MAX_AUDIT_LIMIT: u32 = 500;

/// Single immutable vault audit trail entry recording sensitive mutations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogEntry {
    /// Unique audit entry identifier (`UUID v7`).
    pub id: String,
    /// Action verb (e.g. `entry.post`, `vault.rekey`, `settings.update`).
    pub action: String,
    /// Domain entity type (`journal_entry`, `account`, `reconciliation`, `settings`, `vault`).
    pub entity_type: String,
    /// Identifier of the modified entity.
    pub entity_id: String,
    /// Human-readable audit description.
    pub summary: String,
    /// RFC-3339 UTC timestamp.
    pub created_at: String,
}

/// Paginated audit trail query result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogPage {
    /// Audit rows ordered newest-first.
    pub items: Vec<AuditLogEntry>,
    /// Total number of persisted audit entries.
    pub total_count: u32,
}

/// Appends one entry into `audit_log` on `conn` (can be called inside a SQLite transaction).
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if inserting into `audit_log` fails.
pub fn record_audit_log(
    conn: &Connection,
    action: &str,
    entity_type: &str,
    entity_id: &str,
    summary: &str,
) -> Result<(), FinncaError> {
    let id = Uuid::now_v7().to_string();
    let now_iso = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO audit_log (id, action, entity_type, entity_id, summary, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, action, entity_type, entity_id, summary, now_iso],
    )
    .map_err(|err| map_sqlite_error("failed to record audit_log entry", &err))?;
    Ok(())
}

/// Lists newest-first vault audit log records with bounded pagination.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying `audit_log` fails.
pub fn list_audit_logs(
    conn: &Connection,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<AuditLogPage, FinncaError> {
    let limit = limit
        .unwrap_or(DEFAULT_AUDIT_LIMIT)
        .clamp(1, MAX_AUDIT_LIMIT);
    let offset = offset.unwrap_or(0);

    let total_i64: i64 = conn
        .query_row("SELECT COUNT(*) FROM audit_log", [], |row| row.get(0))
        .map_err(|err| map_sqlite_error("failed to count audit_log rows", &err))?;
    let total_count = parse_count_u32("audit_log total", total_i64)?;

    let mut stmt = conn
        .prepare(
            "SELECT id, action, entity_type, entity_id, summary, created_at
             FROM audit_log
             ORDER BY created_at DESC, id DESC
             LIMIT ?1 OFFSET ?2",
        )
        .map_err(|err| map_sqlite_error("failed to prepare audit_log query", &err))?;

    let rows = stmt
        .query_map(params![i64::from(limit), i64::from(offset)], |row| {
            Ok(AuditLogEntry {
                id: row.get(0)?,
                action: row.get(1)?,
                entity_type: row.get(2)?,
                entity_id: row.get(3)?,
                summary: row.get(4)?,
                created_at: row.get(5)?,
            })
        })
        .map_err(|err| map_sqlite_error("failed to execute audit_log query", &err))?;

    let mut items = Vec::new();
    for row_res in rows {
        items.push(row_res.map_err(|err| map_sqlite_error("failed to read audit_log row", &err))?);
    }

    Ok(AuditLogPage { items, total_count })
}

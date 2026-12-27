//! Date-bounded import deduplication index with OFX reference-ID matching.

use std::collections::HashSet;

use finnca_core::FinncaError;
use rusqlite::{Connection, params};

use crate::repositories::map_sqlite_error;

use super::ParsedCandidate;

#[derive(Clone, Default)]
pub(super) struct DeduplicationIndex {
    source_all_entries: HashSet<(String, DedupeKey)>,
    source_unkeyed_entries: HashSet<(String, DedupeKey)>,
    vault_entries: HashSet<DedupeKey>,
    reference_keys: HashSet<(String, String)>,
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct DedupeKey {
    entry_date: String,
    currency_code: String,
    amount_minor: i64,
    payee_lower: String,
    description_lower: String,
}

/// Builds a deduplication index scoped to the candidate `[min_date, max_date]` window.
///
/// When `prefer_source` is `true` (CSV/OFX with a target account), only postings on
/// `source_account_id` are scanned, while still checking non-empty `reference_no` (such as OFX
/// `FITID`) across all dates for that account so shifted posting dates are still caught.
pub(super) fn build_dedupe_index(
    conn: &Connection,
    candidates: &[ParsedCandidate],
    prefer_source: bool,
    source_account_id: Option<&str>,
) -> Result<DeduplicationIndex, FinncaError> {
    let Some((min_date, max_date)) = candidate_date_bounds(candidates) else {
        return Ok(DeduplicationIndex::default());
    };

    let scoped_source = if prefer_source {
        source_account_id
    } else {
        None
    };

    let sql = if scoped_source.is_some() {
        "SELECT je.entry_date, je.description, je.payee, je.reference_no,
                p.account_id, p.currency_code, p.amount_minor
         FROM postings p
         JOIN journal_entries je ON je.id = p.entry_id
         WHERE je.status != 'Draft'
           AND p.account_id = ?3
           AND ((je.entry_date >= ?1 AND je.entry_date <= ?2) OR TRIM(je.reference_no) != '')"
    } else {
        "SELECT je.entry_date, je.description, je.payee, je.reference_no,
                p.account_id, p.currency_code, p.amount_minor
         FROM postings p
         JOIN journal_entries je ON je.id = p.entry_id
         WHERE je.status != 'Draft'
           AND je.entry_date >= ?1
           AND je.entry_date <= ?2
           AND (?3 IS NULL OR 1 = 1)"
    };

    let mut stmt = conn
        .prepare(sql)
        .map_err(|err| map_sqlite_error("failed to prepare import deduplication query", &err))?;

    let rows = stmt
        .query_map(params![min_date, max_date, scoped_source], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute import deduplication query", &err))?;

    let mut index = DeduplicationIndex::default();

    for row_res in rows {
        let (entry_date, description, payee, reference_no, account_id, currency_code, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read deduplication row", &err))?;
        let trimmed_ref = reference_no.trim();
        let in_date_window = entry_date.as_str() >= min_date && entry_date.as_str() <= max_date;
        if scoped_source.is_some() {
            if !trimmed_ref.is_empty() {
                index
                    .reference_keys
                    .insert((account_id.clone(), trimmed_ref.to_string()));
            }
            if !in_date_window {
                continue;
            }
        }
        let key = DedupeKey {
            entry_date,
            currency_code,
            amount_minor,
            payee_lower: payee.trim().to_lowercase(),
            description_lower: description.trim().to_lowercase(),
        };
        if scoped_source.is_some() {
            if trimmed_ref.is_empty() {
                index
                    .source_unkeyed_entries
                    .insert((account_id.clone(), key.clone()));
            }
            index.source_all_entries.insert((account_id, key));
        } else {
            index.vault_entries.insert(key);
        }
    }

    Ok(index)
}

fn candidate_date_bounds(candidates: &[ParsedCandidate]) -> Option<(&str, &str)> {
    let mut iter = candidates.iter().map(|c| c.entry_date.as_str());
    let first = iter.next()?;
    let (mut min_d, mut max_d) = (first, first);
    for d in iter {
        if d < min_d {
            min_d = d;
        }
        if d > max_d {
            max_d = d;
        }
    }
    Some((min_d, max_d))
}

impl DeduplicationIndex {
    fn candidate_key(candidate: &ParsedCandidate) -> DedupeKey {
        DedupeKey {
            entry_date: candidate.entry_date.clone(),
            currency_code: candidate.currency_code.clone(),
            amount_minor: candidate.amount_minor,
            payee_lower: candidate.payee.trim().to_lowercase(),
            description_lower: candidate.description.trim().to_lowercase(),
        }
    }

    pub(super) fn is_duplicate(
        &self,
        candidate: &ParsedCandidate,
        prefer_source: bool,
        source_account_id: Option<&str>,
    ) -> bool {
        let key = Self::candidate_key(candidate);
        if prefer_source && let Some(src) = source_account_id {
            let trimmed_ref = candidate.reference_no.trim();
            if !trimmed_ref.is_empty() {
                if self
                    .reference_keys
                    .contains(&(src.to_string(), trimmed_ref.to_string()))
                {
                    return true;
                }
                return self
                    .source_unkeyed_entries
                    .contains(&(src.to_string(), key));
            }
            return self.source_all_entries.contains(&(src.to_string(), key));
        }
        self.vault_entries.contains(&key)
    }

    pub(super) fn record_seen(
        &mut self,
        candidate: &ParsedCandidate,
        prefer_source: bool,
        source_account_id: Option<&str>,
    ) {
        let key = Self::candidate_key(candidate);
        if prefer_source && let Some(src) = source_account_id {
            let trimmed_ref = candidate.reference_no.trim();
            if trimmed_ref.is_empty() {
                self.source_unkeyed_entries
                    .insert((src.to_string(), key.clone()));
            } else {
                self.reference_keys
                    .insert((src.to_string(), trimmed_ref.to_string()));
            }
            self.source_all_entries.insert((src.to_string(), key));
        } else {
            self.vault_entries.insert(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::{Connection, params};

    use crate::db::apply_migrations;

    use super::{ParsedCandidate, build_dedupe_index};

    fn make_candidate(date: &str, amount_minor: i64, ref_no: &str) -> ParsedCandidate {
        ParsedCandidate {
            entry_date: date.to_string(),
            payee: "Coffee Shop".to_string(),
            description: "Latte".to_string(),
            reference_no: ref_no.to_string(),
            amount_minor,
            currency_code: "USD".to_string(),
            tags: Vec::new(),
            save_as_draft: false,
            beancount_postings: None,
        }
    }

    #[test]
    fn dedupe_index_scopes_by_candidate_dates_while_preserving_ofx_fitid_matching()
    -> Result<(), Box<dyn std::error::Error>> {
        let mut conn = Connection::open_in_memory()?;
        apply_migrations(&mut conn)?;

        conn.execute(
            "INSERT INTO accounts (id, path, canonical_path, account_type, currency_code, created_at)
             VALUES ('acc-bank', 'Assets:Bank', 'assets:bank', 'Asset', 'USD', '2026-01-01T00:00:00Z'),
                    ('acc-exp', 'Expenses:Food', 'expenses:food', 'Expense', NULL, '2026-01-01T00:00:00Z')",
            [],
        )?;

        for (eid, date, ref_no) in [
            ("e-old", "2024-01-10", ""),
            ("e-fitid", "2025-12-30", "FITID-999"),
            ("e-cur", "2026-03-15", ""),
        ] {
            conn.execute(
                "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
                 VALUES (?1, ?2, 'Latte', 'Coffee Shop', 'Draft', 'Quick', ?3, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                params![eid, date, ref_no],
            )?;
            conn.execute(
                "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
                 VALUES (?1, ?2, 'acc-bank', 'USD', -500, '', 'Uncleared', 0),
                        (?3, ?2, 'acc-exp', 'USD', 500, '', 'Uncleared', 1)",
                params![format!("{eid}-p1"), eid, format!("{eid}-p2")],
            )?;
            conn.execute(
                "UPDATE journal_entries SET status = 'Posted' WHERE id = ?1",
                params![eid],
            )?;
        }

        let candidates = vec![
            make_candidate("2026-03-15", -500, ""),
            make_candidate("2026-03-16", -500, "FITID-999"),
        ];
        let index = build_dedupe_index(&conn, &candidates, true, Some("acc-bank"))?;

        // 2024-01-10 row outside [2026-03-15, 2026-03-16] was not loaded into memory.
        assert_eq!(index.source_all_entries.len(), 1);
        assert!(index.is_duplicate(&candidates[0], true, Some("acc-bank")));
        // Shifted-date FITID from 2025-12-30 is still caught.
        assert!(index.is_duplicate(&candidates[1], true, Some("acc-bank")));
        assert!(!index.is_duplicate(
            &make_candidate("2026-03-17", -500, ""),
            true,
            Some("acc-bank")
        ));
        Ok(())
    }
}

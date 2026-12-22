//! Streaming CSV, structured JSON, and plaintext Beancount ledger export engine.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::Path;

use chrono::Utc;
use finnca_core::{
    FinncaError, JournalStatus, ReconcileState, format_minor_to_decimal, validate_custom_exponent,
    validate_iso_date,
};
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::fs_perms::{
    configure_private_open_options, sanitize_csv_text_cell, set_owner_only_file,
};
use crate::repositories::map_sqlite_error;
use crate::repositories::tags::load_tags_for_entries;
use crate::settings::{EntryMode, load_settings};

use super::{
    ExportFormat, ExportProgress, ExportSummary, TempFileGuard, ensure_parent_dir,
    sibling_temp_path,
};

#[allow(clippy::struct_excessive_bools)]
struct ExportAccount {
    path: String,
    account_type: String,
    currency_code: Option<String>,
    description: String,
    is_system: bool,
    is_placeholder: bool,
    is_archived: bool,
    cash_flow_activity: String,
    is_cash_equivalent: bool,
    open_date: String,
}

struct ExportEntry {
    id: String,
    entry_date: String,
    description: String,
    payee: String,
    status: JournalStatus,
    entry_mode: EntryMode,
    reference_no: String,
    tags: Vec<String>,
    postings: Vec<ExportPosting>,
}

struct ExportPosting {
    account_path: String,
    currency_code: String,
    exponent: u8,
    amount_minor: i64,
    memo: String,
    reconcile_state: ReconcileState,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsonExportDocument<'a> {
    exported_at: &'a str,
    base_currency: &'a str,
    accounts: Vec<JsonExportAccount<'a>>,
    entries: Vec<JsonExportEntry<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
struct JsonExportAccount<'a> {
    path: &'a str,
    account_type: &'a str,
    currency_code: Option<&'a str>,
    description: &'a str,
    is_system: bool,
    is_placeholder: bool,
    is_archived: bool,
    cash_flow_activity: &'a str,
    is_cash_equivalent: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsonExportEntry<'a> {
    id: &'a str,
    entry_date: &'a str,
    status: JournalStatus,
    entry_mode: EntryMode,
    payee: &'a str,
    description: &'a str,
    reference_no: &'a str,
    tags: &'a [String],
    postings: Vec<JsonExportPosting<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsonExportPosting<'a> {
    account_path: &'a str,
    currency_code: &'a str,
    amount_minor: i64,
    amount_decimal: String,
    memo: &'a str,
    reconcile_state: ReconcileState,
}

/// Exports the active vault ledger to `output_path` in `Csv`, `Json`, or `Beancount` format
/// using atomic temp-file swap while streaming [`ExportProgress`] updates.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if database queries, formatting, or atomic file writes fail.
pub fn export_ledger<F>(
    conn: &Connection,
    format: ExportFormat,
    output_path: &Path,
    on_progress: F,
) -> Result<ExportSummary, FinncaError>
where
    F: FnMut(ExportProgress),
{
    export_ledger_range(conn, format, output_path, None, None, on_progress)
}

/// Exports vault ledger entries within an optional `[date_from, date_to]` inclusive window.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if dates are invalid, queries fail, or writes fail.
pub fn export_ledger_range<F>(
    conn: &Connection,
    format: ExportFormat,
    output_path: &Path,
    date_from: Option<&str>,
    date_to: Option<&str>,
    mut on_progress: F,
) -> Result<ExportSummary, FinncaError>
where
    F: FnMut(ExportProgress),
{
    let norm_from = date_from
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let norm_to = date_to
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if let Some(ref d) = norm_from {
        validate_iso_date(d)?;
    }
    if let Some(ref d) = norm_to {
        validate_iso_date(d)?;
    }
    if let (Some(df), Some(dt)) = (&norm_from, &norm_to)
        && df > dt
    {
        return Err(FinncaError::StorageError {
            message: format!("export date_from '{df}' cannot exceed date_to '{dt}'"),
        });
    }

    let output_str = output_path.to_string_lossy().into_owned();
    if output_str.trim().is_empty() {
        return Err(FinncaError::StorageError {
            message: "Export output path cannot be empty".to_string(),
        });
    }
    ensure_parent_dir(output_path)?;

    on_progress(ExportProgress {
        stage: "Loading ledger entries".to_string(),
        percent: 15,
        output_path: None,
    });

    let settings = load_settings(conn)?;
    let accounts = load_export_accounts(conn)?;
    let entries = load_export_entries(conn, norm_from.as_deref(), norm_to.as_deref())?;
    let entry_count = u32::try_from(entries.len()).map_err(|err| FinncaError::StorageError {
        message: format!("exported entry count exceeds u32: {err}"),
    })?;

    on_progress(ExportProgress {
        stage: "Formatting export".to_string(),
        percent: 55,
        output_path: None,
    });

    let tmp_path = sibling_temp_path(output_path, "export.tmp");
    let mut guard = TempFileGuard::new(tmp_path.clone());

    match format {
        ExportFormat::Csv => write_csv_export(&tmp_path, &entries)?,
        ExportFormat::Json => {
            write_json_export(&tmp_path, &settings.base_currency, &accounts, &entries)?;
        }
        ExportFormat::Beancount => {
            write_beancount_export(&tmp_path, &settings.base_currency, &accounts, &entries)?;
        }
    }

    on_progress(ExportProgress {
        stage: "Finalizing export file".to_string(),
        percent: 90,
        output_path: None,
    });

    fs::rename(&tmp_path, output_path).map_err(|err| FinncaError::StorageError {
        message: format!(
            "failed to finalize export file {}: {err}",
            output_path.display()
        ),
    })?;
    guard.disarm();

    on_progress(ExportProgress {
        stage: "Export complete".to_string(),
        percent: 100,
        output_path: Some(output_str.clone()),
    });

    Ok(ExportSummary {
        format,
        output_path: output_str,
        entry_count,
    })
}

fn create_private_export_file(path: &Path, label: &str) -> Result<File, FinncaError> {
    let mut opts = OpenOptions::new();
    configure_private_open_options(opts.write(true).create(true).truncate(true));
    opts.open(path).map_err(|err| FinncaError::StorageError {
        message: format!("failed to create {label} export {}: {err}", path.display()),
    })
}

fn write_csv_export(path: &Path, entries: &[ExportEntry]) -> Result<(), FinncaError> {
    let file = create_private_export_file(path, "CSV")?;
    let mut writer = csv::Writer::from_writer(BufWriter::new(file));
    writer
        .write_record([
            "entry_id",
            "entry_date",
            "status",
            "entry_mode",
            "payee",
            "description",
            "reference_no",
            "tags",
            "account_path",
            "currency_code",
            "amount",
            "memo",
            "reconcile_state",
        ])
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to write CSV header: {err}"),
        })?;

    for entry in entries {
        let tags_joined = entry.tags.join(";");
        let payee_safe = sanitize_csv_text_cell(&entry.payee);
        let desc_safe = sanitize_csv_text_cell(&entry.description);
        let ref_safe = sanitize_csv_text_cell(&entry.reference_no);
        let tags_safe = sanitize_csv_text_cell(&tags_joined);
        for posting in &entry.postings {
            let amount_str = format_minor_to_decimal(posting.amount_minor, posting.exponent);
            let path_safe = sanitize_csv_text_cell(&posting.account_path);
            let memo_safe = sanitize_csv_text_cell(&posting.memo);
            writer
                .write_record([
                    entry.id.as_str(),
                    entry.entry_date.as_str(),
                    entry.status.as_str(),
                    entry.entry_mode.as_str(),
                    payee_safe.as_ref(),
                    desc_safe.as_ref(),
                    ref_safe.as_ref(),
                    tags_safe.as_ref(),
                    path_safe.as_ref(),
                    posting.currency_code.as_str(),
                    amount_str.as_str(),
                    memo_safe.as_ref(),
                    posting.reconcile_state.as_str(),
                ])
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to write CSV export record: {err}"),
                })?;
        }
    }

    writer.flush().map_err(|err| FinncaError::StorageError {
        message: format!("failed to flush CSV export: {err}"),
    })?;
    let inner = writer
        .into_inner()
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to unwrap CSV writer: {err}"),
        })?;
    sync_buf_writer(inner, path)
}

fn write_json_export(
    path: &Path,
    base_currency: &str,
    accounts: &[ExportAccount],
    entries: &[ExportEntry],
) -> Result<(), FinncaError> {
    let exported_at = Utc::now().to_rfc3339();
    let doc = JsonExportDocument {
        exported_at: &exported_at,
        base_currency,
        accounts: accounts
            .iter()
            .map(|a| JsonExportAccount {
                path: &a.path,
                account_type: &a.account_type,
                currency_code: a.currency_code.as_deref(),
                description: &a.description,
                is_system: a.is_system,
                is_placeholder: a.is_placeholder,
                is_archived: a.is_archived,
                cash_flow_activity: &a.cash_flow_activity,
                is_cash_equivalent: a.is_cash_equivalent,
            })
            .collect(),
        entries: entries
            .iter()
            .map(|e| JsonExportEntry {
                id: &e.id,
                entry_date: &e.entry_date,
                status: e.status,
                entry_mode: e.entry_mode,
                payee: &e.payee,
                description: &e.description,
                reference_no: &e.reference_no,
                tags: &e.tags,
                postings: e
                    .postings
                    .iter()
                    .map(|p| JsonExportPosting {
                        account_path: &p.account_path,
                        currency_code: &p.currency_code,
                        amount_minor: p.amount_minor,
                        amount_decimal: format_minor_to_decimal(p.amount_minor, p.exponent),
                        memo: &p.memo,
                        reconcile_state: p.reconcile_state,
                    })
                    .collect(),
            })
            .collect(),
    };

    let file = create_private_export_file(path, "JSON")?;
    let mut writer = BufWriter::new(file);
    serde_json::to_writer_pretty(&mut writer, &doc).map_err(|err| FinncaError::StorageError {
        message: format!("failed to serialize JSON export: {err}"),
    })?;
    writer
        .write_all(b"\n")
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to finish JSON export: {err}"),
        })?;
    sync_buf_writer(writer, path)
}

fn write_beancount_export(
    path: &Path,
    base_currency: &str,
    accounts: &[ExportAccount],
    entries: &[ExportEntry],
) -> Result<(), FinncaError> {
    let file = create_private_export_file(path, "Beancount")?;
    let mut w = BufWriter::new(file);

    writeln!(w, "; Finnca Ledger Export")
        .and_then(|()| writeln!(w, "; Generated: {}", Utc::now().to_rfc3339()))
        .and_then(|()| writeln!(w, "option \"operating_currency\" \"{base_currency}\""))
        .and_then(|()| writeln!(w))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to write Beancount header: {err}"),
        })?;

    for acct in accounts {
        let safe_path = sanitize_beancount_account(&acct.path);
        match acct.currency_code.as_deref() {
            Some(ccy) => writeln!(w, "{} open {} {}", acct.open_date, safe_path, ccy),
            None => writeln!(w, "{} open {}", acct.open_date, safe_path),
        }
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to write Beancount open directive: {err}"),
        })?;
    }

    for entry in entries {
        let flag = if entry.status == JournalStatus::Draft {
            '!'
        } else {
            '*'
        };
        let payee_esc = escape_beancount_str(&entry.payee);
        let desc_esc = escape_beancount_str(&entry.description);
        let tags_suffix = if entry.tags.is_empty() {
            String::new()
        } else {
            let formatted: Vec<String> = entry
                .tags
                .iter()
                .map(|t| format!("#{}", sanitize_beancount_tag(t)))
                .filter(|t| t.len() > 1)
                .collect();
            if formatted.is_empty() {
                String::new()
            } else {
                format!(" {}", formatted.join(" "))
            }
        };

        writeln!(
            w,
            "\n{} {} \"{}\" \"{}\"{}",
            entry.entry_date, flag, payee_esc, desc_esc, tags_suffix
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to write Beancount entry header: {err}"),
        })?;

        if !entry.reference_no.is_empty() {
            let safe_ref = sanitize_beancount_comment(&entry.reference_no);
            if !safe_ref.is_empty() {
                writeln!(w, "  ; ref: {safe_ref}").map_err(|err| FinncaError::StorageError {
                    message: format!("failed to write Beancount ref comment: {err}"),
                })?;
            }
        }

        for posting in &entry.postings {
            let safe_path = sanitize_beancount_account(&posting.account_path);
            let amt_str = format_minor_to_decimal(posting.amount_minor, posting.exponent);
            let safe_memo = sanitize_beancount_comment(&posting.memo);
            if safe_memo.is_empty() {
                writeln!(w, "  {safe_path}  {amt_str} {}", posting.currency_code)
            } else {
                writeln!(
                    w,
                    "  {safe_path}  {amt_str} {} ; {safe_memo}",
                    posting.currency_code
                )
            }
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to write Beancount posting: {err}"),
            })?;
        }
    }

    sync_buf_writer(w, path)
}

fn sync_buf_writer(mut writer: BufWriter<File>, path: &Path) -> Result<(), FinncaError> {
    writer.flush().map_err(|err| FinncaError::StorageError {
        message: format!("failed to flush export {}: {err}", path.display()),
    })?;
    let file = writer
        .into_inner()
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to finalize export buffer {}: {err}", path.display()),
        })?;
    set_owner_only_file(path)?;
    file.sync_all().map_err(|err| FinncaError::StorageError {
        message: format!("failed to sync export {}: {err}", path.display()),
    })
}

fn sanitize_beancount_account(path: &str) -> String {
    path.split(':')
        .map(|seg| seg.trim().replace(' ', "-"))
        .collect::<Vec<_>>()
        .join(":")
}

fn sanitize_beancount_tag(tag: &str) -> String {
    tag.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '/') {
                ch
            } else {
                '-'
            }
        })
        .collect()
}

fn escape_beancount_str(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace("\r\n", " ")
        .replace(['\r', '\n'], " ")
}

fn sanitize_beancount_comment(raw: &str) -> String {
    raw.replace("\r\n", " ")
        .replace(['\r', '\n'], " ")
        .trim()
        .to_string()
}

fn load_export_accounts(conn: &Connection) -> Result<Vec<ExportAccount>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 a.path,
                 a.account_type,
                 a.currency_code,
                 a.description,
                 a.is_system,
                 a.is_placeholder,
                 a.is_archived,
                 a.cash_flow_activity,
                 a.is_cash_equivalent,
                 COALESCE(
                     (SELECT MIN(je.entry_date)
                      FROM postings p
                      JOIN journal_entries je ON je.id = p.entry_id
                      WHERE p.account_id = a.id),
                     SUBSTR(a.created_at, 1, 10)
                 )
             FROM accounts a
             ORDER BY a.is_system ASC, a.path ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare export accounts query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, String>(9)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute export accounts query", &err))?;

    let mut accounts = Vec::new();
    for row_res in rows {
        let (
            path,
            account_type,
            currency_code,
            description,
            is_sys,
            is_ph,
            is_arch,
            cash_flow_activity,
            is_cash_equivalent,
            open_date,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read export account row", &err))?;
        accounts.push(ExportAccount {
            path,
            account_type,
            currency_code,
            description,
            is_system: is_sys != 0,
            is_placeholder: is_ph != 0,
            is_archived: is_arch != 0,
            cash_flow_activity,
            is_cash_equivalent: is_cash_equivalent != 0,
            open_date,
        });
    }
    Ok(accounts)
}

fn load_export_entries(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<Vec<ExportEntry>, FinncaError> {
    let mut entry_stmt = conn
        .prepare(
            "SELECT id, entry_date, description, payee, status, entry_mode, reference_no
             FROM journal_entries
             WHERE (?1 IS NULL OR entry_date >= ?1)
               AND (?2 IS NULL OR entry_date <= ?2)
             ORDER BY entry_date ASC, created_at ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare export entries query", &err))?;

    let entry_rows = entry_stmt
        .query_map(params![date_from, date_to], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute export entries query", &err))?;

    let mut headers = Vec::new();
    let mut entry_ids = Vec::new();
    for row_res in entry_rows {
        let (id, entry_date, description, payee, status_raw, mode_raw, reference_no) =
            row_res.map_err(|err| map_sqlite_error("failed to read export entry row", &err))?;
        entry_ids.push(id.clone());
        headers.push((
            id,
            entry_date,
            description,
            payee,
            JournalStatus::from_str_db(&status_raw)?,
            EntryMode::from_str_db(&mode_raw)?,
            reference_no,
        ));
    }

    if headers.is_empty() {
        return Ok(Vec::new());
    }

    let tags_map = load_tags_for_entries(conn, &entry_ids)?;
    let mut postings_by_entry = load_export_postings_map(conn, date_from, date_to)?;

    let mut entries = Vec::with_capacity(headers.len());
    for (id, entry_date, description, payee, status, entry_mode, reference_no) in headers {
        let tags = tags_map
            .get(&id)
            .map_or_default(|list| list.iter().map(|t| t.name.clone()).collect());
        let postings = postings_by_entry.remove(&id).unwrap_or_default();
        entries.push(ExportEntry {
            id,
            entry_date,
            description,
            payee,
            status,
            entry_mode,
            reference_no,
            tags,
            postings,
        });
    }

    Ok(entries)
}

fn load_export_postings_map(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<HashMap<String, Vec<ExportPosting>>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.entry_id, a.path, p.currency_code, c.exponent, p.amount_minor, p.memo, p.reconcile_state
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE (?1 IS NULL OR je.entry_date >= ?1)
               AND (?2 IS NULL OR je.entry_date <= ?2)
             ORDER BY p.entry_id ASC, p.sort_order ASC, p.id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare export postings query", &err))?;

    let rows = stmt
        .query_map(params![date_from, date_to], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute export postings query", &err))?;

    let mut grouped: BTreeMap<String, Vec<ExportPosting>> = BTreeMap::new();
    for row_res in rows {
        let (entry_id, account_path, currency_code, exp_i64, amount_minor, memo, rec_raw) =
            row_res.map_err(|err| map_sqlite_error("failed to read export posting row", &err))?;
        let exponent = u8::try_from(exp_i64).map_err(|err| FinncaError::StorageError {
            message: format!("currency '{currency_code}' has invalid exponent {exp_i64}: {err}"),
        })?;
        validate_custom_exponent(exponent)?;
        grouped.entry(entry_id).or_default().push(ExportPosting {
            account_path,
            currency_code,
            exponent,
            amount_minor,
            memo,
            reconcile_state: ReconcileState::from_str_db(&rec_raw)?,
        });
    }

    Ok(grouped.into_iter().collect::<HashMap<_, _>>())
}

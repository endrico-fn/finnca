//! Streaming import/export portability engine (CSV, OFX/QFX, Beancount, JSON) and encrypted backup.

pub mod backup;
pub mod export;
pub mod import;

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub use backup::export_encrypted_backup;
pub use export::{export_ledger, export_ledger_range};
pub use import::{execute_import, preview_import};

/// Supported external ledger import file formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum ImportFormat {
    /// Delimited bank statement CSV with configurable column mapping.
    Csv,
    /// Open Financial Exchange (OFX/QFX) SGML or XML statement.
    Ofx,
    /// Plaintext double-entry Beancount journal file.
    Beancount,
}

/// Supported ledger export formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum ExportFormat {
    /// Flat RFC-4180 CSV posting ledger export.
    Csv,
    /// Structured JSON export with accounts, entries, postings, and tags.
    Json,
    /// Plaintext 20-year readable Beancount journal export.
    Beancount,
}

/// Zero-based CSV column mapping and parser configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CsvColumnMapping {
    /// Column index containing the transaction date.
    pub date_col: usize,
    /// Column index containing the description / memo.
    pub description_col: usize,
    /// Optional column index containing the payee / merchant name.
    pub payee_col: Option<usize>,
    /// Column index containing the signed transaction amount.
    pub amount_col: usize,
    /// Optional column index containing the currency code.
    pub currency_col: Option<usize>,
    /// Whether the first CSV row is a header row.
    pub has_header: bool,
    /// Optional single-character delimiter (defaults to `","`; supports `"\t"` / `"\\t"`).
    pub delimiter: Option<String>,
    /// Optional explicit date order hint (`"Auto"`, `"YYYY-MM-DD"`, `"MM/DD/YYYY"`, `"DD/MM/YYYY"`).
    #[serde(default)]
    pub date_format: Option<String>,
    /// Optional explicit decimal separator (`"."` or `","`).
    #[serde(default)]
    pub decimal_separator: Option<String>,
    /// When `true`, infer column indices from CSV headers while still applying explicit
    /// `has_header`, `delimiter`, `date_format`, and `decimal_separator` preferences.
    #[serde(default)]
    pub auto_detect_columns: bool,
}

/// Input payload for [`preview_import`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewImportInput {
    /// Source file format (`Csv`, `Ofx`, `Beancount`).
    pub format: ImportFormat,
    /// Filesystem path to the file being previewed.
    pub file_path: String,
    /// Optional target asset/liability account used for currency default and duplicate checks.
    pub source_account_id: Option<String>,
    /// Optional explicit CSV column mapping (auto-detected when omitted).
    pub csv_mapping: Option<CsvColumnMapping>,
}

/// Single parsed import row enriched with rule suggestions and duplicate detection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewRow {
    /// Zero-based parsed row index.
    pub row_index: u32,
    /// Normalized ISO date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Parsed payee or merchant name.
    pub payee: String,
    /// Parsed description or memo.
    pub description: String,
    /// Signed minor-unit amount relative to the source account (`Outflow < 0`, `Inflow > 0`).
    pub amount_minor: i64,
    /// Resolved uppercase currency code.
    pub currency_code: String,
    /// Matched automation rule target account ID, if any.
    pub suggested_account_id: Option<String>,
    /// Matched automation rule target account path, if any.
    pub suggested_account_path: Option<String>,
    /// Tags suggested by the matched rule or source file (such as Beancount `#tags`).
    pub suggested_tags: Vec<String>,
    /// Whether a matching non-`Draft` transaction already exists in the vault.
    pub is_duplicate: bool,
    /// Name of the highest-priority matching automation rule, if any.
    pub matched_rule_name: Option<String>,
}

/// Complete dry-run preview returned by [`preview_import`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewResult {
    /// Detected/requested import format.
    pub format: ImportFormat,
    /// Source column headers (if available).
    pub headers: Vec<String>,
    /// Total valid candidate rows parsed.
    pub total_rows: u32,
    /// Number of candidate rows flagged as duplicates against existing entries.
    pub duplicate_count: u32,
    /// Preview rows in source order.
    pub rows: Vec<ImportPreviewRow>,
    /// Non-fatal parser warnings (e.g. skipped malformed lines, `pad` directives, or `{lot}` positions).
    pub warnings: Vec<String>,
}

/// Input payload for executing a streaming import into the active vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteImportInput {
    /// Source file format (`Csv`, `Ofx`, `Beancount`).
    pub format: ImportFormat,
    /// Filesystem path to the file to import.
    pub file_path: String,
    /// Source asset/liability account receiving imported flows (required for CSV/OFX; optional for Beancount).
    #[serde(default)]
    pub source_account_id: String,
    /// Fallback expense account when no automation rule matches an outflow (required for CSV/OFX; optional for Beancount).
    #[serde(default)]
    pub fallback_expense_account_id: String,
    /// Fallback income account when no automation rule matches an inflow (required for CSV/OFX; optional for Beancount).
    #[serde(default)]
    pub fallback_income_account_id: String,
    /// Optional explicit CSV column mapping.
    pub csv_mapping: Option<CsvColumnMapping>,
    /// Skip rows matching existing `(date, amount, description/payee)` entries when `true`.
    pub skip_duplicates: bool,
    /// Apply active automation rules to assign counterparty accounts and tags when `true`.
    pub apply_rules: bool,
}

/// Streaming progress update emitted during [`execute_import`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    /// Number of candidate rows processed so far.
    pub processed: u32,
    /// Total candidate rows to process.
    pub total: u32,
    /// Number of entries imported so far.
    pub imported: u32,
    /// Number of duplicate rows skipped so far.
    pub skipped_duplicates: u32,
}

/// Final completion summary returned by [`execute_import`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    /// Total journal entries persisted.
    pub imported: u32,
    /// Total duplicate rows skipped.
    pub skipped_duplicates: u32,
    /// Non-fatal parser or directive warnings encountered during import.
    pub warnings: Vec<String>,
}

/// Streaming progress update emitted during [`export_ledger`] and [`export_encrypted_backup`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    /// Human-readable description of the active stage.
    pub stage: String,
    /// Completion percentage (`0..=100`).
    pub percent: u8,
    /// Destination path populated once export finishes.
    pub output_path: Option<String>,
}

/// Completion summary returned by [`export_ledger`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    /// Export format written.
    pub format: ExportFormat,
    /// Destination filesystem path.
    pub output_path: String,
    /// Number of journal entries written.
    pub entry_count: u32,
}

/// Completion summary returned by [`export_encrypted_backup`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    /// Destination filesystem path of the `.finnca` backup copy.
    pub output_path: String,
    /// Total file size in bytes on disk.
    pub size_bytes: u64,
    /// `true` when WAL checkpoint, header validation, and cipher integrity checks passed.
    pub integrity_verified: bool,
}

pub(crate) fn ensure_parent_dir(path: &Path) -> Result<(), FinncaError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to create output directory {}: {err}",
                parent.display()
            ),
        })?;
    }
    Ok(())
}

pub(crate) fn sibling_temp_path(target: &Path, suffix: &str) -> PathBuf {
    let mut os = OsString::from(target.as_os_str());
    os.push(format!(".{}.{suffix}", Uuid::now_v7().simple()));
    PathBuf::from(os)
}

pub(crate) struct TempFileGuard {
    path: PathBuf,
    active: bool,
}

impl TempFileGuard {
    pub(crate) const fn new(path: PathBuf) -> Self {
        Self { path, active: true }
    }

    pub(crate) const fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = fs::remove_file(&self.path);
        }
    }
}

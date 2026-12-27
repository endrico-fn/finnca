//! Delimited CSV and OFX/QFX statement parsers with locale date/decimal inference.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use finnca_core::FinncaError;
use rusqlite::Connection;

use crate::repositories::{CurrencyMeta, lookup_currency};

use super::super::CsvColumnMapping;
use super::{
    ImportDateOrder, ParsedCandidate, ParsedDocument, lookup_currency_cached,
    normalize_import_date, parse_import_amount, resolve_csv_date_order,
    resolve_decimal_separator_pref,
};

pub(super) fn parse_csv_file(
    conn: &Connection,
    path: &Path,
    default_currency: &str,
    explicit_mapping: Option<&CsvColumnMapping>,
) -> Result<ParsedDocument, FinncaError> {
    let inferred_delimiter = if explicit_mapping
        .and_then(|m| m.delimiter.as_deref())
        .is_none()
        && path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("tsv"))
    {
        Some("\t")
    } else {
        explicit_mapping.and_then(|m| m.delimiter.as_deref())
    };
    let delimiter = resolve_csv_delimiter(inferred_delimiter)?;
    let has_header = explicit_mapping.is_none_or(|m| m.has_header);

    let file = File::open(path).map_err(|err| FinncaError::StorageError {
        message: format!("failed to open CSV file {}: {err}", path.display()),
    })?;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(has_header)
        .flexible(true)
        .from_reader(BufReader::new(file));

    let headers = if has_header {
        reader
            .headers()
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to read CSV headers: {err}"),
            })?
            .iter()
            .map(|h| h.trim().to_string())
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };

    let mapping = match explicit_mapping {
        Some(m) if m.auto_detect_columns => {
            let mut inferred = infer_csv_mapping(&headers);
            inferred.has_header = m.has_header;
            inferred.delimiter.clone_from(&m.delimiter);
            inferred.date_format.clone_from(&m.date_format);
            inferred.decimal_separator.clone_from(&m.decimal_separator);
            inferred.auto_detect_columns = true;
            inferred
        }
        Some(m) => m.clone(),
        None => infer_csv_mapping(&headers),
    };

    let mut warnings = Vec::new();
    let mut raw_records = Vec::new();
    for (idx, record_res) in reader.records().enumerate() {
        let row_num = idx + 1;
        match record_res {
            Ok(rec) => raw_records.push((row_num, rec)),
            Err(err) => warnings.push(format!("Row {row_num}: skipped malformed CSV row ({err})")),
        }
    }

    let date_order = resolve_csv_date_order(
        mapping.date_format.as_deref(),
        raw_records
            .iter()
            .filter_map(|(_, rec)| rec.get(mapping.date_col)),
    );
    let decimal_sep = resolve_decimal_separator_pref(mapping.decimal_separator.as_deref())?;

    let candidates = parse_csv_candidate_rows(
        conn,
        &raw_records,
        &mapping,
        default_currency,
        date_order,
        decimal_sep,
        &mut warnings,
    )?;

    Ok(ParsedDocument {
        headers,
        candidates,
        warnings,
        opened_accounts: HashMap::new(),
    })
}

pub(super) fn parse_csv_candidate_rows(
    conn: &Connection,
    raw_records: &[(usize, csv::StringRecord)],
    mapping: &CsvColumnMapping,
    default_currency: &str,
    date_order: ImportDateOrder,
    decimal_sep: Option<char>,
    warnings: &mut Vec<String>,
) -> Result<Vec<ParsedCandidate>, FinncaError> {
    let mut currency_cache: HashMap<String, CurrencyMeta> = HashMap::new();
    let mut candidates = Vec::new();

    for (row_num, record) in raw_records {
        let Some(raw_date) = record.get(mapping.date_col) else {
            warnings.push(format!("Row {row_num}: missing date column"));
            continue;
        };
        let entry_date = match normalize_import_date(raw_date, date_order) {
            Ok(date) => date,
            Err(err) => {
                warnings.push(format!("Row {row_num}: skipped ({err})"));
                continue;
            }
        };

        let Some(raw_amount) = record.get(mapping.amount_col) else {
            warnings.push(format!("Row {row_num}: missing amount column"));
            continue;
        };

        let row_ccy = mapping
            .currency_col
            .and_then(|col| record.get(col))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_currency);
        let ccy_meta = lookup_currency_cached(conn, &mut currency_cache, row_ccy)?;

        let amount_minor = match parse_import_amount(raw_amount, ccy_meta.exponent, decimal_sep) {
            Ok(amt) => amt,
            Err(err) => {
                warnings.push(format!("Row {row_num}: skipped invalid amount ({err})"));
                continue;
            }
        };
        if amount_minor == 0 {
            warnings.push(format!("Row {row_num}: skipped zero-amount row"));
            continue;
        }

        let description = record
            .get(mapping.description_col)
            .map_or("", str::trim)
            .to_string();
        let payee = mapping
            .payee_col
            .and_then(|col| record.get(col))
            .map_or("", str::trim)
            .to_string();

        candidates.push(ParsedCandidate {
            entry_date,
            payee,
            description,
            reference_no: String::new(),
            amount_minor,
            currency_code: ccy_meta.code,
            tags: Vec::new(),
            save_as_draft: false,
            beancount_postings: None,
        });
    }

    Ok(candidates)
}

pub(super) fn resolve_csv_delimiter(raw: Option<&str>) -> Result<u8, FinncaError> {
    let Some(delim) = raw else {
        return Ok(b',');
    };
    if delim == "\\t" || delim == "\t" {
        return Ok(b'\t');
    }
    let bytes = delim.as_bytes();
    if bytes.len() != 1 || !bytes[0].is_ascii() {
        return Err(FinncaError::StorageError {
            message: format!("CSV delimiter must be a single ASCII character, got '{delim}'"),
        });
    }
    Ok(bytes[0])
}

pub(super) fn infer_csv_mapping(headers: &[String]) -> CsvColumnMapping {
    let mut date_col = None;
    let mut description_col = None;
    let mut payee_col = None;
    let mut amount_col = None;
    let mut currency_col = None;

    for (idx, h) in headers.iter().enumerate() {
        let lower = h.trim().to_ascii_lowercase();
        if date_col.is_none() && (lower.contains("date") || lower == "posted") {
            date_col = Some(idx);
        } else if payee_col.is_none()
            && (lower.contains("payee") || lower.contains("merchant") || lower == "name")
        {
            payee_col = Some(idx);
        } else if description_col.is_none()
            && (lower.contains("desc") || lower.contains("memo") || lower.contains("narr"))
        {
            description_col = Some(idx);
        } else if amount_col.is_none() && (lower.contains("amount") || lower == "value") {
            amount_col = Some(idx);
        } else if currency_col.is_none() && (lower.contains("curr") || lower == "ccy") {
            currency_col = Some(idx);
        }
    }

    CsvColumnMapping {
        date_col: date_col.unwrap_or(0),
        description_col: description_col.unwrap_or(1),
        payee_col,
        amount_col: amount_col.unwrap_or(2),
        currency_col,
        has_header: true,
        delimiter: None,
        date_format: None,
        decimal_separator: None,
        auto_detect_columns: true,
    }
}

pub(super) fn parse_ofx_file(
    conn: &Connection,
    path: &Path,
    default_currency: &str,
) -> Result<ParsedDocument, FinncaError> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|mut f| f.read_to_end(&mut bytes))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read OFX file {}: {err}", path.display()),
        })?;
    let content = String::from_utf8_lossy(&bytes);
    let upper = content.to_ascii_uppercase();

    let statement_ccy = extract_ofx_tag(&content, &upper, "CURDEF")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_currency.to_string());
    let ccy_meta = lookup_currency(conn, &statement_ccy)?;

    let mut candidates = Vec::new();
    let mut warnings = Vec::new();
    let mut cursor = 0_usize;
    let mut block_idx = 0_usize;

    while let Some(rel_start) = upper[cursor..].find("<STMTTRN>") {
        block_idx += 1;
        let block_start = cursor + rel_start + "<STMTTRN>".len();
        let rest_upper = &upper[block_start..];
        let block_end_rel = rest_upper
            .find("</STMTTRN>")
            .or_else(|| rest_upper.find("<STMTTRN>"))
            .or_else(|| rest_upper.find("</BANKTRANLIST>"))
            .unwrap_or(rest_upper.len());
        let block = &content[block_start..block_start + block_end_rel];
        let block_upper = &upper[block_start..block_start + block_end_rel];
        cursor = block_start + block_end_rel;

        let Some(raw_dt) = extract_ofx_tag(block, block_upper, "DTPOSTED") else {
            warnings.push(format!("OFX transaction #{block_idx}: missing <DTPOSTED>"));
            continue;
        };
        let digits: String = raw_dt
            .chars()
            .take_while(char::is_ascii_digit)
            .take(8)
            .collect();
        let entry_date = match normalize_import_date(&digits, ImportDateOrder::MonthFirst) {
            Ok(d) => d,
            Err(err) => {
                warnings.push(format!("OFX transaction #{block_idx}: skipped ({err})"));
                continue;
            }
        };

        let Some(raw_amt) = extract_ofx_tag(block, block_upper, "TRNAMT") else {
            warnings.push(format!("OFX transaction #{block_idx}: missing <TRNAMT>"));
            continue;
        };
        let amount_minor = match parse_import_amount(&raw_amt, ccy_meta.exponent, None) {
            Ok(amt) => amt,
            Err(err) => {
                warnings.push(format!("OFX transaction #{block_idx}: skipped ({err})"));
                continue;
            }
        };
        if amount_minor == 0 {
            warnings.push(format!(
                "OFX transaction #{block_idx}: skipped zero-amount entry"
            ));
            continue;
        }

        let name = extract_ofx_tag(block, block_upper, "NAME").unwrap_or_default();
        let memo = extract_ofx_tag(block, block_upper, "MEMO").unwrap_or_default();
        let fitid = extract_ofx_tag(block, block_upper, "FITID").unwrap_or_default();
        let (payee, description) = if !name.is_empty() && !memo.is_empty() {
            (name, memo)
        } else if !name.is_empty() {
            (name.clone(), name)
        } else {
            (String::new(), memo)
        };

        candidates.push(ParsedCandidate {
            entry_date,
            payee,
            description,
            reference_no: fitid,
            amount_minor,
            currency_code: ccy_meta.code.clone(),
            tags: Vec::new(),
            save_as_draft: false,
            beancount_postings: None,
        });
    }

    Ok(ParsedDocument {
        headers: vec![
            "Date".to_string(),
            "Payee".to_string(),
            "Description".to_string(),
            "Amount".to_string(),
            "Currency".to_string(),
        ],
        candidates,
        warnings,
        opened_accounts: HashMap::new(),
    })
}

pub(super) fn extract_ofx_tag(block: &str, block_upper: &str, tag_name: &str) -> Option<String> {
    let open_tag = format!("<{}>", tag_name.to_ascii_uppercase());
    let close_tag = format!("</{}>", tag_name.to_ascii_uppercase());
    let start_idx = block_upper.find(&open_tag)? + open_tag.len();
    let rest = &block[start_idx..];
    let rest_upper = &block_upper[start_idx..];

    let end_idx = rest_upper
        .find(&close_tag)
        .or_else(|| rest.find('<'))
        .or_else(|| rest.find(['\r', '\n']))
        .unwrap_or(rest.len());
    Some(rest[..end_idx].trim().to_string())
}

//! Priority-ordered payee/description automation rules with ReDoS-bounded regex matching.

use finnca_core::FinncaError;
use regex::{Regex, RegexBuilder};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::tags::{ensure_tags_get_ids, load_tag_names_by_id};
use super::{map_sqlite_error, normalize_optional};

const MAX_RULE_REGEX_SIZE_BYTES: usize = 65_536;

/// Target text field inspected by an automation rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum RuleMatchField {
    /// Matches against the transaction payee / merchant name only.
    Payee,
    /// Matches against the transaction description / memo only.
    Description,
    /// Matches if either payee or description satisfies `match_pattern`.
    Any,
}

impl RuleMatchField {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Payee => "Payee",
            Self::Description => "Description",
            Self::Any => "Any",
        }
    }

    fn from_str_db(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Payee" => Ok(Self::Payee),
            "Description" => Ok(Self::Description),
            "Any" => Ok(Self::Any),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid automation rule match_field '{raw}'"),
            }),
        }
    }
}

/// Input payload for creating or updating an automation rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertRuleInput {
    /// Existing rule ID when updating, or `None` to create a new rule.
    pub id: Option<String>,
    /// Human-readable rule name.
    pub name: String,
    /// Priority rank (higher values evaluate first).
    pub priority: i32,
    /// Field(s) inspected by `match_pattern`.
    pub match_field: RuleMatchField,
    /// Case-insensitive substring or bounded regex pattern.
    pub match_pattern: String,
    /// Target counterparty account identifier applied on match.
    pub target_account_id: String,
    /// Tag names automatically attached when the rule matches.
    pub tag_names: Vec<String>,
    /// Whether this rule participates in automatic matching.
    pub is_active: bool,
}

/// Persisted automation rule with resolved target account path and tag names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRuleItem {
    /// Unique rule identifier (`UUID v7`).
    pub id: String,
    /// Rule display name.
    pub name: String,
    /// Priority rank (higher values evaluate first).
    pub priority: i32,
    /// Field(s) inspected by `match_pattern`.
    pub match_field: RuleMatchField,
    /// Case-insensitive substring or bounded regex pattern.
    pub match_pattern: String,
    /// Target account identifier.
    pub target_account_id: String,
    /// Resolved colon-delimited path of `target_account_id`.
    pub target_account_path: String,
    /// Resolved tag names associated with this rule.
    pub tag_names: Vec<String>,
    /// Whether this rule is active.
    pub is_active: bool,
}

/// Lists all automation rules ordered highest priority first (`priority DESC, name ASC`).
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] on SQLite or stored JSON errors.
pub fn list_rules(conn: &Connection) -> Result<Vec<AutomationRuleItem>, FinncaError> {
    load_rules_filtered(conn, None)
}

/// Validates, creates, or updates an automation rule and upserts referenced tags.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`], [`FinncaError::AccountArchived`],
/// [`FinncaError::InvalidAccountPath`], or [`FinncaError::StorageError`] if the rule name,
/// regex pattern, target account, or database operation is invalid.
pub fn upsert_rule(
    conn: &mut Connection,
    input: &UpsertRuleInput,
) -> Result<AutomationRuleItem, FinncaError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Automation rule name cannot be empty".to_string(),
        });
    }

    let pattern = input.match_pattern.trim();
    if pattern.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Automation rule match pattern cannot be empty".to_string(),
        });
    }
    let _ = compile_rule_regex(pattern)?;

    let rule_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start upsert_rule transaction", &err))?;

        ensure_target_account_valid(&tx, &input.target_account_id)?;
        let resolved_tags = ensure_tags_get_ids(&tx, &input.tag_names)?;
        let tag_ids: Vec<String> = resolved_tags.into_iter().map(|(id, _)| id).collect();
        let tag_ids_json =
            serde_json::to_string(&tag_ids).map_err(|err| FinncaError::StorageError {
                message: format!("failed to serialize rule tag IDs: {err}"),
            })?;

        let id = if let Some(existing_id) = normalize_optional(input.id.as_deref()) {
            let affected = tx
                .execute(
                    "UPDATE automation_rules
                     SET name = ?1,
                         priority = ?2,
                         match_field = ?3,
                         match_pattern = ?4,
                         target_account_id = ?5,
                         tag_ids_json = ?6,
                         is_active = ?7
                     WHERE id = ?8",
                    params![
                        name,
                        i64::from(input.priority),
                        input.match_field.as_str(),
                        pattern,
                        input.target_account_id,
                        tag_ids_json,
                        i64::from(input.is_active),
                        existing_id,
                    ],
                )
                .map_err(|err| map_sqlite_error("failed to update automation rule", &err))?;
            if affected == 0 {
                return Err(FinncaError::StorageError {
                    message: format!("Automation rule not found: {existing_id}"),
                });
            }
            existing_id.to_string()
        } else {
            let new_id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO automation_rules
                    (id, name, priority, match_field, match_pattern, target_account_id, tag_ids_json, is_active)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    new_id,
                    name,
                    i64::from(input.priority),
                    input.match_field.as_str(),
                    pattern,
                    input.target_account_id,
                    tag_ids_json,
                    i64::from(input.is_active),
                ],
            )
            .map_err(|err| map_sqlite_error("failed to insert automation rule", &err))?;
            new_id
        };

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit upsert_rule transaction", &err))?;
        id
    };

    load_rules_filtered(conn, Some(&rule_id))?
        .into_iter()
        .next()
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("Saved automation rule '{rule_id}' missing after commit"),
        })
}

/// Deletes an automation rule by `rule_id`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `rule_id` does not exist or deletion fails.
pub fn delete_rule(conn: &mut Connection, rule_id: &str) -> Result<(), FinncaError> {
    let affected = conn
        .execute(
            "DELETE FROM automation_rules WHERE id = ?1",
            params![rule_id],
        )
        .map_err(|err| map_sqlite_error("failed to delete automation rule", &err))?;
    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Automation rule not found: {rule_id}"),
        });
    }
    Ok(())
}

enum CompiledPattern {
    Regex(Regex),
    LowerSubstring(String),
}

struct CompiledRule<'a> {
    rule: &'a AutomationRuleItem,
    pattern: CompiledPattern,
}

/// Pre-compiled active automation rules for batch matching without recompiling regexes per row.
pub struct CompiledRuleMatcher<'a> {
    rules: Vec<CompiledRule<'a>>,
}

impl<'a> CompiledRuleMatcher<'a> {
    /// Compiles all active rules once and sorts them highest priority first, preserving relative
    /// order on equal priorities.
    #[must_use]
    pub fn compile(rules: &'a [AutomationRuleItem]) -> Self {
        let mut compiled: Vec<CompiledRule<'a>> = rules
            .iter()
            .filter(|rule| rule.is_active)
            .map(|rule| {
                let pattern = match compile_rule_regex(&rule.match_pattern) {
                    Ok(regex) => CompiledPattern::Regex(regex),
                    Err(_) => CompiledPattern::LowerSubstring(rule.match_pattern.to_lowercase()),
                };
                CompiledRule { rule, pattern }
            })
            .collect();
        compiled.sort_by_key(|a| std::cmp::Reverse(a.rule.priority));
        Self { rules: compiled }
    }

    /// Returns the highest-priority active rule matching `payee` and `description`.
    #[must_use]
    pub fn match_text(&self, payee: &str, description: &str) -> Option<&'a AutomationRuleItem> {
        let mut payee_lower: Option<String> = None;
        let mut desc_lower: Option<String> = None;

        for entry in &self.rules {
            let matched = match &entry.pattern {
                CompiledPattern::Regex(regex) => match entry.rule.match_field {
                    RuleMatchField::Payee => regex.is_match(payee),
                    RuleMatchField::Description => regex.is_match(description),
                    RuleMatchField::Any => regex.is_match(payee) || regex.is_match(description),
                },
                CompiledPattern::LowerSubstring(needle) => match entry.rule.match_field {
                    RuleMatchField::Payee => payee_lower
                        .get_or_insert_with(|| payee.to_lowercase())
                        .contains(needle.as_str()),
                    RuleMatchField::Description => desc_lower
                        .get_or_insert_with(|| description.to_lowercase())
                        .contains(needle.as_str()),
                    RuleMatchField::Any => {
                        payee_lower
                            .get_or_insert_with(|| payee.to_lowercase())
                            .contains(needle.as_str())
                            || desc_lower
                                .get_or_insert_with(|| description.to_lowercase())
                                .contains(needle.as_str())
                    }
                },
            };
            if matched {
                return Some(entry.rule);
            }
        }

        None
    }
}

/// Returns the highest-priority active rule matching `payee` and `description`.
///
/// Supports case-insensitive regex and substring patterns bounded against `ReDoS`.
#[must_use]
pub fn match_rule_for_text<'a>(
    rules: &'a [AutomationRuleItem],
    payee: &str,
    description: &str,
) -> Option<&'a AutomationRuleItem> {
    CompiledRuleMatcher::compile(rules).match_text(payee, description)
}

pub(crate) fn compile_rule_regex(pattern: &str) -> Result<Regex, FinncaError> {
    RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(MAX_RULE_REGEX_SIZE_BYTES)
        .build()
        .map_err(|err| FinncaError::StorageError {
            message: format!("Invalid automation rule pattern '{pattern}': {err}"),
        })
}

fn ensure_target_account_valid(conn: &Connection, account_id: &str) -> Result<(), FinncaError> {
    let row_opt: Option<(String, i64, i64, i64)> = conn
        .query_row(
            "SELECT path, is_system, is_archived, is_placeholder FROM accounts WHERE id = ?1",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to validate rule target account", &err))?;

    let Some((path, is_system, is_archived, is_placeholder)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };
    if is_system != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "system accounts cannot be rule targets".to_string(),
        });
    }
    if is_placeholder != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "placeholder group accounts cannot be rule targets".to_string(),
        });
    }
    if is_archived != 0 {
        return Err(FinncaError::AccountArchived { path });
    }
    Ok(())
}

fn load_rules_filtered(
    conn: &Connection,
    rule_id: Option<&str>,
) -> Result<Vec<AutomationRuleItem>, FinncaError> {
    let tag_names_by_id = load_tag_names_by_id(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT r.id, r.name, r.priority, r.match_field, r.match_pattern,
                    r.target_account_id, a.path, r.tag_ids_json, r.is_active
             FROM automation_rules r
             JOIN accounts a ON a.id = r.target_account_id
             WHERE (?1 IS NULL OR r.id = ?1)
             ORDER BY r.priority DESC, r.name ASC, r.id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare automation_rules query", &err))?;

    let rows = stmt
        .query_map(params![rule_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute automation_rules query", &err))?;

    let mut rules = Vec::new();
    for row_res in rows {
        let (
            id,
            name,
            priority_i64,
            match_field_raw,
            match_pattern,
            target_account_id,
            target_account_path,
            tag_ids_json,
            is_active_i64,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read automation_rules row", &err))?;

        let priority = i32::try_from(priority_i64).map_err(|err| FinncaError::StorageError {
            message: format!("automation rule priority out of i32 range ({priority_i64}): {err}"),
        })?;
        let match_field = RuleMatchField::from_str_db(&match_field_raw)?;
        let tag_ids: Vec<String> =
            serde_json::from_str(&tag_ids_json).map_err(|err| FinncaError::StorageError {
                message: format!("corrupted rule tag_ids_json for '{id}': {err}"),
            })?;
        let tag_names = tag_ids
            .into_iter()
            .filter_map(|tag_id| tag_names_by_id.get(&tag_id).cloned())
            .collect();

        rules.push(AutomationRuleItem {
            id,
            name,
            priority,
            match_field,
            match_pattern,
            target_account_id,
            target_account_path,
            tag_names,
            is_active: is_active_i64 != 0,
        });
    }
    Ok(rules)
}

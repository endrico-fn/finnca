//! Tag catalog listing and case-insensitive entry tag synchronization.

use std::collections::{HashMap, HashSet};

use finnca_core::FinncaError;
use rusqlite::{
    Connection, OptionalExtension, Transaction, TransactionBehavior, params, params_from_iter,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::map_sqlite_error;

/// Tag metadata attached to ledger journal entries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TagItem {
    /// Unique tag identifier (`UUID v7`).
    pub id: String,
    /// Display tag name.
    pub name: String,
    /// Semantic UI badge color token (default `"neutral"`).
    pub color_token: String,
}

/// Lists all tags defined in the vault ordered alphabetically by `name ASC`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying the `tags` table fails.
pub fn list_tags(conn: &Connection) -> Result<Vec<TagItem>, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT id, name, color_token FROM tags ORDER BY name ASC")
        .map_err(|err| map_sqlite_error("failed to prepare tag listing query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(TagItem {
                id: row.get(0)?,
                name: row.get(1)?,
                color_token: row.get(2)?,
            })
        })
        .map_err(|err| map_sqlite_error("failed to execute tag listing query", &err))?;

    let mut tags = Vec::new();
    for row_res in rows {
        tags.push(row_res.map_err(|err| map_sqlite_error("failed to read tag row", &err))?);
    }

    Ok(tags)
}

/// Normalizes, upserts, and replaces all tag associations for `entry_id` inside `tx`.
///
/// Trims whitespace, skips blank values, and deduplicates case-insensitively while preserving
/// first-seen casing for newly created tags (default `color_token = "neutral"`).
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if updating `tags` or `entry_tags` fails.
pub fn sync_entry_tags(
    tx: &Transaction<'_>,
    entry_id: &str,
    raw_tags: &[String],
) -> Result<(), FinncaError> {
    tx.execute(
        "DELETE FROM entry_tags WHERE entry_id = ?1",
        params![entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to clear existing entry tags", &err))?;

    let resolved = ensure_tags_get_ids(tx, raw_tags)?;
    if resolved.is_empty() {
        return Ok(());
    }

    let mut link_stmt = tx
        .prepare("INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?1, ?2)")
        .map_err(|err| map_sqlite_error("failed to prepare entry_tags insert", &err))?;

    for (tag_id, _) in resolved {
        link_stmt
            .execute(params![entry_id, tag_id])
            .map_err(|err| map_sqlite_error("failed to link entry tag", &err))?;
    }

    Ok(())
}

pub(crate) fn ensure_tags_get_ids(
    tx: &Transaction<'_>,
    raw_tags: &[String],
) -> Result<Vec<(String, String)>, FinncaError> {
    let normalized = deduplicate_tags(raw_tags);
    if normalized.is_empty() {
        return Ok(Vec::new());
    }

    let mut existing_by_lower = load_existing_tag_ids(tx)?;
    let mut insert_tag_stmt = tx
        .prepare("INSERT INTO tags (id, name, color_token) VALUES (?1, ?2, 'neutral')")
        .map_err(|err| map_sqlite_error("failed to prepare tag insert", &err))?;

    let mut result = Vec::with_capacity(normalized.len());
    for (lower_key, display_name) in normalized {
        let (tag_id, canonical_name) =
            if let Some((existing_id, existing_name)) = existing_by_lower.get(&lower_key) {
                (existing_id.clone(), existing_name.clone())
            } else {
                let new_id = Uuid::now_v7().to_string();
                insert_tag_stmt
                    .execute(params![new_id, display_name])
                    .map_err(|err| map_sqlite_error("failed to insert tag", &err))?;
                existing_by_lower.insert(lower_key, (new_id.clone(), display_name.clone()));
                (new_id, display_name)
            };
        result.push((tag_id, canonical_name));
    }

    Ok(result)
}

pub(crate) fn load_tag_names_by_id(
    conn: &Connection,
) -> Result<HashMap<String, String>, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT id, name FROM tags")
        .map_err(|err| map_sqlite_error("failed to prepare tag lookup query", &err))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute tag lookup query", &err))?;

    let mut map = HashMap::new();
    for row_res in rows {
        let (id, name) =
            row_res.map_err(|err| map_sqlite_error("failed to read tag lookup row", &err))?;
        map.insert(id, name);
    }
    Ok(map)
}

pub(crate) fn load_tags_for_entry(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<TagItem>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT t.id, t.name, t.color_token
             FROM entry_tags et
             JOIN tags t ON t.id = et.tag_id
             WHERE et.entry_id = ?1
             ORDER BY t.name ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare entry tag query", &err))?;

    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok(TagItem {
                id: row.get(0)?,
                name: row.get(1)?,
                color_token: row.get(2)?,
            })
        })
        .map_err(|err| map_sqlite_error("failed to execute entry tag query", &err))?;

    let mut tags = Vec::new();
    for row_res in rows {
        tags.push(row_res.map_err(|err| map_sqlite_error("failed to read entry tag row", &err))?);
    }

    Ok(tags)
}

pub(crate) fn load_tags_for_entries(
    conn: &Connection,
    entry_ids: &[String],
) -> Result<HashMap<String, Vec<TagItem>>, FinncaError> {
    const SQL_TAG_CHUNK_SIZE: usize = 500;
    if entry_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut by_entry: HashMap<String, Vec<TagItem>> = HashMap::new();

    for chunk in entry_ids.chunks(SQL_TAG_CHUNK_SIZE) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT et.entry_id, t.id, t.name, t.color_token
             FROM entry_tags et
             JOIN tags t ON t.id = et.tag_id
             WHERE et.entry_id IN ({placeholders})
             ORDER BY t.name ASC"
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|err| map_sqlite_error("failed to prepare batch entry tags query", &err))?;

        let rows = stmt
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    TagItem {
                        id: row.get(1)?,
                        name: row.get(2)?,
                        color_token: row.get(3)?,
                    },
                ))
            })
            .map_err(|err| map_sqlite_error("failed to execute batch entry tags query", &err))?;

        for row_res in rows {
            let (entry_id, tag) = row_res
                .map_err(|err| map_sqlite_error("failed to read batch entry tag row", &err))?;
            by_entry.entry(entry_id).or_default().push(tag);
        }
    }

    Ok(by_entry)
}

fn deduplicate_tags(raw_tags: &[String]) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for raw in raw_tags {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower_key = trimmed.to_lowercase();
        if seen.insert(lower_key.clone()) {
            result.push((lower_key, trimmed.to_string()));
        }
    }
    result
}

fn load_existing_tag_ids(
    tx: &Transaction<'_>,
) -> Result<HashMap<String, (String, String)>, FinncaError> {
    let mut stmt = tx
        .prepare("SELECT id, name FROM tags ORDER BY name ASC")
        .map_err(|err| map_sqlite_error("failed to prepare existing tags lookup", &err))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute existing tags lookup", &err))?;

    let mut by_lower = HashMap::new();
    for row_res in rows {
        let (id, name) =
            row_res.map_err(|err| map_sqlite_error("failed to read existing tag row", &err))?;
        by_lower.entry(name.to_lowercase()).or_insert((id, name));
    }
    Ok(by_lower)
}

/// Renames or recolors an existing tag while preserving case-insensitive uniqueness.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if the tag does not exist, `name` is empty or collides
/// with another tag, or updating `SQLite` fails.
pub fn update_tag(
    conn: &mut Connection,
    tag_id: &str,
    name: &str,
    color_token: Option<&str>,
) -> Result<TagItem, FinncaError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Tag name cannot be empty".to_string(),
        });
    }

    let collision: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tags WHERE LOWER(TRIM(name)) = LOWER(?1) AND id != ?2)",
            params![trimmed, tag_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to check tag uniqueness", &err))?;
    if collision {
        return Err(FinncaError::StorageError {
            message: format!("Tag '{trimmed}' already exists"),
        });
    }

    let next_color = color_token.map(str::trim).filter(|s| !s.is_empty());
    let affected = if let Some(color) = next_color {
        conn.execute(
            "UPDATE tags SET name = ?1, color_token = ?2 WHERE id = ?3",
            params![trimmed, color, tag_id],
        )
    } else {
        conn.execute(
            "UPDATE tags SET name = ?1 WHERE id = ?2",
            params![trimmed, tag_id],
        )
    }
    .map_err(|err| map_sqlite_error("failed to update tag", &err))?;

    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Tag not found: {tag_id}"),
        });
    }

    conn.query_row(
        "SELECT id, name, color_token FROM tags WHERE id = ?1",
        params![tag_id],
        |row| {
            Ok(TagItem {
                id: row.get(0)?,
                name: row.get(1)?,
                color_token: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to reload updated tag", &err))?
    .ok_or_else(|| FinncaError::StorageError {
        message: format!("Tag not found after update: {tag_id}"),
    })
}

/// Merges `source_tag_id` into `target_tag_id`, updating entry bindings and automation rules.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if IDs match, either tag is missing, or DB updates fail.
pub fn merge_tags(
    conn: &mut Connection,
    source_tag_id: &str,
    target_tag_id: &str,
) -> Result<(), FinncaError> {
    if source_tag_id == target_tag_id {
        return Err(FinncaError::StorageError {
            message: "Source and target tags must be different".to_string(),
        });
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start merge_tags transaction", &err))?;

    for id in [source_tag_id, target_tag_id] {
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
                params![id],
                |r| r.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to verify tag for merge", &err))?;
        if !exists {
            return Err(FinncaError::StorageError {
                message: format!("Tag not found: {id}"),
            });
        }
    }

    tx.execute(
        "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id)
         SELECT entry_id, ?1 FROM entry_tags WHERE tag_id = ?2",
        params![target_tag_id, source_tag_id],
    )
    .map_err(|err| map_sqlite_error("failed to move entry_tags on tag merge", &err))?;

    tx.execute(
        "DELETE FROM entry_tags WHERE tag_id = ?1",
        params![source_tag_id],
    )
    .map_err(|err| map_sqlite_error("failed to remove source entry_tags on merge", &err))?;

    rewrite_rule_tag_refs(&tx, source_tag_id, Some(target_tag_id))?;

    tx.execute("DELETE FROM tags WHERE id = ?1", params![source_tag_id])
        .map_err(|err| map_sqlite_error("failed to delete merged source tag", &err))?;

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit merge_tags transaction", &err))?;
    Ok(())
}

/// Deletes a tag and cleans all journal-entry and automation-rule associations.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `tag_id` is missing or database updates fail.
pub fn delete_tag(conn: &mut Connection, tag_id: &str) -> Result<(), FinncaError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start delete_tag transaction", &err))?;

    rewrite_rule_tag_refs(&tx, tag_id, None)?;
    let affected = tx
        .execute("DELETE FROM tags WHERE id = ?1", params![tag_id])
        .map_err(|err| map_sqlite_error("failed to delete tag", &err))?;
    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Tag not found: {tag_id}"),
        });
    }

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit delete_tag transaction", &err))?;
    Ok(())
}

pub(crate) fn rewrite_rule_tag_refs(
    tx: &Transaction<'_>,
    old_id: &str,
    replacement_id: Option<&str>,
) -> Result<(), FinncaError> {
    let rules = {
        let mut stmt = tx
            .prepare("SELECT id, tag_ids_json FROM automation_rules")
            .map_err(|err| map_sqlite_error("failed to inspect automation rule tag IDs", &err))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|err| map_sqlite_error("failed to read automation rule tag IDs", &err))?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|err| map_sqlite_error("failed to decode rule tags", &err))?);
        }
        list
    };

    for (rule_id, raw_json) in rules {
        let Ok(mut ids) = serde_json::from_str::<Vec<String>>(&raw_json) else {
            continue;
        };
        if !ids.iter().any(|id| id == old_id) {
            continue;
        }
        let mut next = Vec::with_capacity(ids.len());
        let mut seen = HashSet::new();
        for id in ids.drain(..) {
            let mapped = if id == old_id {
                replacement_id.map(str::to_string)
            } else {
                Some(id)
            };
            if let Some(val) = mapped
                && seen.insert(val.clone())
            {
                next.push(val);
            }
        }
        let encoded = serde_json::to_string(&next).map_err(|err| FinncaError::StorageError {
            message: format!("failed to re-encode automation rule tag IDs: {err}"),
        })?;
        tx.execute(
            "UPDATE automation_rules SET tag_ids_json = ?1 WHERE id = ?2",
            params![encoded, rule_id],
        )
        .map_err(|err| map_sqlite_error("failed to update automation rule tags", &err))?;
    }
    Ok(())
}

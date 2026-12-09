//! Persistent local vault registry (`registry.json`) with atomic file replacement.
//!
//! Stores strictly non-sensitive local vault shortcuts (`id`, `name`, `file_path`,
//! `created_at`, `last_opened_at`, `is_active`). Never persists passwords, keys, or salts.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};

const REGISTRY_FILE_NAME: &str = "registry.json";
const REGISTRY_TEMP_NAME: &str = "registry.json.tmp";

/// Public summary of a registered vault returned to UI and IPC callers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultSummary {
    /// Unique vault identifier (`UUID v7`).
    pub id: String,
    /// Human-readable vault display name.
    pub name: String,
    /// Filesystem path to the self-contained `.finnca` vault file.
    pub file_path: String,
    /// ISO-8601 UTC timestamp when the vault was created or registered.
    pub created_at: String,
    /// ISO-8601 UTC timestamp of the most recent unlock, if any.
    pub last_opened_at: Option<String>,
    /// Whether this vault is currently marked active in `registry.json`.
    pub is_active: bool,
    /// Dynamic check indicating whether `file_path` currently exists on disk.
    pub file_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryEntry {
    id: String,
    name: String,
    file_path: String,
    created_at: String,
    last_opened_at: Option<String>,
    is_active: bool,
}

impl RegistryEntry {
    fn to_summary(&self) -> VaultSummary {
        VaultSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            file_path: self.file_path.clone(),
            created_at: self.created_at.clone(),
            last_opened_at: self.last_opened_at.clone(),
            is_active: self.is_active,
            file_exists: Path::new(&self.file_path).is_file(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryFile {
    vaults: Vec<RegistryEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RegistryFileRef<'a> {
    vaults: &'a [RegistryEntry],
}

/// Manages `<app_data_dir>/registry.json` using atomic write-sync-rename persistence.
#[derive(Debug, Clone)]
pub struct VaultRegistry {
    path: PathBuf,
    entries: Vec<RegistryEntry>,
}

impl VaultRegistry {
    /// Loads `<app_data_dir>/registry.json`, returning an empty registry if the file does not exist yet.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if reading or parsing an existing `registry.json` fails.
    pub fn load(app_data_dir: &Path) -> Result<Self, FinncaError> {
        let path = app_data_dir.join(REGISTRY_FILE_NAME);
        let bytes = match fs::read(&path) {
            Ok(data) => data,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    path,
                    entries: Vec::new(),
                });
            }
            Err(err) => {
                return Err(FinncaError::StorageError {
                    message: format!("failed to read vault registry {}: {err}", path.display()),
                });
            }
        };

        let parsed: RegistryFile =
            serde_json::from_slice(&bytes).map_err(|err| FinncaError::StorageError {
                message: format!("failed to parse vault registry {}: {err}", path.display()),
            })?;

        Ok(Self {
            path,
            entries: parsed.vaults,
        })
    }

    /// Returns the full path to `registry.json`.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Persists the current in-memory registry entries atomically via `registry.json.tmp`, `sync_all`, and `rename`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if serialization, writing, syncing, or renaming fails.
    pub fn save(&self) -> Result<(), FinncaError> {
        save_entries(&self.path, &self.entries)
    }

    /// Returns live [`VaultSummary`] records with dynamic `file_exists` status checks.
    #[must_use]
    pub fn list_summaries(&self) -> Vec<VaultSummary> {
        self.entries.iter().map(RegistryEntry::to_summary).collect()
    }

    /// Looks up a [`VaultSummary`] by vault ID.
    #[must_use]
    pub fn get_summary(&self, vault_id: &str) -> Option<VaultSummary> {
        self.entries
            .iter()
            .find(|entry| entry.id == vault_id)
            .map(RegistryEntry::to_summary)
    }

    /// Returns the vault ID marked active in the registry, if any.
    #[must_use]
    pub fn active_vault_id(&self) -> Option<&str> {
        self.entries
            .iter()
            .find(|entry| entry.is_active)
            .map(|entry| entry.id.as_str())
    }

    /// Checks whether a vault with `name` (trimmed, case-insensitive) already exists in the registry.
    #[must_use]
    pub fn has_name(&self, name: &str) -> bool {
        let candidate = name.trim();
        self.entries
            .iter()
            .any(|entry| entry.name.trim().eq_ignore_ascii_case(candidate))
    }

    /// Checks whether `file_path` is already registered in `registry.json`.
    #[must_use]
    pub fn has_file_path(&self, file_path: &Path) -> bool {
        let candidate = normalize_path_for_compare(file_path);
        self.entries
            .iter()
            .any(|entry| normalize_path_for_compare(Path::new(&entry.file_path)) == candidate)
    }

    /// Registers a new vault entry, marks it active while deactivating others, and saves atomically.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultAlreadyExists`] if the ID or name collides, or
    /// [`FinncaError::StorageError`] if saving `registry.json` fails.
    pub fn add_and_activate(
        &mut self,
        id: String,
        name: String,
        file_path: String,
        created_at: String,
        last_opened_at: Option<String>,
    ) -> Result<VaultSummary, FinncaError> {
        if self.has_name(&name) {
            return Err(FinncaError::VaultAlreadyExists { name });
        }

        let mut next = self.entries.clone();
        for entry in &mut next {
            entry.is_active = false;
        }

        let new_entry = RegistryEntry {
            id,
            name,
            file_path,
            created_at,
            last_opened_at,
            is_active: true,
        };
        let summary = new_entry.to_summary();
        next.push(new_entry);

        save_entries(&self.path, &next)?;
        self.entries = next;
        Ok(summary)
    }

    /// Marks `vault_id` as the sole active vault in `registry.json`, optionally updating `last_opened_at`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is absent, or
    /// [`FinncaError::StorageError`] if saving `registry.json` fails.
    pub fn set_active(
        &mut self,
        vault_id: &str,
        last_opened_at: Option<&str>,
    ) -> Result<VaultSummary, FinncaError> {
        let mut next = self.entries.clone();
        let mut target_idx = None;
        for (idx, entry) in next.iter_mut().enumerate() {
            if entry.id == vault_id {
                entry.is_active = true;
                if let Some(ts) = last_opened_at {
                    entry.last_opened_at = Some(ts.to_string());
                }
                target_idx = Some(idx);
            } else {
                entry.is_active = false;
            }
        }

        let Some(idx) = target_idx else {
            return Err(FinncaError::VaultNotFound {
                id: vault_id.to_string(),
            });
        };

        save_entries(&self.path, &next)?;
        let summary = next[idx].to_summary();
        self.entries = next;
        Ok(summary)
    }

    /// Removes `vault_id` from the registry, promoting the next remaining entry to active if needed.
    ///
    /// Returns the new active vault ID if any entries remain.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is absent, or
    /// [`FinncaError::StorageError`] if saving `registry.json` fails.
    pub fn remove(&mut self, vault_id: &str) -> Result<Option<String>, FinncaError> {
        let mut next = self.entries.clone();
        let Some(idx) = next.iter().position(|entry| entry.id == vault_id) else {
            return Err(FinncaError::VaultNotFound {
                id: vault_id.to_string(),
            });
        };

        let removed = next.remove(idx);
        if removed.is_active && !next.is_empty() && !next.iter().any(|entry| entry.is_active) {
            next[0].is_active = true;
        }

        save_entries(&self.path, &next)?;
        let next_active = next
            .iter()
            .find(|entry| entry.is_active)
            .map(|entry| entry.id.clone());
        self.entries = next;
        Ok(next_active)
    }
}

fn normalize_path_for_compare(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn save_entries(path: &Path, entries: &[RegistryEntry]) -> Result<(), FinncaError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to create registry directory {}: {err}",
                parent.display()
            ),
        })?;
    }

    let payload =
        serde_json::to_vec_pretty(&RegistryFileRef { vaults: entries }).map_err(|err| {
            FinncaError::StorageError {
                message: format!("failed to serialize vault registry: {err}"),
            }
        })?;

    let tmp_path = path.with_file_name(REGISTRY_TEMP_NAME);
    let write_result = (|| -> Result<(), FinncaError> {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp_path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to open temporary registry {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.write_all(&payload)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to write temporary registry {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.sync_all().map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to sync temporary registry {}: {err}",
                tmp_path.display()
            ),
        })?;

        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(FinncaError::StorageError {
            message: format!("failed to replace vault registry {}: {err}", path.display()),
        });
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::VaultRegistry;

    #[test]
    fn missing_registry_loads_empty_and_saves_atomically() -> Result<(), Box<dyn std::error::Error>>
    {
        let dir = tempdir()?;
        let mut registry = VaultRegistry::load(dir.path())?;
        assert_eq!(registry.list_summaries(), []);
        assert_eq!(registry.active_vault_id(), None);

        let vault_file = dir.path().join("alpha.finnca");
        fs::write(&vault_file, b"placeholder")?;

        let summary = registry.add_and_activate(
            "id-1".to_string(),
            "Alpha".to_string(),
            vault_file.to_string_lossy().into_owned(),
            "2026-01-01T00:00:00Z".to_string(),
            Some("2026-01-01T00:00:00Z".to_string()),
        )?;
        assert!(summary.is_active);
        assert!(summary.file_exists);
        assert!(!dir.path().join("registry.json.tmp").exists());

        let reloaded = VaultRegistry::load(dir.path())?;
        assert_eq!(reloaded.list_summaries(), vec![summary]);
        assert_eq!(reloaded.active_vault_id(), Some("id-1"));
        Ok(())
    }
}

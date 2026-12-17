//! OS-native directory layout resolution (strict XDG on Linux) and non-destructive legacy migration.

use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use finnca_core::FinncaError;

const REGISTRY_FILE_NAME: &str = "registry.json";
const MIGRATION_TEMP_NAME: &str = "registry.json.migrate.tmp";
const VAULTS_SUBDIR: &str = "vaults";
const WINDOW_STATE_FILE_NAME: &str = "window-state.json";

#[cfg(any(target_os = "linux", test))]
const LINUX_APP_DIR_NAME: &str = "finnca";

#[cfg(any(target_os = "windows", not(target_os = "linux"), test))]
const DESKTOP_APP_DIR_NAME: &str = "Finnca";

/// Separated OS-native directory paths for Finnca configuration, vault data, UI state, and cache.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultPaths {
    /// Directory storing `registry.json` and non-secret configuration.
    pub config_dir: PathBuf,
    /// Directory storing user-owned encrypted `.finnca` vault files under `vaults/`.
    pub data_dir: PathBuf,
    /// Directory storing ephemeral UI state such as `window-state.json`.
    pub state_dir: PathBuf,
    /// Directory storing disposable caches.
    pub cache_dir: PathBuf,
}

impl VaultPaths {
    /// Maps all four XDG/OS directories to a single root directory (used by tests and compatibility helpers).
    #[must_use]
    pub fn from_single_dir(dir: PathBuf) -> Self {
        Self {
            config_dir: dir.clone(),
            data_dir: dir.clone(),
            state_dir: dir.clone(),
            cache_dir: dir,
        }
    }

    /// Returns the path to the local vault registry file (`<config_dir>/registry.json`).
    #[must_use]
    pub fn registry_file(&self) -> PathBuf {
        self.config_dir.join(REGISTRY_FILE_NAME)
    }

    /// Returns the default directory for newly created `.finnca` vaults (`<data_dir>/vaults`).
    #[must_use]
    pub fn vaults_dir(&self) -> PathBuf {
        self.data_dir.join(VAULTS_SUBDIR)
    }

    /// Returns the path to the persisted desktop window geometry file (`<state_dir>/window-state.json`).
    #[must_use]
    pub fn window_state_file(&self) -> PathBuf {
        self.state_dir.join(WINDOW_STATE_FILE_NAME)
    }

    /// Resolves OS-native directories following the XDG Base Directory Specification on Linux,
    /// Known Folders (`APPDATA`/`LOCALAPPDATA`) on Windows, and `~/Library` on macOS.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if required OS environment variables (such as `HOME`
    /// or `APPDATA`) are unset or invalid.
    pub fn resolve_os() -> Result<Self, FinncaError> {
        #[cfg(target_os = "linux")]
        {
            resolve_linux_with_env(
                std::env::var_os("HOME").as_deref(),
                std::env::var_os("XDG_CONFIG_HOME").as_deref(),
                std::env::var_os("XDG_DATA_HOME").as_deref(),
                std::env::var_os("XDG_STATE_HOME").as_deref(),
                std::env::var_os("XDG_CACHE_HOME").as_deref(),
            )
        }

        #[cfg(target_os = "windows")]
        {
            resolve_windows_with_env(
                std::env::var_os("APPDATA").as_deref(),
                std::env::var_os("LOCALAPPDATA").as_deref(),
            )
        }

        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        {
            resolve_macos_with_env(std::env::var_os("HOME").as_deref())
        }
    }

    /// Atomically copies a legacy `registry.json` from `legacy_dir` into [`Self::registry_file`]
    /// when the new registry does not exist yet.
    ///
    /// Existing `.finnca` files in `legacy_dir/vaults/` are intentionally left untouched in place
    /// because `registry.json` already stores their absolute `file_path`.
    ///
    /// Returns `Ok(true)` if a legacy registry was copied, or `Ok(false)` if no migration was needed.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if reading the legacy registry, creating `config_dir`,
    /// or atomically writing the new `registry.json` fails.
    pub fn migrate_legacy_registry_if_needed(
        &self,
        legacy_dir: &Path,
    ) -> Result<bool, FinncaError> {
        let target_path = self.registry_file();
        if target_path.exists() {
            return Ok(false);
        }

        let legacy_path = legacy_dir.join(REGISTRY_FILE_NAME);
        if !legacy_path.is_file() {
            return Ok(false);
        }

        if paths_refer_to_same_location(&legacy_path, &target_path) {
            return Ok(false);
        }

        let payload = fs::read(&legacy_path).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to read legacy vault registry {}: {err}",
                legacy_path.display()
            ),
        })?;

        fs::create_dir_all(&self.config_dir).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to create config directory {}: {err}",
                self.config_dir.display()
            ),
        })?;

        atomic_write_file(&target_path, MIGRATION_TEMP_NAME, &payload)?;
        Ok(true)
    }
}

/// Resolves Linux XDG Base Directory paths using explicit environment inputs.
///
/// Per the XDG Base Directory Specification, any `XDG_*_HOME` variable that is unset, empty,
/// or not an absolute path is ignored in favor of its `$HOME` default.
#[cfg(any(target_os = "linux", test))]
fn resolve_linux_with_env(
    home: Option<&OsStr>,
    xdg_config_home: Option<&OsStr>,
    xdg_data_home: Option<&OsStr>,
    xdg_state_home: Option<&OsStr>,
    xdg_cache_home: Option<&OsStr>,
) -> Result<VaultPaths, FinncaError> {
    let config_dir = resolve_xdg_dir(xdg_config_home, home, ".config")?;
    let data_dir = resolve_xdg_dir(xdg_data_home, home, ".local/share")?;
    let state_dir = resolve_xdg_dir(xdg_state_home, home, ".local/state")?;
    let cache_dir = resolve_xdg_dir(xdg_cache_home, home, ".cache")?;

    Ok(VaultPaths {
        config_dir,
        data_dir,
        state_dir,
        cache_dir,
    })
}

#[cfg(any(target_os = "linux", test))]
fn resolve_xdg_dir(
    xdg_var: Option<&OsStr>,
    home: Option<&OsStr>,
    home_relative_fallback: &str,
) -> Result<PathBuf, FinncaError> {
    if let Some(base) = non_empty_absolute_path(xdg_var) {
        return Ok(base.join(LINUX_APP_DIR_NAME));
    }

    let home_path = non_empty_absolute_path(home).ok_or_else(|| FinncaError::StorageError {
        message: "HOME environment variable is unset or not an absolute path".to_string(),
    })?;

    Ok(home_path
        .join(home_relative_fallback)
        .join(LINUX_APP_DIR_NAME))
}

#[cfg(any(target_os = "windows", test))]
fn resolve_windows_with_env(
    appdata: Option<&OsStr>,
    local_appdata: Option<&OsStr>,
) -> Result<VaultPaths, FinncaError> {
    let roaming = non_empty_path(appdata).ok_or_else(|| FinncaError::StorageError {
        message: "APPDATA environment variable is unset or empty".to_string(),
    })?;
    let local = non_empty_path(local_appdata).ok_or_else(|| FinncaError::StorageError {
        message: "LOCALAPPDATA environment variable is unset or empty".to_string(),
    })?;

    let local_root = local.join(DESKTOP_APP_DIR_NAME);
    Ok(VaultPaths {
        config_dir: roaming.join(DESKTOP_APP_DIR_NAME),
        data_dir: local_root.clone(),
        state_dir: local_root.join("state"),
        cache_dir: local_root.join("cache"),
    })
}

#[cfg(any(not(any(target_os = "linux", target_os = "windows")), test))]
fn resolve_macos_with_env(home: Option<&OsStr>) -> Result<VaultPaths, FinncaError> {
    let home_path = non_empty_absolute_path(home).ok_or_else(|| FinncaError::StorageError {
        message: "HOME environment variable is unset or not an absolute path".to_string(),
    })?;

    let app_support = home_path
        .join("Library")
        .join("Application Support")
        .join(DESKTOP_APP_DIR_NAME);
    let caches = home_path
        .join("Library")
        .join("Caches")
        .join(DESKTOP_APP_DIR_NAME);

    Ok(VaultPaths {
        config_dir: app_support.clone(),
        data_dir: app_support.clone(),
        state_dir: app_support,
        cache_dir: caches,
    })
}

#[cfg(any(target_os = "linux", not(target_os = "windows"), test))]
fn non_empty_absolute_path(value: Option<&OsStr>) -> Option<PathBuf> {
    let raw = value?;
    if raw.is_empty() {
        return None;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        Some(path.to_path_buf())
    } else {
        None
    }
}

#[cfg(any(target_os = "windows", test))]
fn non_empty_path(value: Option<&OsStr>) -> Option<PathBuf> {
    let raw = value?;
    if raw.is_empty() {
        None
    } else {
        Some(PathBuf::from(raw))
    }
}

fn paths_refer_to_same_location(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn atomic_write_file(
    target_path: &Path,
    temp_name: &str,
    payload: &[u8],
) -> Result<(), FinncaError> {
    let tmp_path = target_path.with_file_name(temp_name);
    let write_result = (|| -> Result<(), FinncaError> {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp_path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to open temporary file {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.write_all(payload)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to write temporary file {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.sync_all().map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to sync temporary file {}: {err}",
                tmp_path.display()
            ),
        })?;

        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(FinncaError::StorageError {
            message: format!(
                "failed to atomically replace {}: {err}",
                target_path.display()
            ),
        });
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::fs;
    use std::path::PathBuf;

    use tempfile::tempdir;

    use super::{
        VaultPaths, resolve_linux_with_env, resolve_macos_with_env, resolve_windows_with_env,
    };

    #[test]
    fn linux_xdg_defaults_fallback_to_home() -> Result<(), Box<dyn std::error::Error>> {
        let paths =
            resolve_linux_with_env(Some(OsStr::new("/home/alice")), None, None, None, None)?;

        assert_eq!(
            paths.config_dir,
            PathBuf::from("/home/alice/.config/finnca")
        );
        assert_eq!(
            paths.data_dir,
            PathBuf::from("/home/alice/.local/share/finnca")
        );
        assert_eq!(
            paths.state_dir,
            PathBuf::from("/home/alice/.local/state/finnca")
        );
        assert_eq!(paths.cache_dir, PathBuf::from("/home/alice/.cache/finnca"));
        assert_eq!(
            paths.registry_file(),
            PathBuf::from("/home/alice/.config/finnca/registry.json")
        );
        assert_eq!(
            paths.vaults_dir(),
            PathBuf::from("/home/alice/.local/share/finnca/vaults")
        );
        assert_eq!(
            paths.window_state_file(),
            PathBuf::from("/home/alice/.local/state/finnca/window-state.json")
        );
        Ok(())
    }

    #[test]
    fn linux_xdg_honors_absolute_overrides() -> Result<(), Box<dyn std::error::Error>> {
        let paths = resolve_linux_with_env(
            Some(OsStr::new("/home/alice")),
            Some(OsStr::new("/etc/xdg-custom")),
            Some(OsStr::new("/srv/finnca-data")),
            Some(OsStr::new("/var/state-custom")),
            Some(OsStr::new("/tmp/cache-custom")),
        )?;

        assert_eq!(paths.config_dir, PathBuf::from("/etc/xdg-custom/finnca"));
        assert_eq!(paths.data_dir, PathBuf::from("/srv/finnca-data/finnca"));
        assert_eq!(paths.state_dir, PathBuf::from("/var/state-custom/finnca"));
        assert_eq!(paths.cache_dir, PathBuf::from("/tmp/cache-custom/finnca"));
        Ok(())
    }

    #[test]
    fn linux_xdg_ignores_empty_and_relative_env_vars() -> Result<(), Box<dyn std::error::Error>> {
        let paths = resolve_linux_with_env(
            Some(OsStr::new("/home/alice")),
            Some(OsStr::new("")),
            Some(OsStr::new("relative/data")),
            Some(OsStr::new("./state")),
            Some(OsStr::new("cache")),
        )?;

        assert_eq!(
            paths.config_dir,
            PathBuf::from("/home/alice/.config/finnca")
        );
        assert_eq!(
            paths.data_dir,
            PathBuf::from("/home/alice/.local/share/finnca")
        );
        assert_eq!(
            paths.state_dir,
            PathBuf::from("/home/alice/.local/state/finnca")
        );
        assert_eq!(paths.cache_dir, PathBuf::from("/home/alice/.cache/finnca"));
        Ok(())
    }

    #[test]
    fn linux_xdg_errors_when_home_missing_and_fallback_needed() {
        let err = resolve_linux_with_env(None, None, None, None, None);
        assert!(err.is_err());

        let relative_home =
            resolve_linux_with_env(Some(OsStr::new("home/alice")), None, None, None, None);
        assert!(relative_home.is_err());
    }

    #[test]
    fn windows_and_macos_layouts_resolve_expected_paths() -> Result<(), Box<dyn std::error::Error>>
    {
        let win = resolve_windows_with_env(
            Some(OsStr::new(r"C:\Users\Alice\AppData\Roaming")),
            Some(OsStr::new(r"C:\Users\Alice\AppData\Local")),
        )?;
        assert_eq!(
            win.config_dir,
            PathBuf::from(r"C:\Users\Alice\AppData\Roaming").join("Finnca")
        );
        assert_eq!(
            win.data_dir,
            PathBuf::from(r"C:\Users\Alice\AppData\Local").join("Finnca")
        );
        assert_eq!(win.state_dir, win.data_dir.join("state"));
        assert_eq!(win.cache_dir, win.data_dir.join("cache"));

        let mac = resolve_macos_with_env(Some(OsStr::new("/Users/alice")))?;
        assert_eq!(
            mac.config_dir,
            PathBuf::from("/Users/alice/Library/Application Support/Finnca")
        );
        assert_eq!(
            mac.cache_dir,
            PathBuf::from("/Users/alice/Library/Caches/Finnca")
        );
        Ok(())
    }

    #[test]
    fn legacy_registry_migration_copies_registry_without_touching_legacy_vaults()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempdir()?;
        let legacy_dir = root.path().join("legacy-com.finnca.desktop");
        let legacy_vaults = legacy_dir.join("vaults");
        fs::create_dir_all(&legacy_vaults)?;

        let legacy_vault_file = legacy_vaults.join("personal-12345678.finnca");
        fs::write(&legacy_vault_file, b"encrypted-vault-bytes")?;

        let legacy_registry = legacy_dir.join("registry.json");
        let registry_payload = format!(
            "{{\"vaults\":[{{\"id\":\"v1\",\"name\":\"Personal\",\"filePath\":\"{}\",\"createdAt\":\"2026-01-01T00:00:00Z\",\"lastOpenedAt\":null,\"isActive\":true}}]}}",
            legacy_vault_file.to_string_lossy().replace('\\', "\\\\")
        );
        fs::write(&legacy_registry, &registry_payload)?;

        let paths = VaultPaths {
            config_dir: root.path().join("xdg-config/finnca"),
            data_dir: root.path().join("xdg-data/finnca"),
            state_dir: root.path().join("xdg-state/finnca"),
            cache_dir: root.path().join("xdg-cache/finnca"),
        };

        let migrated_first = paths.migrate_legacy_registry_if_needed(&legacy_dir)?;
        assert!(migrated_first);
        assert_eq!(fs::read_to_string(paths.registry_file())?, registry_payload);
        assert!(
            legacy_registry.is_file(),
            "legacy registry must remain untouched"
        );
        assert!(
            legacy_vault_file.is_file(),
            "legacy .finnca vault file must never be moved or deleted"
        );
        assert_eq!(fs::read(&legacy_vault_file)?, b"encrypted-vault-bytes");
        assert!(!paths.config_dir.join("registry.json.migrate.tmp").exists());

        // Second call must be a no-op and must not overwrite newer target contents.
        fs::write(paths.registry_file(), r#"{"vaults":[]}"#)?;
        let migrated_second = paths.migrate_legacy_registry_if_needed(&legacy_dir)?;
        assert!(!migrated_second);
        assert_eq!(
            fs::read_to_string(paths.registry_file())?,
            r#"{"vaults":[]}"#
        );
        Ok(())
    }

    #[test]
    fn legacy_registry_migration_is_noop_when_legacy_missing_or_same_dir()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempdir()?;
        let missing_legacy = root.path().join("does-not-exist");
        let paths = VaultPaths::from_single_dir(root.path().join("single"));

        assert!(!paths.migrate_legacy_registry_if_needed(&missing_legacy)?);
        assert!(!paths.registry_file().exists());

        fs::create_dir_all(&paths.config_dir)?;
        fs::write(paths.registry_file(), r#"{"vaults":[]}"#)?;
        assert!(!paths.migrate_legacy_registry_if_needed(&paths.config_dir)?);
        Ok(())
    }
}

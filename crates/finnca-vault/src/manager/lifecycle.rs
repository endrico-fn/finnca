//! Vault registry, creation, unlock, switch, rekey, and session access.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Creates a [`VaultManager`] bound to a single `app_data_dir` using OWASP-recommended `Argon2id` parameters.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `app_data_dir` cannot be prepared or `registry.json`
    /// exists and is unreadable or malformed.
    pub fn new(app_data_dir: PathBuf) -> Result<Self, FinncaError> {
        Self::with_kdf_params(app_data_dir, KdfParams::owasp_default())
    }

    /// Creates a [`VaultManager`] bound to a single `app_data_dir` with explicit `kdf_params`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `kdf_params` are invalid, `app_data_dir` cannot be
    /// created, or `registry.json` fails to load.
    pub fn with_kdf_params(
        app_data_dir: PathBuf,
        kdf_params: KdfParams,
    ) -> Result<Self, FinncaError> {
        Self::with_paths(VaultPaths::from_single_dir(app_data_dir), kdf_params)
    }

    /// Creates a [`VaultManager`] using OS-native [`VaultPaths`] and OWASP-recommended `Argon2id` parameters.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if required directories cannot be created or
    /// `registry.json` exists and is unreadable or malformed.
    pub fn new_with_paths(paths: VaultPaths) -> Result<Self, FinncaError> {
        Self::with_paths(paths, KdfParams::owasp_default())
    }

    /// Creates a [`VaultManager`] using OS-native [`VaultPaths`] and explicit `kdf_params`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `kdf_params` are invalid, directories cannot be
    /// created, or `registry.json` fails to load.
    pub fn with_paths(paths: VaultPaths, kdf_params: KdfParams) -> Result<Self, FinncaError> {
        let _ = kdf_params.to_argon2_params()?;
        ensure_private_dir_all(&paths.config_dir)?;
        ensure_private_dir_all(&paths.data_dir)?;
        let registry = VaultRegistry::load(&paths.config_dir)?;
        Ok(Self {
            paths,
            kdf_params,
            registry,
            active_vault: None,
            failed_unlocks: HashMap::new(),
        })
    }

    /// Returns the resolved [`VaultPaths`] configured for this manager.
    #[must_use]
    pub const fn paths(&self) -> &VaultPaths {
        &self.paths
    }

    /// Lists all registered vaults with dynamic `file_exists` status checks.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the registry cannot be read.
    pub fn list_vaults(&self) -> Result<Vec<VaultSummary>, FinncaError> {
        Ok(self.registry.list_summaries())
    }

    /// Creates, migrates, seeds, registers, and unlocks a brand-new encrypted `.finnca` vault.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - [`FinncaError::VaultAlreadyExists`] if a vault with the same name is already registered,
    /// - [`FinncaError::InvalidPassword`] if passwords fail length (`>= 8`) or confirmation checks,
    /// - [`FinncaError::CurrencyNotFound`] if `base_currency` is not in the ISO-4217 catalog,
    /// - [`FinncaError::StorageError`] on file-system, migration, or `SQLCipher` errors.
    pub fn create_vault(
        &mut self,
        input: CreateVaultInput,
    ) -> Result<VaultSessionInfo, FinncaError> {
        let CreateVaultInput {
            name,
            password,
            confirm_password,
            base_currency,
            template,
            custom_dir,
        } = input;
        let password = Zeroizing::new(password);
        let confirm_password = Zeroizing::new(confirm_password);

        let vault_name = validate_vault_name(&name)?;
        if self.registry.has_name(&vault_name) {
            return Err(FinncaError::VaultAlreadyExists { name: vault_name });
        }

        validate_new_password(&password, &confirm_password)?;

        let normalized_currency = find_iso4217(&base_currency)
            .map(|def| def.code)
            .ok_or_else(|| FinncaError::CurrencyNotFound {
                code: base_currency.trim().to_ascii_uppercase(),
            })?;

        let target_dir = resolve_target_dir(&self.paths, custom_dir.as_deref())?;
        if custom_dir.is_some() {
            ensure_dir_all_preserving_existing(&target_dir)?;
        } else {
            ensure_private_dir_all(&target_dir)?;
        }

        let vault_uuid = Uuid::now_v7();
        let vault_id = vault_uuid.to_string();
        let file_name = build_vault_filename(&vault_name, vault_uuid);
        let file_path = target_dir.join(file_name);

        let mut cleanup = VaultFileCleanupGuard::disarmed(&file_path);
        let mut vault_conn = VaultConnection::create_new(&file_path, &password, self.kdf_params)?;
        cleanup.arm();
        apply_migrations(vault_conn.conn_mut())?;

        let now_iso = Utc::now().to_rfc3339();
        let specs = starter_accounts(template, &normalized_currency);
        let settings = VaultSettings::default_for_currency(&normalized_currency);

        {
            let tx = vault_conn
                .conn_mut()
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to begin vault initialization transaction: {err}"),
                })?;

            seed_starter_accounts(&tx, &specs, &now_iso)?;
            save_settings(&tx, &settings)?;

            tx.commit().map_err(|err| FinncaError::StorageError {
                message: format!("failed to commit vault initialization transaction: {err}"),
            })?;
        }

        let file_path_str = file_path.to_string_lossy().into_owned();
        self.registry.add_and_activate(
            vault_id.clone(),
            vault_name.clone(),
            file_path_str.clone(),
            now_iso.clone(),
            Some(now_iso),
        )?;

        cleanup.disarm();
        self.active_vault = Some(ActiveVault {
            id: vault_id.clone(),
            conn: vault_conn,
        });

        let account_count =
            u32::try_from(specs.len()).map_err(|err| FinncaError::StorageError {
                message: format!("starter account count exceeds u32 range: {err}"),
            })?;

        Ok(VaultSessionInfo {
            vault_id,
            vault_name,
            file_path: file_path_str,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    /// Registers an existing portable `.finnca` file into `registry.json` and keeps it unlocked.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultAlreadyExists`] on duplicate name/path,
    /// [`FinncaError::VaultNotFound`] if `file_path` does not exist,
    /// [`FinncaError::InvalidPassphrase`] if `password` is incorrect, or
    /// [`FinncaError::StorageError`] on migration or registry failures.
    #[allow(clippy::needless_pass_by_value)]
    pub fn register_existing_vault(
        &mut self,
        name: String,
        file_path: PathBuf,
        password: &str,
    ) -> Result<VaultSessionInfo, FinncaError> {
        let vault_name = validate_vault_name(&name)?;
        if self.registry.has_name(&vault_name) {
            return Err(FinncaError::VaultAlreadyExists { name: vault_name });
        }
        if self.registry.has_file_path(&file_path) {
            return Err(FinncaError::VaultAlreadyExists {
                name: file_path.display().to_string(),
            });
        }

        let mut vault_conn = VaultConnection::open_existing(&file_path, password)?;
        backup_before_migration(&vault_conn)?;
        apply_migrations(vault_conn.conn_mut())?;

        let settings = load_settings(vault_conn.conn())?;
        let account_count = query_account_count(vault_conn.conn())?;

        let vault_id = Uuid::now_v7().to_string();
        let now_iso = Utc::now().to_rfc3339();
        let file_path_str = file_path.to_string_lossy().into_owned();

        self.registry.add_and_activate(
            vault_id.clone(),
            vault_name.clone(),
            file_path_str.clone(),
            now_iso.clone(),
            Some(now_iso),
        )?;

        self.active_vault = Some(ActiveVault {
            id: vault_id.clone(),
            conn: vault_conn,
        });

        Ok(VaultSessionInfo {
            vault_id,
            vault_name,
            file_path: file_path_str,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    /// Unlocks a registered vault by verifying `password`, applying migrations, and activating it.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is absent from `registry.json`,
    /// [`FinncaError::InvalidPassphrase`] if decryption fails, or
    /// [`FinncaError::StorageError`] if the `.finnca` file is missing on disk or migration fails.
    pub fn unlock_vault(
        &mut self,
        vault_id: &str,
        password: &str,
    ) -> Result<VaultSessionInfo, FinncaError> {
        self.check_unlock_cooldown(vault_id)?;

        let summary =
            self.registry
                .get_summary(vault_id)
                .ok_or_else(|| FinncaError::VaultNotFound {
                    id: vault_id.to_string(),
                })?;

        let file_path = PathBuf::from(&summary.file_path);
        if !file_path.is_file() {
            return Err(FinncaError::StorageError {
                message: format!("Vault file not found on disk: {}", file_path.display()),
            });
        }

        let mut vault_conn = match VaultConnection::open_existing(&file_path, password) {
            Ok(conn) => conn,
            Err(FinncaError::InvalidPassphrase) => {
                self.record_unlock_failure(vault_id);
                return Err(FinncaError::InvalidPassphrase);
            }
            Err(err) => return Err(err),
        };
        backup_before_migration(&vault_conn)?;
        apply_migrations(vault_conn.conn_mut())?;
        self.clear_unlock_failures(vault_id);

        let settings = load_settings(vault_conn.conn())?;
        let account_count = query_account_count(vault_conn.conn())?;

        let now_iso = Utc::now().to_rfc3339();
        let updated_summary = self.registry.set_active(vault_id, Some(&now_iso))?;

        self.active_vault = Some(ActiveVault {
            id: updated_summary.id.clone(),
            conn: vault_conn,
        });

        Ok(VaultSessionInfo {
            vault_id: updated_summary.id,
            vault_name: updated_summary.name,
            file_path: updated_summary.file_path,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    fn check_unlock_cooldown(&self, vault_id: &str) -> Result<(), FinncaError> {
        let Some(&(failures, last_failed_at)) = self.failed_unlocks.get(vault_id) else {
            return Ok(());
        };
        if failures < 3 {
            return Ok(());
        }
        let exponent = (failures - 3).min(4);
        let cooldown = Duration::from_millis(500 * (1_u64 << exponent));
        let elapsed = last_failed_at.elapsed();
        if elapsed < cooldown {
            let wait_secs = cooldown.saturating_sub(elapsed).as_secs().max(1);
            return Err(FinncaError::StorageError {
                message: format!(
                    "Too many failed unlock attempts. Wait {wait_secs}s before trying again."
                ),
            });
        }
        Ok(())
    }

    fn record_unlock_failure(&mut self, vault_id: &str) {
        let entry = self
            .failed_unlocks
            .entry(vault_id.to_string())
            .or_insert((0, Instant::now()));
        entry.0 = entry.0.saturating_add(1);
        entry.1 = Instant::now();
    }

    fn clear_unlock_failures(&mut self, vault_id: &str) {
        self.failed_unlocks.remove(vault_id);
    }

    /// Locks the currently active vault immediately after checkpointing its `SQLCipher` WAL journal.
    pub fn lock_vault(&mut self) {
        if let Some(active) = self.active_vault.take() {
            let _ = active.conn.checkpoint_wal_truncate();
        }
    }

    /// Returns `true` if a vault session is currently unlocked.
    #[must_use]
    pub const fn is_unlocked(&self) -> bool {
        self.active_vault.is_some()
    }

    /// Returns the ID of the currently unlocked vault, or `None` when locked.
    #[must_use]
    pub fn active_vault_id(&self) -> Option<&str> {
        self.active_vault.as_ref().map(|active| active.id.as_str())
    }

    /// Locks any active vault, marks `vault_id` as active in `registry.json`, and returns its summary.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is not registered, or
    /// [`FinncaError::StorageError`] if persisting `registry.json` fails.
    pub fn switch_vault(&mut self, vault_id: &str) -> Result<VaultSummary, FinncaError> {
        let updated = self.registry.set_active(vault_id, None)?;
        self.lock_vault();
        Ok(updated)
    }

    /// Permanently deletes a vault file and its registry entry after confirming name and passphrase.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is not registered,
    /// [`FinncaError::InvalidPassphrase`] if `password` fails verification, or
    /// [`FinncaError::StorageError`] if `confirm_name` mismatches or file removal fails.
    pub fn delete_vault(
        &mut self,
        vault_id: &str,
        password: &str,
        confirm_name: &str,
    ) -> Result<(), FinncaError> {
        let summary =
            self.registry
                .get_summary(vault_id)
                .ok_or_else(|| FinncaError::VaultNotFound {
                    id: vault_id.to_string(),
                })?;

        if confirm_name.trim() != summary.name {
            return Err(FinncaError::StorageError {
                message: format!("Vault confirmation name does not match '{}'", summary.name),
            });
        }

        let file_path = PathBuf::from(&summary.file_path);
        if file_path.is_file() {
            let verified = VaultConnection::open_existing(&file_path, password)?;
            drop(verified);
        }

        if self.active_vault_id() == Some(vault_id) {
            self.lock_vault();
        }

        remove_vault_files(&file_path)?;
        let _ = self.registry.remove(vault_id)?;
        Ok(())
    }

    /// Re-encrypts the active unlocked vault with a fresh salt and `new_password`, replacing the
    /// `.finnca` file atomically and keeping the session unlocked.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked,
    /// [`FinncaError::InvalidPassword`] if `new_password` fails policy or confirmation checks,
    /// [`FinncaError::InvalidPassphrase`] if `current_password` is wrong, or
    /// [`FinncaError::StorageError`] on export, file replacement, or reopen failures.
    pub fn rekey_active_vault(
        &mut self,
        current_password: &str,
        new_password: &str,
        confirm_new_password: &str,
    ) -> Result<(), FinncaError> {
        let (vault_id, vault_path) = {
            let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
            (active.id.clone(), active.conn.path().to_path_buf())
        };

        validate_new_password(new_password, confirm_new_password)?;

        {
            let verified = VaultConnection::open_existing(&vault_path, current_password)?;
            drop(verified);
        }

        let tmp_path = sibling_rekey_temp_path(&vault_path);
        remove_vault_files(&tmp_path)?;

        let mut tmp_cleanup = VaultFileCleanupGuard::disarmed(&tmp_path);
        {
            let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
            active
                .conn
                .export_rekeyed(&tmp_path, new_password, self.kdf_params)?;
            tmp_cleanup.arm();
            active
                .conn
                .conn()
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|err| FinncaError::StorageError {
                    message: format!(
                        "failed to checkpoint active vault WAL before rekey swap: {err}"
                    ),
                })?;
        }
        remove_sidecar_files(&tmp_path)?;

        self.lock_vault();

        if let Err(rename_err) = fs::rename(&tmp_path, &vault_path) {
            drop(tmp_cleanup);
            if let Ok(restored) = VaultConnection::open_existing(&vault_path, current_password) {
                self.active_vault = Some(ActiveVault {
                    id: vault_id,
                    conn: restored,
                });
            }
            return Err(FinncaError::StorageError {
                message: format!(
                    "failed to replace vault {} with rekeyed file: {rename_err}",
                    vault_path.display()
                ),
            });
        }
        tmp_cleanup.disarm();
        remove_sidecar_files(&vault_path)?;

        let reopened = VaultConnection::open_existing(&vault_path, new_password)?;
        repositories::audit::record_audit_log(
            reopened.conn(),
            "vault.rekey",
            "vault",
            &vault_id,
            "Re-encrypted vault master passphrase",
        )?;
        self.active_vault = Some(ActiveVault {
            id: vault_id,
            conn: reopened,
        });
        Ok(())
    }

    /// Renames a registered vault in the local registry.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] or [`FinncaError::StorageError`] on blank or duplicate names.
    pub fn rename_vault(
        &mut self,
        vault_id: &str,
        new_name: &str,
    ) -> Result<VaultSummary, FinncaError> {
        let summary = self.registry.rename_vault(vault_id, new_name)?;
        if let Some(active) = self.active_vault.as_ref().filter(|v| v.id == vault_id) {
            repositories::audit::record_audit_log(
                active.conn.conn(),
                "vault.rename",
                "vault",
                vault_id,
                &format!("Renamed vault to {}", summary.name),
            )?;
        }
        Ok(summary)
    }

    /// Returns a shared reference to the active [`VaultConnection`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked.
    pub fn active_connection(&self) -> Result<&VaultConnection, FinncaError> {
        self.active_vault
            .as_ref()
            .map(|active| &active.conn)
            .ok_or(FinncaError::VaultLocked)
    }

    /// Returns a mutable reference to the active [`VaultConnection`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked.
    pub fn active_connection_mut(&mut self) -> Result<&mut VaultConnection, FinncaError> {
        self.active_vault
            .as_mut()
            .map(|active| &mut active.conn)
            .ok_or(FinncaError::VaultLocked)
    }
}

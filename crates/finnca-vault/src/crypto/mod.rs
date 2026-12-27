//! Cryptographic key derivation and self-contained 64-byte vault header encoding.

use std::fmt::{self, Write as _};
use std::fs::File;
#[cfg(test)]
use std::fs::OpenOptions;
use std::io::Read;
#[cfg(test)]
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

use argon2::{Algorithm, Argon2, Params, Version};
use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// Total size in bytes of the unencrypted self-describing prefix on every `.finnca` vault file.
pub const VAULT_HEADER_SIZE: usize = 64;

/// Magic signature and format version (`FINNCA\x00\x01`) stored at bytes `0..8` of every vault.
pub const VAULT_MAGIC: &[u8; 8] = b"FINNCA\x00\x01";

const SALT_LEN: usize = 16;
const KEY_LEN: usize = 32;

/// Upper bound for Argon2id memory cost read from an untrusted vault header (1 GiB).
const MAX_HEADER_M_COST_KIB: u32 = 1_048_576;
/// Upper bound for Argon2id iteration count read from an untrusted vault header.
const MAX_HEADER_T_COST: u32 = 16;
/// Upper bound for Argon2id parallelism read from an untrusted vault header.
const MAX_HEADER_P_COST: u32 = 8;

/// Argon2id key-derivation cost parameters embedded in each vault header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct KdfParams {
    /// Memory cost in kibibytes (`m_cost`).
    pub m_cost_kib: u32,
    /// Iteration count (`t_cost`).
    pub t_cost: u32,
    /// Degree of parallelism (`p_cost`).
    pub p_cost: u32,
}

impl KdfParams {
    /// Returns OWASP-recommended Argon2id defaults for interactive vault unlocks (64 MiB, 3 passes, 1 lane).
    #[must_use]
    pub const fn owasp_default() -> Self {
        Self {
            m_cost_kib: 65_536,
            t_cost: 3,
            p_cost: 1,
        }
    }

    /// Returns fast Argon2id parameters validated against Argon2 bounds for automated tests.
    #[cfg(any(test, feature = "test-utils"))]
    #[must_use]
    pub const fn fast_for_tests() -> Self {
        Self {
            m_cost_kib: 8_192,
            t_cost: 1,
            p_cost: 1,
        }
    }

    pub(crate) fn to_argon2_params(self) -> Result<Params, FinncaError> {
        if self.m_cost_kib == 0 || self.t_cost == 0 || self.p_cost == 0 {
            return Err(FinncaError::StorageError {
                message: "Argon2id KDF parameters must be non-zero".to_string(),
            });
        }
        Params::new(self.m_cost_kib, self.t_cost, self.p_cost, Some(KEY_LEN)).map_err(|err| {
            FinncaError::StorageError {
                message: format!("invalid Argon2id KDF parameters: {err}"),
            }
        })
    }
}

/// Self-describing 64-byte plaintext header stored at bytes `0..64` of every `.finnca` file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VaultHeader {
    /// Argon2id parameters used to derive the `SQLCipher` raw encryption key.
    pub kdf_params: KdfParams,
    /// 16-byte CSPRNG salt shared between Argon2id and `SQLCipher`.
    pub salt: [u8; SALT_LEN],
}

impl VaultHeader {
    /// Constructs a new [`VaultHeader`] from KDF parameters and a 16-byte salt.
    #[must_use]
    pub const fn new(kdf_params: KdfParams, salt: [u8; SALT_LEN]) -> Self {
        Self { kdf_params, salt }
    }

    /// Encodes the header into its canonical 64-byte little-endian binary layout.
    #[must_use]
    pub fn encode(&self) -> [u8; VAULT_HEADER_SIZE] {
        let mut buf = [0u8; VAULT_HEADER_SIZE];
        buf[0..8].copy_from_slice(VAULT_MAGIC);
        buf[8..12].copy_from_slice(&self.kdf_params.m_cost_kib.to_le_bytes());
        buf[12..16].copy_from_slice(&self.kdf_params.t_cost.to_le_bytes());
        buf[16..20].copy_from_slice(&self.kdf_params.p_cost.to_le_bytes());
        buf[20..36].copy_from_slice(&self.salt);
        buf
    }

    /// Decodes and validates a 64-byte vault header buffer.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the magic signature is invalid or the KDF
    /// parameters are zero or outside Argon2id bounds.
    pub fn decode(bytes: &[u8; VAULT_HEADER_SIZE]) -> Result<Self, FinncaError> {
        if &bytes[0..8] != VAULT_MAGIC {
            return Err(FinncaError::StorageError {
                message: "invalid Finnca vault header magic".to_string(),
            });
        }

        let m_cost_kib = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        let t_cost = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let p_cost = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let kdf_params = KdfParams {
            m_cost_kib,
            t_cost,
            p_cost,
        };
        if kdf_params.m_cost_kib > MAX_HEADER_M_COST_KIB
            || kdf_params.t_cost > MAX_HEADER_T_COST
            || kdf_params.p_cost > MAX_HEADER_P_COST
        {
            return Err(FinncaError::StorageError {
                message: format!(
                    "vault header KDF parameters exceed supported bounds (m_cost <= {MAX_HEADER_M_COST_KIB} KiB, t_cost <= {MAX_HEADER_T_COST}, p_cost <= {MAX_HEADER_P_COST})"
                ),
            });
        }
        let _ = kdf_params.to_argon2_params()?;

        let mut salt = [0u8; SALT_LEN];
        salt.copy_from_slice(&bytes[20..36]);

        Ok(Self { kdf_params, salt })
    }

    /// Reads and decodes the 64-byte [`VaultHeader`] from bytes `0..64` of `path`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the file cannot be read, is shorter than
    /// [`VAULT_HEADER_SIZE`], or fails header validation.
    pub fn read_from_file(path: &Path) -> Result<Self, FinncaError> {
        let mut file = File::open(path).map_err(|err| FinncaError::StorageError {
            message: format!("failed to open vault header at {}: {err}", path.display()),
        })?;
        let mut buf = [0u8; VAULT_HEADER_SIZE];
        file.read_exact(&mut buf)
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to read vault header from {}: {err}", path.display()),
            })?;
        Self::decode(&buf)
    }

    /// Writes `header` into bytes `0..64` of `path` in-place without truncating the file, then calls `sync_all`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if opening, seeking, writing, or syncing fails.
    #[cfg(test)]
    pub fn write_to_file(path: &Path, header: &Self) -> Result<(), FinncaError> {
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to open vault file {} for header write: {err}",
                    path.display()
                ),
            })?;
        file.seek(SeekFrom::Start(0))
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to seek vault file {}: {err}", path.display()),
            })?;
        file.write_all(&header.encode())
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to write vault header to {}: {err}", path.display()),
            })?;
        file.sync_all().map_err(|err| FinncaError::StorageError {
            message: format!("failed to sync vault file {}: {err}", path.display()),
        })?;
        Ok(())
    }
}

/// Zeroize-on-drop 256-bit key material derived via Argon2id.
pub struct DerivedKey(Zeroizing<[u8; KEY_LEN]>);

impl DerivedKey {
    /// Returns the raw 32-byte key slice.
    #[cfg(test)]
    #[must_use]
    pub fn as_bytes(&self) -> &[u8; KEY_LEN] {
        &self.0
    }

    /// Encodes the 32-byte derived key as 64 lowercase hexadecimal characters wrapped in [`Zeroizing`].
    #[must_use]
    pub fn to_hex(&self) -> Zeroizing<String> {
        let mut out = Zeroizing::new(String::with_capacity(KEY_LEN * 2));
        encode_hex_into(self.0.as_slice(), &mut out);
        out
    }

    /// Encodes a 16-byte salt as 32 lowercase hexadecimal characters.
    #[must_use]
    pub fn encode_salt_hex(salt: &[u8; SALT_LEN]) -> String {
        let mut out = String::with_capacity(SALT_LEN * 2);
        encode_hex_into(salt, &mut out);
        out
    }
}

impl fmt::Debug for DerivedKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DerivedKey")
            .field("len", &KEY_LEN)
            .finish_non_exhaustive()
    }
}

fn encode_hex_into(bytes: &[u8], out: &mut String) {
    for &byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
}

/// Generates a 16-byte cryptographically random salt using the OS CSPRNG.
///
/// # Panics
///
/// Panics only if the operating system CSPRNG is unavailable.
#[must_use]
pub fn generate_salt() -> [u8; SALT_LEN] {
    let generated = argon2::password_hash::phc::Salt::generate();
    let mut salt = [0u8; SALT_LEN];
    salt.copy_from_slice(&generated);
    salt
}

/// Derives a 256-bit [`DerivedKey`] from `password`, `salt`, and `params` using Argon2id v0x13.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `params` are invalid or key derivation fails.
pub fn derive_key(
    password: &str,
    salt: &[u8; SALT_LEN],
    params: &KdfParams,
) -> Result<DerivedKey, FinncaError> {
    let argon2_params = params.to_argon2_params()?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, argon2_params);
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    argon2
        .hash_password_into(password.as_bytes(), salt, key.as_mut())
        .map_err(|err| FinncaError::StorageError {
            message: format!("Argon2id key derivation failed: {err}"),
        })?;
    Ok(DerivedKey(key))
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{
        DerivedKey, KdfParams, MAX_HEADER_M_COST_KIB, VAULT_HEADER_SIZE, VAULT_MAGIC, VaultHeader,
        derive_key, generate_salt,
    };

    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn kdf_params_defaults_and_specta_contract() -> Result<(), Box<dyn std::error::Error>> {
        assert_specta_type::<KdfParams>();
        let owasp = KdfParams::owasp_default();
        assert_eq!(owasp.m_cost_kib, 65_536);
        assert_eq!(owasp.t_cost, 3);
        assert_eq!(owasp.p_cost, 1);
        let _ = owasp.to_argon2_params()?;

        let fast = KdfParams::fast_for_tests();
        assert_eq!(fast.m_cost_kib, 8_192);
        assert_eq!(fast.t_cost, 1);
        assert_eq!(fast.p_cost, 1);
        let _ = fast.to_argon2_params()?;
        Ok(())
    }

    #[test]
    fn header_encode_decode_roundtrip_and_validation() -> Result<(), Box<dyn std::error::Error>> {
        let salt = generate_salt();
        let header = VaultHeader::new(KdfParams::owasp_default(), salt);
        let encoded = header.encode();

        assert_eq!(&encoded[0..8], VAULT_MAGIC);
        assert_eq!(&encoded[36..VAULT_HEADER_SIZE], &[0u8; 28]);
        assert_eq!(VaultHeader::decode(&encoded)?, header);

        let mut bad_magic = encoded;
        bad_magic[0] = b'X';
        assert!(VaultHeader::decode(&bad_magic).is_err());

        let mut zero_kdf = encoded;
        zero_kdf[8..12].copy_from_slice(&0_u32.to_le_bytes());
        assert!(VaultHeader::decode(&zero_kdf).is_err());

        let dir = tempdir()?;
        let path = dir.path().join("hdr.finnca");
        std::fs::write(&path, vec![0xAB_u8; 128])?;
        VaultHeader::write_to_file(&path, &header)?;

        let read_back = VaultHeader::read_from_file(&path)?;
        assert_eq!(read_back, header);
        let raw = std::fs::read(&path)?;
        assert_eq!(raw.len(), 128);
        assert_eq!(&raw[64..128], &[0xAB_u8; 64]);
        Ok(())
    }

    #[test]
    fn header_decode_rejects_unbounded_kdf_parameters() {
        let salt = generate_salt();
        let mut encoded = VaultHeader::new(KdfParams::owasp_default(), salt).encode();

        encoded[8..12].copy_from_slice(&(MAX_HEADER_M_COST_KIB + 1).to_le_bytes());
        assert!(VaultHeader::decode(&encoded).is_err());

        let mut excessive_iterations = VaultHeader::new(KdfParams::owasp_default(), salt).encode();
        excessive_iterations[12..16].copy_from_slice(&(super::MAX_HEADER_T_COST + 1).to_le_bytes());
        assert!(VaultHeader::decode(&excessive_iterations).is_err());
    }

    #[test]
    fn derive_key_is_deterministic_and_hex_formatted() -> Result<(), Box<dyn std::error::Error>> {
        let salt = [7_u8; 16];
        let params = KdfParams::fast_for_tests();
        let k1 = derive_key("hunter2", &salt, &params)?;
        let k2 = derive_key("hunter2", &salt, &params)?;
        let k3 = derive_key("hunter3", &salt, &params)?;

        assert_eq!(k1.as_bytes(), k2.as_bytes());
        assert_ne!(k1.as_bytes(), k3.as_bytes());

        let hex = k1.to_hex();
        assert_eq!(hex.len(), 64);
        assert!(hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(DerivedKey::encode_salt_hex(&salt), "07".repeat(16));
        Ok(())
    }
}

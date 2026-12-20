//! Shared test constants for `finnca-vault` integration suites.

use finnca_vault::KdfParams;

/// Low-memory Argon2id parameters for fast automated integration tests.
#[allow(dead_code)]
#[must_use]
pub const fn fast_test_kdf() -> KdfParams {
    KdfParams {
        m_cost_kib: 8_192,
        t_cost: 1,
        p_cost: 1,
    }
}

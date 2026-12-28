//! `SQLCipher` database connection engine, custom header VFS, and schema migrations.

pub mod connection;
pub mod migrations;
mod vfs;

pub use connection::{IntegrityReport, VaultConnection};
pub use migrations::{CURRENT_SCHEMA_VERSION, apply_migrations};

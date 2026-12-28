//! Application-wide file and console logging configuration.

use finnca_vault::paths::VaultPaths;
use log::LevelFilter;
use tauri::Runtime;
use tauri::plugin::TauriPlugin;
use tauri_plugin_log::{FileOpenStrategy, RotationStrategy, Target, TargetKind, TimezoneStrategy};

const LOG_FILE_NAME: &str = "finnca";
const LOGS_SUBDIR: &str = "logs";
const MAX_LOG_FILE_BYTES: u128 = 1_000_000;
const KEPT_ROTATED_LOGS: usize = 5;

/// Builds the logging plugin writing to stdout and a rotating file under `<data_dir>/logs/finnca.log`.
///
/// Falls back to Tauri's default `LogDir` only if OS directory resolution fails.
/// Debug builds log at `debug`; release builds log at `info` to keep diagnostics compact.
#[must_use]
pub fn build_log_plugin<R: Runtime>() -> TauriPlugin<R> {
    let level = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };

    let file_target = match VaultPaths::resolve_os() {
        Ok(paths) => TargetKind::Folder {
            path: paths.data_dir.join(LOGS_SUBDIR),
            file_name: Some(LOG_FILE_NAME.to_string()),
        },
        Err(_) => TargetKind::LogDir {
            file_name: Some(LOG_FILE_NAME.to_string()),
        },
    };

    tauri_plugin_log::Builder::new()
        .level(level)
        .clear_targets()
        .targets([Target::new(TargetKind::Stdout), Target::new(file_target)])
        .max_file_size(MAX_LOG_FILE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(KEPT_ROTATED_LOGS))
        .file_open_strategy(FileOpenStrategy::Rotate)
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

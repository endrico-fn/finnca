//! Application-wide file and console logging configuration.

use log::LevelFilter;
use tauri::Runtime;
use tauri::plugin::TauriPlugin;
use tauri_plugin_log::{FileOpenStrategy, RotationStrategy, Target, TargetKind, TimezoneStrategy};

const LOG_FILE_NAME: &str = "finnca";
const MAX_LOG_FILE_BYTES: u128 = 1_000_000;
const KEPT_ROTATED_LOGS: usize = 5;

/// Builds the logging plugin writing to stdout and a rotating file in the OS log directory.
///
/// Debug builds log at `debug`; release builds log at `info` to keep diagnostics compact.
#[must_use]
pub fn build_log_plugin<R: Runtime>() -> TauriPlugin<R> {
    let level = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };

    tauri_plugin_log::Builder::new()
        .level(level)
        .clear_targets()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir {
                file_name: Some(LOG_FILE_NAME.to_string()),
            }),
        ])
        .max_file_size(MAX_LOG_FILE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(KEPT_ROTATED_LOGS))
        .file_open_strategy(FileOpenStrategy::Rotate)
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

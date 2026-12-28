//! Single-instance guard that focuses the running window on duplicate launch.

use log::{info, warn};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime};

/// Builds the single-instance plugin, focusing the existing main window when a second launch occurs.
///
/// Must be registered before other plugins so the duplicate process exits immediately.
#[must_use]
pub fn build_single_instance_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_single_instance::init(|app, _args, _cwd| {
        focus_main_window(app);
    })
}

fn focus_main_window<R: Runtime>(app: &AppHandle<R>) {
    info!("Second instance launched; focusing existing main window");
    let Some(window) = app.get_webview_window("main") else {
        warn!("Main window unavailable while handling second-instance launch");
        return;
    };
    if let Err(error) = window.unminimize() {
        warn!("Failed to unminimize main window: {error}");
    }
    if let Err(error) = window.show() {
        warn!("Failed to show main window: {error}");
    }
    if let Err(error) = window.set_focus() {
        warn!("Failed to focus main window: {error}");
    }
}

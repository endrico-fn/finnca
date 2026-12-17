//! Native OS file open/save dialog IPC handlers powered by `rfd` (XDG Desktop Portal on Linux).

use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

/// Extension filter definition passed to native OS file pickers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileFilterSpec {
    /// Human-readable filter label (e.g. `"Finnca Vault"`).
    pub name: String,
    /// Allowed file extensions without leading dots (e.g. `["finnca"]`).
    pub extensions: Vec<String>,
}

/// Configuration options for native open/save file picker dialogs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileDialogOptions {
    /// Optional dialog window title.
    pub title: Option<String>,
    /// Optional suggested file name (used by save dialogs).
    pub default_name: Option<String>,
    /// Optional list of file extension filters.
    pub filters: Vec<FileFilterSpec>,
}

/// Opens a native single-file picker dialog attached to the calling desktop window.
///
/// On Linux this routes through `xdg-desktop-portal` over D-Bus so KDE Plasma, GNOME,
/// and Wayland environments render the desktop's native file chooser.
///
/// # Errors
///
/// Currently returns `Ok(None)` if the user cancels the dialog; returns [`FinncaError`] only on
/// unexpected IPC failures.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn pick_open_file(
    window: WebviewWindow,
    options: FileDialogOptions,
) -> Result<Option<String>, FinncaError> {
    let dialog = build_file_dialog(&window, &options, false);
    let selected = dialog.pick_file().await;
    Ok(selected.map(|handle| handle.path().to_string_lossy().into_owned()))
}

/// Opens a native save-file dialog attached to the calling desktop window.
///
/// On Linux this routes through `xdg-desktop-portal` over D-Bus so KDE Plasma, GNOME,
/// and Wayland environments render the desktop's native save dialog.
///
/// # Errors
///
/// Currently returns `Ok(None)` if the user cancels the dialog; returns [`FinncaError`] only on
/// unexpected IPC failures.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn pick_save_file(
    window: WebviewWindow,
    options: FileDialogOptions,
) -> Result<Option<String>, FinncaError> {
    let dialog = build_file_dialog(&window, &options, true);
    let selected = dialog.save_file().await;
    Ok(selected.map(|handle| handle.path().to_string_lossy().into_owned()))
}

fn build_file_dialog(
    window: &WebviewWindow,
    options: &FileDialogOptions,
    include_default_name: bool,
) -> rfd::AsyncFileDialog {
    let mut dialog = rfd::AsyncFileDialog::new().set_parent(window);

    if let Some(title) = options
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        dialog = dialog.set_title(title);
    }

    if include_default_name
        && let Some(default_name) = options
            .default_name
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
    {
        dialog = dialog.set_file_name(default_name);
    }

    for filter in &options.filters {
        if !filter.extensions.is_empty() {
            dialog = dialog.add_filter(&filter.name, &filter.extensions);
        }
    }

    dialog
}

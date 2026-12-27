//! Native OS file open/save dialog IPC handlers powered by `rfd` (XDG Desktop Portal on Linux).

use std::path::{Path, PathBuf};

use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::state::AppState;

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
    state: State<'_, AppState>,
    options: FileDialogOptions,
) -> Result<Option<String>, FinncaError> {
    let dialog = build_file_dialog(&window, &options, false);
    let selected = dialog.pick_file().await;
    Ok(selected.map(|handle| {
        let path = handle.path();
        state.grant_read_path(path);
        path.to_string_lossy().into_owned()
    }))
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
    state: State<'_, AppState>,
    options: FileDialogOptions,
) -> Result<Option<String>, FinncaError> {
    let dialog = build_file_dialog(&window, &options, true);
    let selected = dialog.save_file().await;
    Ok(selected.map(|handle| {
        let resolved = resolve_save_dialog_path(handle.path(), &options);
        state.grant_write_path(&resolved);
        resolved.to_string_lossy().into_owned()
    }))
}

/// Opens a native directory picker dialog attached to the calling desktop window.
///
/// # Errors
///
/// Currently returns `Ok(None)` if the user cancels the dialog; returns [`FinncaError`] only on
/// unexpected IPC failures.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn pick_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Option<String>, FinncaError> {
    let mut dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    if let Some(clean_title) = title
        .as_deref()
        .map(sanitize_dialog_text)
        .filter(|v| !v.is_empty())
    {
        dialog = dialog.set_title(clean_title);
    }
    let selected = dialog.pick_folder().await;
    Ok(selected.map(|handle| {
        let path = handle.path();
        state.grant_dir_path(path);
        path.to_string_lossy().into_owned()
    }))
}

fn sanitize_dialog_text(raw: &str) -> String {
    raw.trim().replace('\0', "")
}

/// Appends the sole filter extension when a save dialog (such as Linux xdg-desktop-portal) returns
/// a bare filename without an extension, only when the resulting target does not already exist on
/// disk (avoiding silently clobbering an unconfirmed file).
fn resolve_save_dialog_path(path: &Path, options: &FileDialogOptions) -> PathBuf {
    if path.extension().is_some() {
        return path.to_path_buf();
    }
    let single_ext = match options.filters.as_slice() {
        [only_filter] => match only_filter.extensions.as_slice() {
            [only_ext] => {
                let clean = sanitize_dialog_text(only_ext);
                let trimmed = clean.trim_start_matches('.');
                (!trimmed.is_empty()).then(|| trimmed.to_string())
            }
            _ => None,
        },
        _ => None,
    };
    let Some(ext) = single_ext else {
        return path.to_path_buf();
    };
    let with_ext = path.with_extension(ext);
    if with_ext.exists() {
        path.to_path_buf()
    } else {
        with_ext
    }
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
        .map(sanitize_dialog_text)
        .filter(|value| !value.is_empty())
    {
        dialog = dialog.set_title(title);
    }

    if include_default_name
        && let Some(default_name) = options
            .default_name
            .as_deref()
            .map(sanitize_dialog_text)
            .filter(|value| !value.is_empty())
    {
        dialog = dialog.set_file_name(default_name);
    }

    for filter in &options.filters {
        let clean_name = sanitize_dialog_text(&filter.name);
        let clean_exts: Vec<String> = filter
            .extensions
            .iter()
            .map(|ext| sanitize_dialog_text(ext))
            .filter(|ext| !ext.is_empty())
            .collect();
        if !clean_name.is_empty() && !clean_exts.is_empty() {
            dialog = dialog.add_filter(&clean_name, &clean_exts);
        }
    }

    dialog
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{FileDialogOptions, FileFilterSpec, resolve_save_dialog_path};

    #[test]
    fn resolve_save_dialog_path_appends_single_filter_extension_safely()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let csv_opts = FileDialogOptions {
            title: Some("Export CSV".to_string()),
            default_name: Some("pnl.csv".to_string()),
            filters: vec![FileFilterSpec {
                name: "CSV".to_string(),
                extensions: vec!["csv".to_string()],
            }],
        };

        // Bare filename gets `.csv` appended so Linux portal saves satisfy export_report_file.
        let bare = dir.path().join("pnl-report");
        assert_eq!(
            resolve_save_dialog_path(&bare, &csv_opts),
            dir.path().join("pnl-report.csv")
        );

        // Explicit extension is preserved untouched.
        let explicit = dir.path().join("custom.txt");
        assert_eq!(resolve_save_dialog_path(&explicit, &csv_opts), explicit);

        // Existing target with `.csv` is never silently clobbered without OS overwrite confirmation.
        let existing_csv = dir.path().join("existing.csv");
        std::fs::write(&existing_csv, b"keep")?;
        let bare_existing = dir.path().join("existing");
        assert_eq!(
            resolve_save_dialog_path(&bare_existing, &csv_opts),
            bare_existing
        );

        // Multi-extension filters stay untouched.
        let multi_opts = FileDialogOptions {
            title: None,
            default_name: None,
            filters: vec![FileFilterSpec {
                name: "Data".to_string(),
                extensions: vec!["csv".to_string(), "tsv".to_string()],
            }],
        };
        assert_eq!(resolve_save_dialog_path(&bare, &multi_opts), bare);
        Ok(())
    }
}

//! Adaptive monitor/DPI window geometry calculation and atomic state persistence.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use finnca_core::FinncaError;
use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize, Monitor, Position, Size, WebviewWindow};

/// Minimum logical window width enforced across startup sizing and restore clamping.
pub const MIN_WIDTH: u32 = 960;
/// Minimum logical window height enforced across startup sizing and restore clamping.
pub const MIN_HEIGHT: u32 = 620;
/// Maximum initial logical window width on first launch (prevents oversized ultrawide windows).
pub const MAX_INITIAL_WIDTH: u32 = 1440;
/// Maximum initial logical window height on first launch.
pub const MAX_INITIAL_HEIGHT: u32 = 900;

const INITIAL_WIDTH_PERCENT: u64 = 84;
const INITIAL_HEIGHT_PERCENT: u64 = 86;
const MIN_VISIBLE_OVERLAP: i64 = 100;
const FALLBACK_MONITOR_WIDTH: u32 = 1440;
const FALLBACK_MONITOR_HEIGHT: u32 = 900;
const WINDOW_STATE_TEMP_NAME: &str = "window-state.json.tmp";
const SAVE_DEBOUNCE_DELAY: Duration = Duration::from_millis(300);

/// Persisted logical window position, dimensions, and maximize flag stored in `window-state.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedWindowState {
    /// Logical horizontal screen origin.
    pub x: i32,
    /// Logical vertical screen origin.
    pub y: i32,
    /// Logical window width.
    pub width: u32,
    /// Logical window height.
    pub height: u32,
    /// Whether the window was maximized when last saved.
    pub maximized: bool,
}

/// Monitor work area rectangle in logical (DPI-scaled) coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    /// Logical horizontal origin of the monitor work area.
    pub x: i32,
    /// Logical vertical origin of the monitor work area.
    pub y: i32,
    /// Logical width of the monitor work area.
    pub width: u32,
    /// Logical height of the monitor work area.
    pub height: u32,
}

/// Debounced coordinator for persisting window resize and move events without disk churn.
#[derive(Debug, Clone)]
pub struct WindowStateTracker {
    state_file: PathBuf,
    generation: Arc<AtomicU64>,
}

impl WindowStateTracker {
    /// Creates a new tracker targeting `state_file` (typically `<state_dir>/window-state.json`).
    #[must_use]
    pub fn new(state_file: PathBuf) -> Self {
        Self {
            state_file,
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    /// Schedules a debounced persistence write for `window` after [`SAVE_DEBOUNCE_DELAY`].
    pub fn schedule_save(&self, window: WebviewWindow) {
        let next_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let generation = Arc::clone(&self.generation);
        let state_file = self.state_file.clone();

        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SAVE_DEBOUNCE_DELAY).await;
            if generation.load(Ordering::SeqCst) != next_gen {
                return;
            }
            save_window_state(&window, &state_file);
        });
    }

    /// Cancels any pending debounced write and persists the current window geometry immediately.
    pub fn flush_now(&self, window: &WebviewWindow) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        save_window_state(window, &self.state_file);
    }
}

/// Converts physical monitor work-area coordinates and `scale_factor` into a logical [`MonitorRect`].
#[must_use]
pub fn monitor_rect_from_physical(
    phys_x: i32,
    phys_y: i32,
    phys_width: u32,
    phys_height: u32,
    scale_factor: f64,
) -> MonitorRect {
    let scale = sanitize_scale_factor(scale_factor);
    MonitorRect {
        x: round_f64_to_i32(f64::from(phys_x) / scale),
        y: round_f64_to_i32(f64::from(phys_y) / scale),
        width: round_f64_to_u32((f64::from(phys_width) / scale).max(1.0)),
        height: round_f64_to_u32((f64::from(phys_height) / scale).max(1.0)),
    }
}

/// Computes the initial logical window geometry for a monitor work area:
/// approximately 84% width by 86% height, clamped to `[MIN_WIDTH..=min(MAX_INITIAL_WIDTH, work_area.width)]`
/// and `[MIN_HEIGHT..=min(MAX_INITIAL_HEIGHT, work_area.height)]`, centered inside `work_area`.
#[must_use]
pub fn compute_initial_geometry(work_area: MonitorRect) -> PersistedWindowState {
    let max_width = MAX_INITIAL_WIDTH.min(work_area.width);
    let min_width = MIN_WIDTH.min(max_width);
    let target_width = scale_percent(work_area.width, INITIAL_WIDTH_PERCENT);
    let width = target_width.clamp(min_width, max_width);

    let max_height = MAX_INITIAL_HEIGHT.min(work_area.height);
    let min_height = MIN_HEIGHT.min(max_height);
    let target_height = scale_percent(work_area.height, INITIAL_HEIGHT_PERCENT);
    let height = target_height.clamp(min_height, max_height);

    let x_offset = i32::try_from(work_area.width.saturating_sub(width) / 2).unwrap_or(0);
    let y_offset = i32::try_from(work_area.height.saturating_sub(height) / 2).unwrap_or(0);

    PersistedWindowState {
        x: work_area.x.saturating_add(x_offset),
        y: work_area.y.saturating_add(y_offset),
        width,
        height,
        maximized: false,
    }
}

/// Resolves startup window geometry from an optional saved state and the currently attached monitors.
///
/// If `saved` has at least a `100x100` logical pixel intersection with any monitor in `monitors`,
/// it is clamped to fit inside the monitor with the largest overlap. Otherwise, falls back to
/// [`compute_initial_geometry`] on `primary`.
#[must_use]
pub fn resolve_window_geometry(
    saved: Option<&PersistedWindowState>,
    monitors: &[MonitorRect],
    primary: MonitorRect,
) -> PersistedWindowState {
    let Some(state) = saved else {
        return compute_initial_geometry(primary);
    };

    if state.width == 0 || state.height == 0 {
        return compute_initial_geometry(primary);
    }

    let best_monitor = monitors
        .iter()
        .copied()
        .filter_map(|monitor| {
            let area = qualified_overlap_area(*state, monitor)?;
            Some((area, monitor))
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, monitor)| monitor);

    let Some(monitor) = best_monitor else {
        return compute_initial_geometry(primary);
    };

    let min_width = MIN_WIDTH.min(monitor.width);
    let min_height = MIN_HEIGHT.min(monitor.height);
    let width = state.width.clamp(min_width, monitor.width);
    let height = state.height.clamp(min_height, monitor.height);

    let max_x = monitor
        .x
        .saturating_add(i32::try_from(monitor.width.saturating_sub(width)).unwrap_or(i32::MAX));
    let max_y = monitor
        .y
        .saturating_add(i32::try_from(monitor.height.saturating_sub(height)).unwrap_or(i32::MAX));

    PersistedWindowState {
        x: state.x.clamp(monitor.x, max_x),
        y: state.y.clamp(monitor.y, max_y),
        width,
        height,
        maximized: state.maximized,
    }
}

/// Loads [`PersistedWindowState`] from `state_file`, returning `None` if absent or malformed.
#[must_use]
pub fn load_window_state(state_file: &Path) -> Option<PersistedWindowState> {
    let bytes = fs::read(state_file).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Atomically persists `state` to `state_file` via temporary file write, `sync_all`, and rename.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if directory creation, serialization, writing, syncing,
/// or renaming fails.
pub fn persist_window_state(
    state_file: &Path,
    state: &PersistedWindowState,
) -> Result<(), FinncaError> {
    if let Some(parent) = state_file.parent() {
        fs::create_dir_all(parent).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to create window state directory {}: {err}",
                parent.display()
            ),
        })?;
    }

    let payload = serde_json::to_vec_pretty(state).map_err(|err| FinncaError::StorageError {
        message: format!("failed to serialize window state: {err}"),
    })?;

    let tmp_path = state_file.with_file_name(WINDOW_STATE_TEMP_NAME);
    let write_result = (|| -> Result<(), FinncaError> {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp_path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to open temporary window state {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.write_all(&payload)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to write temporary window state {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.sync_all().map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to sync temporary window state {}: {err}",
                tmp_path.display()
            ),
        })?;

        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, state_file) {
        let _ = fs::remove_file(&tmp_path);
        return Err(FinncaError::StorageError {
            message: format!(
                "failed to replace window state {}: {err}",
                state_file.display()
            ),
        });
    }

    Ok(())
}

/// Computes and applies startup logical geometry (and maximize state) onto `window` before showing it.
pub fn apply_startup_window_geometry(window: &WebviewWindow, state_file: &Path) {
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(monitor_to_rect)
        .collect();

    let primary = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .map(|monitor| monitor_to_rect(&monitor))
        .or_else(|| monitors.first().copied())
        .unwrap_or(MonitorRect {
            x: 0,
            y: 0,
            width: FALLBACK_MONITOR_WIDTH,
            height: FALLBACK_MONITOR_HEIGHT,
        });

    let saved = load_window_state(state_file);
    let target = resolve_window_geometry(saved.as_ref(), &monitors, primary);

    let _ = window.set_size(Size::Logical(LogicalSize::new(
        f64::from(target.width),
        f64::from(target.height),
    )));
    let _ = window.set_position(Position::Logical(LogicalPosition::new(
        f64::from(target.x),
        f64::from(target.y),
    )));

    if target.maximized {
        let _ = window.maximize();
    }
}

/// Persists `window`'s current logical geometry and maximized state to `state_file`.
///
/// Minimized or zero-sized windows are ignored so degenerate geometry is never persisted.
pub fn save_window_state(window: &WebviewWindow, state_file: &Path) {
    if matches!(window.is_minimized(), Ok(true)) {
        return;
    }

    let maximized = window.is_maximized().unwrap_or(false);
    if maximized
        && let Some(mut previous) = load_window_state(state_file)
        && previous.width > 0
        && previous.height > 0
    {
        previous.maximized = true;
        let _ = persist_window_state(state_file, &previous);
        return;
    }

    let Ok(phys_pos) = window.outer_position() else {
        return;
    };
    let Ok(phys_size) = window.inner_size() else {
        return;
    };
    if phys_size.width == 0 || phys_size.height == 0 {
        return;
    }

    let scale = sanitize_scale_factor(window.scale_factor().unwrap_or(1.0));
    let width = round_f64_to_u32(f64::from(phys_size.width) / scale);
    let height = round_f64_to_u32(f64::from(phys_size.height) / scale);
    if width == 0 || height == 0 {
        return;
    }

    let state = PersistedWindowState {
        x: round_f64_to_i32(f64::from(phys_pos.x) / scale),
        y: round_f64_to_i32(f64::from(phys_pos.y) / scale),
        width,
        height,
        maximized,
    };
    let _ = persist_window_state(state_file, &state);
}

fn monitor_to_rect(monitor: &Monitor) -> MonitorRect {
    let work_area = monitor.work_area();
    monitor_rect_from_physical(
        work_area.position.x,
        work_area.position.y,
        work_area.size.width,
        work_area.size.height,
        monitor.scale_factor(),
    )
}

fn qualified_overlap_area(state: PersistedWindowState, monitor: MonitorRect) -> Option<i64> {
    let state_left = i64::from(state.x);
    let state_top = i64::from(state.y);
    let state_right = state_left + i64::from(state.width);
    let state_bottom = state_top + i64::from(state.height);

    let mon_left = i64::from(monitor.x);
    let mon_top = i64::from(monitor.y);
    let mon_right = mon_left + i64::from(monitor.width);
    let mon_bottom = mon_top + i64::from(monitor.height);

    let overlap_width = state_right.min(mon_right) - state_left.max(mon_left);
    let overlap_height = state_bottom.min(mon_bottom) - state_top.max(mon_top);

    if overlap_width >= MIN_VISIBLE_OVERLAP && overlap_height >= MIN_VISIBLE_OVERLAP {
        Some(overlap_width * overlap_height)
    } else {
        None
    }
}

fn scale_percent(value: u32, percent: u64) -> u32 {
    let scaled = (u64::from(value) * percent + 50) / 100;
    u32::try_from(scaled).unwrap_or(u32::MAX)
}

fn sanitize_scale_factor(scale_factor: f64) -> f64 {
    if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    }
}

#[allow(clippy::cast_possible_truncation)]
fn round_f64_to_i32(value: f64) -> i32 {
    value
        .round()
        .clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn round_f64_to_u32(value: f64) -> u32 {
    value.round().clamp(0.0, f64::from(u32::MAX)) as u32
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{
        MAX_INITIAL_HEIGHT, MAX_INITIAL_WIDTH, MIN_HEIGHT, MIN_WIDTH, MonitorRect,
        PersistedWindowState, compute_initial_geometry, load_window_state,
        monitor_rect_from_physical, persist_window_state, resolve_window_geometry,
    };

    #[test]
    fn dpi_scaling_converts_physical_work_area_to_logical_rect() {
        // 4K 3840x2160 panel at 200% DPI -> 1920x1080 logical.
        let hidpi = monitor_rect_from_physical(0, 48, 3840, 2112, 2.0);
        assert_eq!(
            hidpi,
            MonitorRect {
                x: 0,
                y: 24,
                width: 1920,
                height: 1056,
            }
        );

        // 125% fractional scaling on 1920x1080 -> 1536x864 logical.
        let fractional = monitor_rect_from_physical(0, 0, 1920, 1080, 1.25);
        assert_eq!(
            fractional,
            MonitorRect {
                x: 0,
                y: 0,
                width: 1536,
                height: 864,
            }
        );

        // Invalid scale factors degrade cleanly to 1.0.
        assert_eq!(
            monitor_rect_from_physical(100, 50, 1280, 720, 0.0),
            MonitorRect {
                x: 100,
                y: 50,
                width: 1280,
                height: 720,
            }
        );
    }

    #[test]
    fn initial_geometry_adapts_across_laptop_fhd_and_ultrawide_monitors() {
        // Compact 1366x728 laptop work area (e.g. 1366x768 with 40px taskbar).
        let laptop = MonitorRect {
            x: 0,
            y: 0,
            width: 1366,
            height: 728,
        };
        let laptop_geom = compute_initial_geometry(laptop);
        assert_eq!(laptop_geom.width, 1147);
        assert_eq!(laptop_geom.height, 626);
        assert_eq!(laptop_geom.x, 109);
        assert_eq!(laptop_geom.y, 51);
        assert!(!laptop_geom.maximized);

        // Ultrawide 3440x1400 monitor caps initial size at MAX_INITIAL_WIDTH x MAX_INITIAL_HEIGHT.
        let ultrawide = MonitorRect {
            x: 0,
            y: 40,
            width: 3440,
            height: 1400,
        };
        let ultrawide_geom = compute_initial_geometry(ultrawide);
        assert_eq!(ultrawide_geom.width, MAX_INITIAL_WIDTH);
        assert_eq!(ultrawide_geom.height, MAX_INITIAL_HEIGHT);
        assert_eq!(ultrawide_geom.x, 1000);
        assert_eq!(ultrawide_geom.y, 290);

        // Smaller display than MIN_WIDTH/MIN_HEIGHT clamps safely without panicking.
        let tiny = MonitorRect {
            x: 10,
            y: 20,
            width: 800,
            height: 540,
        };
        let tiny_geom = compute_initial_geometry(tiny);
        assert_eq!(tiny_geom.width, 800);
        assert_eq!(tiny_geom.height, 540);
        assert_eq!(tiny_geom.x, 10);
        assert_eq!(tiny_geom.y, 20);
    }

    #[test]
    fn resolve_clamps_saved_geometry_and_falls_back_when_monitor_disconnected() {
        let primary = MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let secondary = MonitorRect {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1400,
        };

        // Valid saved window on secondary monitor with oversized height/position gets clamped inside secondary.
        let saved_on_secondary = PersistedWindowState {
            x: 3400,
            y: 500,
            width: 1600,
            height: 1500,
            maximized: true,
        };
        let resolved =
            resolve_window_geometry(Some(&saved_on_secondary), &[primary, secondary], primary);
        assert_eq!(resolved.width, 1600);
        assert_eq!(resolved.height, 1400);
        assert_eq!(resolved.x, 1920 + (2560 - 1600));
        assert_eq!(resolved.y, 0);
        assert!(resolved.maximized);

        // Once secondary monitor is disconnected, saved coordinates no longer overlap primary -> fallback.
        let disconnected = resolve_window_geometry(Some(&saved_on_secondary), &[primary], primary);
        assert_eq!(disconnected, compute_initial_geometry(primary));

        // Tiny sliver overlap (< 100px) also triggers fallback to primary initial geometry.
        let sliver = PersistedWindowState {
            x: 1850,
            y: 100,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let sliver_resolved = resolve_window_geometry(Some(&sliver), &[primary], primary);
        assert_eq!(sliver_resolved, compute_initial_geometry(primary));

        // Saved window smaller than minimum size is lifted to MIN_WIDTH x MIN_HEIGHT.
        let undersized = PersistedWindowState {
            x: 100,
            y: 100,
            width: 400,
            height: 300,
            maximized: false,
        };
        let lifted = resolve_window_geometry(Some(&undersized), &[primary], primary);
        assert_eq!(lifted.width, MIN_WIDTH);
        assert_eq!(lifted.height, MIN_HEIGHT);
        assert_eq!(lifted.x, 100);
        assert_eq!(lifted.y, 100);
    }

    #[test]
    fn atomic_window_state_json_roundtrip_and_corrupt_handling()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let state_file = dir.path().join("state").join("window-state.json");
        assert_eq!(load_window_state(&state_file), None);

        let expected = PersistedWindowState {
            x: 120,
            y: 64,
            width: 1320,
            height: 840,
            maximized: false,
        };
        persist_window_state(&state_file, &expected)?;
        assert!(!state_file.with_file_name("window-state.json.tmp").exists());
        assert_eq!(load_window_state(&state_file), Some(expected));

        // Corrupt JSON degrades gracefully to None.
        std::fs::write(&state_file, b"{not-json")?;
        assert_eq!(load_window_state(&state_file), None);
        Ok(())
    }
}

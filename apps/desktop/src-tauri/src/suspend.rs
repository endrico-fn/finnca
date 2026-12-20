//! Operating-system suspend/sleep monitoring that locks active vaults before sleep.

use tauri::{AppHandle, Runtime};

/// Starts background OS sleep/suspend monitoring to trigger `LockReason::SystemSuspend`.
#[cfg(target_os = "linux")]
pub fn start_power_monitor<R: Runtime>(app: AppHandle<R>) {
    use tauri::Manager;

    use crate::state::AppState;

    let _ = std::thread::Builder::new()
        .name("finnca-power-monitor".to_string())
        .spawn(move || {
            let Ok(bus) = gio::bus_get_sync(gio::BusType::System, gio::Cancellable::NONE) else {
                return;
            };
            let main_loop = glib::MainLoop::new(None, false);
            let app_handle = app.clone();
            let _subscription = bus.subscribe_to_signal(
                Some("org.freedesktop.login1"),
                Some("org.freedesktop.login1.Manager"),
                Some("PrepareForSleep"),
                Some("/org/freedesktop/login1"),
                None,
                gio::DBusSignalFlags::NONE,
                move |signal| {
                    let entering_sleep = signal
                        .parameters
                        .child_value(0)
                        .get::<bool>()
                        .unwrap_or(false);
                    if entering_sleep && let Some(state) = app_handle.try_state::<AppState>() {
                        state.lock_if_suspend_enabled(&app_handle);
                    }
                },
            );
            main_loop.run();
        });
}

/// Starts background OS sleep/suspend monitoring (wall-clock fallback active on non-Linux hosts).
#[cfg(not(target_os = "linux"))]
pub fn start_power_monitor<R: Runtime>(_app: AppHandle<R>) {}

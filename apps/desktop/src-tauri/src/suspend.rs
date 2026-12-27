//! Operating-system suspend/sleep monitoring that locks active vaults before sleep.

use tauri::{AppHandle, Runtime};

/// Starts background OS sleep/suspend monitoring to trigger `LockReason::SystemSuspend`.
#[cfg(target_os = "linux")]
pub fn start_power_monitor<R: Runtime>(app: AppHandle<R>) {
    use std::cell::RefCell;
    use std::os::fd::OwnedFd;
    use std::rc::Rc;

    use gio::prelude::UnixFDListExtManual;
    use glib::variant::ToVariant;
    use tauri::Manager;

    use crate::state::AppState;

    fn acquire_sleep_delay_lock(bus: &gio::DBusConnection) -> Option<OwnedFd> {
        let params = (
            "sleep",
            "Finnca",
            "Lock encrypted vault and flush WAL before suspend",
            "delay",
        )
            .to_variant();
        let (_, fd_list) = bus
            .call_with_unix_fd_list_sync(
                Some("org.freedesktop.login1"),
                "/org/freedesktop/login1",
                "org.freedesktop.login1.Manager",
                "Inhibit",
                Some(&params),
                Some(glib::VariantTy::new("(h)").ok()?),
                gio::DBusCallFlags::NONE,
                3_000,
                gio::UnixFDList::NONE,
                gio::Cancellable::NONE,
            )
            .ok()?;
        let list = fd_list?;
        list.get(0).ok()
    }

    if let Err(error) = std::thread::Builder::new()
        .name("finnca-power-monitor".to_string())
        .spawn(move || {
            let bus = match gio::bus_get_sync(gio::BusType::System, gio::Cancellable::NONE) {
                Ok(bus) => bus,
                Err(error) => {
                    log::warn!("System D-Bus unavailable; suspend lock monitor disabled: {error}");
                    return;
                }
            };
            let inhibitor: Rc<RefCell<Option<OwnedFd>>> =
                Rc::new(RefCell::new(acquire_sleep_delay_lock(&bus)));
            let main_loop = glib::MainLoop::new(None, false);
            let app_handle = app.clone();
            let bus_for_signal = bus.clone();
            let inhibitor_for_signal = Rc::clone(&inhibitor);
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
                    if entering_sleep {
                        if let Some(state) = app_handle.try_state::<AppState>() {
                            state.lock_if_suspend_enabled(&app_handle);
                        }
                        // Release the delay inhibitor only after locking and WAL checkpoint complete.
                        inhibitor_for_signal.borrow_mut().take();
                    } else {
                        let mut slot = inhibitor_for_signal.borrow_mut();
                        if slot.is_none() {
                            *slot = acquire_sleep_delay_lock(&bus_for_signal);
                        }
                    }
                },
            );
            main_loop.run();
        })
    {
        log::warn!("Failed to start suspend lock monitor thread: {error}");
    }
}

/// Starts background OS sleep/suspend monitoring (wall-clock fallback active on non-Linux hosts).
#[cfg(not(target_os = "linux"))]
pub fn start_power_monitor<R: Runtime>(_app: AppHandle<R>) {}

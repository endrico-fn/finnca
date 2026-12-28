//! Linux display backend pre-flight environment guards for `WebKitGTK`.

#[cfg(any(target_os = "linux", test))]
use std::ffi::OsStr;

#[cfg(any(target_os = "linux", test))]
fn should_enable_dmabuf_workaround(
    wayland_display: Option<&OsStr>,
    existing_override: Option<&OsStr>,
) -> bool {
    wayland_display.is_some_and(|val| !val.is_empty()) && existing_override.is_none()
}

/// Configures `WEBKIT_DISABLE_DMABUF_RENDERER=1` on Linux Wayland sessions when unset.
///
/// Must be called once at process startup before initializing GTK or spawning background threads.
#[cfg(target_os = "linux")]
pub fn apply_linux_display_guards() {
    let wayland_display = std::env::var_os("WAYLAND_DISPLAY");
    let existing_override = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER");

    if should_enable_dmabuf_workaround(wayland_display.as_deref(), existing_override.as_deref()) {
        // SAFETY: Invoked once at the entry of `main` before Tauri, GTK, or Tokio threads start.
        unsafe {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

/// No-op display guard on non-Linux targets.
#[cfg(not(target_os = "linux"))]
pub fn apply_linux_display_guards() {}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use super::should_enable_dmabuf_workaround;

    #[test]
    fn enables_guard_only_on_wayland_without_user_override() {
        assert!(!should_enable_dmabuf_workaround(None, None));
        assert!(!should_enable_dmabuf_workaround(Some(OsStr::new("")), None));
        assert!(should_enable_dmabuf_workaround(
            Some(OsStr::new("wayland-0")),
            None
        ));
        assert!(!should_enable_dmabuf_workaround(
            Some(OsStr::new("wayland-0")),
            Some(OsStr::new("0"))
        ));
    }
}

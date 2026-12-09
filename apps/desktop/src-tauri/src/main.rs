#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    finnca_desktop_lib::linux::apply_linux_display_guards();
    finnca_desktop_lib::run();
}

//! Build script ensuring fallback frontend dist presence before running Tauri build setup.

fn main() {
    let dist_dir = std::path::Path::new("../dist");
    if !dist_dir.exists()
        && let Err(err) = std::fs::create_dir_all(dist_dir)
    {
        panic!("failed to create fallback frontend dist directory: {err}");
    }

    tauri_build::build();
}

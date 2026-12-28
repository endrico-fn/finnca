//! Build script ensuring fallback frontend dist presence before running Tauri build setup.

fn main() {
    // Keep `cargo build`/`cargo test` usable before the frontend is built, but never mask a
    // missing frontend build: the fallback page states clearly that `pnpm build` is required.
    let dist_dir = std::path::Path::new("../dist");
    if !dist_dir.exists() {
        if let Err(err) = std::fs::create_dir_all(dist_dir) {
            panic!("failed to create fallback frontend dist directory: {err}");
        }
        let placeholder = dist_dir.join("index.html");
        if let Err(err) = std::fs::write(
            &placeholder,
            "<!doctype html><title>Finnca</title><body style=\"background:#090A0B;color:#eef1f4;font-family:monospace;padding:2rem\">Frontend build missing. Run <code>pnpm build</code> in apps/desktop before packaging.</body>",
        ) {
            panic!("failed to write fallback frontend placeholder: {err}");
        }
    }

    tauri_build::build();
}

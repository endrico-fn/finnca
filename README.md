# Finnca

A modern, local-first double-entry accounting desktop application built for personal ledgers through small-business bookkeeping on Windows and Linux.

## Overview

Finnca pairs an encrypted single-file vault architecture in Rust with a utilitarian, high-contrast dark-mode desktop interface powered by Tauri v2 and React. Every ledger lives inside a self-contained SQLCipher vault with strict double-entry integrity, flat path-based accounts, and exact integer minor-unit arithmetic across currencies.

## Key Features

- **Self-Contained Encrypted Vaults:** Stores all ledger data in portable `.finnca` files encrypted with SQLCipher (AES-256) and key derivation via Argon2id.
- **Flat Path Accounts:** Organizes accounts with canonical colon-delimited paths (e.g., `Assets:Bank:Checking`, `Expenses:Operations:Cloud`) for fast keyboard lookup without nested tree clutter.
- **Multi-Currency Exact Arithmetic:** Computes and validates balances in exact integer minor units per currency, eliminating floating-point rounding drift.
- **Utilitarian Dark-Mode UI:** Typography-first, dark-only desktop workspace designed around tabular figures, keyboard navigation, and zero visual noise.
- **End-to-End Typed IPC:** Exposes Rust backend commands and events to TypeScript through `tauri-specta` bindings for compile-time contract safety across the Tauri v2 boundary.

## Workspace Architecture

```text
finnca/
├── crates/
│   ├── finnca-core/        # Domain primitives: account paths, currencies, arithmetic expressions, core errors
│   └── finnca-vault/       # SQLCipher vault lifecycle, Argon2id key derivation, registry, settings, session state
├── apps/
│   └── desktop/            # Tauri v2 + React + TypeScript desktop application
│       ├── src/            # Frontend UI, state stores, typed IPC bindings, and component tests
│       └── src-tauri/      # Tauri runtime, command handlers, event bridge, and Linux WebKit integration
└── .github/workflows/      # Cross-platform CI checks for Ubuntu 22.04 and Windows
```

## Development Prerequisites

- **Rust:** Stable toolchain supporting **Rust Edition 2024** with `rustfmt` and `clippy`
- **Node.js & pnpm:** Node.js 22+ and `pnpm`
- **Linux (Ubuntu/Debian):** WebKitGTK 4.1 and GTK 3 development libraries:

  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libwebkit2gtk-4.1-dev \
    libgtk-3-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    patchelf
  ```
- **Windows:** Microsoft Visual C++ Build Tools (MSVC) and Microsoft Edge WebView2 Runtime

## Common Commands

Install workspace JavaScript dependencies:

```bash
pnpm install
```

Run Rust workspace tests and lint checks:

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

Run the desktop application in development mode (starts Vite + Tauri desktop window):

```bash
pnpm tauri dev
```

Or run only the frontend Vite dev server:

```bash
pnpm --filter finnca-desktop dev
```

Run frontend formatting, linting, type checking, unit tests, and production build:

```bash
pnpm biome check .
pnpm --filter finnca-desktop typecheck
pnpm --filter finnca-desktop test
pnpm --filter finnca-desktop build
```

## License

This project is licensed under the [MIT](Cargo.toml) License.

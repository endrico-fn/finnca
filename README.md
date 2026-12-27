# Finnca

A modern, local-first double-entry accounting desktop application built for personal ledgers through small-business bookkeeping on Windows and Linux.

## Overview

Finnca pairs an encrypted single-file vault architecture in Rust with a utilitarian, high-contrast dark-mode desktop interface powered by Tauri v2 and React. Every ledger lives inside a self-contained SQLCipher vault with strict double-entry integrity, flat colon-delimited accounts, and exact integer minor-unit arithmetic across currencies.

## Key Features

- **Encrypted Single-File Vaults:** Stores all ledger data in portable `.finnca` files encrypted with SQLCipher (AES-256) and Argon2id key derivation, with passphrase rotation, idle timeout locking, window-minimize/system-suspend lock triggers, and on-demand HMAC/B-tree/trial-balance integrity audits.
- **Executive Overview Cockpit:** Live KPI velocity cards, Net Worth and Cashflow ECharts trajectories, top expense paths, liquidity snapshots, and a Due Scheduled Entries queue with 1-click posting.
- **Double-Entry Ledger Workbench:** Fast Quick Input bar (`Expense`, `Income`, `Transfer`) and multi-line Split Journal composer (`Shift+J`) featuring arithmetic expression evaluation (`100 + 25 * 2`), multi-facet filtering, draft lifecycle, storno reversals, bulk clearing, and Privacy Mode masking (`Ctrl+Shift+P`).
- **Flat Path Chart of Accounts & Statement Reconciliation:** Searchable colon-delimited accounts (`Assets:Bank:Checking`, `Expenses:Operations:Cloud`) with atomic opening balances, native multi-currency balances, and a Statement Reconciliation workflow (`Reconcile Statement`) verifying `Δ 0.00 ✓` parity before locking postings `Reconciled`.
- **Financial Statements & Analytics:** Period Income Statement (with prior-period comparison), Balance Sheet (with virtual retained earnings and FX translation adjustment), direct Cash Flow Statement, native multi-currency Trial Balance, and Burn/Runway analytics.
- **Multi-Currency & FX Desk:** Automatic Selinger `Trading:FX:<CCY>` cross-currency postings, historical `Spot`/`Closing`/`Average` exchange rate management, FX exposure tables, and custom currency registration.
- **Planning (Budgets & Scheduled Entries):** Prefix-based path budgets (`Monthly`, `Quarterly`, `Yearly`) with surplus rollover carry, daily safe spend telemetry, threshold indicators (`On Track`, `Near Limit`, `Exceeded`), and recurring scheduled transaction templates with unlock due notices.
- **Automation Rules & Streaming Portability:** Priority-ranked payee/description regex rules with auto-tagging, streaming CSV / OFX / QFX / Beancount dry-run preview & duplicate-checked import, CSV / JSON / Beancount ledger export, and WAL-checkpointed encrypted `.finnca` backups over Tauri IPC channels.
- **Keyboard-First Utilitarian UI:** Dark-only neutral obsidian theme with cyan-green accents, `JetBrains Mono` tabular figures, `Ctrl+K` Command Palette, `G` navigation chords, and an in-app Keyboard Shortcuts reference.

## Workspace Architecture

```text
finnca/
├── crates/
│   ├── finnca-core/        # Domain primitives: account paths, currencies, arithmetic expressions, FX resolver, core errors
│   └── finnca-vault/       # SQLCipher vault lifecycle, double-entry repositories, statements, planning, reconciliation, rules, portability
├── apps/
│   └── desktop/            # Tauri v2 + React + TypeScript desktop application
│       ├── src/            # Frontend UI, TanStack Query/Table/Virtual views, Zustand stores, typed IPC bindings, and Vitest suites
│       └── src-tauri/      # Tauri runtime, async IPC commands, streaming channels, event bridge, and OS lifecycle hooks
└── .github/workflows/      # Cross-platform CI checks and release packaging (.AppImage, .deb, .rpm, .exe, .msi, SHA256SUMS.txt)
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

Run Rust workspace formatting, lints, and tests:

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets
```

Check dependency advisories, bans, licenses, and sources (`deny.toml`):

```bash
cargo deny check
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

## Diagnostics

Desktop diagnostics are written to stdout and to a rotating `finnca.log` file (1 MB cap, 5 rotated files) in the OS application log directory:

- **Linux:** `~/.local/share/com.finnca.desktop/logs/finnca.log`
- **Windows:** `%LOCALAPPDATA%\com.finnca.desktop\logs\finnca.log`
- **macOS:** `~/Library/Logs/com.finnca.desktop/finnca.log`

## Release Packaging

Tagging a version (`v*.*.*`) or dispatching `.github/workflows/release.yml` builds native Tauri v2 installers on `ubuntu-22.04` (`.AppImage`, `.deb`, `.rpm`) and `windows-latest` (NSIS `.exe`, `.msi`) and publishes a `SHA256SUMS.txt` manifest alongside the GitHub Release assets.

## License

This project is licensed under the [MIT](Cargo.toml) License.

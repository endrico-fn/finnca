<div align="center">
  <img src="assets/finnca.svg" alt="Finnca" width="76" />
  <h1>Finnca</h1>
  <p>Encrypted, local-first double-entry accounting for personal ledgers and small businesses.</p>
  <p>
    <code>Rust</code> · <code>SQLCipher</code> · <code>Tauri v2</code> · <code>React 19</code> · <code>TypeScript</code>
  </p>
  <p>
    <a href="https://github.com/endrico-fn/finnca/releases">Releases</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#development">Development</a> ·
    <a href="#license">License</a>
  </p>
</div>

---

Every balance in Finnca is derived from balanced postings inside a single portable `.finnca` file—never stored as a mutable column, never sent to a cloud server.

```text
2026-12-28  Cloud Hosting · Monthly invoice
  Expenses:Infrastructure:Cloud     +45.00 USD
  Trading:FX:USD                    -45.00 USD
  Trading:FX:IDR                  +720,000 IDR
  Assets:Bank:Checking            -720,000 IDR
                                  Δ  0.00 ✓   [Posted · Reconciled]
```

## Design Principles

- **Offline & zero-knowledge:** All data lives in one encrypted file unlocked by your master passphrase. No accounts, no telemetry, no remote database.
- **Exact arithmetic:** Amounts are stored as integer minor units; exchange rates and expressions use `rust_decimal`. Floating-point numbers never touch ledger math.
- **Strict immutability:** Posted entries cannot be silently overwritten. Corrections create linked storno reversals, preserving a complete audit trail.
- **Utilitarian interface:** Dark-only neutral obsidian palette with cyan-green accents, `JetBrains Mono` tabular figures, and keyboard-first navigation (`Ctrl+K`, `G` chords, `Shift+J`, `Ctrl+Shift+P`).

## Capabilities

| Module                                 | What it does                                                                                                                                                                                                                     |
| :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Encrypted Vaults**                   | SQLCipher (AES-256) + Argon2id (`m=64 MiB, t=3, p=1`), `zeroize` key handling via `sqlite3_key_v2`, passphrase rotation, idle/minimize/suspend auto-lock (with Linux systemd delay inhibitor), and HMAC/B-tree integrity audits. |
| **Double-Entry Ledger**                | Quick Entry (`Expense`, `Income`, `Transfer`) and multi-line Split Journal with arithmetic expression evaluation (`100 + 25 * 2`), draft workflow, storno reversals, bulk clearing, tag filters, and Privacy Mode masking.       |
| **Chart of Accounts & Reconciliation** | Colon-delimited account paths (`Assets:Bank:Checking`, `Expenses:Ops:Cloud`), atomic opening balances, native multi-currency balances, and statement reconciliation verifying `Δ 0.00 ✓` before locking postings.                |
| **Multi-Currency & FX Desk**           | Selinger `Trading:FX:<CCY>` clearing for cross-currency transfers, historical `Spot`/`Closing`/`Average` rates, exposure breakdown, and custom currency definitions.                                                             |
| **Financial Statements**               | Income Statement (summary & monthly matrix with prior comparison), Balance Sheet (virtual retained earnings & FX translation adjustment), direct Cash Flow Statement, Trial Balance, and Burn/Runway analytics.                  |
| **Planning**                           | Path-prefix budgets (`Monthly`, `Quarterly`, `Yearly`) with surplus rollover, safe daily spend velocity, and recurring scheduled templates with unlock due notices.                                                              |
| **Rules & Portability**                | Priority-ranked regex rules with dry-run testing, dry-run/deduplicated CSV, OFX/QFX, and Beancount import, formula-safe CSV/JSON/Beancount export, and WAL-checkpointed encrypted `.finnca` backups.                             |

## Architecture

```text
finnca/
├── crates/
│   ├── finnca-core/      Pure double-entry kernel (accounting, expressions, FX graph, paths)
│   └── finnca-vault/     SQLCipher + Argon2id vault engine, custom VFS, repositories, portability
└── apps/
    └── desktop/
        ├── src/          React 19, Tailwind v4, TanStack Table v9/Query, ECharts 6, radix-ui
        └── src-tauri/    Tauri v2 shell, typed Specta IPC, dialog path grants, power/watchdog hooks
```

### Security Notes

- Key derivation uses Argon2id (`v0x13`); raw 256-bit keys are applied directly through `sqlite3_key_v2` from `zeroize` buffers rather than SQL pragma strings.
- SQLite runs with `PRAGMA cipher_memory_security = ON`, `cipher_use_hmac = ON`, `temp_store = MEMORY`, `secure_delete = ON`, `trusted_schema = OFF`, and `synchronous = FULL`.
- Filesystem IPC commands only operate on paths explicitly granted by native OS file dialogs during the active unlocked session, and all grants are revoked on lock.

## Installation

### Quick Install

**Linux & macOS** (verifies `SHA256SUMS.txt`; Linux defaults to user-level AppImage so in-app updates work without `sudo`):

```bash
curl -fsSL https://raw.githubusercontent.com/endrico-fn/finnca/main/scripts/install.sh | bash
```

Pass `--method deb` or `--method rpm` on Linux for system packages, or `--uninstall` to remove the user installation.

**Windows (PowerShell)**:

```powershell
irm https://raw.githubusercontent.com/endrico-fn/finnca/main/scripts/install.ps1 | iex
```

### Manual Downloads

Download native builds directly from [GitHub Releases](https://github.com/endrico-fn/finnca/releases):

- **Linux:** `.AppImage`, `.deb`, `.rpm` (`x86_64`)
- **Windows:** NSIS `.exe`, `.msi` (`x64`)
- **macOS:** `.dmg` (`x64`, `aarch64`)

### Automatic Updates

Installed desktop builds check GitHub Releases for Ed25519-signed updates on startup (configurable in **Settings → Interface & Shortcuts → Software Updates**). No vault or ledger data is ever transmitted. Active vaults are checkpointed and locked automatically before restarting into a new version.

## Diagnostics

Rotating logs (`finnca.log`, 1 MB cap, 5 rotated files) are written alongside stdout in the application data directory:

- **Linux:** `~/.local/share/finnca/logs/finnca.log`
- **Windows:** `%LOCALAPPDATA%\Finnca\logs\finnca.log`
- **macOS:** `~/Library/Application Support/Finnca/logs/finnca.log`

## Development

Prerequisites: Rust stable (Edition 2024), Node.js 22+, `pnpm`, and Tauri v2 platform dependencies.

```bash
# Install dependencies & run desktop app in dev mode
pnpm install
pnpm tauri dev

# Verify Rust workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets

# Verify frontend
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## License

Released under the [MIT License](Cargo.toml).

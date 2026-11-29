# Ledger

Personal budgeting and long-range planning, with LEA: an assistant you talk to by text or voice that makes the changes for you. Budget, plan and projections, goals and debts, banks through Plaid, spending and review, card credits, investments research, and three designs (phone, laptop, 4K).

One standard-library Rust program serves the sync API and the web app, which is plain TypeScript compiled by `tsc`. On an iPhone or a Mac the app is the web app added to the Home Screen (or Dock): it installs, opens full screen, keeps working offline with the last synced data, and records voice requests for the server's Whisper. It is a rewrite of an earlier Node, React and SwiftUI version and reads that version's data as it is.

It was built for one household and runs on that household's own computer. The integrations (Plaid, Robinhood, T3 Code for LEA, Claude and Codex for research) need your own accounts and keys.

## Run

```sh
cargo run --release          # http://localhost:4790, data in ~/.local/share/Ledger (LEDGER_DATA)
```

The first build installs the pinned TypeScript compiler (`npm ci` in `web/`, dev-only) and compiles the web app into the binary. It needs Rust and Node (for `tsc`); at run time `curl`, plus `ffmpeg` and `whisper-cli` for voice, `pdftotext` for bank statements, `unzip` for the fund holdings, and `t3` for LEA. [APPLICATION_MAP.md](APPLICATION_MAP.md) lists every system program and why.

Open it from another device at the server's address and paste the access token once (`sqlite3 <data>/ledger.db "select value from kv where key='access.token'"`), or open `http://localhost:4790` on the server itself (no token needed there). Add it to the Home Screen from Safari for the app.

## Configure

Everything is set with environment variables; [APPLICATION_MAP.md](APPLICATION_MAP.md) ("Entry points") lists them all. The main ones:

| Variable | What it sets |
| --- | --- |
| `LEDGER_DATA` | The data folder (`ledger.db`, `investments.sqlite`, Plaid and Robinhood key files, statements). |
| `PORT`, `HOST` | Where the server listens (4790, all interfaces). |
| `LEA_T3_PROJECT` | The T3 Code project LEA's conversation runs in, e.g. `mcp:<project id>`. Required for LEA. |
| `T3_CLI`, `LEDGER_APP_ROOT` | The `t3` program, and the folder LEA may edit when asked to change the app itself. |
| `LEDGER_WHISPER_MODEL` | The Whisper model file for voice requests. |
| `LEDGER_CODEX_BINARY`, `LEDGER_CLAUDE_BASE_URL`, `LEDGER_CLAUDE_KEY_FILE`, `LEDGER_RESEARCH_*` | The investments research lanes. |

Plaid is configured with `plaid.env` in the data folder (`PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`). Research settings for particular companies (a Method 3 risk tier, Federal Register agencies to watch) can go in `research-companies.json` in the data folder; see `src/investments/companies.rs`.

### Running it as a service

A systemd user unit is enough (`~/.config/systemd/user/ledger.service`):

```ini
[Service]
WorkingDirectory=/path/to/Ledger-Assistant
ExecStart=/path/to/Ledger-Assistant/target/release/ledger
Environment=LEDGER_DATA=%h/.local/share/Ledger
Environment=LEA_T3_PROJECT=mcp:<project id>
Restart=on-failure

[Install]
WantedBy=default.target
```

Restart it only when LEA is idle (`curl -s localhost:4790/api/health` shows `"busy":false`) and no investments job is running; a research run cut off by a restart resumes from its checkpoint. To try a new build first, copy the data folder (`sqlite3 … ".backup …"` for the databases, leaving out `plaid.env` and the Robinhood token files) and run it on another port: `LEDGER_DATA=/tmp/copy PORT=5790 ./target/release/ledger`.

## Test

```sh
cargo test --release         # Rust tests, the confidentiality check, and the web core tests (compiled with tsc, run with node --test)
npx tsc -p web --noEmit      # strict type check of the web app
```

The test data is invented: sample companies and tickers, round amounts, made-up banks. The expected results come from running the earlier implementation on the same inputs. The investments research pipeline is checked against recorded runs of that implementation (`tests/fixtures/research/`): the same model responses, clock and broker must produce the same store, step by step.

`cargo test --release confidential` fails if any protected term appears in the repository. The terms are listed as SHA-256 hashes in `checks/confidential-terms.txt`; terms that are easy to guess belong in a private list outside the repository instead (`src/checks.rs` explains both). Add a term with `cargo run --release -- confidential-hash "term"`.

## Stack

- Server: Rust standard library only (`std::net` HTTP, its own JSON, SHA-256, AES-256-GCM and regular expressions). The one crate is `rusqlite` (bundled SQLite).
- Web: TypeScript (strict) and TSX compiled by `tsc` to ES modules the browser loads directly. No frameworks, runtime packages, bundlers or CDNs; the view layer, motion, chart scales and paths, and dialogs are the app's own (`web/src/lib`). Fonts are self-hosted.
- HTTPS (Plaid, Robinhood, FRED, State Street, Stock Analysis, the Federal Register) and the local Claude proxy go through `curl`; GPT research runs `codex exec`.

## License

[MIT](LICENSE). The bundled fonts keep their own licenses (`web/public/fonts/LICENSE-*.txt`).
